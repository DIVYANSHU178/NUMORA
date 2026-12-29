import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createExportCoordinator,
  detectExportCapabilitiesAsync,
  probeMp4DimensionSupport,
  type CapabilityProbeEnvironment,
  type ExportEncoderAdapter,
} from '../../src/engine/export';
import { extractCroppedRgbaFromBitmap } from '../../src/engine/image/imagePreprocess';
import { ExportFormatSettings } from '../../src/components/export/ExportFormatSettings';
import { DEFAULT_EXPORT_DRAFT } from '../../src/state/studioConfig';

const quantizerLifecycle = vi.hoisted(() => ({
  created: 0,
  disposed: 0,
}));

vi.mock('../../src/engine/export/gifQuantizer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/engine/export/gifQuantizer')>();
  return {
    ...actual,
    createSoaPnnQuantizer: () => {
      quantizerLifecycle.created += 1;
      const real = actual.createSoaPnnQuantizer();
      return {
        quantize: real.quantize.bind(real),
        dispose: () => {
          quantizerLifecycle.disposed += 1;
          real.dispose();
        },
      };
    },
  };
});

import {
  createGifWorkerRuntime,
  type GifWorkerResponse,
} from '../../src/engine/export/gifWorkerRuntime';

function makeBaseEnv(
  isConfigSupported?: (cfg: {
    readonly codec: string;
    readonly width: number;
    readonly height: number;
    readonly bitrate: number;
    readonly framerate: number;
  }) => Promise<{ readonly supported?: boolean }>,
): CapabilityProbeEnvironment {
  return {
    hasDocument: true,
    createCanvas: () => ({
      getContext: (id: string) =>
        id === 'webgl2' ? { getExtension: () => ({ loseContext: vi.fn() }) } : {},
      toBlob: () => undefined,
    }),
    mediaRecorderClass: {
      isTypeSupported: (mime) => mime === 'video/webm;codecs=vp9' || mime === 'video/webm',
    },
    ...(isConfigSupported
      ? {
          videoEncoderClass: {
            isConfigSupported,
          },
        }
      : {}),
    blobCtor: Blob,
    urlClass: { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined },
  };
}

/** Mimics the verified Chromium/Edge AVC level matrix observed in M7C-6C. */
function chromiumAvcSupportMatrix(codec: string, width: number, height: number): boolean {
  if (width % 2 !== 0 || height % 2 !== 0) return false;
  const pixels = width * height;
  if (codec === 'avc1.42E01E') return pixels <= 640 * 640;
  if (codec === 'avc1.42001F') return pixels <= 768 * 1024;
  if (codec === 'avc1.420028') return pixels <= 1024 * 1024;
  if (codec === 'avc1.4d002a') return pixels <= 1920 * 1080;
  if (codec === 'avc1.640032') return pixels <= 2048 * 2048;
  return false;
}

