import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  DEFAULT_BACKGROUND_COLOR,
  type GlyphPriority,
  type PortraitComposition,
} from '../../src/types/contracts';
import {
  ALL_EXPORT_FORMATS,
  CONTROLLED_VIDEO_FPS,
  DEFAULT_GIF_FPS,
  DEFAULT_VIDEO_FPS,
  ExportError,
  IMPLEMENTED_EXPORT_FORMATS,
  MP4_AVC_CODEC_PROFILES,
  buildAnimationFrameSchedule,
  createExportCoordinator,
  createGifExportEncoder,
  createMp4ExportEncoder,
  createWebmExportEncoder,
  detectExportCapabilitiesAsync,
  ensureAnimatedCompositionTrajectories,
  hasValidEbmlWebmHeader,
  hasValidMp4ContainerBoxes,
  patchWebmSegmentDurationMs,
  resolveAnimationFps,
  validateExportRequest,
  waitForPacedFrameInterval,
  type CapabilityProbeEnvironment,
  type ExportCompositionInput,
  type ExportRequest,
} from '../../src/engine/export';

function makeComposition(targetCount = 6, seed = 42): PortraitComposition {
  const uniqueGraphemes = ['A', 'B', 'C', 'D', 'E', 'F'];
  const targets = Array.from({ length: targetCount }, (_, i) => ({
    id: i + 1,
    char: String.fromCharCode(65 + (i % 6)),
    glyphIndex: i % 6,
    targetX: -0.25 + (i % 3) * 0.25,
    targetY: -0.2 + Math.floor(i / 3) * 0.4,
    colorR: 0.2 + ((i * 37) % 80) / 100,
    colorG: 0.5 + ((i * 19) % 45) / 100,
    colorB: 0.9 - ((i * 13) % 60) / 100,
    targetAlpha: i % 2 === 0 ? 1 : 0.72,
    targetSize: 0.14,
    targetRotation: (i - 2) * 0.12,
    priority: (i % 4) as GlyphPriority,
  }));

  return {
    generationId: seed,
    seed,
    aspectRatio: 1,
    widthNorm: 1,
    heightNorm: 1,
    uniqueGraphemes,
    targets,
  };
}

function makeCompositionInput(targetCount = 6): ExportCompositionInput {
  return {
    composition: makeComposition(targetCount),
    qualityTier: 'MEDIUM',
    fontFamily: 'Space Grotesk',
    fontWeight: 600,
    uniqueGraphemes: ['A', 'B', 'C', 'D', 'E', 'F'],
  };
}

function makeAnimatedRequest(overrides: Partial<ExportRequest> = {}): ExportRequest {
  return {
    format: 'GIF',
    widthPx: 64,
    heightPx: 64,
    background: { mode: 'solid', hexColor: '#0A0D14' },
    quality: 0.9,
    animated: true,
    ...overrides,
  };
}

/** Synthesizes deterministic animated RGBA buffer varying smoothly over 0..6500ms. */
function renderSyntheticAnimatedRgba(
  widthPx: number,
  heightPx: number,
  elapsedMs: number,
  transparentBg: boolean,
): Uint8ClampedArray {
  const bytes = new Uint8ClampedArray(widthPx * heightPx * 4);
  const progress = Math.max(0, Math.min(1, elapsedMs / CANONICAL_ANIMATION_DURATION_MS));
  const dotX = Math.round(progress * (widthPx - 12));
  const dotY = Math.round((1 - progress) * (heightPx - 12));

  for (let y = 0; y < heightPx; y += 1) {
    for (let x = 0; x < widthPx; x += 1) {
      const idx = (y * widthPx + x) * 4;
      const inDot = x >= dotX && x < dotX + 12 && y >= dotY && y < dotY + 12;
      if (inDot) {
        bytes[idx] = Math.round(80 + 170 * progress);
        bytes[idx + 1] = 220;
        bytes[idx + 2] = Math.round(255 - 120 * progress);
        bytes[idx + 3] = 255;
      } else if (transparentBg) {
        bytes[idx] = 0;
        bytes[idx + 1] = 0;
        bytes[idx + 2] = 0;
        bytes[idx + 3] = 0;
      } else {
        bytes[idx] = 10;
        bytes[idx + 1] = 13;
        bytes[idx + 2] = 20;
        bytes[idx + 3] = 255;
      }
    }
  }
  return bytes;
}

/** Parses GIF89a container frames, Graphic Control Extensions, and Netscape loop marker directly from bytes. */
function inspectGifBinary(bytes: Uint8Array): {
  readonly header: string;
  readonly width: number;
  readonly height: number;
  readonly hasNetscapeLoop: boolean;
  readonly frameCount: number;
  readonly totalDelayCs: number;
  readonly transparentFrameCount: number;
  readonly hasTrailer: boolean;
} {
  const header = String.fromCharCode(...bytes.slice(0, 6));
  const width = (bytes[6] ?? 0) | ((bytes[7] ?? 0) << 8);
  const height = (bytes[8] ?? 0) | ((bytes[9] ?? 0) << 8);
  const decoder = new TextDecoder();
  const asciiWindow = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 2048)));
  const hasNetscapeLoop = asciiWindow.includes('NETSCAPE2.0');

  let frameCount = 0;
  let totalDelayCs = 0;
  let transparentFrameCount = 0;

  for (let i = 10; i < bytes.length - 7; i += 1) {
    if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) {
      frameCount += 1;
      const packed = bytes[i + 3] ?? 0;
      if ((packed & 0x01) === 0x01) {
        transparentFrameCount += 1;
      }
      const delayCs = (bytes[i + 4] ?? 0) | ((bytes[i + 5] ?? 0) << 8);
      totalDelayCs += delayCs;
    }
  }

  return {
    header,
    width,
    height,
    hasNetscapeLoop,
    frameCount,
    totalDelayCs,
    transparentFrameCount,
    hasTrailer: bytes[bytes.length - 1] === 0x3b,
  };
}

interface MockWebCodecsHarness {
  readonly encodedTimestampsUs: number[];
  readonly encodedKeyFlags: boolean[];
  readonly createdFrames: number;
  readonly closedFrames: number;
  readonly flushCalls: number;
  readonly encoderCloseCalls: number;
  readonly lastFirstPixelRgba: number[];
}

