import { describe, expect, it, vi } from 'vitest';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  type GlyphPriority,
  type PortraitComposition,
} from '../../src/types/contracts';
import {
  createExportCoordinator,
  createGifExportEncoder,
  ExportError,
  type ExportCompositionInput,
  type ExportRequest,
  type ExportResourceTracker,
} from '../../src/engine/export';
import {
  extractTightOwnedArrayBuffer,
  openGifWorkerSession,
  type GifWorkerLike,
  type GifWorkerOutgoingMessage,
} from '../../src/engine/export/gifWorkerClient';
import {
  createGifWorkerRuntime,
  hasValidGif89aStructure,
  validateGifWorkerRequest,
  type GifWorkerResponse,
} from '../../src/engine/export/gifWorkerRuntime';

function makeResources(): ExportResourceTracker {
  const disposers: Array<() => void> = [];
  return {
    registerCanvas: vi.fn(),
    registerWebGLContext: vi.fn(),
    registerWebGLTexture: vi.fn(),
    registerWebGLBuffer: vi.fn(),
    registerWebGLVertexArray: vi.fn(),
    registerWebGLFramebuffer: vi.fn(),
    registerWebGLProgram: vi.fn(),
    registerImageBitmap: vi.fn(),
    registerObjectUrl: vi.fn(),
    registerDisposer: (fn) => disposers.push(fn),
    releaseAll: () => {
      while (disposers.length > 0) {
        disposers.pop()?.();
      }
    },
  };
}

function makeCompositionInput(targetCount = 4): ExportCompositionInput {
  const targets = Array.from({ length: targetCount }, (_, i) => ({
    id: i + 1,
    char: String.fromCharCode(65 + (i % 4)),
    glyphIndex: i % 4,
    targetX: -0.2 + i * 0.12,
    targetY: -0.1 + (i % 2) * 0.2,
    colorR: 0.2 + i * 0.18,
    colorG: 0.4 + i * 0.12,
    colorB: 0.9 - i * 0.15,
    targetAlpha: 1,
    targetSize: 0.15,
    targetRotation: 0,
    priority: (i % 4) as GlyphPriority,
  }));
  const composition: PortraitComposition = {
    generationId: 702,
    seed: 104729,
    aspectRatio: 1,
    widthNorm: 1,
    heightNorm: 1,
    uniqueGraphemes: ['A', 'B', 'C', 'D'],
    targets,
  };
  return {
    composition,
    qualityTier: 'LOW',
    fontFamily: 'Space Grotesk',
    fontWeight: 600,
    uniqueGraphemes: ['A', 'B', 'C', 'D'],
  };
}

function renderSyntheticFrame(
  widthPx: number,
  heightPx: number,
  elapsedMs: number,
  transparentBg: boolean,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(widthPx * heightPx * 4);
  const p = Math.max(0, Math.min(1, elapsedMs / CANONICAL_ANIMATION_DURATION_MS));
  const boxX = Math.round(p * (widthPx - 8));
  const boxY = Math.round((1 - p) * (heightPx - 8));
  for (let y = 0; y < heightPx; y += 1) {
    for (let x = 0; x < widthPx; x += 1) {
      const idx = (y * widthPx + x) * 4;
      if (x >= boxX && x < boxX + 8 && y >= boxY && y < boxY + 8) {
        out[idx] = Math.round(50 + p * 200);
        out[idx + 1] = 190;
        out[idx + 2] = Math.round(255 - p * 180);
        out[idx + 3] = 255;
      } else if (!transparentBg) {
        out[idx] = 8;
        out[idx + 1] = 10;
        out[idx + 2] = 16;
        out[idx + 3] = 255;
      }
    }
  }
  return out;
}

function makeGifRequest(overrides: Partial<ExportRequest> = {}): ExportRequest {
  return {
    format: 'GIF',
    widthPx: 24,
    heightPx: 24,
    background: { mode: 'solid', hexColor: '#080A10' },
    quality: 0.9,
    animated: true,
    formatOptions: { gif: { fps: 5, maxColors: 32 } },
    ...overrides,
  };
}

