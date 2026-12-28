import { describe, expect, it, vi } from 'vitest';
import { GPU_INSTANCE_BYTES_PER_INSTANCE } from '../../src/types/contracts';
import {
  validateExportRenderWorkerRequest,
  validateExportRenderWorkerResponse,
  type ExportRenderWorkerResponse,
} from '../../src/engine/export/exportRenderWorkerProtocol';
import {
  createExportRenderWorkerRuntime,
  type ExportOffscreenCanvasLike,
  type ExportWebGL2ContextLike,
} from '../../src/engine/export/exportRenderWorkerRuntime';
import { createGifWorkerRuntime } from '../../src/engine/export/gifWorkerRuntime';
import {
  acquireExportReadbackScratchBuffer,
  createExportReadbackScratchBuffer,
  releaseExportReadbackScratchBuffer,
  renderExportWebGL2FrameToRgba,
} from '../../src/engine/export/exportWebglDraw';
import { createPngExportEncoder } from '../../src/engine/export/pngEncoder';
import { createJpegExportEncoder } from '../../src/engine/export/jpegEncoder';
import { ExportResourceRegistry } from '../../src/engine/export/exportResources';

function makeInitPayload(jobId: number) {
  return {
    type: 'INIT_EXPORT_SCENE' as const,
    jobId,
    widthPx: 16,
    heightPx: 16,
    widthNorm: 1,
    heightNorm: 1,
    background: { mode: 'solid' as const, hexColor: '#07080B' },
    colorVibrance: 1.1,
    backgroundResidualStrength: 0.15,
    atlas: {
      textureWidth: 4,
      textureHeight: 4,
      cellSizePx: 4,
      maxMipLevel: 0 as const,
      mipLevels: [{ level: 0 as const, width: 4, height: 4, buffer: new ArrayBuffer(4 * 4 * 4) }],
    },
    contractC: {
      instanceCount: 1,
      bytesPerInstance: GPU_INSTANCE_BYTES_PER_INSTANCE,
      maxGlyphSizeNorm: 0.05,
      buffer: new ArrayBuffer(GPU_INSTANCE_BYTES_PER_INSTANCE),
    },
  };
}

function makeMockCanvas(convertToBlob?: ExportOffscreenCanvasLike['convertToBlob']) {
  const loseContext = vi.fn();
  const gl: ExportWebGL2ContextLike = {
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_VIEWPORT_DIMS: 0x0d3a,
    getParameter(p) {
      if (p === 0x0d33) return 4096;
      if (p === 0x0d3a) return [4096, 4096];
      return null;
    },
    isContextLost: () => false,
    getExtension: (n) => (n === 'WEBGL_lose_context' ? { loseContext } : null),
  };
  const canvas: ExportOffscreenCanvasLike = {
    width: 16,
    height: 16,
    getContext: () => gl,
    ...(convertToBlob ? { convertToBlob } : {}),
  };
  return { canvas, loseContext };
}

function makeFakePortPair() {
  const closeA = vi.fn();
  const closeB = vi.fn();
  const portA = {
    onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
    onmessageerror: null as ((ev: MessageEvent<unknown>) => void) | null,
    postMessage(data: unknown) {
      queueMicrotask(() => portB.onmessage?.({ data } as MessageEvent<unknown>));
    },
    close: closeA,
  };
  const portB = {
    onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
    onmessageerror: null as ((ev: MessageEvent<unknown>) => void) | null,
    postMessage(data: unknown) {
      queueMicrotask(() => portA.onmessage?.({ data } as MessageEvent<unknown>));
    },
    close: closeB,
  };
  return {
    port1: portA as unknown as MessagePort,
    port2: portB as unknown as MessagePort,
    closeA,
    closeB,
    rawA: portA,
    rawB: portB,
  };
}