describe('M7C-6C-R1 Task A — DEFECT-M7C6C-01 dimension-aware MP4 capability validation', () => {
  it('selects the right AVC profile across 360x480, 640x640, 768x1024, 1024x1024, and 2048x2048', async () => {
    const isConfigSupported = vi.fn(
      async (cfg: { codec: string; width: number; height: number }) => ({
        supported: chromiumAvcSupportMatrix(cfg.codec, cfg.width, cfg.height),
      }),
    );
    const env = makeBaseEnv(isConfigSupported);

    const expected: ReadonlyArray<[number, number, string]> = [
      [360, 480, 'video/mp4;codecs=avc1.42E01E'],
      [640, 640, 'video/mp4;codecs=avc1.42E01E'],
      [768, 1024, 'video/mp4;codecs=avc1.42001F'],
      [1024, 1024, 'video/mp4;codecs=avc1.420028'],
      [2048, 2048, 'video/mp4;codecs=avc1.640032'],
    ];

    for (const [widthPx, heightPx, expectedMime] of expected) {
      const result = await probeMp4DimensionSupport(env, { widthPx, heightPx, fps: 30 });
      expect(result.supported).toBe(true);
      expect(result.supportedMimeTypes).toEqual([expectedMime]);
      expect(result.cacheHit).toBe(false);
    }
  });

  it('rejects odd width, odd height, both odd, and invalid dimensions without calling VideoEncoder.isConfigSupported', async () => {
    const isConfigSupported = vi.fn(async () => ({ supported: true }));
    const env = makeBaseEnv(isConfigSupported);

    for (const target of [
      { widthPx: 361, heightPx: 480, fps: 30 },
      { widthPx: 360, heightPx: 481, fps: 30 },
      { widthPx: 361, heightPx: 481, fps: 30 },
    ]) {
      const res = await probeMp4DimensionSupport(env, target);
      expect(res.supported).toBe(false);
      expect(res.reason).toContain('even pixel dimensions');
      expect(isConfigSupported).not.toHaveBeenCalled();
    }

    for (const badTarget of [
      { widthPx: 0, heightPx: 480, fps: 30 },
      { widthPx: 360.5, heightPx: 480, fps: 30 },
      { widthPx: Number.NaN, heightPx: 480, fps: 30 },
      { widthPx: 360, heightPx: 480, fps: 0 },
    ]) {
      const res = await probeMp4DimensionSupport(env, badTarget);
      expect(res.supported).toBe(false);
      expect(isConfigSupported).not.toHaveBeenCalled();
    }
  });

  it('reports unsupported above-max dimensions, handles missing WebCodecs, and catches rejected probes', async () => {
    const matrixEnv = makeBaseEnv(async (cfg) => ({
      supported: chromiumAvcSupportMatrix(cfg.codec, cfg.width, cfg.height),
    }));
    const tooLarge = await detectExportCapabilitiesAsync(matrixEnv, undefined, {
      mp4Target: { widthPx: 4096, heightPx: 4096, fps: 30 },
    });
    expect(tooLarge.formats.MP4.usable).toBe(false);
    expect(tooLarge.formats.MP4.reason).toContain('4096×4096');

    const noWebCodecs = await detectExportCapabilitiesAsync(makeBaseEnv(undefined), undefined, {
      mp4Target: { widthPx: 640, heightPx: 640, fps: 30 },
    });
    expect(noWebCodecs.formats.MP4.apiAvailable).toBe(false);
    expect(noWebCodecs.formats.MP4.usable).toBe(false);

    const throwingEnv = makeBaseEnv(async () => {
      throw new DOMException('NotSupportedError');
    });
    const failed = await probeMp4DimensionSupport(throwingEnv, {
      widthPx: 768,
      heightPx: 1024,
      fps: 30,
    });
    expect(failed.supported).toBe(false);
    expect(failed.reason).toContain('768×1024');
  });

  it('caches repeated probes, invalidates on resolution/FPS change, and bypasses cache on refresh', async () => {
    const isConfigSupported = vi.fn(
      async (cfg: { codec: string; width: number; height: number }) => ({
        supported: chromiumAvcSupportMatrix(cfg.codec, cfg.width, cfg.height),
      }),
    );
    const env = makeBaseEnv(isConfigSupported);

    const first = await probeMp4DimensionSupport(env, { widthPx: 768, heightPx: 1024, fps: 30 });
    const callsAfterFirst = isConfigSupported.mock.calls.length;
    expect(first.cacheHit).toBe(false);
    expect(callsAfterFirst).toBe(2); // 42E01E false, 42001F true

    const second = await probeMp4DimensionSupport(env, { widthPx: 768, heightPx: 1024, fps: 30 });
    expect(second.cacheHit).toBe(true);
    expect(isConfigSupported.mock.calls.length).toBe(callsAfterFirst);

    const diffFps = await probeMp4DimensionSupport(env, { widthPx: 768, heightPx: 1024, fps: 60 });
    expect(diffFps.cacheHit).toBe(false);
    expect(isConfigSupported.mock.calls.length).toBeGreaterThan(callsAfterFirst);

    const callsBeforeBypass = isConfigSupported.mock.calls.length;
    const bypassed = await probeMp4DimensionSupport(
      env,
      { widthPx: 768, heightPx: 1024, fps: 30 },
      { bypassCache: true },
    );
    expect(bypassed.cacheHit).toBe(false);
    expect(isConfigSupported.mock.calls.length).toBeGreaterThan(callsBeforeBypass);
  });

  it('keeps PNG, JPEG, SVG, GIF, and WebM usable even when MP4 target dimensions are odd', async () => {
    const isConfigSupported = vi.fn(async (cfg: { codec: string }) => ({
      supported:
        cfg.codec === 'vp8' || cfg.codec.startsWith('vp09') || cfg.codec.startsWith('avc1.'),
    }));
    const env = makeBaseEnv(isConfigSupported);

    const caps = await detectExportCapabilitiesAsync(env, undefined, {
      mp4Target: { widthPx: 361, heightPx: 481, fps: 30 },
    });
    expect(caps.formats.MP4.usable).toBe(false);
    expect(caps.formats.MP4.reason).toContain('even pixel dimensions');
    expect(caps.formats.PNG.usable).toBe(true);
    expect(caps.formats.JPEG.usable).toBe(true);
    expect(caps.formats.SVG.usable).toBe(true);
    expect(caps.formats.GIF.usable).toBe(true);
    expect(caps.formats.WEBM.usable).toBe(true);
    // AVC profiles must never have been probed for odd target
    expect(isConfigSupported.mock.calls.some(([cfg]) => cfg.codec.startsWith('avc1.'))).toBe(false);
  });

  it('re-probes through ExportCoordinator when target MP4 dimensions change', async () => {
    const isConfigSupported = vi.fn(
      async (cfg: { codec: string; width: number; height: number }) => ({
        supported: chromiumAvcSupportMatrix(cfg.codec, cfg.width, cfg.height),
      }),
    );
    const noopAdapter: ExportEncoderAdapter = {
      format: 'MP4',
      encode: async () => ({
        blob: new Blob([new Uint8Array(32)], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
      }),
    };
    const coord = createExportCoordinator({
      capabilityEnvironment: makeBaseEnv(isConfigSupported),
      encoders: [noopAdapter],
    });

    const capSmall = await coord.getCapabilities(false, {
      mp4Target: { widthPx: 360, heightPx: 480, fps: 30 },
    });
    expect(capSmall.formats.MP4.supportedMimeTypes).toEqual(['video/mp4;codecs=avc1.42E01E']);

    const capLarge = await coord.getCapabilities(false, {
      mp4Target: { widthPx: 1024, heightPx: 1024, fps: 30 },
    });
    expect(capLarge.formats.MP4.supportedMimeTypes).toEqual(['video/mp4;codecs=avc1.420028']);
    coord.dispose();
  });

  it('updates ExportFormatSettings copy to display target-dimension probing instead of hardcoded 640p', () => {
    const html = renderToStaticMarkup(
      createElement(ExportFormatSettings, {
        draft: {
          ...DEFAULT_EXPORT_DRAFT,
          format: 'MP4',
          widthPx: 768,
          heightPx: 1024,
          videoFps: 24,
        },
        capabilities: {
          probedAtIso: '2026-12-29T00:00:00.000Z',
          browserApis: {
            webgl2: true,
            canvas2d: true,
            offscreenCanvas: true,
            webWorker: true,
            createImageBitmap: true,
            canvasToBlob: true,
            offscreenConvertToBlob: true,
            mediaRecorder: true,
            videoEncoder: true,
            blob: true,
            objectUrl: true,
            fontFace: true,
            xmlSerializer: true,
          },
          codecs: {
            mediaRecorderWebmVp8: true,
            mediaRecorderWebmVp9: true,
            mediaRecorderMp4Avc: false,
            webCodecsVp8: true,
            webCodecsVp9: true,
            webCodecsAvc: true,
            probedEntries: [],
          },
          formats: {
            PNG: {
              format: 'PNG',
              apiAvailable: true,
              codecSupported: true,
              exporterImplemented: true,
              usable: true,
              reason: 'Ready.',
              supportedMimeTypes: ['image/png'],
            },
            JPEG: {
              format: 'JPEG',
              apiAvailable: true,
              codecSupported: true,
              exporterImplemented: true,
              usable: true,
              reason: 'Ready.',
              supportedMimeTypes: ['image/jpeg'],
            },
            SVG: {
              format: 'SVG',
              apiAvailable: true,
              codecSupported: true,
              exporterImplemented: true,
              usable: true,
              reason: 'Ready.',
              supportedMimeTypes: ['image/svg+xml'],
            },
            GIF: {
              format: 'GIF',
              apiAvailable: true,
              codecSupported: true,
              exporterImplemented: true,
              usable: true,
              reason: 'Ready.',
              supportedMimeTypes: ['image/gif'],
            },
            WEBM: {
              format: 'WEBM',
              apiAvailable: true,
              codecSupported: true,
              exporterImplemented: true,
              usable: true,
              reason: 'Ready.',
              supportedMimeTypes: ['video/webm;codecs=vp9'],
            },
            MP4: {
              format: 'MP4',
              apiAvailable: true,
              codecSupported: true,
              exporterImplemented: true,
              usable: true,
              reason: 'Ready.',
              supportedMimeTypes: ['video/mp4;codecs=avc1.42001F'],
            },
          },
        },
        usesWebmFallback: false,
        studioBackgroundHex: '#07080B',
        disabled: false,
        onUpdateDraft: () => undefined,
        onSelectFormat: () => undefined,
      }),
    );
    expect(html).toContain('probed at 768×1024 @ 24 fps');
    expect(html).not.toContain('640p probe baseline');
  });
});

describe('M7C-6C-R1 Task B — DEFECT-M7C6C-02 ImageBitmap stage separation guard', () => {
  it('preserves browser ICC color management during raw blob decode and avoids double conversion on worker re-wrap', () => {
    const sourceTexSrc = readFileSync(
      resolve('src/engine/renderer/sourceTextureResource.ts'),
      'utf8',
    );
    const workerAdapterSrc = readFileSync(
      resolve('src/engine/export/exportRenderWorkerAdapter.ts'),
      'utf8',
    );

    // Stage 1: raw blob decode must honor EXIF orientation and MUST NOT disable ICC conversion.
    expect(sourceTexSrc).toContain("createImageBitmap(blob, { imageOrientation: 'from-image' })");
    expect(sourceTexSrc).not.toContain("colorSpaceConversion: 'none'");

    // Stage 2: worker transfer re-wraps the already-sRGB canvas with no double conversion or premultiplication.
    expect(workerAdapterSrc).toContain('createImageBitmap(sourceResource.canvas, {');
    expect(workerAdapterSrc).toContain("premultiplyAlpha: 'none'");
    expect(workerAdapterSrc).toContain("colorSpaceConversion: 'none'");
  });
});

describe('M7C-6C-R1 Task C — RISK-M7C6C-05A OffscreenCanvas cleanup in extractCroppedRgbaFromBitmap', () => {
  const originalOffscreen = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;

  afterEach(() => {
    (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = originalOffscreen;
  });

  function installTrackedOffscreenCanvas(
    opts: {
      readonly nullContext?: boolean;
      readonly drawThrows?: boolean;
      readonly getImageDataThrows?: boolean;
      readonly pixels?: Uint8ClampedArray;
    } = {},
  ) {
    const events: string[] = [];
    const instances: Array<{ width: number; height: number }> = [];

    class TrackedOffscreenCanvas {
      private currentWidth: number;
      private currentHeight: number;
      constructor(w: number, h: number) {
        this.currentWidth = w;
        this.currentHeight = h;
        instances.push(this);
        events.push(`alloc:${w}x${h}`);
      }
      get width() {
        return this.currentWidth;
      }
      set width(v: number) {
        this.currentWidth = v;
        if (v === 0) events.push('width=0');
      }
      get height() {
        return this.currentHeight;
      }
      set height(v: number) {
        this.currentHeight = v;
        if (v === 0) events.push('height=0');
      }
      getContext() {
        if (opts.nullContext) return null;
        return {
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
          clearRect() {},
          drawImage() {
            if (opts.drawThrows) throw new Error('drawImage failed');
            events.push('drawImage');
          },
          getImageData(_x: number, _y: number, w: number, h: number) {
            if (opts.getImageDataThrows) throw new Error('getImageData failed');
            events.push('getImageData');
            const out = opts.pixels
              ? new Uint8ClampedArray(opts.pixels)
              : new Uint8ClampedArray(w * h * 4).fill(180);
            return { data: out };
          },
        };
      }
    }

    (globalThis as unknown as { OffscreenCanvas: typeof TrackedOffscreenCanvas }).OffscreenCanvas =
      TrackedOffscreenCanvas;
    return { events, instances };
  }

  it('shrinks OffscreenCanvas after getImageData without mutating returned RGBA data', () => {
    const sourcePixels = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < sourcePixels.length; i += 1) {
      sourcePixels[i] = (i * 37) & 0xff;
    }
    const tracked = installTrackedOffscreenCanvas({ pixels: sourcePixels });
    const bitmap = { width: 16, height: 16, close: vi.fn() } as unknown as ImageBitmap;

    const result = extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, 16, {
      closeBitmap: true,
    });

    expect(result.width).toBe(16);
    expect(result.height).toBe(16);
    expect(Array.from(result.rgbaPixels)).toEqual(Array.from(sourcePixels));
    expect(tracked.instances[0]!.width).toBe(0);
    expect(tracked.instances[0]!.height).toBe(0);
    expect(tracked.events.indexOf('getImageData')).toBeLessThan(tracked.events.indexOf('width=0'));
    expect(tracked.events.indexOf('getImageData')).toBeLessThan(tracked.events.indexOf('height=0'));
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('cleans up OffscreenCanvas on null context, drawImage failure, and getImageData failure', () => {
    const bitmap = { width: 4, height: 4, close: vi.fn() } as unknown as ImageBitmap;

    for (const failureMode of [
      { nullContext: true },
      { drawThrows: true },
      { getImageDataThrows: true },
    ]) {
      const tracked = installTrackedOffscreenCanvas(failureMode);
      expect(() =>
        extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, 64),
      ).toThrow();
      expect(tracked.instances).toHaveLength(1);
      expect(tracked.instances[0]!.width).toBe(0);
      expect(tracked.instances[0]!.height).toBe(0);
    }
  });

  it('cleans up every OffscreenCanvas across repeated calls and rejects invalid dimensions cleanly', () => {
    const tracked = installTrackedOffscreenCanvas();
    const bitmap = { width: 4, height: 4, close: vi.fn() } as unknown as ImageBitmap;

    for (let i = 0; i < 4; i += 1) {
      extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, 64);
    }
    expect(tracked.instances).toHaveLength(4);
    for (const inst of tracked.instances) {
      expect(inst.width).toBe(0);
      expect(inst.height).toBe(0);
    }

    const badBitmap = { width: 0, height: 0, close: vi.fn() } as unknown as ImageBitmap;
    expect(() =>
      extractCroppedRgbaFromBitmap(badBitmap, { x: 0, y: 0, width: 1, height: 1 }, 64),
    ).toThrow();
    expect(tracked.instances).toHaveLength(4);
  });
});

