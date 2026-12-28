import { describe, expect, it, vi } from 'vitest';
import { GPU_INSTANCE_BYTES_PER_INSTANCE } from '../../src/types/contracts';
import { EXPORT_LIMITS } from '../../src/engine/export/exportValidation';
import {
  extractExportOwnedArrayBuffer,
  ExportRenderWorkerError,
  openExportRenderWorkerSession,
  type ExportRenderInitMessageInput,
  type ExportRenderWorkerLike,
} from '../../src/engine/export/exportRenderWorkerClient';
import {
  validateExportDimensions,
  validateExportRenderWorkerRequest,
  validateExportRenderWorkerResponse,
  type ExportRenderWorkerRequest,
  type ExportRenderWorkerResponse,
} from '../../src/engine/export/exportRenderWorkerProtocol';
import {
  flipRgbaRowsVertical,
  resolveExportClearRgba,
  unpremultiplyRgbaInPlace,
} from '../../src/engine/export/exportWebglDraw';
import {
  createExportRenderWorkerRuntime,
  type ExportOffscreenCanvasLike,
  type ExportWebGL2ContextLike,
} from '../../src/engine/export/exportRenderWorkerRuntime';

function makeInitInput(
  overrides: Partial<ExportRenderInitMessageInput> = {},
): ExportRenderInitMessageInput {
  return {
    widthPx: 64,
    heightPx: 64,
    widthNorm: 1,
    heightNorm: 1,
    background: { mode: 'solid', hexColor: '#07080B' },
    colorVibrance: 1.1,
    backgroundResidualStrength: 0.15,
    atlas: {
      textureWidth: 4,
      textureHeight: 4,
      cellSizePx: 4,
      maxMipLevel: 0,
      mipLevels: [
        {
          level: 0,
          width: 4,
          height: 4,
          buffer: new ArrayBuffer(4 * 4 * 4),
        },
      ],
    },
    contractC: {
      instanceCount: 2,
      bytesPerInstance: GPU_INSTANCE_BYTES_PER_INSTANCE,
      maxGlyphSizeNorm: 0.024,
      buffer: new ArrayBuffer(2 * GPU_INSTANCE_BYTES_PER_INSTANCE),
    },
    ...overrides,
  };
}

function makeMockBitmap(
  width = 8,
  height = 8,
): { bitmap: ImageBitmap; closeSpy: ReturnType<typeof vi.fn> } {
  const closeSpy = vi.fn();
  const bitmap = { width, height, close: closeSpy } as unknown as ImageBitmap;
  return { bitmap, closeSpy };
}

function makeMockOffscreenCanvas(options?: {
  readonly returnNullGl?: boolean;
  readonly throwOnGetContext?: boolean;
  readonly maxTex?: number;
  readonly maxVp?: readonly [number, number];
}) {
  const loseContextSpy = vi.fn();
  const listeners = new Map<string, Array<(ev: Event) => void>>();

  const gl: ExportWebGL2ContextLike = {
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_VIEWPORT_DIMS: 0x0d3a,
    getParameter(pname: number) {
      if (pname === 0x0d33) return options?.maxTex ?? 4096;
      if (pname === 0x0d3a) return options?.maxVp ?? [8192, 8192];
      return null;
    },
    isContextLost: () => false,
    getExtension: (name: string) =>
      name === 'WEBGL_lose_context' ? { loseContext: loseContextSpy } : null,
  };

  const canvas: ExportOffscreenCanvasLike = {
    width: 64,
    height: 64,
    getContext() {
      if (options?.throwOnGetContext) {
        throw new Error('WebGL2 init threw');
      }
      return options?.returnNullGl ? null : gl;
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) ?? [];
      listeners.set(
        type,
        list.filter((fn) => fn !== listener),
      );
    },
  };

  const triggerContextLost = () => {
    const list = listeners.get('webglcontextlost') ?? [];
    for (const fn of list) {
      fn({ preventDefault: vi.fn() } as unknown as Event);
    }
  };

  return { canvas, gl, loseContextSpy, triggerContextLost, listeners };
}