describe('M7C-3 Protocol Validation (Relay & Video)', () => {
  it('validates START_GIF_RELAY, RELAY_PROGRESS, RELAY_COMPLETE, RUN_VIDEO_EXPORT, VIDEO_PROGRESS, VIDEO_COMPLETE', () => {
    const pair = makeFakePortPair();
    expect(
      validateExportRenderWorkerRequest({
        type: 'START_GIF_RELAY',
        jobId: 1,
        requestId: 1,
        gifJobId: 2,
        port: pair.port1,
        frames: [
          { frameIndex: 0, delayMs: 60, renderElapsedMs: 0, stage: 'EMERGENCE' },
          { frameIndex: 1, delayMs: 70, renderElapsedMs: 66, stage: 'EMERGENCE' },
        ],
      }).ok,
    ).toBe(true);

    // Rejects out-of-order frame descriptors
    expect(
      validateExportRenderWorkerRequest({
        type: 'START_GIF_RELAY',
        jobId: 1,
        requestId: 1,
        gifJobId: 2,
        port: pair.port1,
        frames: [{ frameIndex: 2, delayMs: 60, renderElapsedMs: 0, stage: 'EMERGENCE' }],
      }).ok,
    ).toBe(false);

    expect(
      validateExportRenderWorkerRequest({
        type: 'RUN_VIDEO_EXPORT',
        jobId: 1,
        requestId: 2,
        format: 'MP4',
        fps: 30,
        bitrateBps: 2_000_000,
        codec: 'avc1.42E01E',
        muxerCodec: 'avc',
        outputMimeType: 'video/mp4;codecs=avc1.42E01E',
        fallbackOpaqueHex: '#07080B',
        frames: [
          {
            frameIndex: 0,
            renderElapsedMs: 0,
            timestampUs: 0,
            durationUs: 33333,
            stage: 'EMERGENCE',
          },
        ],
      }).ok,
    ).toBe(true);

    expect(
      validateExportRenderWorkerResponse({
        type: 'RELAY_PROGRESS',
        jobId: 1,
        requestId: 1,
        frameIndex: 0,
        totalFrames: 2,
        stage: 'EMERGENCE',
        encodeMs: 4.5,
      }).ok,
    ).toBe(true);

    expect(
      validateExportRenderWorkerResponse({
        type: 'RELAY_COMPLETE',
        jobId: 1,
        requestId: 1,
        totalFrames: 2,
        renderMs: 1,
        readbackMs: 2,
      }).ok,
    ).toBe(true);

    expect(
      validateExportRenderWorkerResponse({
        type: 'VIDEO_COMPLETE',
        jobId: 1,
        requestId: 2,
        containerBuffer: new ArrayBuffer(16),
        mimeType: 'video/mp4;codecs=avc1.42E01E',
        totalFrames: 1,
        renderMs: 1,
        encodeMs: 2,
      }).ok,
    ).toBe(true);
  });
});