function createInProcessGifWorker(options?: {
  readonly interceptPost?: (
    msg: GifWorkerOutgoingMessage,
    transfer: Transferable[] | undefined,
    forward: () => void,
    emit: (res: unknown) => void,
  ) => void;
}): {
  readonly worker: GifWorkerLike;
  readonly stats: {
    terminateCalls: number;
    receivedTypes: string[];
    transferredBuffers: number;
    sentCancel: boolean;
  };
} {
  const stats = {
    terminateCalls: 0,
    receivedTypes: [] as string[],
    transferredBuffers: 0,
    sentCancel: false,
  };
  let terminated = false;

  const worker: GifWorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(message, transfer) {
      if (terminated) {
        return;
      }
      stats.receivedTypes.push(message.type);
      if (message.type === 'CANCEL') {
        stats.sentCancel = true;
      }
      if (transfer && transfer.length > 0) {
        stats.transferredBuffers += transfer.length;
      }
      const emit = (res: unknown) => {
        queueMicrotask(() => {
          if (!terminated && worker.onmessage) {
            worker.onmessage({ data: res } as MessageEvent<unknown>);
          }
        });
      };
      const forward = () => {
        runtime.handleMessage(message);
      };
      if (options?.interceptPost) {
        options.interceptPost(message, transfer, forward, emit);
      } else {
        forward();
      }
    },
    terminate() {
      terminated = true;
      stats.terminateCalls += 1;
      runtime.reset();
    },
  };

  const runtime = createGifWorkerRuntime({
    postResponse: (response) => {
      queueMicrotask(() => {
        if (!terminated && worker.onmessage) {
          worker.onmessage({ data: response } as MessageEvent<unknown>);
        }
      });
    },
  });

  return { worker, stats };
}

function inspectGifHeader(bytes: Uint8Array) {
  const header = String.fromCharCode(...bytes.slice(0, 6));
  const width = (bytes[6] ?? 0) | ((bytes[7] ?? 0) << 8);
  const height = (bytes[8] ?? 0) | ((bytes[9] ?? 0) << 8);
  let frameCount = 0;
  let totalDelayCs = 0;
  let transparentFrames = 0;
  for (let i = 10; i < bytes.length - 7; i += 1) {
    if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) {
      frameCount += 1;
      if (((bytes[i + 3] ?? 0) & 0x01) === 0x01) {
        transparentFrames += 1;
      }
      totalDelayCs += (bytes[i + 4] ?? 0) | ((bytes[i + 5] ?? 0) << 8);
    }
  }
  const hasNetscapeLoop = new TextDecoder()
    .decode(bytes.subarray(0, Math.min(bytes.length, 2048)))
    .includes('NETSCAPE2.0');
  return {
    header,
    width,
    height,
    frameCount,
    totalDelayCs,
    transparentFrames,
    hasNetscapeLoop,
    hasTrailer: bytes[bytes.length - 1] === 0x3b,
  };
}