function createInProcessRenderWorker(options?: {
  readonly canvasMock?: ReturnType<typeof makeMockOffscreenCanvas>;
  readonly mockRenderFrame?: (
    frameIndex: number,
    elapsedMs: number,
  ) => {
    readonly rgbaBuffer: ArrayBuffer;
    readonly renderMs?: number;
    readonly readbackMs?: number;
  };
  readonly interceptPost?: (
    msg: ExportRenderWorkerRequest,
    transfer: Transferable[] | undefined,
    forward: () => void,
    emit: (res: unknown) => void,
  ) => void;
}) {
  const canvasMock = options?.canvasMock ?? makeMockOffscreenCanvas();
  const stats = {
    terminateCalls: 0,
    receivedTypes: [] as string[],
    transferredCount: 0,
    responseTransferredCount: 0,
    sentCancel: false,
    sentDispose: false,
  };
  let terminated = false;

  const runtime = createExportRenderWorkerRuntime({
    isOffscreenCanvasSupported: () => true,
    createOffscreenCanvas: () => canvasMock.canvas,
    mockRenderFrame: options?.mockRenderFrame,
    postResponse: (msg, transfer) => {
      if (transfer && transfer.length > 0) {
        stats.responseTransferredCount += transfer.length;
      }
      queueMicrotask(() => {
        if (!terminated && worker.onmessage) {
          worker.onmessage({ data: msg } as MessageEvent<unknown>);
        }
      });
    },
  });

  const worker: ExportRenderWorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(message, transfer) {
      if (terminated) {
        return;
      }
      stats.receivedTypes.push(message.type);
      if (message.type === 'CANCEL') stats.sentCancel = true;
      if (message.type === 'DISPOSE') stats.sentDispose = true;
      if (transfer && transfer.length > 0) {
        stats.transferredCount += transfer.length;
      }
      const forward = () => runtime.handleMessage(message);
      const emit = (res: unknown) => {
        queueMicrotask(() => {
          if (!terminated && worker.onmessage) {
            worker.onmessage({ data: res } as MessageEvent<unknown>);
          }
        });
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
      runtime.dispose();
    },
  };

  return { worker, runtime, canvasMock, stats };
}

