import { describe, expect, it, vi } from 'vitest';
import type { PortraitComposition } from '../../src/types/contracts';
import {
  ALL_EXPORT_FORMATS,
  DEFAULT_JPEG_BACKGROUND_COLOR,
  EXPORT_LIMITS,
  ExportError,
  ExportResourceRegistry,
  IMPLEMENTED_EXPORT_FORMATS,
  compositeRgbaOverSolidBackground,
  computeExportViewportTransform,
  createExportCoordinator,
  createIsolatedExportSurface,
  createJpegExportEncoder,
  createPngExportEncoder,
  detectExportCapabilitiesAsync,
  detectSyncExportCapabilities,
  encodeRgbaToRasterBlob,
  flipRgbaRowsVertical,
  initiateBlobDownload,
  sanitizeDownloadFilename,
  sanitizeExportFilename,
  unpremultiplyRgbaInPlace,
  validateExportRequest,
  type CapabilityProbeEnvironment,
  type ExportCompositionInput,
  type ExportEncoderAdapter,
  type ExportJobSnapshot,
  type ExportRequest,
  type RasterSurfaceFactory,
} from '../../src/engine/export';

function makeComposition(targetCount = 2): PortraitComposition {
  const targets = [];
  for (let i = 0; i < targetCount; i += 1) {
    targets.push({
      id: i + 1,
      char: i % 2 === 0 ? 'A' : 'B',
      glyphIndex: i,
      targetX: i === 0 ? -0.2 : 0.2,
      targetY: i === 0 ? -0.25 : 0.25,
      colorR: i === 0 ? 1 : 0.2,
      colorG: i === 0 ? 0.25 : 0.85,
      colorB: i === 0 ? 0.25 : 0.9,
      targetAlpha: 1,
      targetSize: 0.08,
      targetRotation: 0,
      priority: 0 as const,
    });
  }
  return {
    generationId: 11,
    seed: 42,
    aspectRatio: 1,
    widthNorm: 1,
    heightNorm: 1,
    uniqueGraphemes: ['A', 'B'],
    targets,
  };
}

function makeCompositionInput(targetCount = 2): ExportCompositionInput {
  return {
    composition: makeComposition(targetCount),
    qualityTier: 'HIGH',
    fontFamily: 'Inter',
    fontWeight: 600,
    uniqueGraphemes: ['A', 'B'],
  };
}

function baseRequest(overrides: Partial<ExportRequest> = {}): ExportRequest {
  return {
    format: 'PNG',
    widthPx: 800,
    heightPx: 800,
    background: { mode: 'solid', hexColor: '#07080B' },
    animated: false,
    ...overrides,
  };
}