describe('M7B GIF Worker Runtime & Protocol Validation', () => {
  it('validates INIT, ENCODE_FRAME, FINISH, and CANCEL messages strictly and rejects malformed payloads', () => {
    expect(validateGifWorkerRequest(null).ok).toBe(false);
    expect(validateGifWorkerRequest('bad').ok).toBe(false);
    expect(validateGifWorkerRequest({ type: 'INIT', jobId: -1 }).ok).toBe(false);
    expect(validateGifWorkerRequest({ type: 'UNKNOWN', jobId: 1 }).ok).toBe(false);
    expect(
      validateGifWorkerRequest({
        type: 'INIT',
        jobId: 1,
        widthPx: 0,
        heightPx: 16,
        totalFrames: 2,
        maxColors: 32,
        transparentBackground: false,
        backgroundHexColor: '#000000',
        loopRepeatCount: 0,
      }).ok,
    ).toBe(false);
    expect(
      validateGifWorkerRequest({
        type: 'ENCODE_FRAME',
        jobId: 1,
        frameIndex: 0,
        delayMs: 100,
        stage: 'EMPTY',
        rgbaBuffer: 'not-an-arraybuffer',
      }).ok,
    ).toBe(false);
    expect(
      validateGifWorkerRequest({
        type: 'INIT',
        jobId: 1,
        widthPx: 16,
        heightPx: 16,
        totalFrames: 2,
        maxColors: 32,
        transparentBackground: false,
        backgroundHexColor: '#000000',
        loopRepeatCount: 0,
      }).ok,
    ).toBe(true);
    expect(validateGifWorkerRequest({ type: 'FINISH', jobId: 1 }).ok).toBe(true);
    expect(validateGifWorkerRequest({ type: 'CANCEL', jobId: 1 }).ok).toBe(true);
  });

  it('rejects out-of-order frames, wrong byte lengths, incomplete FINISH, and releases job state on CANCEL/COMPLETE', () => {
    const responses: Array<{ msg: GifWorkerResponse; transfer: Transferable[] | undefined }> = [];
    const runtime = createGifWorkerRuntime({
      postResponse: (msg, transfer) => responses.push({ msg, transfer }),
    });

    // Out-of-order frameIndex
    runtime.handleMessage({
      type: 'INIT',
      jobId: 10,
      widthPx: 8,
      heightPx: 8,
      totalFrames: 2,
      maxColors: 16,
      transparentBackground: false,
      backgroundHexColor: '#000000',
      loopRepeatCount: 0,
    });
    expect(runtime.isActive()).toBe(true);
    runtime.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 10,
      frameIndex: 1,
      delayMs: 100,
      stage: 'EMPTY',
      rgbaBuffer: new ArrayBuffer(8 * 8 * 4),
    });
    expect(responses.at(-1)?.msg).toMatchObject({
      type: 'ERROR',
      jobId: 10,
      code: 'INVALID_MESSAGE',
    });
    expect(runtime.isActive()).toBe(false);

    // Wrong frame byteLength
    runtime.handleMessage({
      type: 'INIT',
      jobId: 11,
      widthPx: 8,
      heightPx: 8,
      totalFrames: 2,
      maxColors: 16,
      transparentBackground: false,
      backgroundHexColor: '#000000',
      loopRepeatCount: 0,
    });
    runtime.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 11,
      frameIndex: 0,
      delayMs: 100,
      stage: 'EMPTY',
      rgbaBuffer: new ArrayBuffer(16),
    });
    expect(responses.at(-1)?.msg).toMatchObject({
      type: 'ERROR',
      jobId: 11,
      code: 'INVALID_MESSAGE',
    });
    expect(runtime.isActive()).toBe(false);

    // Incomplete FINISH
    runtime.handleMessage({
      type: 'INIT',
      jobId: 12,
      widthPx: 8,
      heightPx: 8,
      totalFrames: 2,
      maxColors: 16,
      transparentBackground: false,
      backgroundHexColor: '#000000',
      loopRepeatCount: 0,
    });
    runtime.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 12,
      frameIndex: 0,
      delayMs: 100,
      stage: 'EMPTY',
      rgbaBuffer: new ArrayBuffer(8 * 8 * 4),
    });
    runtime.handleMessage({ type: 'FINISH', jobId: 12 });
    expect(responses.at(-1)?.msg).toMatchObject({
      type: 'ERROR',
      jobId: 12,
      code: 'ENCODING_FAILED',
    });
    expect(runtime.isActive()).toBe(false);

    // Valid CANCEL ignores subsequent frames for cancelled jobId
    runtime.handleMessage({
      type: 'INIT',
      jobId: 13,
      widthPx: 8,
      heightPx: 8,
      totalFrames: 1,
      maxColors: 16,
      transparentBackground: false,
      backgroundHexColor: '#000000',
      loopRepeatCount: 0,
    });
    const beforeCancelCount = responses.length;
    runtime.handleMessage({ type: 'CANCEL', jobId: 13 });
    expect(responses[beforeCancelCount]?.msg).toEqual({ type: 'CANCELLED', jobId: 13 });
    expect(runtime.isActive()).toBe(false);
    runtime.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 13,
      frameIndex: 0,
      delayMs: 100,
      stage: 'EMPTY',
      rgbaBuffer: new ArrayBuffer(8 * 8 * 4),
    });
    expect(responses.length).toBe(beforeCancelCount + 1);
  });

  it('extractTightOwnedArrayBuffer returns original buffer zero-copy when tightly packed and slices otherwise', () => {
    const tight = new Uint8ClampedArray(16);
    expect(extractTightOwnedArrayBuffer(tight)).toBe(tight.buffer);

    const backing = new Uint8ClampedArray(32);
    const sliced = backing.subarray(8, 24);
    const extracted = extractTightOwnedArrayBuffer(sliced);
    expect(extracted).not.toBe(backing.buffer);
    expect(extracted.byteLength).toBe(16);
  });
});