describe('M7C-1 Export Render Worker Protocol Validation', () => {
  it('accepts valid INIT_EXPORT_SCENE, RENDER_FRAME, CANCEL, and DISPOSE messages', () => {
    const init = { type: 'INIT_EXPORT_SCENE', jobId: 1, ...makeInitInput() };
    expect(validateExportRenderWorkerRequest(init).ok).toBe(true);
    expect(
      validateExportRenderWorkerRequest({
        type: 'RENDER_FRAME',
        jobId: 1,
        requestId: 1,
        frameIndex: 0,
        elapsedMs: 0,
        outputMode: 'rgba',
      }).ok,
    ).toBe(true);
    expect(
      validateExportRenderWorkerRequest({
        type: 'RENDER_FRAME',
        jobId: 1,
        requestId: 2,
        frameIndex: 0,
        elapsedMs: 6500,
        outputMode: 'blob',
        mimeType: 'image/jpeg',
        quality: 0.92,
      }).ok,
    ).toBe(true);
    expect(validateExportRenderWorkerRequest({ type: 'CANCEL', jobId: 1 }).ok).toBe(true);
    expect(validateExportRenderWorkerRequest({ type: 'DISPOSE', jobId: 1 }).ok).toBe(true);
  });

  it('rejects malformed payloads, invalid jobIds, bad dimensions, NaN/Infinity, wrong buffer sizes, and unknown types', () => {
    expect(validateExportRenderWorkerRequest(null).ok).toBe(false);
    expect(validateExportRenderWorkerRequest('bad').ok).toBe(false);
    expect(validateExportRenderWorkerRequest({ type: 'CANCEL' }).ok).toBe(false);
    expect(validateExportRenderWorkerRequest({ type: 'CANCEL', jobId: 0 }).ok).toBe(false);
    expect(validateExportRenderWorkerRequest({ type: 'CANCEL', jobId: -5 }).ok).toBe(false);
    expect(validateExportRenderWorkerRequest({ type: 'UNKNOWN', jobId: 1 }).ok).toBe(false);

    // Dimension bounds using real EXPORT_LIMITS
    expect(validateExportDimensions(0, 64).ok).toBe(false);
    expect(validateExportDimensions(-16, 64).ok).toBe(false);
    expect(validateExportDimensions(64.5, 64).ok).toBe(false);
    expect(validateExportDimensions(Number.NaN, 64).ok).toBe(false);
    expect(validateExportDimensions(Number.POSITIVE_INFINITY, 64).ok).toBe(false);
    expect(validateExportDimensions(EXPORT_LIMITS.maxStaticEdgePx + 1, 64).ok).toBe(false);
    expect(validateExportDimensions(8192, 8192).ok).toBe(false); // exceeds maxStaticPixels

    // Wrong Contract C & Atlas buffer lengths
    const badContract = {
      type: 'INIT_EXPORT_SCENE',
      jobId: 1,
      ...makeInitInput({
        contractC: {
          instanceCount: 2,
          bytesPerInstance: GPU_INSTANCE_BYTES_PER_INSTANCE,
          maxGlyphSizeNorm: 0.024,
          buffer: new ArrayBuffer(16),
        },
      }),
    };
    expect(validateExportRenderWorkerRequest(badContract).ok).toBe(false);

    const badAtlas = {
      type: 'INIT_EXPORT_SCENE',
      jobId: 1,
      ...makeInitInput({
        atlas: {
          textureWidth: 4,
          textureHeight: 4,
          cellSizePx: 4,
          maxMipLevel: 0,
          mipLevels: [{ level: 0, width: 4, height: 4, buffer: new ArrayBuffer(8) }],
        },
      }),
    };
    expect(validateExportRenderWorkerRequest(badAtlas).ok).toBe(false);

    // Invalid RENDER_FRAME values
    expect(
      validateExportRenderWorkerRequest({
        type: 'RENDER_FRAME',
        jobId: 1,
        requestId: 1,
        frameIndex: -1,
        elapsedMs: 0,
        outputMode: 'rgba',
      }).ok,
    ).toBe(false);
    expect(
      validateExportRenderWorkerRequest({
        type: 'RENDER_FRAME',
        jobId: 1,
        requestId: 1,
        frameIndex: 0,
        elapsedMs: Number.NaN,
        outputMode: 'rgba',
      }).ok,
    ).toBe(false);
    expect(
      validateExportRenderWorkerRequest({
        type: 'RENDER_FRAME',
        jobId: 1,
        requestId: 1,
        frameIndex: 0,
        elapsedMs: Number.POSITIVE_INFINITY,
        outputMode: 'rgba',
      }).ok,
    ).toBe(false);
    expect(
      validateExportRenderWorkerRequest({
        type: 'RENDER_FRAME',
        jobId: 1,
        requestId: 1,
        frameIndex: 0,
        elapsedMs: 0,
        outputMode: 'blob',
        mimeType: 'image/gif',
      }).ok,
    ).toBe(false);

    // Invalid response validation
    expect(validateExportRenderWorkerResponse(null).ok).toBe(false);
    expect(validateExportRenderWorkerResponse({ type: 'SCENE_READY', jobId: 0 }).ok).toBe(false);
    expect(
      validateExportRenderWorkerResponse({
        type: 'ERROR',
        jobId: 1,
        code: 'BOGUS_CODE',
        message: 'x',
      }).ok,
    ).toBe(false);
  });
});