describe('M7C-3 Worker convertToBlob() Encoding', () => {
  it('emits FRAME_BLOB for valid PNG/JPEG blobs and rejects empty, mismatched MIME, or rejected convertToBlob()', async () => {
    const responses: ExportRenderWorkerResponse[] = [];
    const mockCanvas = makeMockCanvas(async (opts) => {
      const mime = opts?.type ?? 'image/png';
      if (mime === 'image/jpeg') {
        expect(opts?.quality).toBe(0.85);
      } else {
        expect(opts?.quality).toBeUndefined();
      }
      return new Blob([new Uint8Array([1, 2, 3, 4])], { type: mime });
    });

    const rt = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => mockCanvas.canvas,
      mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16 * 16 * 4) }),
      postResponse: (m) => responses.push(m),
    });

    rt.handleMessage(makeInitPayload(10));
    rt.handleMessage({
      type: 'RENDER_FRAME',
      jobId: 10,
      requestId: 1,
      frameIndex: 0,
      elapsedMs: 6500,
      outputMode: 'blob',
      mimeType: 'image/png',
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(responses.at(-1)).toMatchObject({
      type: 'FRAME_BLOB',
      jobId: 10,
      requestId: 1,
      frameIndex: 0,
      mimeType: 'image/png',
    });

    rt.handleMessage({
      type: 'RENDER_FRAME',
      jobId: 10,
      requestId: 2,
      frameIndex: 1,
      elapsedMs: 6500,
      outputMode: 'blob',
      mimeType: 'image/jpeg',
      quality: 0.85,
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(responses.at(-1)).toMatchObject({
      type: 'FRAME_BLOB',
      jobId: 10,
      requestId: 2,
      frameIndex: 1,
      mimeType: 'image/jpeg',
    });
    rt.dispose();

    // Empty blob failure
    const badResponses: ExportRenderWorkerResponse[] = [];
    const emptyCanvas = makeMockCanvas(async () => new Blob([], { type: 'image/png' }));
    const rtEmpty = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => emptyCanvas.canvas,
      mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16 * 16 * 4) }),
      postResponse: (m) => badResponses.push(m),
    });
    rtEmpty.handleMessage(makeInitPayload(11));
    rtEmpty.handleMessage({
      type: 'RENDER_FRAME',
      jobId: 11,
      requestId: 1,
      frameIndex: 0,
      elapsedMs: 0,
      outputMode: 'blob',
      mimeType: 'image/png',
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(rtEmpty.getState()).toBe('FAILED');
    expect(badResponses.at(-1)).toMatchObject({ type: 'ERROR', code: 'RENDER_FAILED' });

    // MIME mismatch failure
    const mimeResponses: ExportRenderWorkerResponse[] = [];
    const mimeCanvas = makeMockCanvas(
      async () => new Blob([new Uint8Array([1])], { type: 'image/webp' }),
    );
    const rtMime = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => mimeCanvas.canvas,
      mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16 * 16 * 4) }),
      postResponse: (m) => mimeResponses.push(m),
    });
    rtMime.handleMessage(makeInitPayload(12));
    rtMime.handleMessage({
      type: 'RENDER_FRAME',
      jobId: 12,
      requestId: 1,
      frameIndex: 0,
      elapsedMs: 0,
      outputMode: 'blob',
      mimeType: 'image/png',
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(rtMime.getState()).toBe('FAILED');
    expect(mimeResponses.at(-1)).toMatchObject({ type: 'ERROR', code: 'RENDER_FAILED' });
  });

  it('PNG and JPEG encoders reject invalid worker Blob and fall back cleanly when renderFrameBlob returns null', async () => {
    const resources = new ExportResourceRegistry();
    const ctrl = new AbortController();
    const prevOffscreen = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
    class StubOffscreenCanvas {
      async convertToBlob(): Promise<Blob> {
        return new Blob([], { type: 'image/png' });
      }
    }
    (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = StubOffscreenCanvas;

    try {
      const png = createPngExportEncoder();
      const badPngBlob = new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' });
      await expect(
        png.encode({
          request: {
            format: 'PNG',
            widthPx: 16,
            heightPx: 16,
            background: { mode: 'solid', hexColor: '#07080B' },
            animated: false,
          },
          compositionInput: {} as never,
          signal: ctrl.signal,
          resources,
          renderFrameRgba: vi.fn(),
          renderFrameBlob: async () => badPngBlob,
          onProgress: vi.fn(),
        }),
      ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });

      const jpeg = createJpegExportEncoder();
      const badJpegBlob = new Blob([], { type: 'image/jpeg' });
      await expect(
        jpeg.encode({
          request: {
            format: 'JPEG',
            widthPx: 16,
            heightPx: 16,
            background: { mode: 'solid', hexColor: '#07080B' },
            quality: 0.9,
            animated: false,
          },
          compositionInput: {} as never,
          signal: ctrl.signal,
          resources,
          renderFrameRgba: vi.fn(),
          renderFrameBlob: async () => badJpegBlob,
          onProgress: vi.fn(),
        }),
      ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });
    } finally {
      if (prevOffscreen === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = prevOffscreen;
      }
    }
  });
});