describe('Phase 8.1 Export Validation Matrix', () => {
  it('accepts valid static and animated export requests across all formats', () => {
    const validPng = validateExportRequest(
      baseRequest({
        format: 'PNG',
        background: { mode: 'transparent' },
        quality: 0.9,
        filename: 'my-portrait.png',
      }),
    );
    expect(validPng.normalizedFilename).toBe('my-portrait.png');
    expect(validPng.geometry.pixelCount).toBe(640_000);
    expect(validPng.geometry.rgbaByteLength).toBe(2_560_000);

    const validWebm = validateExportRequest(
      baseRequest({
        format: 'WEBM',
        widthPx: 1280,
        heightPx: 720,
        animated: true,
        formatOptions: { video: { fps: 30, bitrateBps: 4_000_000 } },
      }),
    );
    expect(validWebm.normalizedFilename).toBe('numora-portrait.webm');
  });

  it('enforces P8.1-F03 quality, GIF FPS/color, and video bitrate boundaries plus P8.1-F04 filename rules', () => {
    expect(() => validateExportRequest(baseRequest({ quality: 0.009 }))).toThrow(ExportError);
    expect(validateExportRequest(baseRequest({ quality: 0.01 })).request.quality).toBe(0.01);
    expect(validateExportRequest(baseRequest({ quality: 0.049 })).request.quality).toBe(0.049);
    expect(validateExportRequest(baseRequest({ quality: 0.05 })).request.quality).toBe(0.05);
    expect(validateExportRequest(baseRequest({ quality: 1 })).request.quality).toBe(1);
    expect(() => validateExportRequest(baseRequest({ quality: 1.001 }))).toThrow(ExportError);

    expect(() =>
      validateExportRequest(
        baseRequest({ format: 'GIF', animated: true, formatOptions: { gif: { fps: 0 } } }),
      ),
    ).toThrow(ExportError);
    expect(() =>
      validateExportRequest(
        baseRequest({ format: 'GIF', animated: true, formatOptions: { gif: { fps: 31 } } }),
      ),
    ).toThrow(ExportError);
    expect(
      validateExportRequest(
        baseRequest({
          format: 'GIF',
          animated: true,
          formatOptions: { gif: { fps: 1, maxColors: 2 } },
        }),
      ).request.formatOptions?.gif,
    ).toEqual({ fps: 1, maxColors: 2 });
    expect(
      validateExportRequest(
        baseRequest({
          format: 'GIF',
          animated: true,
          formatOptions: { gif: { fps: 30, maxColors: 256 } },
        }),
      ).request.formatOptions?.gif,
    ).toEqual({ fps: 30, maxColors: 256 });
    expect(() =>
      validateExportRequest(
        baseRequest({ format: 'GIF', animated: true, formatOptions: { gif: { maxColors: 1 } } }),
      ),
    ).toThrow(ExportError);
    expect(() =>
      validateExportRequest(
        baseRequest({ format: 'GIF', animated: true, formatOptions: { gif: { maxColors: 257 } } }),
      ),
    ).toThrow(ExportError);

    expect(() =>
      validateExportRequest(
        baseRequest({
          format: 'WEBM',
          animated: true,
          formatOptions: { video: { bitrateBps: 0 } },
        }),
      ),
    ).toThrow(ExportError);
    expect(() =>
      validateExportRequest(
        baseRequest({
          format: 'WEBM',
          animated: true,
          formatOptions: { video: { bitrateBps: 100_000_001 } },
        }),
      ),
    ).toThrow(ExportError);
    expect(
      validateExportRequest(
        baseRequest({
          format: 'WEBM',
          animated: true,
          formatOptions: { video: { bitrateBps: 100_000_000 } },
        }),
      ).request.formatOptions?.video?.bitrateBps,
    ).toBe(100_000_000);

    // P8.1-F04 filename normalization & JPEG .jpg canonical consistency
    for (const edgeStem of ['', '   ', '....', '---', '   ....   ', '- - -', 'CON.png', 'LPT9']) {
      expect(sanitizeExportFilename(edgeStem, 'PNG')).toBe('numora-portrait.png');
      expect(sanitizeDownloadFilename(edgeStem, 'JPEG')).toBe('numora-portrait.jpg');
    }
    expect(sanitizeExportFilename('  .my portrait.jpeg.jpg  ', 'JPEG')).toBe('my-portrait.jpg');
    expect(sanitizeExportFilename('a.png.png', 'PNG')).toBe('a.png');
    expect(sanitizeExportFilename('портрет-🎨.png', 'PNG')).toBe('портрет-🎨.png');
    expect(
      validateExportRequest(baseRequest({ format: 'JPEG', filename: 'shot.jpeg' }))
        .normalizedFilename,
    ).toBe('shot.jpg');
    expect(sanitizeDownloadFilename('shot.jpeg', 'JPEG')).toBe('shot.jpg');
    expect(validateExportRequest(baseRequest({ filename: '   ' })).normalizedFilename).toBe(
      'numora-portrait.png',
    );
  });

  it('rejects malformed dimensions, overflow limits, invalid backgrounds, JPEG transparency, and traversal names', () => {
    const invalidCases: Array<[ExportRequest, string]> = [
      [{ ...baseRequest(), format: 'BMP' as never }, 'UNSUPPORTED_FORMAT'],
      [baseRequest({ widthPx: 0, heightPx: 640 }), 'INVALID_REQUEST'],
      [baseRequest({ widthPx: -10, heightPx: 640 }), 'INVALID_REQUEST'],
      [baseRequest({ widthPx: 100.5, heightPx: 640 }), 'INVALID_REQUEST'],
      [baseRequest({ widthPx: Number.NaN, heightPx: 640 }), 'INVALID_REQUEST'],
      [baseRequest({ widthPx: Number.POSITIVE_INFINITY, heightPx: 640 }), 'INVALID_REQUEST'],
      [
        baseRequest({ widthPx: EXPORT_LIMITS.maxStaticEdgePx + 1, heightPx: 64 }),
        'DIMENSION_EXCEEDED',
      ],
      [baseRequest({ widthPx: 6000, heightPx: 6000 }), 'DIMENSION_EXCEEDED'],
      [
        baseRequest({
          format: 'WEBM',
          animated: true,
          widthPx: 2560,
          heightPx: 1440,
        }),
        'DIMENSION_EXCEEDED',
      ],
      [baseRequest({ format: 'JPEG', background: { mode: 'transparent' } }), 'INVALID_REQUEST'],
      [baseRequest({ background: { mode: 'solid', hexColor: 'not-a-hex' } }), 'INVALID_REQUEST'],
      [baseRequest({ quality: 0 }), 'INVALID_REQUEST'],
      [baseRequest({ quality: 1.5 }), 'INVALID_REQUEST'],
      [baseRequest({ quality: Number.NaN }), 'INVALID_REQUEST'],
      [baseRequest({ animated: true, format: 'PNG' }), 'INVALID_REQUEST'],
      [baseRequest({ animated: false, format: 'MP4' }), 'INVALID_REQUEST'],
      [baseRequest({ elapsedMs: -1 }), 'INVALID_REQUEST'],
      [baseRequest({ elapsedMs: 6501 }), 'INVALID_REQUEST'],
      [baseRequest({ filename: '../secret.png' }), 'INVALID_REQUEST'],
      [baseRequest({ filename: 'a\\b.png' }), 'INVALID_REQUEST'],
    ];

    for (const [req, expectedCode] of invalidCases) {
      let thrown: unknown = null;
      try {
        validateExportRequest(req);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(ExportError);
      expect((thrown as ExportError).code).toBe(expectedCode);
    }
  });
});

describe('Phase 8.1 Export Coordinator Lifecycle', () => {
  it('enforces single active job, monotonic IDs, adapter encoding, progress bounds, and resource cleanup', async () => {
    let releaseFirstJob!: () => void;
    const blockFirstJob = new Promise<void>((resolve) => {
      releaseFirstJob = resolve;
    });

    const disposerSpy = vi.fn();
    const adapter: ExportEncoderAdapter = {
      format: 'PNG',
      async encode(ctx) {
        ctx.resources.registerDisposer(disposerSpy);
        ctx.onProgress(1, 2, 'Halfway...');
        await blockFirstJob;
        return {
          blob: new Blob(['png-bytes'], { type: 'image/png' }),
          mimeType: 'image/png',
          filename: 'portrait-final.png',
        };
      },
    };

    const coordinator = createExportCoordinator({ encoders: [adapter] });
    const snapshots: ExportJobSnapshot[] = [];
    const unsubscribe = coordinator.subscribe((s) => snapshots.push(s));

    const input = makeCompositionInput(2);
    const firstPromise = coordinator.startExport(baseRequest({ format: 'PNG' }), input);

    // Concurrent export must fail synchronously/immediately while first job is in flight
    await expect(
      coordinator.startExport(baseRequest({ format: 'PNG' }), input),
    ).rejects.toMatchObject({ code: 'CONCURRENT_EXPORT' });

    releaseFirstJob();
    const result = await firstPromise;

    expect(result.jobId).toBe(1);
    expect(result.filename).toBe('portrait-final.png');
    expect(result.byteSize).toBeGreaterThan(0);
    expect(disposerSpy).toHaveBeenCalledTimes(1);
    expect(coordinator.getSnapshot().status).toBe('COMPLETED');
    for (const snap of snapshots) {
      if (snap.progress) {
        expect(snap.progress.percent).toBeGreaterThanOrEqual(0);
        expect(snap.progress.percent).toBeLessThanOrEqual(100);
        expect(Number.isFinite(snap.progress.percent)).toBe(true);
      }
    }

    // Subsequent run uses monotonic jobId === 2 and cleanly rejects empty composition
    await expect(coordinator.startExport(baseRequest(), null)).rejects.toMatchObject({
      code: 'MISSING_COMPOSITION',
    });
    expect(coordinator.getSnapshot()).toMatchObject({
      status: 'ERROR',
      jobId: 2,
      error: { code: 'MISSING_COMPOSITION' },
    });

    unsubscribe();
    coordinator.dispose();
  });

  it('rejects all 6 formats when coordinator encoders are empty', async () => {
    const emptyCoordinator = createExportCoordinator({ encoders: [] });
    const input = makeCompositionInput(2);

    for (const format of ALL_EXPORT_FORMATS) {
      const animated = format === 'WEBM' || format === 'MP4' || format === 'GIF';
      await expect(
        emptyCoordinator.startExport(
          baseRequest({
            format,
            animated,
            widthPx: 320,
            heightPx: 320,
          }),
          input,
        ),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
      expect(emptyCoordinator.getSnapshot().status).toBe('ERROR');
    }
    emptyCoordinator.dispose();
  });

  it('cancels active export cleanly via AbortController and discards late completion', async () => {
    const abortedSignalObserved = vi.fn();
    const cleanupOnCancelSpy = vi.fn();
    let resolveBlockedEncode!: () => void;
    const blockedEncode = new Promise<void>((resolve) => {
      resolveBlockedEncode = resolve;
    });

    const adapter: ExportEncoderAdapter = {
      format: 'PNG',
      async encode(ctx) {
        ctx.resources.registerDisposer(cleanupOnCancelSpy);
        ctx.signal.addEventListener('abort', () => abortedSignalObserved());
        await blockedEncode;
        return {
          blob: new Blob(['late-data'], { type: 'image/png' }),
          mimeType: 'image/png',
        };
      },
    };

    const coordinator = createExportCoordinator({ encoders: [adapter] });
    const exportPromise = coordinator.startExport(
      baseRequest({ format: 'PNG' }),
      makeCompositionInput(2),
    );

    expect(coordinator.cancelCurrentExport()).toBe(true);
    expect(coordinator.getSnapshot().status).toBe('CANCELLED');
    expect(abortedSignalObserved).toHaveBeenCalledTimes(1);
    expect(cleanupOnCancelSpy).toHaveBeenCalledTimes(1);

    resolveBlockedEncode();
    await expect(exportPromise).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(coordinator.getSnapshot().status).toBe('CANCELLED');
    expect(coordinator.getSnapshot().result).toBeNull();

    // Post-dispose calls reject cleanly
    coordinator.dispose();
    await expect(
      coordinator.startExport(baseRequest(), makeCompositionInput(2)),
    ).rejects.toMatchObject({
      code: 'DISPOSED',
    });
  });

  it('P8.1-F05 rejects empty, masquerading, mismatched-MIME, and rejected adapter outputs without reaching COMPLETED', async () => {
    const emptyCleanupSpy = vi.fn();
    const coordEmpty = createExportCoordinator({
      encoders: [
        {
          format: 'PNG',
          async encode(ctx) {
            ctx.resources.registerDisposer(emptyCleanupSpy);
            return { blob: new Blob([], { type: 'image/png' }), mimeType: 'image/png' };
          },
        },
      ],
    });
    await expect(
      coordEmpty.startExport(baseRequest({ format: 'PNG' }), makeCompositionInput(2)),
    ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });
    expect(coordEmpty.getSnapshot().status).toBe('ERROR');
    expect(coordEmpty.getSnapshot().result).toBeNull();
    expect(emptyCleanupSpy).toHaveBeenCalledTimes(1);
    coordEmpty.dispose();

    const coordFakeBlob = createExportCoordinator({
      encoders: [
        {
          format: 'PNG',
          async encode() {
            return {
              blob: { size: 128, type: 'image/png' } as unknown as Blob,
              mimeType: 'image/png',
            };
          },
        },
      ],
    });
    await expect(
      coordFakeBlob.startExport(baseRequest({ format: 'PNG' }), makeCompositionInput(2)),
    ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });
    expect(coordFakeBlob.getSnapshot().status).toBe('ERROR');
    coordFakeBlob.dispose();

    const coordWrongMime = createExportCoordinator({
      encoders: [
        {
          format: 'PNG',
          async encode() {
            return {
              blob: new Blob(['<svg/>'], { type: 'image/svg+xml' }),
              mimeType: 'image/svg+xml',
            };
          },
        },
      ],
    });
    await expect(
      coordWrongMime.startExport(baseRequest({ format: 'PNG' }), makeCompositionInput(2)),
    ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });
    coordWrongMime.dispose();

    const coordReject = createExportCoordinator({
      encoders: [
        {
          format: 'PNG',
          async encode() {
            throw new Error('encoder exploded');
          },
        },
      ],
    });
    await expect(
      coordReject.startExport(baseRequest({ format: 'PNG' }), makeCompositionInput(2)),
    ).rejects.toMatchObject({ code: 'UNKNOWN', message: 'encoder exploded' });
    expect(coordReject.getSnapshot().status).toBe('ERROR');
    coordReject.dispose();
  });
});