describe('M7C-1/M7C-2 Export Render Worker Runtime Lifecycle', () => {
  it('transitions IDLE -> INITIALIZING -> READY -> DISPOSED, renders sequential RGBA frames, rejects blob & out-of-order, and cleans up', () => {
    const responses: ExportRenderWorkerResponse[] = [];
    const transferredOutputs: Transferable[] = [];
    const canvasMock = makeMockOffscreenCanvas({ maxTex: 8192, maxVp: [16384, 16384] });
    const srcBm = makeMockBitmap();
    const resBm = makeMockBitmap();

    const runtime = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => canvasMock.canvas,
      mockRenderFrame: (frameIndex) => {
        const bytes = new Uint8Array(64 * 64 * 4);
        bytes[0] = frameIndex + 10;
        bytes[3] = 255;
        return { rgbaBuffer: bytes.buffer, renderMs: 1.5, readbackMs: 2.25 };
      },
      postResponse: (msg, transfer) => {
        responses.push(msg);
        if (transfer) {
          transferredOutputs.push(...transfer);
        }
      },
    });

    expect(runtime.getState()).toBe('IDLE');
    expect(runtime.getActiveJobId()).toBeNull();

    runtime.handleMessage({
      type: 'INIT_EXPORT_SCENE',
      jobId: 7,
      ...makeInitInput({ sourceBitmap: srcBm.bitmap, residualBitmap: resBm.bitmap }),
    });

    expect(runtime.getState()).toBe('READY');
    expect(runtime.getActiveJobId()).toBe(7);
    expect(responses.at(-1)).toEqual({
      type: 'SCENE_READY',
      jobId: 7,
      capabilities: {
        backend: 'webgl2',
        canvasWidthPx: 64,
        canvasHeightPx: 64,
        maxTextureSizePx: 8192,
        maxViewportWidthPx: 16384,
        maxViewportHeightPx: 16384,
      },
    });

    // Direct blob encoding is now implemented in M7C-3; without convertToBlob on mock canvas, reports clean error
    runtime.handleMessage({
      type: 'RENDER_FRAME',
      jobId: 7,
      requestId: 1,
      frameIndex: 0,
      elapsedMs: 0,
      outputMode: 'blob',
      mimeType: 'image/png',
    });
    expect(responses.at(-1)).toMatchObject({
      type: 'ERROR',
      jobId: 7,
      requestId: 1,
      code: 'RENDER_FAILED',
    });
    expect((responses.at(-1) as { message: string }).message).toContain('convertToBlob');

    // Sequential RGBA frames transfer ownership cleanly
    runtime.handleMessage({
      type: 'RENDER_FRAME',
      jobId: 7,
      requestId: 2,
      frameIndex: 0,
      elapsedMs: 0,
      outputMode: 'rgba',
    });
    runtime.handleMessage({
      type: 'RENDER_FRAME',
      jobId: 7,
      requestId: 3,
      frameIndex: 1,
      elapsedMs: 100,
      outputMode: 'rgba',
    });
    expect(responses.at(-1)).toMatchObject({
      type: 'FRAME_RGBA',
      jobId: 7,
      requestId: 3,
      frameIndex: 1,
      renderMs: 1.5,
      readbackMs: 2.25,
    });
    expect(transferredOutputs.length).toBe(2);

    // Repeated DISPOSE is safe and suppresses further messages
    runtime.handleMessage({ type: 'DISPOSE', jobId: 7 });
    expect(runtime.getState()).toBe('DISPOSED');
    expect(canvasMock.loseContextSpy).toHaveBeenCalledTimes(1);
    expect(canvasMock.canvas.width).toBe(0);
    expect(canvasMock.canvas.height).toBe(0);
    expect(srcBm.closeSpy).toHaveBeenCalledTimes(1);
    expect(resBm.closeSpy).toHaveBeenCalledTimes(1);

    const countAfterDispose = responses.length;
    runtime.dispose();
    runtime.handleMessage({ type: 'DISPOSE', jobId: 7 });
    runtime.handleMessage({ type: 'CANCEL', jobId: 7 });
    expect(responses.length).toBe(countAfterDispose);
  });

  it('rejects out-of-order frameIndex, mock render exceptions, and missing WebGL2 draw methods without mockRenderFrame', () => {
    const outOrder: ExportRenderWorkerResponse[] = [];
    const rOrder = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => makeMockOffscreenCanvas().canvas,
      mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16) }),
      postResponse: (m) => outOrder.push(m),
    });
    rOrder.handleMessage({ type: 'INIT_EXPORT_SCENE', jobId: 21, ...makeInitInput() });
    rOrder.handleMessage({
      type: 'RENDER_FRAME',
      jobId: 21,
      requestId: 1,
      frameIndex: 2,
      elapsedMs: 0,
      outputMode: 'rgba',
    });
    expect(rOrder.getState()).toBe('FAILED');
    expect(outOrder.at(-1)).toMatchObject({
      type: 'ERROR',
      jobId: 21,
      code: 'INVALID_MESSAGE',
    });

    const outNoGl: ExportRenderWorkerResponse[] = [];
    const rNoGl = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => makeMockOffscreenCanvas().canvas,
      postResponse: (m) => outNoGl.push(m),
    });
    rNoGl.handleMessage({ type: 'INIT_EXPORT_SCENE', jobId: 22, ...makeInitInput() });
    expect(rNoGl.getState()).toBe('FAILED');
    expect(outNoGl.at(-1)).toMatchObject({
      type: 'ERROR',
      jobId: 22,
      code: 'WEBGL2_UNAVAILABLE',
    });

    const outThrow: ExportRenderWorkerResponse[] = [];
    const rThrow = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => makeMockOffscreenCanvas().canvas,
      mockRenderFrame: () => {
        throw new Error('Draw exploded');
      },
      postResponse: (m) => outThrow.push(m),
    });
    rThrow.handleMessage({ type: 'INIT_EXPORT_SCENE', jobId: 23, ...makeInitInput() });
    rThrow.handleMessage({
      type: 'RENDER_FRAME',
      jobId: 23,
      requestId: 1,
      frameIndex: 0,
      elapsedMs: 0,
      outputMode: 'rgba',
    });
    expect(rThrow.getState()).toBe('FAILED');
    expect(outThrow.at(-1)).toMatchObject({
      type: 'ERROR',
      jobId: 23,
      code: 'RENDER_FAILED',
    });
  });

  it('handles OffscreenCanvas/WebGL2 init failures, context loss, pre-init cancel, repeated cancel, and invalid transitions', () => {
    // 1. OffscreenCanvas unavailable
    const out1: ExportRenderWorkerResponse[] = [];
    const bm1 = makeMockBitmap();
    const r1 = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => false,
      postResponse: (m) => out1.push(m),
    });
    r1.handleMessage({
      type: 'INIT_EXPORT_SCENE',
      jobId: 1,
      ...makeInitInput({ sourceBitmap: bm1.bitmap }),
    });
    expect(r1.getState()).toBe('FAILED');
    expect(out1.at(-1)).toMatchObject({
      type: 'ERROR',
      jobId: 1,
      code: 'OFFSCREEN_CANVAS_UNAVAILABLE',
    });
    expect(bm1.closeSpy).toHaveBeenCalledTimes(1);

    // 2. WebGL2 unavailable (null context)
    const out2: ExportRenderWorkerResponse[] = [];
    const r2 = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => makeMockOffscreenCanvas({ returnNullGl: true }).canvas,
      postResponse: (m) => out2.push(m),
    });
    r2.handleMessage({ type: 'INIT_EXPORT_SCENE', jobId: 2, ...makeInitInput() });
    expect(r2.getState()).toBe('FAILED');
    expect(out2.at(-1)).toMatchObject({
      type: 'ERROR',
      jobId: 2,
      code: 'WEBGL2_UNAVAILABLE',
    });

    // 3. Context lost after READY transitions to FAILED and releases resources
    const out3: ExportRenderWorkerResponse[] = [];
    const c3 = makeMockOffscreenCanvas();
    const r3 = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => c3.canvas,
      mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16) }),
      postResponse: (m) => out3.push(m),
    });
    r3.handleMessage({ type: 'INIT_EXPORT_SCENE', jobId: 3, ...makeInitInput() });
    expect(r3.getState()).toBe('READY');
    c3.triggerContextLost();
    expect(r3.getState()).toBe('FAILED');
    expect(out3.at(-1)).toMatchObject({ type: 'ERROR', jobId: 3, code: 'CONTEXT_LOST' });

    // 4. Cancel before init -> ignores subsequent INIT and closes any supplied bitmap
    const out4: ExportRenderWorkerResponse[] = [];
    const bm4 = makeMockBitmap();
    const r4 = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      postResponse: (m) => out4.push(m),
    });
    r4.handleMessage({ type: 'CANCEL', jobId: 4 });
    expect(r4.getState()).toBe('CANCELLED');
    expect(out4.at(-1)).toEqual({ type: 'CANCELLED', jobId: 4 });
    r4.handleMessage({ type: 'CANCEL', jobId: 4 });
    expect(out4.at(-1)).toEqual({ type: 'CANCELLED', jobId: 4 });
    const countBeforeIgnoredInit = out4.length;
    r4.handleMessage({
      type: 'INIT_EXPORT_SCENE',
      jobId: 4,
      ...makeInitInput({ sourceBitmap: bm4.bitmap }),
    });
    expect(out4.length).toBe(countBeforeIgnoredInit);
    r4.dispose();
    expect(r4.getState()).toBe('DISPOSED');

    // 5. Reject double INIT and wrong jobId on READY runtime
    const out5: ExportRenderWorkerResponse[] = [];
    const r5 = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => makeMockOffscreenCanvas().canvas,
      mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16) }),
      postResponse: (m) => out5.push(m),
    });
    r5.handleMessage({ type: 'INIT_EXPORT_SCENE', jobId: 5, ...makeInitInput() });
    const bmExtra = makeMockBitmap();
    r5.handleMessage({
      type: 'INIT_EXPORT_SCENE',
      jobId: 5,
      ...makeInitInput({ sourceBitmap: bmExtra.bitmap }),
    });
    expect(out5.at(-1)).toMatchObject({ type: 'ERROR', code: 'INVALID_MESSAGE' });
    expect(bmExtra.closeSpy).toHaveBeenCalledTimes(1);
    r5.handleMessage({ type: 'CANCEL', jobId: 99 });
    expect(out5.at(-1)).toMatchObject({ type: 'ERROR', jobId: 99, code: 'INVALID_JOB' });
    r5.dispose();
  });
});