describe('M7C-3 Direct Worker-to-Worker GIF MessageChannel Relay', () => {
  it('relays sequential RGBA frames strictly in-flight = 1 directly into real GifWorkerRuntime producing valid GIF89a', async () => {
    const pair = makeFakePortPair();
    const renderResponses: ExportRenderWorkerResponse[] = [];
    let completedGifBytes: Uint8Array | null = null;

    const gifRuntime = createGifWorkerRuntime({
      postResponse: (msg) => {
        if (msg.type === 'FRAME_ENCODED' || msg.type === 'ERROR') {
          pair.rawB.postMessage(msg);
        } else if (msg.type === 'COMPLETE') {
          completedGifBytes = new Uint8Array(msg.gifBuffer);
        }
      },
    });

    pair.rawB.onmessage = (ev) => {
      gifRuntime.handleMessage(ev.data);
    };

    gifRuntime.handleMessage({
      type: 'INIT',
      jobId: 77,
      widthPx: 16,
      heightPx: 16,
      totalFrames: 3,
      maxColors: 32,
      transparentBackground: false,
      backgroundHexColor: '#07080B',
      loopRepeatCount: 0,
    });

    const renderRt = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => makeMockCanvas().canvas,
      mockRenderFrame: (frameIndex) => {
        const pixels = new Uint8Array(16 * 16 * 4);
        for (let i = 0; i < pixels.length; i += 4) {
          pixels[i] = 40 * (frameIndex + 1);
          pixels[i + 1] = 120;
          pixels[i + 2] = 200;
          pixels[i + 3] = 255;
        }
        return { rgbaBuffer: pixels.buffer, renderMs: 0.5, readbackMs: 1.0 };
      },
      postResponse: (msg) => renderResponses.push(msg),
    });

    renderRt.handleMessage(makeInitPayload(5));
    renderRt.handleMessage({
      type: 'START_GIF_RELAY',
      jobId: 5,
      requestId: 1,
      gifJobId: 77,
      port: pair.port1,
      frames: [
        { frameIndex: 0, delayMs: 60, renderElapsedMs: 0, stage: 'EMERGENCE' },
        { frameIndex: 1, delayMs: 70, renderElapsedMs: 3250, stage: 'FORMATION' },
        { frameIndex: 2, delayMs: 70, renderElapsedMs: 6500, stage: 'COMPLETED' },
      ],
    });

    await new Promise((r) => setTimeout(r, 120));
    expect(renderResponses.at(-1)).toMatchObject({
      type: 'RELAY_COMPLETE',
      jobId: 5,
      requestId: 1,
      totalFrames: 3,
    });
    expect(pair.closeA).toHaveBeenCalledTimes(1);

    gifRuntime.handleMessage({ type: 'FINISH', jobId: 77 });
    expect(completedGifBytes).not.toBeNull();
    expect(String.fromCharCode(...completedGifBytes!.slice(0, 6))).toBe('GIF89a');
    expect(completedGifBytes![completedGifBytes!.length - 1]).toBe(0x3b);
    renderRt.dispose();
  });

  it('closes MessagePort and fails cleanly when GIF encoder reports an error over the relay port', async () => {
    const pair = makeFakePortPair();
    const renderResponses: ExportRenderWorkerResponse[] = [];

    pair.rawB.onmessage = () => {
      pair.rawB.postMessage({
        type: 'ERROR',
        jobId: 88,
        code: 'OUT_OF_MEMORY',
        message: 'Simulated OOM',
      });
    };

    const renderRt = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => makeMockCanvas().canvas,
      mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16 * 16 * 4) }),
      postResponse: (msg) => renderResponses.push(msg),
    });

    renderRt.handleMessage(makeInitPayload(6));
    renderRt.handleMessage({
      type: 'START_GIF_RELAY',
      jobId: 6,
      requestId: 1,
      gifJobId: 88,
      port: pair.port1,
      frames: [{ frameIndex: 0, delayMs: 60, renderElapsedMs: 0, stage: 'EMERGENCE' }],
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(renderRt.getState()).toBe('FAILED');
    expect(renderResponses.at(-1)).toMatchObject({
      type: 'ERROR',
      jobId: 6,
      requestId: 1,
      code: 'RENDER_FAILED',
    });
    expect(pair.closeA).toHaveBeenCalledTimes(1);
  });
});