describe('Phase 8.1 Browser Capability Detection Matrix', () => {
  it('separates API presence, real codec support, and unimplemented P8.2+ exporters without fake green flags', async () => {
    const mockEnv: CapabilityProbeEnvironment = {
      hasDocument: true,
      createCanvas: () => ({
        getContext: (id: string) => {
          if (id === 'webgl2') {
            return { getExtension: () => ({ loseContext: vi.fn() }) };
          }
          if (id === '2d') {
            return {};
          }
          return null;
        },
        toBlob: () => undefined,
      }),
      mediaRecorderClass: {
        isTypeSupported: (mime) => mime.includes('vp8'),
      },
      videoEncoderClass: {
        isConfigSupported: async (cfg) => ({
          supported: cfg.codec === 'vp8',
        }),
      },
      blobCtor: Blob,
      urlClass: { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined },
    };

    const defaultCaps = await detectExportCapabilitiesAsync(mockEnv);
    expect(defaultCaps.browserApis.webgl2).toBe(true);
    expect(defaultCaps.codecs.mediaRecorderWebmVp8).toBe(true);
    expect(defaultCaps.codecs.mediaRecorderMp4Avc).toBe(false);
    expect(defaultCaps.codecs.webCodecsVp8).toBe(true);
    expect(defaultCaps.codecs.webCodecsAvc).toBe(false);

    // Phase 8.4 capability matrix: all 6 formats registered; usable depends on runtime browser codecs
    expect(IMPLEMENTED_EXPORT_FORMATS).toEqual(['PNG', 'JPEG', 'SVG', 'WEBM', 'MP4', 'GIF']);
    for (const fmt of ALL_EXPORT_FORMATS) {
      expect(defaultCaps.formats[fmt].exporterImplemented).toBe(true);
    }
    expect(defaultCaps.formats.PNG.usable).toBe(true);
    expect(defaultCaps.formats.JPEG.usable).toBe(true);
    expect(defaultCaps.formats.SVG.usable).toBe(true);
    expect(defaultCaps.formats.WEBM.codecSupported).toBe(true);
    expect(defaultCaps.formats.WEBM.usable).toBe(true);
    expect(defaultCaps.formats.MP4.codecSupported).toBe(false);
    expect(defaultCaps.formats.MP4.usable).toBe(false);
    expect(defaultCaps.formats.GIF.codecSupported).toBe(true);
    expect(defaultCaps.formats.GIF.usable).toBe(true);

    // Explicit empty implemented list disables all formats cleanly
    const noEncodersCaps = await detectExportCapabilitiesAsync(mockEnv, []);
    for (const fmt of ALL_EXPORT_FORMATS) {
      expect(noEncodersCaps.formats[fmt].exporterImplemented).toBe(false);
      expect(noEncodersCaps.formats[fmt].usable).toBe(false);
    }

    // Missing MediaRecorder & WebCodecs environment reports video unavailable cleanly
    const strippedEnv: CapabilityProbeEnvironment = {
      hasDocument: false,
      blobCtor: Blob,
      urlClass: { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined },
    };
    const strippedCaps = detectSyncExportCapabilities(strippedEnv);
    expect(strippedCaps.formats.PNG.apiAvailable).toBe(false);
    expect(strippedCaps.formats.WEBM.apiAvailable).toBe(false);
    expect(strippedCaps.formats.MP4.apiAvailable).toBe(false);
  });

  it('P8.1-F02 isolates WebGL2 and Canvas2D probes on independent canvases and never synthesizes untested MIME strings', async () => {
    // 1. HTML5-compliant single-canvas mock WITHOUT OffscreenCanvas: separate canvases allow both to pass
    const specCreateCanvas = () => {
      let lockedMode: string | null = null;
      return {
        getContext: (id: string) => {
          if (lockedMode !== null && lockedMode !== id) {
            return null;
          }
          if (id === 'webgl2') {
            lockedMode = 'webgl2';
            return { getExtension: () => ({ loseContext: vi.fn() }) };
          }
          if (id === '2d') {
            lockedMode = '2d';
            return {};
          }
          return null;
        },
        toBlob: () => undefined,
      };
    };

    const capsBoth = await detectExportCapabilitiesAsync({
      hasDocument: true,
      createCanvas: specCreateCanvas,
      blobCtor: Blob,
      urlClass: { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined },
    });
    expect(capsBoth.browserApis.webgl2).toBe(true);
    expect(capsBoth.browserApis.canvas2d).toBe(true);

    // 2. WebGL2 throws -> Canvas2D probe still succeeds cleanly
    const glThrowsCaps = detectSyncExportCapabilities({
      hasDocument: true,
      createCanvas: () => ({
        getContext: (id: string) => {
          if (id === 'webgl2') throw new Error('webgl2 blocked');
          if (id === '2d') return {};
          return null;
        },
        toBlob: () => undefined,
      }),
      blobCtor: Blob,
      urlClass: { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined },
    });
    expect(glThrowsCaps.browserApis.webgl2).toBe(false);
    expect(glThrowsCaps.browserApis.canvas2d).toBe(true);

    // 3. Canvas2D throws -> WebGL2 probe still succeeds cleanly
    const c2dThrowsCaps = detectSyncExportCapabilities({
      hasDocument: true,
      createCanvas: () => ({
        getContext: (id: string) => {
          if (id === 'webgl2') return { getExtension: () => ({ loseContext: vi.fn() }) };
          if (id === '2d') throw new Error('2d blocked');
          return null;
        },
        toBlob: () => undefined,
      }),
      blobCtor: Blob,
      urlClass: { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined },
    });
    expect(c2dThrowsCaps.browserApis.webgl2).toBe(true);
    expect(c2dThrowsCaps.browserApis.canvas2d).toBe(false);

    // 4. Both throw + MediaRecorder supports only exact MP4 string -> untested 'h264' variant NOT leaked
    const selectiveCaps = await detectExportCapabilitiesAsync({
      hasDocument: true,
      createCanvas: () => ({
        getContext: () => {
          throw new Error('blocked');
        },
      }),
      mediaRecorderClass: {
        isTypeSupported: (mime) => mime === 'video/mp4;codecs=avc1.42E01E',
      },
      videoEncoderClass: {
        isConfigSupported: async () => {
          throw new DOMException('NotSupportedError');
        },
      },
      blobCtor: Blob,
      urlClass: { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined },
    });
    expect(selectiveCaps.browserApis.webgl2).toBe(false);
    expect(selectiveCaps.browserApis.canvas2d).toBe(false);
    expect(selectiveCaps.formats.MP4.supportedMimeTypes).toEqual(['video/mp4;codecs=avc1.42E01E']);
    expect(selectiveCaps.formats.MP4.supportedMimeTypes).not.toContain('video/mp4;codecs=h264');
    expect(selectiveCaps.formats.WEBM.supportedMimeTypes).toEqual([]);
    expect(selectiveCaps.codecs.webCodecsVp8).toBe(false);
    expect(selectiveCaps.formats.MP4.usable).toBe(false);
  });
});