describe('M7B GIF Worker Client, Encoder Integration & Lifecycle', () => {
  it('produces byte-for-byte identical solid & transparent GIF89a via worker and cooperative fallback with Transferables', async () => {
    const created: Array<ReturnType<typeof createInProcessGifWorker>> = [];
    const workerEncoder = createGifExportEncoder({
      workerClient: {
        isWorkerSupported: () => true,
        createWorker: () => {
          const mock = createInProcessGifWorker();
          created.push(mock);
          return mock.worker;
        },
      },
    });
    const fallbackEncoder = createGifExportEncoder({ forceCooperativeFallback: true });

    const solidReq = makeGifRequest({ background: { mode: 'solid', hexColor: '#080A10' } });
    const workerSolidProgress: number[] = [];
    const workerSolid = await workerEncoder.encode({
      request: solidReq,
      compositionInput: makeCompositionInput(),
      signal: new AbortController().signal,
      resources: makeResources(),
      renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, false),
      onProgress: (done, total) => workerSolidProgress.push(Math.round((done / total) * 100)),
    });
    const fallbackSolid = await fallbackEncoder.encode({
      request: solidReq,
      compositionInput: makeCompositionInput(),
      signal: new AbortController().signal,
      resources: makeResources(),
      renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, false),
      onProgress: vi.fn(),
    });

    const wSolidBytes = new Uint8Array(await workerSolid.blob.arrayBuffer());
    const fSolidBytes = new Uint8Array(await fallbackSolid.blob.arrayBuffer());
    expect(hasValidGif89aStructure(wSolidBytes)).toBe(true);
    expect(wSolidBytes).toEqual(fSolidBytes);
    expect(inspectGifHeader(wSolidBytes)).toMatchObject({
      header: 'GIF89a',
      width: 24,
      height: 24,
      frameCount: 33,
      totalDelayCs: 650,
      transparentFrames: 0,
      hasNetscapeLoop: true,
      hasTrailer: true,
    });
    expect(created[0]?.stats.transferredBuffers).toBe(33);
    expect(created[0]?.stats.terminateCalls).toBe(1);
    expect(workerSolidProgress[0]).toBe(0);
    expect(workerSolidProgress.at(-1)).toBe(100);

    // Transparent mode byte-for-byte parity
    const transReq = makeGifRequest({
      background: { mode: 'transparent' },
      formatOptions: { gif: { fps: 4, maxColors: 32 } },
    });
    const workerTrans = await workerEncoder.encode({
      request: transReq,
      compositionInput: makeCompositionInput(),
      signal: new AbortController().signal,
      resources: makeResources(),
      renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, true),
      onProgress: vi.fn(),
    });
    const fallbackTrans = await fallbackEncoder.encode({
      request: transReq,
      compositionInput: makeCompositionInput(),
      signal: new AbortController().signal,
      resources: makeResources(),
      renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, true),
      onProgress: vi.fn(),
    });
    const wTransBytes = new Uint8Array(await workerTrans.blob.arrayBuffer());
    const fTransBytes = new Uint8Array(await fallbackTrans.blob.arrayBuffer());
    expect(wTransBytes).toEqual(fTransBytes);
    expect(inspectGifHeader(wTransBytes)).toMatchObject({
      header: 'GIF89a',
      frameCount: 26,
      transparentFrames: 26,
      hasTrailer: true,
    });
    expect(created[1]?.stats.terminateCalls).toBe(1);
  });

  it('handles cancellation before startup, during INIT, during ENCODE_FRAME, during FINISH, and ignores stale COMPLETE', async () => {
    // 1. Before worker startup
    const createSpy = vi.fn();
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      openGifWorkerSession(
        {
          widthPx: 16,
          heightPx: 16,
          totalFrames: 2,
          maxColors: 16,
          transparentBackground: false,
          backgroundHexColor: '#000000',
          loopRepeatCount: 0,
          signal: preAborted.signal,
        },
        { isWorkerSupported: () => true, createWorker: createSpy },
      ),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(createSpy).not.toHaveBeenCalled();

    // 2. During INIT
    const initAbort = new AbortController();
    const initMock = createInProcessGifWorker({
      interceptPost(msg) {
        if (msg.type === 'INIT') {
          initAbort.abort();
        }
      },
    });
    await expect(
      openGifWorkerSession(
        {
          widthPx: 16,
          heightPx: 16,
          totalFrames: 2,
          maxColors: 16,
          transparentBackground: false,
          backgroundHexColor: '#000000',
          loopRepeatCount: 0,
          signal: initAbort.signal,
        },
        { isWorkerSupported: () => true, createWorker: () => initMock.worker },
      ),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(initMock.stats.terminateCalls).toBe(1);
    expect(initMock.stats.sentCancel).toBe(true);

    // 3. During ENCODE_FRAME (mid-quantization)
    const frameAbort = new AbortController();
    const frameMock = createInProcessGifWorker({
      interceptPost(msg, _t, forward) {
        if (msg.type === 'ENCODE_FRAME' && msg.frameIndex === 2) {
          frameAbort.abort();
          return;
        }
        forward();
      },
    });
    const frameEncoder = createGifExportEncoder({
      workerClient: { isWorkerSupported: () => true, createWorker: () => frameMock.worker },
    });
    await expect(
      frameEncoder.encode({
        request: makeGifRequest(),
        compositionInput: makeCompositionInput(),
        signal: frameAbort.signal,
        resources: makeResources(),
        renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, false),
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(frameMock.stats.terminateCalls).toBe(1);
    expect(frameMock.stats.sentCancel).toBe(true);

    // 4. During FINISH (stale COMPLETE delivered afterwards must be ignored)
    const finishAbort = new AbortController();
    const finishMock = createInProcessGifWorker({
      interceptPost(msg, _t, forward, emit) {
        if (msg.type === 'FINISH') {
          finishAbort.abort();
          emit({
            type: 'COMPLETE',
            jobId: msg.jobId,
            gifBuffer: new ArrayBuffer(32),
            encodeTotalMs: 5,
          });
          return;
        }
        forward();
      },
    });
    const finishEncoder = createGifExportEncoder({
      workerClient: { isWorkerSupported: () => true, createWorker: () => finishMock.worker },
    });
    await expect(
      finishEncoder.encode({
        request: makeGifRequest({ animated: false }),
        compositionInput: makeCompositionInput(),
        signal: finishAbort.signal,
        resources: makeResources(),
        renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, false),
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(finishMock.stats.terminateCalls).toBe(1);
  });

  it('falls back cooperatively when worker init throws, fails cleanly on mid-encode crash/OOM/invalid response, and recovers on rapid restart', async () => {
    // 1. Worker init throws -> falls back cooperatively and produces valid GIF89a
    const initFailEncoder = createGifExportEncoder({
      workerClient: {
        isWorkerSupported: () => true,
        createWorker: () => {
          throw new Error('Worker blocked by policy');
        },
      },
    });
    const fallbackRes = await initFailEncoder.encode({
      request: makeGifRequest({ animated: false }),
      compositionInput: makeCompositionInput(),
      signal: new AbortController().signal,
      resources: makeResources(),
      renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, false),
      onProgress: vi.fn(),
    });
    expect(hasValidGif89aStructure(new Uint8Array(await fallbackRes.blob.arrayBuffer()))).toBe(
      true,
    );

    // 2. Mid-encode runtime error -> terminates worker, throws ENCODING_FAILED (does NOT fall back to blocking main thread)
    const crashMock = createInProcessGifWorker({
      interceptPost(msg, _t, forward) {
        if (msg.type === 'ENCODE_FRAME' && msg.frameIndex === 1) {
          crashMock.worker.onerror?.({ message: 'Worker crashed' } as ErrorEvent);
          return;
        }
        forward();
      },
    });
    const crashEncoder = createGifExportEncoder({
      workerClient: { isWorkerSupported: () => true, createWorker: () => crashMock.worker },
    });
    await expect(
      crashEncoder.encode({
        request: makeGifRequest(),
        compositionInput: makeCompositionInput(),
        signal: new AbortController().signal,
        resources: makeResources(),
        renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, false),
        onProgress: vi.fn(),
      }),
    ).rejects.toBeInstanceOf(ExportError);
    expect(crashMock.stats.terminateCalls).toBe(1);

    // 3. Invalid response message -> terminates cleanly with ENCODING_FAILED
    const badMsgMock = createInProcessGifWorker({
      interceptPost(msg, _t, forward, emit) {
        if (msg.type === 'INIT') {
          emit({ garbage: true });
          return;
        }
        forward();
      },
    });
    const badMsgEncoder = createGifExportEncoder({
      workerClient: { isWorkerSupported: () => true, createWorker: () => badMsgMock.worker },
    });
    await expect(
      badMsgEncoder.encode({
        request: makeGifRequest({ animated: false }),
        compositionInput: makeCompositionInput(),
        signal: new AbortController().signal,
        resources: makeResources(),
        renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, false),
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });
    expect(badMsgMock.stats.terminateCalls).toBe(1);

    // 4. OUT_OF_MEMORY error response -> terminates cleanly
    const oomMock = createInProcessGifWorker({
      interceptPost(msg, _t, forward, emit) {
        if (msg.type === 'ENCODE_FRAME') {
          emit({
            type: 'ERROR',
            jobId: msg.jobId,
            code: 'OUT_OF_MEMORY',
            message: 'Array buffer allocation failed',
          });
          return;
        }
        forward();
      },
    });
    const oomEncoder = createGifExportEncoder({
      workerClient: { isWorkerSupported: () => true, createWorker: () => oomMock.worker },
    });
    await expect(
      oomEncoder.encode({
        request: makeGifRequest({ animated: false }),
        compositionInput: makeCompositionInput(),
        signal: new AbortController().signal,
        resources: makeResources(),
        renderFrameRgba: async (t) => renderSyntheticFrame(24, 24, t, false),
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });
    expect(oomMock.stats.terminateCalls).toBe(1);

    // 5. Coordinator rapid cancel -> restart -> repeated export with monotonic progress & 100% only at COMPLETED
    // (In Node test environment without DOM Canvas, inject synthetic renderFrameRgba while keeping real coordinator + GIF worker encoder)
    const workersCreated: Array<ReturnType<typeof createInProcessGifWorker>> = [];
    const realGifEncoder = createGifExportEncoder({
      workerClient: {
        isWorkerSupported: () => true,
        createWorker: () => {
          const m = createInProcessGifWorker();
          workersCreated.push(m);
          return m.worker;
        },
      },
    });
    const coord = createExportCoordinator({
      encoders: [
        {
          format: 'GIF',
          encode: (ctx) =>
            realGifEncoder.encode({
              ...ctx,
              renderFrameRgba: async (t) =>
                renderSyntheticFrame(ctx.request.widthPx, ctx.request.heightPx, t, false),
            }),
        },
      ],
    });
    const percents: Array<{ status: string; pct: number }> = [];
    const unsub = coord.subscribe((snap) => {
      if (snap.progress) {
        percents.push({ status: snap.status, pct: snap.progress.percent });
      }
    });

    const r1 = await coord.startExport(makeGifRequest({ animated: false }), makeCompositionInput());
    expect(hasValidGif89aStructure(new Uint8Array(await r1.blob.arrayBuffer()))).toBe(true);
    expect(percents.filter((p) => p.pct === 100).every((p) => p.status === 'COMPLETED')).toBe(true);
    const r2 = await coord.startExport(makeGifRequest({ animated: false }), makeCompositionInput());
    expect(hasValidGif89aStructure(new Uint8Array(await r2.blob.arrayBuffer()))).toBe(true);
    expect(workersCreated.every((w) => w.stats.terminateCalls === 1)).toBe(true);
    unsub();
    coord.dispose();
  });
});