function installMockWebCodecs(options: {
  readonly supportedCodecs: ReadonlySet<string>;
  readonly emitAvcDescription?: boolean;
}): {
  readonly stats: MockWebCodecsHarness;
  readonly restore: () => void;
} {
  const stats = {
    encodedTimestampsUs: [] as number[],
    encodedKeyFlags: [] as boolean[],
    createdFrames: 0,
    closedFrames: 0,
    flushCalls: 0,
    encoderCloseCalls: 0,
    lastFirstPixelRgba: [] as number[],
  };

  class MockVideoFrame {
    readonly codedWidth: number;
    readonly codedHeight: number;
    readonly timestamp: number;
    readonly duration: number | null;
    closed = false;

    constructor(
      source: AllowSharedBufferSource,
      init: {
        readonly format: string;
        readonly codedWidth: number;
        readonly codedHeight: number;
        readonly timestamp: number;
        readonly duration?: number;
      },
    ) {
      this.codedWidth = init.codedWidth;
      this.codedHeight = init.codedHeight;
      this.timestamp = init.timestamp;
      this.duration = init.duration ?? null;
      stats.createdFrames += 1;
      if (source instanceof Uint8ClampedArray || source instanceof Uint8Array) {
        stats.lastFirstPixelRgba = [source[0] ?? 0, source[1] ?? 0, source[2] ?? 0, source[3] ?? 0];
      }
    }

    close(): void {
      if (!this.closed) {
        this.closed = true;
        stats.closedFrames += 1;
      }
    }
  }

  class MockEncodedVideoChunk {
    readonly type: EncodedVideoChunkType;
    readonly timestamp: number;
    readonly duration: number | null;
    readonly byteLength: number;
    private readonly payload: Uint8Array;

    constructor(init: {
      readonly type: EncodedVideoChunkType;
      readonly timestamp: number;
      readonly duration?: number | undefined;
      readonly data: Uint8Array;
    }) {
      this.type = init.type;
      this.timestamp = init.timestamp;
      this.duration = init.duration ?? null;
      this.payload = init.data;
      this.byteLength = init.data.byteLength;
    }

    copyTo(dest: ArrayBufferView | ArrayBuffer): void {
      const target =
        dest instanceof ArrayBuffer
          ? new Uint8Array(dest)
          : new Uint8Array(dest.buffer, dest.byteOffset, dest.byteLength);
      target.set(this.payload);
    }
  }

  class MockVideoEncoder {
    state: CodecState = 'unconfigured';
    encodeQueueSize = 0;
    private readonly onOutput: EncodedVideoChunkOutputCallback;
    private configuredCodec = '';

    static async isConfigSupported(config: VideoEncoderConfig): Promise<VideoEncoderSupport> {
      const evenWidth = (config.width ?? 0) % 2 === 0;
      const evenHeight = (config.height ?? 0) % 2 === 0;
      const supported =
        options.supportedCodecs.has(config.codec) &&
        (!config.codec.startsWith('avc') || (evenWidth && evenHeight));
      return { supported, config };
    }

    constructor(init: VideoEncoderInit) {
      this.onOutput = init.output;
    }

    configure(config: VideoEncoderConfig): void {
      this.configuredCodec = config.codec;
      this.state = 'configured';
    }

    encode(frame: MockVideoFrame, encodeOpts?: VideoEncoderEncodeOptions): void {
      const isKey = Boolean(encodeOpts?.keyFrame);
      stats.encodedTimestampsUs.push(frame.timestamp);
      stats.encodedKeyFlags.push(isKey);

      const bytePayload = new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x65, 0x88]);
      const chunk = new MockEncodedVideoChunk({
        type: isKey ? 'key' : 'delta',
        timestamp: frame.timestamp,
        duration: frame.duration ?? 0,
        data: bytePayload,
      }) as unknown as EncodedVideoChunk;

      const meta: EncodedVideoChunkMetadata =
        stats.encodedTimestampsUs.length === 1 &&
        options.emitAvcDescription &&
        this.configuredCodec.startsWith('avc')
          ? {
              decoderConfig: {
                codec: this.configuredCodec,
                codedWidth: frame.codedWidth,
                codedHeight: frame.codedHeight,
                description: new Uint8Array([
                  0x01, 0x42, 0xe0, 0x1e, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x42, 0xe0, 0x1e, 0x01,
                  0x00, 0x02, 0x68, 0xce,
                ]),
              },
            }
          : {};

      this.onOutput(chunk, meta);
    }

    async flush(): Promise<void> {
      stats.flushCalls += 1;
    }

    close(): void {
      this.state = 'closed';
      stats.encoderCloseCalls += 1;
    }
  }

  vi.stubGlobal('VideoFrame', MockVideoFrame);
  vi.stubGlobal('EncodedVideoChunk', MockEncodedVideoChunk);
  vi.stubGlobal('VideoEncoder', MockVideoEncoder);

  return {
    stats,
    restore: () => {
      vi.unstubAllGlobals();
    },
  };
}

describe('Phase 8.4 Animation Export Pipeline & Timeline Schedule', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds drift-free canonical 6500ms schedules across 15, 24, 30, and 60 FPS reaching exact COMPLETED endpoint', () => {
    expect(CONTROLLED_VIDEO_FPS).toEqual([15, 24, 30, 60]);
    expect(DEFAULT_VIDEO_FPS).toBe(30);
    expect(DEFAULT_GIF_FPS).toBe(15);

    expect(resolveAnimationFps(makeAnimatedRequest({ format: 'WEBM' }))).toBe(30);
    expect(resolveAnimationFps(makeAnimatedRequest({ format: 'MP4' }))).toBe(30);
    expect(resolveAnimationFps(makeAnimatedRequest({ format: 'GIF' }))).toBe(15);
    expect(
      resolveAnimationFps(
        makeAnimatedRequest({ format: 'WEBM', formatOptions: { video: { fps: 15 } } }),
      ),
    ).toBe(15);

    for (const fps of [15, 24, 30, 60] as const) {
      const schedule = buildAnimationFrameSchedule(fps, CANONICAL_ANIMATION_DURATION_MS);
      const expectedCount = Math.ceil((CANONICAL_ANIMATION_DURATION_MS * fps) / 1000);
      expect(schedule).toHaveLength(expectedCount);
      expect(schedule[0]?.timestampMs).toBe(0);
      expect(schedule[0]?.renderElapsedMs).toBe(0);
      expect(schedule[0]?.stage).toBe('EMPTY');

      const last = schedule[schedule.length - 1]!;
      expect(last.renderElapsedMs).toBe(CANONICAL_ANIMATION_DURATION_MS);
      expect(last.stage).toBe('COMPLETED');

      const totalUs = schedule.reduce((sum, s) => sum + s.durationUs, 0);
      expect(totalUs).toBe(CANONICAL_ANIMATION_DURATION_MS * 1000);

      const totalGifMs = schedule.reduce((sum, s) => sum + s.gifDelayMs, 0);
      expect(totalGifMs).toBe(CANONICAL_ANIMATION_DURATION_MS);

      for (let i = 1; i < schedule.length; i += 1) {
        expect(schedule[i]!.timestampUs).toBeGreaterThan(schedule[i - 1]!.timestampUs);
      }

      const uniqueStages = new Set(schedule.map((s) => s.stage));
      expect(uniqueStages.size).toBe(8);
    }
  });

  it('auto-generates canonical off-viewport trajectories when omitted without mutating caller input', () => {
    const input = makeCompositionInput(5);
    const snapshotBefore = JSON.stringify(input);

    const enriched1 = ensureAnimatedCompositionTrajectories(input, 640, 640);
    const enriched2 = ensureAnimatedCompositionTrajectories(input, 640, 640);

    expect(input.trajectories).toBeUndefined();
    expect(JSON.stringify(input)).toBe(snapshotBefore);
    expect(enriched1.trajectories).toHaveLength(5);
    expect(enriched1.trajectories).toEqual(enriched2.trajectories);

    // Every spawn must genuinely originate outside the canonical viewport
    for (const traj of enriched1.trajectories!) {
      expect(Math.max(Math.abs(traj.spawnX), Math.abs(traj.spawnY))).toBeGreaterThan(0.5);
    }

    // Pre-supplied trajectories matching target length are preserved verbatim
    const preserved = ensureAnimatedCompositionTrajectories(enriched1, 640, 640);
    expect(preserved).toBe(enriched1);
  });

  it('validates video 15/24/30/60 FPS and rejects invalid FPS without breaking Phase 8.1 bounds', () => {
    expect(
      validateExportRequest(
        makeAnimatedRequest({ format: 'MP4', formatOptions: { video: { fps: 15 } } }),
      ).request.formatOptions?.video?.fps,
    ).toBe(15);

    expect(() =>
      validateExportRequest(
        makeAnimatedRequest({ format: 'WEBM', formatOptions: { video: { fps: 12 as never } } }),
      ),
    ).toThrow(ExportError);
  });
});