describe('M7C-6C-R1 Task D — RISK-M7C6C-05B GIF worker same-jobId re-INIT protection', () => {
  function solidRgba(w: number, h: number, r: number, g: number, b: number): ArrayBuffer {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < out.length; i += 4) {
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = 255;
    }
    return out.buffer;
  }

  function makeInit(jobId: number, totalFrames = 2) {
    return {
      type: 'INIT' as const,
      jobId,
      widthPx: 4,
      heightPx: 4,
      totalFrames,
      maxColors: 16,
      transparentBackground: false,
      backgroundHexColor: '#07080B',
      loopRepeatCount: 0,
    };
  }

  it('disposes the active job deterministically on repeated same-jobId INIT and still produces identical valid output', () => {
    quantizerLifecycle.created = 0;
    quantizerLifecycle.disposed = 0;

    const responsesA: GifWorkerResponse[] = [];
    const runtimeA = createGifWorkerRuntime({ postResponse: (m) => responsesA.push(m) });

    // First INIT (jobId=7) + partial frame
    runtimeA.handleMessage(makeInit(7, 2));
    runtimeA.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 7,
      frameIndex: 0,
      delayMs: 100,
      stage: 'LAUNCH',
      rgbaBuffer: solidRgba(4, 4, 255, 0, 0),
      guaranteedOpaque: true,
    });
    expect(quantizerLifecycle.created).toBe(1);
    expect(quantizerLifecycle.disposed).toBe(0);

    // Repeated INIT with SAME jobId=7 must dispose job #1 before creating job #2
    runtimeA.handleMessage(makeInit(7, 2));
    expect(quantizerLifecycle.created).toBe(2);
    expect(quantizerLifecycle.disposed).toBe(1);
    expect(runtimeA.isActive()).toBe(true);

    // Fresh frame 0 and frame 1 succeed cleanly from index 0
    runtimeA.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 7,
      frameIndex: 0,
      delayMs: 100,
      stage: 'LAUNCH',
      rgbaBuffer: solidRgba(4, 4, 10, 20, 30),
      guaranteedOpaque: true,
    });
    runtimeA.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 7,
      frameIndex: 1,
      delayMs: 100,
      stage: 'HOLD',
      rgbaBuffer: solidRgba(4, 4, 40, 50, 60),
      guaranteedOpaque: true,
    });
    runtimeA.handleMessage({ type: 'FINISH', jobId: 7 });

    expect(quantizerLifecycle.disposed).toBe(2);
    expect(runtimeA.isActive()).toBe(false);
    const completeA = responsesA.find((r) => r.type === 'COMPLETE');
    expect(completeA).toBeDefined();

    // Compare byte-for-byte with a clean single-INIT run
    const responsesB: GifWorkerResponse[] = [];
    const runtimeB = createGifWorkerRuntime({ postResponse: (m) => responsesB.push(m) });
    runtimeB.handleMessage(makeInit(8, 2));
    runtimeB.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 8,
      frameIndex: 0,
      delayMs: 100,
      stage: 'LAUNCH',
      rgbaBuffer: solidRgba(4, 4, 10, 20, 30),
      guaranteedOpaque: true,
    });
    runtimeB.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 8,
      frameIndex: 1,
      delayMs: 100,
      stage: 'HOLD',
      rgbaBuffer: solidRgba(4, 4, 40, 50, 60),
      guaranteedOpaque: true,
    });
    runtimeB.handleMessage({ type: 'FINISH', jobId: 8 });
    const completeB = responsesB.find((r) => r.type === 'COMPLETE');
    expect(completeB).toBeDefined();
    if (completeA?.type === 'COMPLETE' && completeB?.type === 'COMPLETE') {
      expect(Array.from(new Uint8Array(completeA.gifBuffer))).toEqual(
        Array.from(new Uint8Array(completeB.gifBuffer)),
      );
    }
  });

  it('handles different-jobId replacement, CANCEL, post-error recovery, duplicate reset, and stale messages safely', () => {
    quantizerLifecycle.created = 0;
    quantizerLifecycle.disposed = 0;

    const responses: GifWorkerResponse[] = [];
    const runtime = createGifWorkerRuntime({ postResponse: (m) => responses.push(m) });

    runtime.handleMessage(makeInit(1, 2));
    runtime.handleMessage(makeInit(2, 2)); // different jobId replaces job 1
    expect(quantizerLifecycle.disposed).toBe(1);

    // Stale frame for jobId=1 must be rejected without killing active jobId=2
    runtime.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 1,
      frameIndex: 0,
      delayMs: 100,
      stage: 'LAUNCH',
      rgbaBuffer: solidRgba(4, 4, 0, 0, 0),
      guaranteedOpaque: true,
    });
    expect(runtime.isActive()).toBe(true);

    // Cancel jobId=2; repeated INIT with cancelled jobId=2 stays ignored
    runtime.handleMessage({ type: 'CANCEL', jobId: 2 });
    expect(quantizerLifecycle.disposed).toBe(2);
    expect(runtime.isActive()).toBe(false);
    runtime.handleMessage(makeInit(2, 2));
    expect(runtime.isActive()).toBe(false);

    // Repeated reset() is idempotent
    runtime.reset();
    runtime.reset();
    expect(quantizerLifecycle.disposed).toBe(2);

    // New jobId=3 recovers cleanly, then triggers out-of-order error and disposes
    runtime.handleMessage(makeInit(3, 2));
    expect(runtime.isActive()).toBe(true);
    runtime.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 3,
      frameIndex: 1,
      delayMs: 100,
      stage: 'HOLD',
      rgbaBuffer: solidRgba(4, 4, 0, 0, 0),
      guaranteedOpaque: true,
    });
    expect(runtime.isActive()).toBe(false);
    expect(quantizerLifecycle.disposed).toBe(3);

    // Duplicate FINISH after error does not emit duplicate COMPLETE
    runtime.handleMessage({ type: 'FINISH', jobId: 3 });
    expect(responses.filter((r) => r.type === 'COMPLETE')).toHaveLength(0);

    // INIT after error succeeds cleanly
    runtime.handleMessage(makeInit(4, 1));
    expect(runtime.isActive()).toBe(true);
    runtime.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 4,
      frameIndex: 0,
      delayMs: 100,
      stage: 'HOLD',
      rgbaBuffer: solidRgba(4, 4, 99, 88, 77),
      guaranteedOpaque: true,
    });
    runtime.handleMessage({ type: 'FINISH', jobId: 4 });
    expect(responses.filter((r) => r.type === 'COMPLETE')).toHaveLength(1);
    expect(quantizerLifecycle.disposed).toBe(4);
  });
});