describe('M7C-4A Bounded Two-Frame GIF Pipeline & Scratch Buffer', () => {
  it('bounds in-flight frames strictly to 2, overlaps frame N+1 with encoding frame N, and preserves order/timestamps/GIF89a parity', async () => {
    const pair = makeFakePortPair();
    const renderResponses: ExportRenderWorkerResponse[] = [];
    const receivedFrames: Array<{ frameIndex: number; delayMs: number; stage: string }> = [];
    const pendingEncodes: Array<{ frameIndex: number; finish: () => void }> = [];
    let activeInFlight = 0;
    let maxInFlightObserved = 0;
    let completedGifBytes: Uint8Array | null = null;

    const gifRuntime = createGifWorkerRuntime({
      postResponse: (msg) => {
        if (msg.type === 'FRAME_ENCODED' || msg.type === 'ERROR') {
          activeInFlight -= 1;
          pair.rawB.postMessage(msg);
        } else if (msg.type === 'COMPLETE') {
          completedGifBytes = new Uint8Array(msg.gifBuffer);
        }
      },
    });

    gifRuntime.handleMessage({
      type: 'INIT',
      jobId: 901,
      widthPx: 16,
      heightPx: 16,
      totalFrames: 5,
      maxColors: 32,
      transparentBackground: false,
      backgroundHexColor: '#07080B',
      loopRepeatCount: 0,
    });

    pair.rawB.onmessage = (ev) => {
      const msg = ev.data as {
        type: string;
        jobId: number;
        frameIndex: number;
        delayMs: number;
        stage: string;
        rgbaBuffer: ArrayBuffer;
      };
      activeInFlight += 1;
      maxInFlightObserved = Math.max(maxInFlightObserved, activeInFlight);
      receivedFrames.push({
        frameIndex: msg.frameIndex,
        delayMs: msg.delayMs,
        stage: msg.stage,
      });
      pendingEncodes.push({
        frameIndex: msg.frameIndex,
        finish: () => gifRuntime.handleMessage(msg),
      });
    };

    const renderRt = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => makeMockCanvas().canvas,
      mockRenderFrame: (frameIndex) => {
        const pixels = new Uint8Array(16 * 16 * 4);
        for (let i = 0; i < pixels.length; i += 4) {
          pixels[i] = 30 * (frameIndex + 1);
          pixels[i + 1] = 100;
          pixels[i + 2] = 200;
          pixels[i + 3] = 255;
        }
        return { rgbaBuffer: pixels.buffer, renderMs: 0.5, readbackMs: 1.0 };
      },
      postResponse: (msg) => renderResponses.push(msg),
    });

    renderRt.handleMessage(makeInitPayload(41));
    renderRt.handleMessage({
      type: 'START_GIF_RELAY',
      jobId: 41,
      requestId: 1,
      gifJobId: 901,
      port: pair.port1,
      frames: [
        { frameIndex: 0, delayMs: 60, renderElapsedMs: 0, stage: 'EMERGENCE' },
        { frameIndex: 1, delayMs: 70, renderElapsedMs: 1000, stage: 'EMERGENCE' },
        { frameIndex: 2, delayMs: 80, renderElapsedMs: 2000, stage: 'FORMATION' },
        { frameIndex: 3, delayMs: 60, renderElapsedMs: 3000, stage: 'FORMATION' },
        { frameIndex: 4, delayMs: 70, renderElapsedMs: 6500, stage: 'COMPLETED' },
      ],
    });

    // Wait for initial fill — pipeline MUST stop at exactly 2 frames in flight
    await new Promise((r) => setTimeout(r, 20));
    expect(maxInFlightObserved).toBe(2);
    expect(pendingEncodes.map((p) => p.frameIndex)).toEqual([0, 1]);

    // Step through each ACK one by one and confirm strict bound <= 2 throughout
    for (let step = 0; step < 5; step += 1) {
      const next = pendingEncodes.shift();
      expect(next?.frameIndex).toBe(step);
      next!.finish();
      await new Promise((r) => setTimeout(r, 15));
      expect(maxInFlightObserved).toBe(2);
      expect(activeInFlight).toBeLessThanOrEqual(2);
    }

    expect(activeInFlight).toBe(0);
    expect(receivedFrames).toEqual([
      { frameIndex: 0, delayMs: 60, stage: 'EMERGENCE' },
      { frameIndex: 1, delayMs: 70, stage: 'EMERGENCE' },
      { frameIndex: 2, delayMs: 80, stage: 'FORMATION' },
      { frameIndex: 3, delayMs: 60, stage: 'FORMATION' },
      { frameIndex: 4, delayMs: 70, stage: 'COMPLETED' },
    ]);
    expect(renderResponses.at(-1)).toMatchObject({
      type: 'RELAY_COMPLETE',
      jobId: 41,
      requestId: 1,
      totalFrames: 5,
    });
    expect(pair.closeA).toHaveBeenCalledTimes(1);

    gifRuntime.handleMessage({ type: 'FINISH', jobId: 901 });
    expect(completedGifBytes).not.toBeNull();
    expect(String.fromCharCode(...completedGifBytes!.slice(0, 6))).toBe('GIF89a');
    expect(completedGifBytes![completedGifBytes!.length - 1]).toBe(0x3b);
    renderRt.dispose();
  });

  it('rejects duplicate ACKs, out-of-order ACKs, missing ACKs (timeout), and port closure cleanly', async () => {
    // 1. Duplicate ACK
    {
      const pair = makeFakePortPair();
      const responses: ExportRenderWorkerResponse[] = [];
      let sent = 0;
      pair.rawB.onmessage = () => {
        sent += 1;
        if (sent === 1) {
          pair.rawB.postMessage({ type: 'FRAME_ENCODED', jobId: 501, frameIndex: 0, encodeMs: 1 });
          pair.rawB.postMessage({ type: 'FRAME_ENCODED', jobId: 501, frameIndex: 0, encodeMs: 1 });
        }
      };
      const rt = createExportRenderWorkerRuntime({
        isOffscreenCanvasSupported: () => true,
        createOffscreenCanvas: () => makeMockCanvas().canvas,
        mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16 * 16 * 4) }),
        postResponse: (m) => responses.push(m),
      });
      rt.handleMessage(makeInitPayload(51));
      rt.handleMessage({
        type: 'START_GIF_RELAY',
        jobId: 51,
        requestId: 1,
        gifJobId: 501,
        port: pair.port1,
        frames: [
          { frameIndex: 0, delayMs: 60, renderElapsedMs: 0, stage: 'EMERGENCE' },
          { frameIndex: 1, delayMs: 60, renderElapsedMs: 60, stage: 'FORMATION' },
          { frameIndex: 2, delayMs: 60, renderElapsedMs: 120, stage: 'COMPLETED' },
        ],
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(rt.getState()).toBe('FAILED');
      expect(responses.at(-1)).toMatchObject({ type: 'ERROR', code: 'RENDER_FAILED' });
      expect((responses.at(-1) as { message?: string }).message).toMatch(/duplicate/i);
      expect(pair.closeA).toHaveBeenCalledTimes(1);
    }

    // 2. Out-of-order ACK
    {
      const pair = makeFakePortPair();
      const responses: ExportRenderWorkerResponse[] = [];
      let sent = 0;
      pair.rawB.onmessage = () => {
        sent += 1;
        if (sent === 2) {
          pair.rawB.postMessage({ type: 'FRAME_ENCODED', jobId: 502, frameIndex: 1, encodeMs: 1 });
        }
      };
      const rt = createExportRenderWorkerRuntime({
        isOffscreenCanvasSupported: () => true,
        createOffscreenCanvas: () => makeMockCanvas().canvas,
        mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16 * 16 * 4) }),
        postResponse: (m) => responses.push(m),
      });
      rt.handleMessage(makeInitPayload(52));
      rt.handleMessage({
        type: 'START_GIF_RELAY',
        jobId: 52,
        requestId: 1,
        gifJobId: 502,
        port: pair.port1,
        frames: [
          { frameIndex: 0, delayMs: 60, renderElapsedMs: 0, stage: 'EMERGENCE' },
          { frameIndex: 1, delayMs: 60, renderElapsedMs: 60, stage: 'COMPLETED' },
        ],
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(rt.getState()).toBe('FAILED');
      expect((responses.at(-1) as { message?: string }).message).toMatch(/out-of-order/i);
      expect(pair.closeA).toHaveBeenCalledTimes(1);
    }

    // 3. Missing ACK timeout
    {
      const pair = makeFakePortPair();
      const responses: ExportRenderWorkerResponse[] = [];
      pair.rawB.onmessage = () => {
        // Deliberately drop ACK
      };
      const rt = createExportRenderWorkerRuntime({
        isOffscreenCanvasSupported: () => true,
        createOffscreenCanvas: () => makeMockCanvas().canvas,
        mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16 * 16 * 4) }),
        gifRelayAckTimeoutMs: 40,
        postResponse: (m) => responses.push(m),
      });
      rt.handleMessage(makeInitPayload(53));
      rt.handleMessage({
        type: 'START_GIF_RELAY',
        jobId: 53,
        requestId: 1,
        gifJobId: 503,
        port: pair.port1,
        frames: [
          { frameIndex: 0, delayMs: 60, renderElapsedMs: 0, stage: 'EMERGENCE' },
          { frameIndex: 1, delayMs: 60, renderElapsedMs: 60, stage: 'COMPLETED' },
        ],
      });
      await new Promise((r) => setTimeout(r, 90));
      expect(rt.getState()).toBe('FAILED');
      expect((responses.at(-1) as { message?: string }).message).toMatch(/timed out/i);
      expect(pair.closeA).toHaveBeenCalledTimes(1);
    }

    // 4. Unexpected port close event while frames in flight
    {
      const listeners = new Map<string, Set<() => void>>();
      const closeA = vi.fn();
      const portA = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        onmessageerror: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn(),
        close: closeA,
        addEventListener(type: string, fn: () => void) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
          listeners.get(type)?.delete(fn);
        },
      };
      const responses: ExportRenderWorkerResponse[] = [];
      const rt = createExportRenderWorkerRuntime({
        isOffscreenCanvasSupported: () => true,
        createOffscreenCanvas: () => makeMockCanvas().canvas,
        mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16 * 16 * 4) }),
        postResponse: (m) => responses.push(m),
      });
      rt.handleMessage(makeInitPayload(54));
      rt.handleMessage({
        type: 'START_GIF_RELAY',
        jobId: 54,
        requestId: 1,
        gifJobId: 504,
        port: portA as unknown as MessagePort,
        frames: [{ frameIndex: 0, delayMs: 60, renderElapsedMs: 0, stage: 'COMPLETED' }],
      });
      await new Promise((r) => setTimeout(r, 15));
      for (const fn of listeners.get('close') ?? []) fn();
      await new Promise((r) => setTimeout(r, 15));
      expect(rt.getState()).toBe('FAILED');
      expect((responses.at(-1) as { message?: string }).message).toMatch(/closed unexpectedly/i);
      expect(closeA).toHaveBeenCalledTimes(1);
    }
  });

  it('cancels cleanly during overlap without emitting RELAY_COMPLETE or ERROR and closes the port', async () => {
    const pair = makeFakePortPair();
    const responses: ExportRenderWorkerResponse[] = [];
    pair.rawB.onmessage = () => {
      // Hold ACKs indefinitely to simulate active overlap wait
    };
    const rt = createExportRenderWorkerRuntime({
      isOffscreenCanvasSupported: () => true,
      createOffscreenCanvas: () => makeMockCanvas().canvas,
      mockRenderFrame: () => ({ rgbaBuffer: new ArrayBuffer(16 * 16 * 4) }),
      gifRelayAckTimeoutMs: 5_000,
      postResponse: (m) => responses.push(m),
    });

    rt.handleMessage(makeInitPayload(60));
    rt.handleMessage({
      type: 'START_GIF_RELAY',
      jobId: 60,
      requestId: 1,
      gifJobId: 601,
      port: pair.port1,
      frames: [
        { frameIndex: 0, delayMs: 60, renderElapsedMs: 0, stage: 'EMERGENCE' },
        { frameIndex: 1, delayMs: 60, renderElapsedMs: 60, stage: 'FORMATION' },
        { frameIndex: 2, delayMs: 60, renderElapsedMs: 120, stage: 'COMPLETED' },
      ],
    });
    await new Promise((r) => setTimeout(r, 20));
    rt.handleMessage({ type: 'CANCEL', jobId: 60 });
    await new Promise((r) => setTimeout(r, 25));

    expect(rt.getState()).toBe('CANCELLED');
    expect(pair.closeA).toHaveBeenCalledTimes(1);
    expect(responses.some((r) => r.type === 'RELAY_COMPLETE')).toBe(false);
    expect(responses.some((r) => r.type === 'ERROR')).toBe(false);
    expect(responses.at(-1)).toMatchObject({ type: 'CANCELLED', jobId: 60 });
    rt.dispose();
  });

  it('reuses readback scratch buffer across frames, resizes on dimension change, isolates jobs, and rejects detached buffers', () => {
    const scratchA = createExportReadbackScratchBuffer();
    const scratchB = createExportReadbackScratchBuffer();
    expect(scratchA.allocationCount).toBe(0);

    const buf1 = acquireExportReadbackScratchBuffer(scratchA, 16 * 16 * 4);
    const buf2 = acquireExportReadbackScratchBuffer(scratchA, 16 * 16 * 4);
    expect(buf2).toBe(buf1);
    expect(scratchA.allocationCount).toBe(1);

    // Dimension resize safely allocates a new buffer
    const bufResized = acquireExportReadbackScratchBuffer(scratchA, 32 * 32 * 4);
    expect(bufResized).not.toBe(buf1);
    expect(bufResized.byteLength).toBe(32 * 32 * 4);
    expect(scratchA.allocationCount).toBe(2);

    // Independent jobs never share scratch storage
    const bufB = acquireExportReadbackScratchBuffer(scratchB, 32 * 32 * 4);
    expect(bufB.buffer).not.toBe(bufResized.buffer);

    // Returned RGBA from renderExportWebGL2FrameToRgba is completely separate from scratch
    const mockGl = {
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      COLOR_BUFFER_BIT: 0x4000,
      TRIANGLES: 4,
      UNSIGNED_SHORT: 0x1403,
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      isContextLost: () => false,
      readPixels(
        _x: number,
        _y: number,
        _w: number,
        _h: number,
        _f: number,
        _t: number,
        dst: Uint8Array,
      ) {
        dst.fill(255);
      },
    } as unknown as WebGL2RenderingContext;
    const drawState = {
      widthPx: 32,
      heightPx: 32,
      widthNorm: 1,
      heightNorm: 1,
      clearRgba: { r: 0, g: 0, b: 0, a: 1 },
      transform: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 },
      programState: null as never,
      bufferManager: { getInstanceCount: () => 0 },
      atlasTexture: null as never,
      sourceTexture: null,
      residualProgram: null,
      residualTexture: null,
      shouldRenderResidual: false,
      residualStrength: 0,
      residualVibrance: 1,
      colorVibrance: 1,
    } as unknown as Parameters<typeof renderExportWebGL2FrameToRgba>[1];

    const out = renderExportWebGL2FrameToRgba(mockGl, drawState, 0, scratchA);
    expect(out.rgba.buffer).not.toBe(scratchA.buffer!.buffer);
    expect(scratchA.allocationCount).toBe(2);

    // Simulating transfer of the returned output buffer leaves scratch completely intact
    structuredClone(out.rgba.buffer, { transfer: [out.rgba.buffer] });
    expect((scratchA.buffer!.buffer as { detached?: boolean }).detached ?? false).toBe(false);
    const out2 = renderExportWebGL2FrameToRgba(mockGl, drawState, 16, scratchA);
    expect(out2.rgba.byteLength).toBe(32 * 32 * 4);
    expect(scratchA.allocationCount).toBe(2);

    // Detached scratch buffer MUST throw loudly rather than be reused
    const detachedBuf = scratchB.buffer!.buffer as ArrayBuffer;
    structuredClone(detachedBuf, { transfer: [detachedBuf] });
    expect(() => acquireExportReadbackScratchBuffer(scratchB, 32 * 32 * 4)).toThrow(/detached/i);

    releaseExportReadbackScratchBuffer(scratchA);
    releaseExportReadbackScratchBuffer(scratchB);
    expect(scratchA.buffer).toBeNull();
    expect(scratchB.buffer).toBeNull();
  });
});