describe('M7C-1/M7C-2 Export Render Worker Client & Transferable Ownership', () => {
  it('opens a mocked worker session, transfers owned buffers, returns FRAME_RGBA with timings, and cleans up on dispose', async () => {
    const mock = createInProcessRenderWorker({
      mockRenderFrame: (frameIndex) => {
        const buf = new Uint8Array(64 * 64 * 4);
        buf[0] = frameIndex + 1;
        return { rgbaBuffer: buf.buffer, renderMs: 2, readbackMs: 5 };
      },
    });
    const session = await openExportRenderWorkerSession(makeInitInput(), undefined, {
      jobId: 42,
      isWorkerSupported: () => true,
      createWorker: () => mock.worker,
    });
    expect(session.jobId).toBe(42);
    expect(session.capabilities.backend).toBe('webgl2');
    expect(mock.stats.transferredCount).toBe(2); // atlas mip + Contract C buffer

    const frame0 = await session.renderFrame({
      frameIndex: 0,
      elapsedMs: 0,
      outputMode: 'rgba',
    });
    expect(frame0.outputMode).toBe('rgba');
    if (frame0.outputMode === 'rgba') {
      expect(frame0.frameIndex).toBe(0);
      expect(new Uint8Array(frame0.rgbaBuffer)[0]).toBe(1);
      expect(frame0.renderMs).toBe(2);
      expect(frame0.readbackMs).toBe(5);
    }
    expect(mock.stats.responseTransferredCount).toBe(1);

    session.dispose();
    expect(session.isClosed()).toBe(true);
    expect(mock.stats.terminateCalls).toBe(1);
  });

  it('closes supplied ImageBitmaps on every pre-transfer failure path', async () => {
    // 1. Pre-aborted signal
    const bmAbort = makeMockBitmap();
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(
      openExportRenderWorkerSession(makeInitInput({ sourceBitmap: bmAbort.bitmap }), ctrl.signal, {
        isWorkerSupported: () => true,
        createWorker: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED', stage: 'worker-init' });
    expect(bmAbort.closeSpy).toHaveBeenCalledTimes(1);

    // 2. Worker API unsupported
    const bmUnsup = makeMockBitmap();
    await expect(
      openExportRenderWorkerSession(makeInitInput({ residualBitmap: bmUnsup.bitmap }), undefined, {
        isWorkerSupported: () => false,
      }),
    ).rejects.toMatchObject({ code: 'OFFSCREEN_CANVAS_UNAVAILABLE', stage: 'worker-init' });
    expect(bmUnsup.closeSpy).toHaveBeenCalledTimes(1);

    // 3. createWorker throws
    const bmThrow = makeMockBitmap();
    await expect(
      openExportRenderWorkerSession(makeInitInput({ sourceBitmap: bmThrow.bitmap }), undefined, {
        isWorkerSupported: () => true,
        createWorker: () => {
          throw new Error('Blocked');
        },
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_INITIALIZATION_FAILED', stage: 'worker-init' });
    expect(bmThrow.closeSpy).toHaveBeenCalledTimes(1);

    // 4. postMessage throws before transfer completes
    const bmPost = makeMockBitmap();
    const postErrWorker: ExportRenderWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage() {
        throw new Error('DataCloneError');
      },
      terminate: vi.fn(),
    };
    await expect(
      openExportRenderWorkerSession(makeInitInput({ sourceBitmap: bmPost.bitmap }), undefined, {
        isWorkerSupported: () => true,
        createWorker: () => postErrWorker,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_INITIALIZATION_FAILED', stage: 'scene-init' });
    expect(bmPost.closeSpy).toHaveBeenCalledTimes(1);
    expect(postErrWorker.terminate).toHaveBeenCalledTimes(1);
  });

  it('handles sync worker construction failure, runtime error, invalid response, messageerror, abort, and stale responses', async () => {
    // 1. Sync construction failure
    await expect(
      openExportRenderWorkerSession(makeInitInput(), undefined, {
        jobId: 1,
        isWorkerSupported: () => true,
        createWorker: () => {
          throw new Error('Blocked');
        },
      }),
    ).rejects.toMatchObject({
      code: 'RESOURCE_INITIALIZATION_FAILED',
      stage: 'worker-init',
    });

    // 2. Abort before startup avoids constructing worker
    const createSpy = vi.fn();
    const preAbort = new AbortController();
    preAbort.abort();
    await expect(
      openExportRenderWorkerSession(makeInitInput(), preAbort.signal, {
        isWorkerSupported: () => true,
        createWorker: createSpy,
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED', stage: 'worker-init' });
    expect(createSpy).not.toHaveBeenCalled();

    // 3. Stale jobId response ignored before genuine SCENE_READY arrives
    const staleMock = createInProcessRenderWorker({
      mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16) }),
      interceptPost(msg, _t, forward, emit) {
        if (msg.type === 'INIT_EXPORT_SCENE') {
          emit({
            type: 'SCENE_READY',
            jobId: 999,
            capabilities: {
              backend: 'webgl2',
              canvasWidthPx: 16,
              canvasHeightPx: 16,
              maxTextureSizePx: 1024,
              maxViewportWidthPx: 1024,
              maxViewportHeightPx: 1024,
            },
          });
        }
        forward();
      },
    });
    const staleSession = await openExportRenderWorkerSession(makeInitInput(), undefined, {
      jobId: 10,
      isWorkerSupported: () => true,
      createWorker: () => staleMock.worker,
    });
    expect(staleSession.jobId).toBe(10);
    expect(staleSession.capabilities.canvasWidthPx).toBe(64);
    staleSession.dispose();
    expect(staleMock.stats.terminateCalls).toBe(1);
    expect(staleMock.stats.sentDispose).toBe(true);

    // 4. Worker runtime onerror rejects and terminates without silent fallback
    const crashMock = createInProcessRenderWorker({
      interceptPost(msg) {
        if (msg.type === 'INIT_EXPORT_SCENE') {
          crashMock.worker.onerror?.({ message: 'GPU crash' } as ErrorEvent);
        }
      },
    });
    await expect(
      openExportRenderWorkerSession(makeInitInput(), undefined, {
        jobId: 11,
        isWorkerSupported: () => true,
        createWorker: () => crashMock.worker,
      }),
    ).rejects.toBeInstanceOf(ExportRenderWorkerError);
    expect(crashMock.stats.terminateCalls).toBe(1);

    // 5. Invalid response payload rejects cleanly and terminates
    const invalidMock = createInProcessRenderWorker({
      interceptPost(msg, _t, _f, emit) {
        if (msg.type === 'INIT_EXPORT_SCENE') {
          emit({ bad: true });
        }
      },
    });
    await expect(
      openExportRenderWorkerSession(makeInitInput(), undefined, {
        jobId: 12,
        isWorkerSupported: () => true,
        createWorker: () => invalidMock.worker,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_MESSAGE', stage: 'protocol' });
    expect(invalidMock.stats.terminateCalls).toBe(1);

    // 6. onmessageerror rejects cleanly and terminates
    const msgErrMock = createInProcessRenderWorker({
      interceptPost(msg) {
        if (msg.type === 'INIT_EXPORT_SCENE') {
          msgErrMock.worker.onmessageerror?.({} as MessageEvent<unknown>);
        }
      },
    });
    await expect(
      openExportRenderWorkerSession(makeInitInput(), undefined, {
        jobId: 13,
        isWorkerSupported: () => true,
        createWorker: () => msgErrMock.worker,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_MESSAGE', stage: 'protocol' });
    expect(msgErrMock.stats.terminateCalls).toBe(1);
  });

  it('extractExportOwnedArrayBuffer enforces explicit ownership so live buffers are copied safely and owned tight buffers transfer zero-copy', () => {
    const liveData = new Float32Array([1, 2, 3, 4]);
    const copied = extractExportOwnedArrayBuffer(liveData, 'copy');
    expect(copied).not.toBe(liveData.buffer);
    expect(new Float32Array(copied)).toEqual(liveData);

    const ownedTight = new Uint8ClampedArray([10, 20, 30, 40]);
    const transferred = extractExportOwnedArrayBuffer(ownedTight, 'owned');
    expect(transferred).toBe(ownedTight.buffer);

    const backing = new Uint8Array(16);
    const sliced = backing.subarray(4, 12);
    const slicedOut = extractExportOwnedArrayBuffer(sliced, 'owned');
    expect(slicedOut).not.toBe(backing.buffer);
    expect(slicedOut.byteLength).toBe(8);
  });
});

describe('M7C-2 Shared exportWebglDraw Helpers', () => {
  it('resolves transparent and solid clear colors matching exportRenderer semantics', () => {
    expect(resolveExportClearRgba({ mode: 'transparent' })).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    const solid = resolveExportClearRgba({ mode: 'solid', hexColor: '#07080B' });
    expect(solid.a).toBe(1);
    expect(solid.r).toBeCloseTo(7 / 255, 5);
    expect(solid.g).toBeCloseTo(8 / 255, 5);
    expect(solid.b).toBeCloseTo(11 / 255, 5);
  });

  it('flips RGBA rows vertically without mutating input and validates buffer length', () => {
    const src = new Uint8Array([
      // row 0 (bottom in WebGL)
      10, 20, 30, 255, 40, 50, 60, 255,
      // row 1 (top in WebGL)
      70, 80, 90, 255, 100, 110, 120, 255,
    ]);
    const flipped = flipRgbaRowsVertical(src, 2, 2);
    expect(Array.from(flipped)).toEqual([
      70, 80, 90, 255, 100, 110, 120, 255, 10, 20, 30, 255, 40, 50, 60, 255,
    ]);
    expect(src[0]).toBe(10); // immutable
    expect(() => flipRgbaRowsVertical(new Uint8Array(4), 2, 2)).toThrow(/size mismatch/i);
  });

  it('unpremultiplies RGBA channels accurately in place', () => {
    const pixels = new Uint8ClampedArray([
      // alpha 0 -> zeroed
      50, 100, 150, 0,
      // alpha 255 -> unchanged
      12, 34, 56, 255,
      // alpha 128 (~0.50196) -> doubled and clamped
      64, 128, 255, 128,
    ]);
    unpremultiplyRgbaInPlace(pixels);
    expect(Array.from(pixels)).toEqual([0, 0, 0, 0, 12, 34, 56, 255, 128, 255, 255, 128]);
  });
});