describe('Phase 8.4 GIF89a Encoder', () => {
  it('encodes valid deterministic looping GIF89a with solid & transparent backgrounds and honors cancellation', async () => {
    const encoder = createGifExportEncoder();
    const request = makeAnimatedRequest({
      format: 'GIF',
      widthPx: 32,
      heightPx: 32,
      formatOptions: { gif: { fps: 15, maxColors: 64 } },
    });

    const controller1 = new AbortController();
    const res1 = await encoder.encode({
      request,
      compositionInput: makeCompositionInput(4),
      signal: controller1.signal,
      resources: {
        registerCanvas: vi.fn(),
        registerWebGLContext: vi.fn(),
        registerWebGLTexture: vi.fn(),
        registerWebGLBuffer: vi.fn(),
        registerWebGLVertexArray: vi.fn(),
        registerWebGLFramebuffer: vi.fn(),
        registerWebGLProgram: vi.fn(),
        registerImageBitmap: vi.fn(),
        registerObjectUrl: vi.fn(),
        registerDisposer: vi.fn(),
        releaseAll: vi.fn(),
      },
      renderFrameRgba: async (elapsedMs) => renderSyntheticAnimatedRgba(32, 32, elapsedMs, false),
      onProgress: vi.fn(),
    });

    const res2 = await encoder.encode({
      request,
      compositionInput: makeCompositionInput(4),
      signal: new AbortController().signal,
      resources: {
        registerCanvas: vi.fn(),
        registerWebGLContext: vi.fn(),
        registerWebGLTexture: vi.fn(),
        registerWebGLBuffer: vi.fn(),
        registerWebGLVertexArray: vi.fn(),
        registerWebGLFramebuffer: vi.fn(),
        registerWebGLProgram: vi.fn(),
        registerImageBitmap: vi.fn(),
        registerObjectUrl: vi.fn(),
        registerDisposer: vi.fn(),
        releaseAll: vi.fn(),
      },
      renderFrameRgba: async (elapsedMs) => renderSyntheticAnimatedRgba(32, 32, elapsedMs, false),
      onProgress: vi.fn(),
    });

    const bytes1 = new Uint8Array(await res1.blob.arrayBuffer());
    const bytes2 = new Uint8Array(await res2.blob.arrayBuffer());
    expect(res1.mimeType).toBe('image/gif');
    expect(bytes1).toEqual(bytes2);

    const parsedSolid = inspectGifBinary(bytes1);
    expect(parsedSolid.header).toBe('GIF89a');
    expect(parsedSolid.width).toBe(32);
    expect(parsedSolid.height).toBe(32);
    expect(parsedSolid.hasNetscapeLoop).toBe(true);
    expect(parsedSolid.frameCount).toBe(98);
    expect(parsedSolid.totalDelayCs).toBe(650);
    expect(parsedSolid.transparentFrameCount).toBe(0);
    expect(parsedSolid.hasTrailer).toBe(true);

    // Transparent background enables 1-bit transparency across frames
    const transparentRes = await encoder.encode({
      request: makeAnimatedRequest({
        format: 'GIF',
        widthPx: 32,
        heightPx: 32,
        background: { mode: 'transparent' },
        formatOptions: { gif: { fps: 10, maxColors: 32 } },
      }),
      compositionInput: makeCompositionInput(4),
      signal: new AbortController().signal,
      resources: {
        registerCanvas: vi.fn(),
        registerWebGLContext: vi.fn(),
        registerWebGLTexture: vi.fn(),
        registerWebGLBuffer: vi.fn(),
        registerWebGLVertexArray: vi.fn(),
        registerWebGLFramebuffer: vi.fn(),
        registerWebGLProgram: vi.fn(),
        registerImageBitmap: vi.fn(),
        registerObjectUrl: vi.fn(),
        registerDisposer: vi.fn(),
        releaseAll: vi.fn(),
      },
      renderFrameRgba: async (elapsedMs) => renderSyntheticAnimatedRgba(32, 32, elapsedMs, true),
      onProgress: vi.fn(),
    });
    const parsedTrans = inspectGifBinary(new Uint8Array(await transparentRes.blob.arrayBuffer()));
    expect(parsedTrans.header).toBe('GIF89a');
    expect(parsedTrans.frameCount).toBe(65);
    expect(parsedTrans.transparentFrameCount).toBe(65);

    // Mid-encode cancellation stops remaining frames cleanly
    const abortCtrl = new AbortController();
    let renderedFrames = 0;
    await expect(
      encoder.encode({
        request,
        compositionInput: makeCompositionInput(4),
        signal: abortCtrl.signal,
        resources: {
          registerCanvas: vi.fn(),
          registerWebGLContext: vi.fn(),
          registerWebGLTexture: vi.fn(),
          registerWebGLBuffer: vi.fn(),
          registerWebGLVertexArray: vi.fn(),
          registerWebGLFramebuffer: vi.fn(),
          registerWebGLProgram: vi.fn(),
          registerImageBitmap: vi.fn(),
          registerObjectUrl: vi.fn(),
          registerDisposer: vi.fn(),
          releaseAll: vi.fn(),
        },
        renderFrameRgba: async (elapsedMs) => {
          renderedFrames += 1;
          if (renderedFrames === 5) {
            abortCtrl.abort();
          }
          return renderSyntheticAnimatedRgba(32, 32, elapsedMs, false);
        },
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(renderedFrames).toBe(5);
  });
});

describe('Phase 8.4 WebM & MP4 Encoders, Capabilities & Coordinator', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('encodes valid EBML WebM and ISO BMFF MP4 containers with exact timestamps, zero VideoFrame leaks, and cleanup', async () => {
    const webmMock = installMockWebCodecs({
      supportedCodecs: new Set(['vp09.00.10.08']),
    });
    const disposers: Array<() => void> = [];
    const mockResources = {
      registerCanvas: vi.fn(),
      registerWebGLContext: vi.fn(),
      registerWebGLTexture: vi.fn(),
      registerWebGLBuffer: vi.fn(),
      registerWebGLVertexArray: vi.fn(),
      registerWebGLFramebuffer: vi.fn(),
      registerWebGLProgram: vi.fn(),
      registerImageBitmap: vi.fn(),
      registerObjectUrl: vi.fn(),
      registerDisposer: (fn: () => void) => disposers.push(fn),
      releaseAll: () => {
        while (disposers.length > 0) {
          disposers.pop()?.();
        }
      },
    };

    const webmEncoder = createWebmExportEncoder();
    const webmRes = await webmEncoder.encode({
      request: makeAnimatedRequest({
        format: 'WEBM',
        widthPx: 64,
        heightPx: 64,
        formatOptions: { video: { fps: 24 } },
      }),
      compositionInput: makeCompositionInput(4),
      signal: new AbortController().signal,
      resources: mockResources,
      renderFrameRgba: async (elapsedMs) => renderSyntheticAnimatedRgba(64, 64, elapsedMs, false),
      onProgress: vi.fn(),
    });

    const webmBytes = new Uint8Array(await webmRes.blob.arrayBuffer());
    expect(webmRes.mimeType).toBe('video/webm;codecs=vp9');
    expect(hasValidEbmlWebmHeader(webmBytes)).toBe(true);
    expect(webmMock.stats.encodedTimestampsUs).toHaveLength(156);
    expect(webmMock.stats.encodedTimestampsUs[0]).toBe(0);
    expect(webmMock.stats.createdFrames).toBe(156);
    expect(webmMock.stats.closedFrames).toBe(156);
    expect(webmMock.stats.encodedKeyFlags[0]).toBe(true);
    expect(webmMock.stats.encodedKeyFlags[24]).toBe(true);
    expect(webmMock.stats.encodedKeyFlags[1]).toBe(false);
    expect(webmMock.stats.flushCalls).toBe(1);
    expect(webmMock.stats.encoderCloseCalls).toBeGreaterThanOrEqual(1);
    webmMock.restore();

    // MP4 H.264 AVC encoding
    const mp4Mock = installMockWebCodecs({
      supportedCodecs: new Set(['avc1.42E01E']),
      emitAvcDescription: true,
    });
    const mp4Encoder = createMp4ExportEncoder();
    const mp4Res = await mp4Encoder.encode({
      request: makeAnimatedRequest({
        format: 'MP4',
        widthPx: 64,
        heightPx: 64,
        background: { mode: 'transparent' },
        formatOptions: { video: { fps: 15 } },
      }),
      compositionInput: makeCompositionInput(4),
      signal: new AbortController().signal,
      resources: mockResources,
      renderFrameRgba: async (elapsedMs) => renderSyntheticAnimatedRgba(64, 64, elapsedMs, true),
      onProgress: vi.fn(),
    });

    const mp4Bytes = new Uint8Array(await mp4Res.blob.arrayBuffer());
    expect(mp4Res.mimeType).toBe('video/mp4;codecs=avc1.42E01E');
    expect(hasValidMp4ContainerBoxes(mp4Bytes)).toBe(true);
    expect(mp4Mock.stats.createdFrames).toBe(98);
    expect(mp4Mock.stats.closedFrames).toBe(98);
    expect(mp4Mock.stats.flushCalls).toBe(1);
    // Transparent pixels composited over DEFAULT_BACKGROUND_COLOR (opaque, alpha=255) rather than uncomposited 0
    expect(mp4Mock.stats.lastFirstPixelRgba[3]).toBe(255);
    expect(DEFAULT_BACKGROUND_COLOR).toMatch(/^#[0-9A-F]{6}$/i);

    // Odd dimensions rejected cleanly with UNSUPPORTED_FORMAT for H.264
    await expect(
      mp4Encoder.encode({
        request: makeAnimatedRequest({ format: 'MP4', widthPx: 65, heightPx: 64 }),
        compositionInput: makeCompositionInput(4),
        signal: new AbortController().signal,
        resources: mockResources,
        renderFrameRgba: async () => new Uint8ClampedArray(65 * 64 * 4),
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
    mp4Mock.restore();

    // When browser lacks WebCodecs VideoEncoder, MP4 NEVER fakes WebM and throws UNSUPPORTED_FORMAT
    await expect(
      mp4Encoder.encode({
        request: makeAnimatedRequest({ format: 'MP4', widthPx: 64, heightPx: 64 }),
        compositionInput: makeCompositionInput(4),
        signal: new AbortController().signal,
        resources: mockResources,
        renderFrameRgba: async () => new Uint8ClampedArray(64 * 64 * 4),
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
  });

  it('reports Phase 8.4 capabilities truthfully without false-positive MP4 claims', async () => {
    expect(IMPLEMENTED_EXPORT_FORMATS).toEqual(['PNG', 'JPEG', 'SVG', 'WEBM', 'MP4', 'GIF']);

    const noAvcEnv: CapabilityProbeEnvironment = {
      hasDocument: true,
      createCanvas: () => ({ getContext: () => ({}), toBlob: () => undefined }),
      mediaRecorderClass: { isTypeSupported: (mime) => mime === 'video/mp4;codecs=avc1.42E01E' },
      videoEncoderClass: {
        isConfigSupported: async (cfg) => ({ supported: cfg.codec === 'vp09.00.10.08' }),
      },
      blobCtor: Blob,
      urlClass: { createObjectURL: () => 'blob:ok', revokeObjectURL: () => undefined },
    };

    const caps = await detectExportCapabilitiesAsync(noAvcEnv);
    expect(caps.formats.GIF.usable).toBe(true);
    expect(caps.formats.WEBM.usable).toBe(true);
    // Even if MediaRecorder claims MP4, MP4 requires WebCodecs AVC to report usable: true
    expect(caps.formats.MP4.usable).toBe(false);

    const avcEnv: CapabilityProbeEnvironment = {
      ...noAvcEnv,
      videoEncoderClass: {
        isConfigSupported: async (cfg) => ({ supported: cfg.codec === 'avc1.42E01E' }),
      },
    };
    const avcCaps = await detectExportCapabilitiesAsync(avcEnv);
    expect(avcCaps.formats.MP4.usable).toBe(true);
    expect(ALL_EXPORT_FORMATS).toHaveLength(6);
  });

  it('coordinator integrates monotonic progress, trajectory auto-generation, cancellation, and cleanup', async () => {
    const progressValues: number[] = [];
    let releasedCancelStep!: () => void;
    const cancelGate = new Promise<void>((resolve) => {
      releasedCancelStep = resolve;
    });

    const coordinator = createExportCoordinator({
      encoders: [
        {
          format: 'GIF',
          async encode(ctx) {
            expect(ctx.compositionInput.trajectories).toHaveLength(3);
            ctx.onProgress(1, 4, 'Encoding frame 1/4...');
            if (ctx.request.filename === 'cancel-me.gif') {
              await cancelGate;
              if (ctx.signal.aborted) {
                throw new ExportError('CANCELLED', 'Aborted inside encoder.');
              }
            }
            ctx.onProgress(4, 4, 'Done');
            return {
              blob: new Blob([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])], {
                type: 'image/gif',
              }),
              mimeType: 'image/gif',
            };
          },
        },
      ],
    });

    const gifProgressList: number[] = [];
    let cancelledOnFrame = false;
    const unsub = coordinator.subscribe((snap) => {
      if (snap.progress) {
        gifProgressList.push(snap.progress.percent);
      }
      if (!cancelledOnFrame && snap.status === 'ENCODING' && (snap.progress?.percent ?? 0) >= 55) {
        cancelledOnFrame = true;
        coordinator.cancelCurrentExport();
        releasedCancelStep();
      }
    });

    await expect(
      coordinator.startExport(
        makeAnimatedRequest({
          format: 'GIF',
          widthPx: 32,
          heightPx: 32,
          filename: 'cancel-me',
          formatOptions: { gif: { fps: 10, maxColors: 16 } },
        }),
        makeCompositionInput(3),
      ),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    unsub();
    expect(cancelledOnFrame).toBe(true);
    expect(coordinator.getSnapshot().status).toBe('CANCELLED');

    for (let i = 1; i < gifProgressList.length; i += 1) {
      expect(gifProgressList[i]!).toBeGreaterThanOrEqual(gifProgressList[i - 1]!);
    }

    coordinator.subscribe((snap) => {
      if (snap.progress) {
        progressValues.push(snap.progress.percent);
      }
    });

    const recovered = await coordinator.startExport(
      makeAnimatedRequest({ format: 'GIF', widthPx: 32, heightPx: 32 }),
      makeCompositionInput(3),
    );
    expect(recovered.filename).toBe('numora-portrait.gif');
    for (let i = 1; i < progressValues.length; i += 1) {
      expect(progressValues[i]!).toBeGreaterThanOrEqual(progressValues[i - 1]!);
    }

    coordinator.dispose();
  });

  it('P8.4-F01: writes exact 6500ms EBML Segment Duration across 15, 24, 30, and 60 FPS WebM exports', async () => {
    const parseEbmlSegmentDurationMs = (
      bytes: Uint8Array,
    ): {
      readonly docType: string;
      readonly segmentDurationMs: number | null;
      readonly blockCount: number;
      readonly firstBlockMs: number | null;
    } => {
      const readVintId = (off: number) => {
        const b0 = bytes[off] ?? 0;
        let len = 0;
        for (let i = 0; i < 4; i += 1) {
          if ((b0 & (0x80 >> i)) !== 0) {
            len = i + 1;
            break;
          }
        }
        if (len === 0 || off + len > bytes.length) return null;
        let id = 0;
        for (let i = 0; i < len; i += 1) id = id * 256 + (bytes[off + i] ?? 0);
        return { id, len };
      };
      const readVintSize = (off: number) => {
        const b0 = bytes[off] ?? 0;
        let len = 0;
        for (let i = 0; i < 8; i += 1) {
          if ((b0 & (0x80 >> i)) !== 0) {
            len = i + 1;
            break;
          }
        }
        if (len === 0 || off + len > bytes.length) return null;
        let val = b0 & ((1 << (8 - len)) - 1);
        for (let i = 1; i < len; i += 1) val = val * 256 + (bytes[off + i] ?? 0);
        return { size: val, len };
      };

      let docType = '';
      let tsScale = 1_000_000;
      let durTicks: number | null = null;
      let blockCount = 0;
      let firstBlockMs: number | null = null;

      const walk = (start: number, end: number, clusterMs = 0): void => {
        let off = start;
        while (off < end) {
          const idT = readVintId(off);
          if (!idT) break;
          const szT = readVintSize(off + idT.len);
          if (!szT) break;
          const ds = off + idT.len + szT.len;
          const de = Math.min(end, ds + szT.size);
          if (idT.id === 0x4282) {
            docType = String.fromCharCode(...bytes.subarray(ds, de)).replace(/\0/g, '');
          } else if (idT.id === 0x2ad7b1) {
            let v = 0;
            for (let i = ds; i < de; i += 1) v = v * 256 + (bytes[i] ?? 0);
            tsScale = v;
          } else if (idT.id === 0x4489) {
            const dv = new DataView(bytes.buffer, bytes.byteOffset + ds, de - ds);
            durTicks = de - ds === 8 ? dv.getFloat64(0, false) : dv.getFloat32(0, false);
          } else if (idT.id === 0x1f43b675) {
            walk(ds, de, clusterMs);
          } else if (idT.id === 0xe7) {
            let v = 0;
            for (let i = ds; i < de; i += 1) v = v * 256 + (bytes[i] ?? 0);
            clusterMs = v;
          } else if (idT.id === 0xa3) {
            blockCount += 1;
            const rel = new DataView(bytes.buffer, bytes.byteOffset + ds + 1, 2).getInt16(0, false);
            if (firstBlockMs === null) firstBlockMs = clusterMs + rel;
          } else if ([0x1a45dfa3, 0x18538067, 0x1549a966].includes(idT.id)) {
            walk(ds, de, clusterMs);
          }
          off = de;
        }
      };
      walk(0, bytes.byteLength);
      return {
        docType,
        segmentDurationMs: durTicks === null ? null : (durTicks * tsScale) / 1e6,
        blockCount,
        firstBlockMs,
      };
    };

    const webmMock = installMockWebCodecs({
      supportedCodecs: new Set(['vp09.00.10.08']),
    });
    const encoder = createWebmExportEncoder();

    for (const fps of [15, 24, 30, 60] as const) {
      const expectedBlocks = Math.ceil((CANONICAL_ANIMATION_DURATION_MS * fps) / 1000);
      const res = await encoder.encode({
        request: makeAnimatedRequest({
          format: 'WEBM',
          widthPx: 32,
          heightPx: 32,
          formatOptions: { video: { fps } },
        }),
        compositionInput: makeCompositionInput(3),
        signal: new AbortController().signal,
        resources: {
          registerCanvas: vi.fn(),
          registerWebGLContext: vi.fn(),
          registerWebGLTexture: vi.fn(),
          registerWebGLBuffer: vi.fn(),
          registerWebGLVertexArray: vi.fn(),
          registerWebGLFramebuffer: vi.fn(),
          registerWebGLProgram: vi.fn(),
          registerImageBitmap: vi.fn(),
          registerObjectUrl: vi.fn(),
          registerDisposer: vi.fn(),
          releaseAll: vi.fn(),
        },
        renderFrameRgba: async (ms) => renderSyntheticAnimatedRgba(32, 32, ms, false),
        onProgress: vi.fn(),
      });
      const bytes = new Uint8Array(await res.blob.arrayBuffer());
      expect(hasValidEbmlWebmHeader(bytes)).toBe(true);
      const parsed = parseEbmlSegmentDurationMs(bytes);
      expect(parsed.docType).toBe('webm');
      expect(parsed.segmentDurationMs).toBe(6500);
      expect(parsed.blockCount).toBe(expectedBlocks);
      expect(parsed.firstBlockMs).toBe(0);
    }

    // Invalid EBML payloads fail safely without corrupting arbitrary bytes
    expect(() => patchWebmSegmentDurationMs(new Uint8Array([1, 2, 3, 4]), 6500)).toThrow(
      ExportError,
    );
    webmMock.restore();
  });

  it('P8.4-F03: MediaRecorder fallback subtracts render time, wakes immediately on AbortSignal, and cleans up resources', async () => {
    const abortCtrl = new AbortController();
    const startMs = performance.now();
    const abortTimer = setTimeout(() => abortCtrl.abort(), 15);
    await expect(waitForPacedFrameInterval(4000, abortCtrl.signal)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    clearTimeout(abortTimer);
    expect(performance.now() - startMs).toBeLessThan(250);

    // Mask VideoEncoder to force actual MediaRecorder fallback path in createWebmExportEncoder()
    const recordedTracksStop = vi.fn();
    let recorderStopped = 0;
    const requestedFrames: number[] = [];
    const registeredCanvases: unknown[] = [];

    class MockImageData {
      readonly data: Uint8ClampedArray;
      readonly width: number;
      readonly height: number;
      constructor(data: Uint8ClampedArray, w: number, h: number) {
        this.data = data;
        this.width = w;
        this.height = h;
      }
    }
    class MockMediaRecorder {
      state: 'inactive' | 'recording' = 'inactive';
      ondataavailable: ((ev: { data: Blob }) => void) | null = null;
      onerror: (() => void) | null = null;
      onstop: (() => void) | null = null;
      static isTypeSupported = (m: string) => m === 'video/webm;codecs=vp8';
      start(): void {
        this.state = 'recording';
      }
      stop(): void {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        recorderStopped += 1;
        this.ondataavailable?.({
          data: new Blob(
            [
              new Uint8Array([
                0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, 0x77, 0x65,
                0x62, 0x6d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
              ]),
            ],
            { type: 'video/webm;codecs=vp8' },
          ),
        });
        this.onstop?.();
      }
    }

    vi.stubGlobal('VideoEncoder', undefined);
    vi.stubGlobal('ImageData', MockImageData);
    vi.stubGlobal('MediaRecorder', MockMediaRecorder);
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ putImageData: vi.fn() }),
        captureStream: () => ({
          getVideoTracks: () => [
            {
              requestFrame: () => requestedFrames.push(performance.now()),
              stop: recordedTracksStop,
            },
          ],
          getTracks: () => [{ stop: recordedTracksStop }],
        }),
      }),
    });

    const disposers: Array<() => void> = [];
    const fallbackResources = {
      registerCanvas: (c: unknown) => registeredCanvases.push(c),
      registerWebGLContext: vi.fn(),
      registerWebGLTexture: vi.fn(),
      registerWebGLBuffer: vi.fn(),
      registerWebGLVertexArray: vi.fn(),
      registerWebGLFramebuffer: vi.fn(),
      registerWebGLProgram: vi.fn(),
      registerImageBitmap: vi.fn(),
      registerObjectUrl: vi.fn(),
      registerDisposer: (fn: () => void) => disposers.push(fn),
      releaseAll: () => {
        while (disposers.length > 0) disposers.pop()?.();
      },
    };

    const webmEncoder = createWebmExportEncoder();
    // Simulate frame render taking 20ms (> 16.67ms at 60 FPS) -> pacing subtracts render time cleanly (0ms sleep)
    let virtualNowMs = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => virtualNowMs);
    const okRes = await webmEncoder.encode({
      request: makeAnimatedRequest({
        format: 'WEBM',
        widthPx: 16,
        heightPx: 16,
        formatOptions: { video: { fps: 60 } },
      }),
      compositionInput: makeCompositionInput(2),
      signal: new AbortController().signal,
      resources: fallbackResources,
      renderFrameRgba: async () => {
        virtualNowMs += 20;
        return new Uint8ClampedArray(16 * 16 * 4);
      },
      onProgress: vi.fn(),
    });
    nowSpy.mockRestore();

    expect(okRes.mimeType).toBe('video/webm;codecs=vp8');
    expect(okRes.blob.size).toBeGreaterThanOrEqual(32);
    expect(registeredCanvases).toHaveLength(1);
    expect(recorderStopped).toBe(1);
    expect(recordedTracksStop).toHaveBeenCalled();
    expect(requestedFrames.length).toBe(390);
    fallbackResources.releaseAll();

    // Abort DURING active pacing wait (15 FPS -> ~67ms sleep) wakes immediately & cleans up recorder
    const slowAc = new AbortController();
    let frameCalls = 0;
    const abortStart = performance.now();
    await expect(
      webmEncoder.encode({
        request: makeAnimatedRequest({
          format: 'WEBM',
          widthPx: 16,
          heightPx: 16,
          formatOptions: { video: { fps: 15 } },
        }),
        compositionInput: makeCompositionInput(2),
        signal: slowAc.signal,
        resources: fallbackResources,
        renderFrameRgba: async () => {
          frameCalls += 1;
          if (frameCalls === 1) {
            setTimeout(() => slowAc.abort(), 10);
          }
          return new Uint8ClampedArray(16 * 16 * 4);
        },
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(performance.now() - abortStart).toBeLessThan(200);
    expect(frameCalls).toBe(1);
    expect(recorderStopped).toBe(2);
    expect(recordedTracksStop.mock.calls.length).toBeGreaterThanOrEqual(2);
    fallbackResources.releaseAll();

    // Immediate recovery export after fallback abort succeeds
    virtualNowMs = 2000;
    const recoveryNowSpy = vi.spyOn(performance, 'now').mockImplementation(() => virtualNowMs);
    const recoveredFallback = await webmEncoder.encode({
      request: makeAnimatedRequest({
        format: 'WEBM',
        widthPx: 16,
        heightPx: 16,
        formatOptions: { video: { fps: 60 } },
      }),
      compositionInput: makeCompositionInput(2),
      signal: new AbortController().signal,
      resources: fallbackResources,
      renderFrameRgba: async () => {
        virtualNowMs += 20;
        return new Uint8ClampedArray(16 * 16 * 4);
      },
      onProgress: vi.fn(),
    });
    recoveryNowSpy.mockRestore();
    expect(recoveredFallback.blob.size).toBeGreaterThanOrEqual(32);
  });

  it('P8.4-F04 & P8.4-F05: accurately reports selected MP4 AVC codec MIME across all 5 profiles and probes ordered candidates safely', async () => {
    const mp4Encoder = createMp4ExportEncoder();

    for (const codec of MP4_AVC_CODEC_PROFILES) {
      const mock = installMockWebCodecs({
        supportedCodecs: new Set([codec]),
        emitAvcDescription: true,
      });
      const res = await mp4Encoder.encode({
        request: makeAnimatedRequest({
          format: 'MP4',
          widthPx: 32,
          heightPx: 32,
          formatOptions: { video: { fps: 15 } },
        }),
        compositionInput: makeCompositionInput(2),
        signal: new AbortController().signal,
        resources: {
          registerCanvas: vi.fn(),
          registerWebGLContext: vi.fn(),
          registerWebGLTexture: vi.fn(),
          registerWebGLBuffer: vi.fn(),
          registerWebGLVertexArray: vi.fn(),
          registerWebGLFramebuffer: vi.fn(),
          registerWebGLProgram: vi.fn(),
          registerImageBitmap: vi.fn(),
          registerObjectUrl: vi.fn(),
          registerDisposer: vi.fn(),
          releaseAll: vi.fn(),
        },
        renderFrameRgba: async (ms) => renderSyntheticAnimatedRgba(32, 32, ms, false),
        onProgress: vi.fn(),
      });
      expect(res.mimeType).toBe(`video/mp4;codecs=${codec}`);
      expect(hasValidMp4ContainerBoxes(new Uint8Array(await res.blob.arrayBuffer()))).toBe(true);
      mock.restore();
    }

    // F05 Capability cases:
    const baseEnv: CapabilityProbeEnvironment = {
      hasDocument: true,
      createCanvas: () => ({ getContext: () => ({}), toBlob: () => undefined }),
      mediaRecorderClass: { isTypeSupported: (m) => m === 'video/webm;codecs=vp8' },
      blobCtor: Blob,
      urlClass: { createObjectURL: () => 'blob:ok', revokeObjectURL: () => undefined },
    };

    // Baseline false, Level 4.0 avc1.420028 supported -> MP4 usable with exact avc1.420028 MIME
    const l4Caps = await detectExportCapabilitiesAsync({
      ...baseEnv,
      videoEncoderClass: {
        isConfigSupported: async (cfg) => ({ supported: cfg.codec === 'avc1.420028' }),
      },
    });
    expect(l4Caps.codecs.webCodecsAvc).toBe(true);
    expect(l4Caps.formats.MP4.usable).toBe(true);
    expect(l4Caps.formats.MP4.supportedMimeTypes).toContain('video/mp4;codecs=avc1.420028');
    expect(l4Caps.formats.MP4.supportedMimeTypes).not.toContain('video/mp4;codecs=avc1.42E01E');
    expect(l4Caps.formats.GIF.usable).toBe(true);
    expect(l4Caps.formats.WEBM.usable).toBe(true);

    // Rejecting first probe & throwing sync on another still probes remaining & succeeds cleanly
    const mixedErrCaps = await detectExportCapabilitiesAsync({
      ...baseEnv,
      videoEncoderClass: {
        isConfigSupported: async (cfg) => {
          if (cfg.codec === 'avc1.42E01E') {
            return Promise.reject(new DOMException('Rejected'));
          }
          if (cfg.codec === 'avc1.42001F') {
            throw new Error('Sync throw');
          }
          return { supported: cfg.codec === 'avc1.4d002a' };
        },
      },
    });
    expect(mixedErrCaps.codecs.webCodecsAvc).toBe(true);
    expect(mixedErrCaps.formats.MP4.usable).toBe(true);
    expect(mixedErrCaps.formats.MP4.supportedMimeTypes).toContain('video/mp4;codecs=avc1.4d002a');
    expect(mixedErrCaps.formats.WEBM.usable).toBe(true);
    expect(mixedErrCaps.formats.GIF.usable).toBe(true);

    // All AVC candidates unsupported + MediaRecorder WebM intact + GIF intact
    const allNoAvcCaps = await detectExportCapabilitiesAsync({
      ...baseEnv,
      videoEncoderClass: {
        isConfigSupported: async () => ({ supported: false }),
      },
    });
    expect(allNoAvcCaps.formats.MP4.apiAvailable).toBe(true);
    expect(allNoAvcCaps.formats.MP4.codecSupported).toBe(false);
    expect(allNoAvcCaps.formats.MP4.usable).toBe(false);
    expect(allNoAvcCaps.formats.WEBM.usable).toBe(true);
    expect(allNoAvcCaps.formats.GIF.usable).toBe(true);
  });

  it('P8.4-FV-02: MediaRecorder fallback rejects on premature onstop and onerror, stops frame generation promptly, cleans up listeners, and recovers', async () => {
    const validWebmBytes = new Uint8Array([
      0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62,
      0x6d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);

    let unhandledRejections = 0;
    const onUnhandled = (): void => {
      unhandledRejections += 1;
    };
    process.on('unhandledRejection', onUnhandled);

    const trackStopSpy = vi.fn();
    let triggerPrematureStop: (() => void) | null = null;
    let triggerRecorderError: (() => void) | null = null;
    let recorderStopCalls = 0;

    class MockImageData {
      readonly data: Uint8ClampedArray;
      readonly width: number;
      readonly height: number;
      constructor(data: Uint8ClampedArray, w: number, h: number) {
        this.data = data;
        this.width = w;
        this.height = h;
      }
    }

    class MockLifecycleRecorder {
      state: 'inactive' | 'recording' = 'inactive';
      ondataavailable: ((ev: { data: Blob }) => void) | null = null;
      onerror: (() => void) | null = null;
      onstop: (() => void) | null = null;
      static isTypeSupported = (m: string) => m === 'video/webm;codecs=vp8';

      start(): void {
        this.state = 'recording';
        triggerPrematureStop = () => this.triggerPrematureStopWithPartialChunk();
        triggerRecorderError = () => this.triggerError();
      }

      stop(): void {
        if (this.state === 'inactive') {
          return;
        }
        this.state = 'inactive';
        recorderStopCalls += 1;
        this.ondataavailable?.({
          data: new Blob([validWebmBytes], { type: 'video/webm;codecs=vp8' }),
        });
        this.onstop?.();
      }

      triggerPrematureStopWithPartialChunk(): void {
        if (this.state === 'inactive') {
          return;
        }
        this.state = 'inactive';
        this.ondataavailable?.({
          data: new Blob([validWebmBytes], { type: 'video/webm;codecs=vp8' }),
        });
        this.onstop?.();
      }

      triggerError(): void {
        this.onerror?.();
      }
    }

    vi.stubGlobal('VideoEncoder', undefined);
    vi.stubGlobal('ImageData', MockImageData);
    vi.stubGlobal('MediaRecorder', MockLifecycleRecorder);
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ putImageData: vi.fn() }),
        captureStream: () => ({
          getVideoTracks: () => [{ requestFrame: vi.fn(), stop: trackStopSpy }],
          getTracks: () => [{ stop: trackStopSpy }],
        }),
      }),
    });

    const createTrackedResources = () => {
      const disposers: Array<() => void> = [];
      const canvases: unknown[] = [];
      return {
        canvases,
        tracker: {
          registerCanvas: (c: unknown) => canvases.push(c),
          registerWebGLContext: vi.fn(),
          registerWebGLTexture: vi.fn(),
          registerWebGLBuffer: vi.fn(),
          registerWebGLVertexArray: vi.fn(),
          registerWebGLFramebuffer: vi.fn(),
          registerWebGLProgram: vi.fn(),
          registerImageBitmap: vi.fn(),
          registerObjectUrl: vi.fn(),
          registerDisposer: (fn: () => void) => disposers.push(fn),
          releaseAll: () => {
            while (disposers.length > 0) {
              disposers.pop()?.();
            }
          },
        },
      };
    };

    const webmEncoder = createWebmExportEncoder();

    const makeTrackedSignal = () => {
      const ac = new AbortController();
      let adds = 0;
      let removes = 0;
      const origAdd = ac.signal.addEventListener.bind(ac.signal);
      const origRemove = ac.signal.removeEventListener.bind(ac.signal);
      vi.spyOn(ac.signal, 'addEventListener').mockImplementation((...args) => {
        adds += 1;
        return origAdd(...args);
      });
      vi.spyOn(ac.signal, 'removeEventListener').mockImplementation((...args) => {
        removes += 1;
        return origRemove(...args);
      });
      return {
        ac,
        counts: () => ({ adds, removes }),
      };
    };

    try {
      // 1. Normal completion
      let vNow = 100;
      const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => vNow);
      const normalSig = makeTrackedSignal();
      const normalRes = createTrackedResources();
      let normalFrames = 0;
      const completed = await webmEncoder.encode({
        request: makeAnimatedRequest({
          format: 'WEBM',
          widthPx: 16,
          heightPx: 16,
          formatOptions: { video: { fps: 15 } },
        }),
        compositionInput: makeCompositionInput(2),
        signal: normalSig.ac.signal,
        resources: normalRes.tracker,
        renderFrameRgba: async () => {
          normalFrames += 1;
          vNow += 80;
          return new Uint8ClampedArray(16 * 16 * 4);
        },
        onProgress: vi.fn(),
      });
      nowSpy.mockRestore();
      expect(completed.blob.size).toBeGreaterThanOrEqual(32);
      expect(normalFrames).toBe(98);
      expect(recorderStopCalls).toBe(1);
      expect(normalSig.counts().removes).toBeGreaterThanOrEqual(normalSig.counts().adds);
      normalRes.tracker.releaseAll();

      // 2. Unexpected premature onstop at frame 3 rejects ENCODING_FAILED & stops loop immediately
      const stopNowSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
        vNow += 0;
        return vNow;
      });
      const prematureSig = makeTrackedSignal();
      const prematureRes = createTrackedResources();
      let prematureFrames = 0;
      await expect(
        webmEncoder.encode({
          request: makeAnimatedRequest({
            format: 'WEBM',
            widthPx: 16,
            heightPx: 16,
            formatOptions: { video: { fps: 15 } },
          }),
          compositionInput: makeCompositionInput(2),
          signal: prematureSig.ac.signal,
          resources: prematureRes.tracker,
          renderFrameRgba: async () => {
            prematureFrames += 1;
            vNow += 80;
            if (prematureFrames === 3) {
              triggerPrematureStop?.();
            }
            return new Uint8ClampedArray(16 * 16 * 4);
          },
          onProgress: vi.fn(),
        }),
      ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });
      stopNowSpy.mockRestore();
      expect(prematureFrames).toBe(3);
      expect(prematureRes.canvases).toHaveLength(1);
      expect(prematureSig.counts().removes).toBeGreaterThanOrEqual(prematureSig.counts().adds);
      prematureRes.tracker.releaseAll();

      // 3. Recorder.onerror at frame 3 during active pacing stops frame loop promptly & rejects
      const errSig = makeTrackedSignal();
      const errRes = createTrackedResources();
      let errFrames = 0;
      const errStart = Date.now();
      await expect(
        webmEncoder.encode({
          request: makeAnimatedRequest({
            format: 'WEBM',
            widthPx: 16,
            heightPx: 16,
            formatOptions: { video: { fps: 15 } },
          }),
          compositionInput: makeCompositionInput(2),
          signal: errSig.ac.signal,
          resources: errRes.tracker,
          renderFrameRgba: async () => {
            errFrames += 1;
            if (errFrames === 3) {
              setTimeout(() => triggerRecorderError?.(), 8);
            }
            return new Uint8ClampedArray(16 * 16 * 4);
          },
          onProgress: vi.fn(),
        }),
      ).rejects.toMatchObject({ code: 'ENCODING_FAILED' });
      expect(Date.now() - errStart).toBeLessThan(1000);
      expect(errFrames).toBe(3);
      expect(errSig.counts().removes).toBeGreaterThanOrEqual(errSig.counts().adds);
      errRes.tracker.releaseAll();

      // 4. User cancellation during rendering & 5. during pacing both reject CANCELLED
      const cancelRenderSig = makeTrackedSignal();
      const cancelRenderRes = createTrackedResources();
      let renderCancelFrames = 0;
      await expect(
        webmEncoder.encode({
          request: makeAnimatedRequest({
            format: 'WEBM',
            widthPx: 16,
            heightPx: 16,
            formatOptions: { video: { fps: 15 } },
          }),
          compositionInput: makeCompositionInput(2),
          signal: cancelRenderSig.ac.signal,
          resources: cancelRenderRes.tracker,
          renderFrameRgba: async () => {
            renderCancelFrames += 1;
            if (renderCancelFrames === 2) {
              cancelRenderSig.ac.abort();
            }
            return new Uint8ClampedArray(16 * 16 * 4);
          },
          onProgress: vi.fn(),
        }),
      ).rejects.toMatchObject({ code: 'CANCELLED' });
      expect(renderCancelFrames).toBe(2);
      cancelRenderRes.tracker.releaseAll();

      const cancelPaceSig = makeTrackedSignal();
      const cancelPaceRes = createTrackedResources();
      let paceCancelFrames = 0;
      await expect(
        webmEncoder.encode({
          request: makeAnimatedRequest({
            format: 'WEBM',
            widthPx: 16,
            heightPx: 16,
            formatOptions: { video: { fps: 15 } },
          }),
          compositionInput: makeCompositionInput(2),
          signal: cancelPaceSig.ac.signal,
          resources: cancelPaceRes.tracker,
          renderFrameRgba: async () => {
            paceCancelFrames += 1;
            if (paceCancelFrames === 1) {
              setTimeout(() => cancelPaceSig.ac.abort(), 8);
            }
            return new Uint8ClampedArray(16 * 16 * 4);
          },
          onProgress: vi.fn(),
        }),
      ).rejects.toMatchObject({ code: 'CANCELLED' });
      expect(paceCancelFrames).toBe(1);
      cancelPaceRes.tracker.releaseAll();

      // 6. Render failure preserves original RENDER_FAILED error & subsequent recovery export succeeds
      const renderFailRes = createTrackedResources();
      await expect(
        webmEncoder.encode({
          request: makeAnimatedRequest({
            format: 'WEBM',
            widthPx: 16,
            heightPx: 16,
            formatOptions: { video: { fps: 15 } },
          }),
          compositionInput: makeCompositionInput(2),
          signal: new AbortController().signal,
          resources: renderFailRes.tracker,
          renderFrameRgba: async () => {
            throw new ExportError('RENDER_FAILED', 'Simulated WebGL readback failure');
          },
          onProgress: vi.fn(),
        }),
      ).rejects.toMatchObject({
        code: 'RENDER_FAILED',
        message: 'Simulated WebGL readback failure',
      });
      renderFailRes.tracker.releaseAll();

      const recoveryNowSpy = vi.spyOn(performance, 'now').mockImplementation(() => vNow);
      const recoveryRes = createTrackedResources();
      const recovered = await webmEncoder.encode({
        request: makeAnimatedRequest({
          format: 'WEBM',
          widthPx: 16,
          heightPx: 16,
          formatOptions: { video: { fps: 15 } },
        }),
        compositionInput: makeCompositionInput(2),
        signal: new AbortController().signal,
        resources: recoveryRes.tracker,
        renderFrameRgba: async () => {
          vNow += 80;
          return new Uint8ClampedArray(16 * 16 * 4);
        },
        onProgress: vi.fn(),
      });
      recoveryNowSpy.mockRestore();
      expect(recovered.blob.size).toBeGreaterThanOrEqual(32);
      expect(trackStopSpy).toHaveBeenCalled();
      recoveryRes.tracker.releaseAll();

      await new Promise((r) => setTimeout(r, 20));
      expect(unhandledRejections).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