describe('Phase 8.1 Resource Registry & Download Sanitization', () => {
  it('releases WebGL resources, canvases, ImageBitmaps, and ObjectURLs in LIFO idempotent order', () => {
    const events: string[] = [];
    const fakeGl = {
      isContextLost: () => false,
      getExtension: () => ({ loseContext: () => events.push('loseContext') }),
      deleteTexture: () => events.push('deleteTexture'),
      deleteBuffer: () => events.push('deleteBuffer'),
      deleteVertexArray: () => events.push('deleteVertexArray'),
      deleteFramebuffer: () => events.push('deleteFramebuffer'),
      deleteProgram: () => events.push('deleteProgram'),
    } as unknown as WebGL2RenderingContext;

    const fakeCanvas = {
      width: 640,
      height: 480,
      remove: () => events.push('removeCanvas'),
    } as unknown as HTMLCanvasElement;

    const fakeBitmap = { close: () => events.push('closeBitmap') } as unknown as ImageBitmap;

    const registry = new ExportResourceRegistry();
    registry.registerCanvas(fakeCanvas);
    registry.registerWebGLContext(fakeGl);
    registry.registerWebGLProgram(fakeGl, {} as WebGLProgram);
    registry.registerWebGLTexture(fakeGl, {} as WebGLTexture);
    registry.registerWebGLBuffer(fakeGl, {} as WebGLBuffer);
    registry.registerWebGLVertexArray(fakeGl, {} as WebGLVertexArrayObject);
    registry.registerWebGLFramebuffer(fakeGl, {} as WebGLFramebuffer);
    registry.registerImageBitmap(fakeBitmap);
    registry.registerObjectUrl('blob:numora/123');

    registry.releaseAll();
    expect(registry.isReleased()).toBe(true);
    expect(fakeCanvas.width).toBe(0);
    expect(fakeCanvas.height).toBe(0);
    expect(events[0]).toBe('closeBitmap');
    expect(events[events.length - 1]).toBe('removeCanvas');

    // Second releaseAll is a safe no-op
    registry.releaseAll();
    expect(events.filter((e) => e === 'deleteTexture').length).toBe(1);
  });

  it('sanitizes download filenames without duplicate extensions and revokes ObjectURL cleanly', () => {
    expect(sanitizeDownloadFilename('my-art.png', 'PNG')).toBe('my-art.png');
    expect(sanitizeDownloadFilename('my-art.jpeg', 'JPEG')).toBe('my-art.jpg');
    expect(sanitizeDownloadFilename('CON', 'PNG')).toBe('numora-portrait.png');
    expect(sanitizeDownloadFilename(undefined, 'WEBM')).toBe('numora-portrait.webm');

    const revokedUrls: string[] = [];
    const triggered: Array<{ url: string; filename: string }> = [];
    const blob = new Blob(['test-payload'], { type: 'image/png' });

    const receipt = initiateBlobDownload(blob, 'PNG', 'export-test.png', {
      revokeDelayMs: 0,
      urlApi: {
        createObjectURL: () => 'blob:numora/test-asset',
        revokeObjectURL: (url) => revokedUrls.push(url),
      },
      anchorTrigger: (url, filename) => {
        triggered.push({ url, filename });
      },
    });

    expect(receipt.filename).toBe('export-test.png');
    expect(receipt.objectUrlRevoked).toBe(true);
    expect(triggered).toEqual([{ url: 'blob:numora/test-asset', filename: 'export-test.png' }]);
    expect(revokedUrls).toEqual(['blob:numora/test-asset']);
  });

  it('P8.1-F05 keeps download ObjectURL alive past immediate registry.releaseAll() and revokes exactly once on timer or failure', () => {
    vi.useFakeTimers();
    try {
      const revokedUrls: string[] = [];
      const registry = new ExportResourceRegistry();
      const renderCleanup = vi.fn();
      registry.registerDisposer(renderCleanup);

      let nextId = 0;
      const receipt1 = initiateBlobDownload(
        new Blob(['img-1'], { type: 'image/png' }),
        'PNG',
        'one.png',
        {
          revokeDelayMs: 1000,
          resourceRegistry: registry,
          urlApi: {
            createObjectURL: () => `blob:numora/url-${++nextId}`,
            revokeObjectURL: (url) => revokedUrls.push(url),
          },
          anchorTrigger: () => undefined,
        },
      );

      // Immediate cleanup of render resources must NOT revoke the active download ObjectURL prematurely
      registry.releaseAll();
      expect(renderCleanup).toHaveBeenCalledTimes(1);
      expect(revokedUrls).toEqual([]);

      // Repeated manual revoke before/after timer only revokes once
      vi.advanceTimersByTime(999);
      expect(revokedUrls).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(revokedUrls).toEqual(['blob:numora/url-1']);
      receipt1.revoke();
      receipt1.revoke();
      expect(revokedUrls).toEqual(['blob:numora/url-1']);

      // Trigger failure revokes synchronously and throws DOWNLOAD_FAILED cleanly
      expect(() =>
        initiateBlobDownload(new Blob(['img-2'], { type: 'image/png' }), 'PNG', 'two.png', {
          revokeDelayMs: 1000,
          urlApi: {
            createObjectURL: () => `blob:numora/url-${++nextId}`,
            revokeObjectURL: (url) => revokedUrls.push(url),
          },
          anchorTrigger: () => {
            throw new Error('blocked');
          },
        }),
      ).toThrow(ExportError);
      expect(revokedUrls).toEqual(['blob:numora/url-1', 'blob:numora/url-2']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Phase 8.1 Export Orientation, Alpha Unpremultiplication, and Immutability', () => {
  it('flips WebGL bottom-to-top rows and unpremultiplies straight RGBA accurately', () => {
    // 2x2 image: bottom row=[Red semi-transparent, Green opaque], top row=[Blue opaque, Transparent]
    const bottomToTop = new Uint8Array([
      128, 0, 0, 128, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0,
    ]);
    const flipped = flipRgbaRowsVertical(bottomToTop, 2, 2);
    unpremultiplyRgbaInPlace(flipped);

    // Top-left is now Blue opaque
    expect(Array.from(flipped.subarray(0, 4))).toEqual([0, 0, 255, 255]);
    // Top-right is now zeroed transparent
    expect(Array.from(flipped.subarray(4, 8))).toEqual([0, 0, 0, 0]);
    // Bottom-left unpremultiplies (128 with a=128 -> ~255)
    expect(flipped[8]).toBe(255);
    expect(flipped[9]).toBe(0);
    expect(flipped[10]).toBe(0);
    expect(flipped[11]).toBe(128);
    // Bottom-right stays Green opaque
    expect(Array.from(flipped.subarray(12, 16))).toEqual([0, 255, 0, 255]);
  });

  it('uses canonical fitCoverage = 1.0 transform and rejects headless environments cleanly without mutating composition', async () => {
    const transform = computeExportViewportTransform({
      widthNorm: 0.75,
      heightNorm: 1,
      widthPx: 1200,
      heightPx: 1600,
    });
    expect(transform.backingWidthPx).toBe(1200);
    expect(transform.backingHeightPx).toBe(1600);
    expect(Math.abs(transform.offsetX)).toBe(0);
    expect(Math.abs(transform.offsetY)).toBe(0);

    const input = makeCompositionInput(2);
    const snapshotBefore = JSON.stringify(input);

    // In Node headless test environment without DOM/OffscreenCanvas, surface acquisition fails cleanly
    await expect(
      createIsolatedExportSurface(input, {
        widthPx: 64,
        heightPx: 64,
        background: { mode: 'transparent' },
      }),
    ).rejects.toMatchObject({ code: 'CANVAS_CREATION_FAILED' });

    expect(JSON.stringify(input)).toBe(snapshotBefore);
  });
});

describe('Phase 8.2 PNG & JPEG Binary Raster Encoders', () => {
  function createMockSurfaceFactory(options?: {
    readonly blobResult?: Blob | null | undefined;
    readonly throwOnPut?: boolean | undefined;
    readonly throwOnEncode?: boolean | undefined;
    readonly onEncode?:
      | ((mimeType: string, quality: number | undefined, rgba: Uint8ClampedArray) => void)
      | undefined;
    readonly onRelease?: (() => void) | undefined;
  }): RasterSurfaceFactory {
    return (widthPx, heightPx) => {
      let lastPut: Uint8ClampedArray | null = null;
      const fakeCanvas = {
        width: widthPx,
        height: heightPx,
        remove: vi.fn(),
      } as unknown as HTMLCanvasElement;
      return {
        canvas: fakeCanvas,
        ctx: {
          putImageData(imgData) {
            if (options?.throwOnPut) {
              throw new Error('putImageData OOM');
            }
            lastPut = new Uint8ClampedArray(imgData.data);
          },
          createImageData: (w, h) =>
            ({
              width: w,
              height: h,
              data: new Uint8ClampedArray(w * h * 4),
              colorSpace: 'srgb',
            }) as ImageData,
        },
        async encodeToBlob(mimeType, quality) {
          options?.onEncode?.(mimeType, quality, lastPut ?? new Uint8ClampedArray(0));
          if (options?.throwOnEncode) {
            throw new Error('encode rejected');
          }
          if (options && 'blobResult' in options) {
            return options.blobResult ?? null;
          }
          return new Blob(['encoded-raster-bytes'], { type: mimeType });
        },
        release() {
          fakeCanvas.width = 0;
          fakeCanvas.height = 0;
          options?.onRelease?.();
        },
      };
    };
  }

  it('composites fully transparent, semi-transparent, and opaque pixels cleanly over explicit and default backgrounds', () => {
    // 4 pixels: transparent (a=0), semi-transparent white (a=128), opaque coral (a=255), low-alpha blue (a=51)
    const src = new Uint8ClampedArray([
      250, 10, 10, 0, 255, 255, 255, 128, 220, 80, 40, 255, 0, 100, 255, 51,
    ]);

    // Default background #07080B -> (7, 8, 11)
    expect(DEFAULT_JPEG_BACKGROUND_COLOR).toBe('#07080B');
    const compDefault = compositeRgbaOverSolidBackground(src, DEFAULT_JPEG_BACKGROUND_COLOR, {
      inPlace: false,
    });
    // Non-mutating copy left src untouched
    expect(src[3]).toBe(0);
    // Pixel 0 (transparent): exact obsidian background, never accidental #000000 black
    expect(Array.from(compDefault.subarray(0, 4))).toEqual([7, 8, 11, 255]);
    // Pixel 1 (semi-transparent white over #07080B)
    expect(compDefault[4]).toBe(Math.round((255 * 128 + 7 * 127) / 255));
    expect(compDefault[7]).toBe(255);
    // Pixel 2 (opaque) preserved identically
    expect(Array.from(compDefault.subarray(8, 12))).toEqual([220, 80, 40, 255]);

    // Non-white custom background #204080 -> (32, 64, 128)
    const compCustom = compositeRgbaOverSolidBackground(src, '#204080', { inPlace: true });
    expect(Array.from(compCustom.subarray(0, 4))).toEqual([32, 64, 128, 255]);
    expect(compCustom[12]).toBe(Math.round((0 * 51 + 32 * 204) / 255));
    expect(compCustom[13]).toBe(Math.round((100 * 51 + 64 * 204) / 255));
    expect(compCustom[14]).toBe(Math.round((255 * 51 + 128 * 204) / 255));
    expect(compCustom[15]).toBe(255);
  });

  it('encodes lossless PNG with preserved alpha/RGB, quality independence, and resource cleanup', async () => {
    const encodedCalls: Array<{ mime: string; quality: number | undefined; firstAlpha: number }> =
      [];
    const releaseSpy = vi.fn();
    const factory = createMockSurfaceFactory({
      onEncode: (mime, quality, pixels) => {
        encodedCalls.push({ mime, quality, firstAlpha: pixels[3] ?? -1 });
      },
      onRelease: releaseSpy,
    });

    const pngEncoder = createPngExportEncoder({ surfaceFactory: factory });
    const registry = new ExportResourceRegistry();
    const controller = new AbortController();
    const progressEvents: string[] = [];

    const rgbaFrame = new Uint8ClampedArray(16 * 16 * 4);
    rgbaFrame.set([
      255,
      0,
      0,
      0, // transparent red
      10,
      200,
      120,
      255, // opaque green-cyan
      0,
      0,
      255,
      128, // semi-transparent blue
      240,
      240,
      240,
      255,
    ]);

    const out = await pngEncoder.encode({
      request: validateExportRequest(
        baseRequest({
          format: 'PNG',
          widthPx: 16,
          heightPx: 16,
          background: { mode: 'transparent' },
          quality: 0.2,
          filename: 'alpha-portrait.png',
        } as ExportRequest),
      ).request,
      compositionInput: makeCompositionInput(2),
      signal: controller.signal,
      resources: registry,
      renderFrameRgba: async () => new Uint8ClampedArray(rgbaFrame),
      onProgress: (_c, _t, txt) => progressEvents.push(txt),
    });

    expect(out.mimeType).toBe('image/png');
    expect(out.blob.type).toBe('image/png');
    expect(out.blob.size).toBeGreaterThan(0);
    // PNG ignores lossy quality and preserves alpha=0 unmodified
    expect(encodedCalls).toEqual([{ mime: 'image/png', quality: undefined, firstAlpha: 0 }]);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    registry.releaseAll();
    expect(progressEvents.length).toBe(3);
  });

  it('encodes JPEG with explicit background compositing and quality forwarding', async () => {
    let seenMime = '';
    let seenQuality: number | undefined;
    let seenPixels: Uint8ClampedArray = new Uint8ClampedArray(0);
    const factory = createMockSurfaceFactory({
      onEncode: (mime, quality, pixels) => {
        seenMime = mime;
        seenQuality = quality;
        seenPixels = pixels;
      },
    });

    const jpegEncoder = createJpegExportEncoder({ surfaceFactory: factory });
    const registry = new ExportResourceRegistry();
    const controller = new AbortController();

    const rgbaFrame = new Uint8ClampedArray(16 * 16 * 4);
    rgbaFrame.set([
      0,
      0,
      0,
      0, // transparent pixel must become #1E3A5F (30, 58, 95)
      255,
      255,
      255,
      255, // opaque white remains white
      200,
      100,
      50,
      128, // semi-transparent blends against #1E3A5F
      0,
      0,
      0,
      255,
    ]);

    const out = await jpegEncoder.encode({
      request: validateExportRequest(
        baseRequest({
          format: 'JPEG',
          widthPx: 16,
          heightPx: 16,
          background: { mode: 'solid', hexColor: '#1E3A5F' },
          quality: 0.77,
          filename: 'solid.jpeg',
        }),
      ).request,
      compositionInput: makeCompositionInput(2),
      signal: controller.signal,
      resources: registry,
      renderFrameRgba: async () => rgbaFrame,
      onProgress: () => undefined,
    });

    expect(out.mimeType).toBe('image/jpeg');
    expect(out.blob.type).toBe('image/jpeg');
    expect(seenMime).toBe('image/jpeg');
    expect(seenQuality).toBeCloseTo(0.77, 5);
    expect(Array.from(seenPixels.subarray(0, 4))).toEqual([30, 58, 95, 255]);
    expect(Array.from(seenPixels.subarray(4, 8))).toEqual([255, 255, 255, 255]);
    expect(seenPixels[11]).toBe(255);
    registry.releaseAll();
  });

  it('rejects null, empty, wrong-MIME Blobs, encoding rejections, missing APIs, and mid-encode cancellation cleanly', async () => {
    const validRgba = new Uint8ClampedArray(16);

    // Null Blob result
    await expect(
      encodeRgbaToRasterBlob({
        rgba: validRgba,
        widthPx: 2,
        heightPx: 2,
        format: 'PNG',
        surfaceFactory: createMockSurfaceFactory({ blobResult: null }),
      }),
    ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });

    // Zero-byte Blob result
    await expect(
      encodeRgbaToRasterBlob({
        rgba: validRgba,
        widthPx: 2,
        heightPx: 2,
        format: 'JPEG',
        surfaceFactory: createMockSurfaceFactory({
          blobResult: new Blob([], { type: 'image/jpeg' }),
        }),
      }),
    ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });

    // Mismatched MIME type from encoder
    await expect(
      encodeRgbaToRasterBlob({
        rgba: validRgba,
        widthPx: 2,
        heightPx: 2,
        format: 'PNG',
        surfaceFactory: createMockSurfaceFactory({
          blobResult: new Blob(['jpeg-bytes'], { type: 'image/jpeg' }),
        }),
      }),
    ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });

    // Encoding promise rejection releases canvas cleanly
    const releaseSpy = vi.fn();
    await expect(
      encodeRgbaToRasterBlob({
        rgba: validRgba,
        widthPx: 2,
        heightPx: 2,
        format: 'JPEG',
        surfaceFactory: createMockSurfaceFactory({ throwOnEncode: true, onRelease: releaseSpy }),
      }),
    ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    // Missing browser surface APIs in headless Node environment
    await expect(
      encodeRgbaToRasterBlob({
        rgba: validRgba,
        widthPx: 2,
        heightPx: 2,
        format: 'PNG',
      }),
    ).rejects.toMatchObject({ code: 'CANVAS_CREATION_FAILED' });

    // Mid-encode abort triggers CANCELLED cleanly
    const ac = new AbortController();
    ac.abort();
    await expect(
      encodeRgbaToRasterBlob({
        rgba: validRgba,
        widthPx: 2,
        heightPx: 2,
        format: 'PNG',
        signal: ac.signal,
        surfaceFactory: createMockSurfaceFactory(),
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });

    // Coordinator integration with injected Phase 8.2 encoders reaching COMPLETED only on valid Blob
    const coordinator = createExportCoordinator({
      encoders: [
        createPngExportEncoder({ surfaceFactory: createMockSurfaceFactory() }),
        createJpegExportEncoder({ surfaceFactory: createMockSurfaceFactory() }),
      ],
    });
    const caps = await coordinator.getCapabilities();
    expect(caps.formats.PNG.exporterImplemented).toBe(true);
    expect(caps.formats.JPEG.exporterImplemented).toBe(true);
    expect(caps.formats.SVG.exporterImplemented).toBe(false);
    coordinator.dispose();
  });

  it('normalizes aborted non-ExportError inner failures to CANCELLED on ExportCoordinator', async () => {
    const abortCoord = createExportCoordinator({
      encoders: [
        {
          format: 'PNG',
          async encode(ctx) {
            await Promise.resolve();
            if (ctx.signal.aborted) {
              throw new Error('Inner atlas/surface worker aborted');
            }
            return { blob: new Blob(['ok'], { type: 'image/png' }), mimeType: 'image/png' };
          },
        },
      ],
    });
    const pending = abortCoord.startExport(baseRequest({ format: 'PNG' }), makeCompositionInput(2));
    expect(abortCoord.cancelCurrentExport()).toBe(true);
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(abortCoord.getSnapshot().status).toBe('CANCELLED');
    abortCoord.dispose();
  });
});
