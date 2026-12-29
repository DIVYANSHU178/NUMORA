import {
  ALL_EXPORT_FORMATS,
  type ExportCapabilitiesSnapshot,
  type ExportFormat,
  type FormatCapabilityStatus,
} from './exportTypes';
import { resolveTargetVideoBitrateBps } from './animationEncoder';
import { MP4_AVC_CODEC_PROFILES, WEBM_WEBCODECS_CODEC_PROFILES } from './videoCodecPipeline';

export interface VideoCapabilityProbeTarget {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly fps: number;
  readonly bitrateBps?: number | undefined;
}

export interface DetectExportCapabilitiesOptions {
  readonly mp4Target?: VideoCapabilityProbeTarget | undefined;
  readonly refreshMp4Cache?: boolean | undefined;
}

export interface Mp4DimensionProbeResult {
  readonly supported: boolean;
  readonly entries: ReadonlyArray<{
    readonly mimeType: string;
    readonly supported: boolean;
    readonly source: 'videoEncoder';
  }>;
  readonly supportedMimeTypes: readonly string[];
  readonly reason: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly fps: number;
  readonly bitrateBps: number;
  readonly cacheHit: boolean;
}

const BASELINE_VIDEO_PROBE_WIDTH = 640;
const BASELINE_VIDEO_PROBE_HEIGHT = 640;
const BASELINE_VIDEO_PROBE_FPS = 30;
const BASELINE_VIDEO_PROBE_BITRATE_BPS = 1_500_000;
const MAX_MP4_PROBE_CACHE_ENTRIES = 64;

interface Mp4ProbeCacheValue {
  readonly supported: boolean;
  readonly entries: ReadonlyArray<{
    readonly mimeType: string;
    readonly supported: boolean;
    readonly source: 'videoEncoder';
  }>;
  readonly supportedMimeTypes: readonly string[];
  readonly reason: string;
}

const mp4ProbeCacheByEncoder = new WeakMap<object, Map<string, Mp4ProbeCacheValue>>();

export interface CapabilityProbeEnvironment {
  readonly hasDocument?: boolean | undefined;
  readonly createCanvas?:
    (() => { getContext?: ((id: string) => unknown) | undefined; toBlob?: unknown }) | undefined;
  readonly offscreenCanvasCtor?:
    | (new (
        width: number,
        height: number,
      ) => { convertToBlob?: unknown; getContext?: ((id: string) => unknown) | undefined })
    | undefined;
  readonly workerCtor?: unknown;
  readonly createImageBitmapFn?: unknown;
  readonly mediaRecorderClass?:
    { isTypeSupported?: ((mimeType: string) => boolean) | undefined } | undefined;
  readonly videoEncoderClass?:
    | {
        isConfigSupported?:
          | ((config: {
              readonly codec: string;
              readonly width: number;
              readonly height: number;
              readonly bitrate: number;
              readonly framerate: number;
            }) => Promise<{ readonly supported?: boolean | undefined }>)
          | undefined;
      }
    | undefined;
  readonly blobCtor?: unknown;
  readonly urlClass?: { createObjectURL?: unknown; revokeObjectURL?: unknown } | undefined;
  readonly fontFaceCtor?: unknown;
  readonly xmlSerializerCtor?: unknown;
}

const WEBM_CANDIDATE_MIMES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
] as const;

/** Formats with registered encoder adapters in the current Phase 8 milestone (P8.4: PNG, JPEG, SVG, WEBM, MP4, GIF). */
export const IMPLEMENTED_EXPORT_FORMATS: readonly ExportFormat[] = [
  'PNG',
  'JPEG',
  'SVG',
  'WEBM',
  'MP4',
  'GIF',
] as const;

const MP4_CANDIDATE_MIMES = [
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4;codecs=h264',
  'video/mp4',
] as const;

function resolveDefaultEnvironment(): CapabilityProbeEnvironment {
  const g = typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : {};
  const doc = typeof document !== 'undefined' ? document : undefined;
  return {
    hasDocument: Boolean(doc),
    createCanvas: doc ? () => doc.createElement('canvas') : undefined,
    offscreenCanvasCtor:
      typeof g['OffscreenCanvas'] === 'function'
        ? (g['OffscreenCanvas'] as CapabilityProbeEnvironment['offscreenCanvasCtor'])
        : undefined,
    workerCtor: g['Worker'],
    createImageBitmapFn: g['createImageBitmap'],
    mediaRecorderClass:
      typeof g['MediaRecorder'] === 'function' || typeof g['MediaRecorder'] === 'object'
        ? (g['MediaRecorder'] as CapabilityProbeEnvironment['mediaRecorderClass'])
        : undefined,
    videoEncoderClass:
      typeof g['VideoEncoder'] === 'function' || typeof g['VideoEncoder'] === 'object'
        ? (g['VideoEncoder'] as CapabilityProbeEnvironment['videoEncoderClass'])
        : undefined,
    blobCtor: g['Blob'],
    urlClass: g['URL'] as CapabilityProbeEnvironment['urlClass'] | undefined,
    fontFaceCtor: g['FontFace'],
    xmlSerializerCtor: g['XMLSerializer'],
  };
}

function probeCanvasContextCapabilities(env: CapabilityProbeEnvironment): {
  readonly webgl2: boolean;
  readonly canvas2d: boolean;
  readonly canvasToBlob: boolean;
  readonly offscreenConvertToBlob: boolean;
} {
  let webgl2 = false;
  let canvas2d = false;
  let canvasToBlob = false;
  let offscreenConvertToBlob = false;

  if (env.createCanvas) {
    // HTML5 Canvas locks a canvas element to its first context mode; probe WebGL2 & 2D on separate canvases.
    try {
      const glCanvas = env.createCanvas();
      canvasToBlob = typeof glCanvas.toBlob === 'function';
      if (typeof glCanvas.getContext === 'function') {
        const gl2 = glCanvas.getContext('webgl2') as
          | { getExtension?: (name: string) => { loseContext?: () => void } | null }
          | null
          | undefined;
        if (gl2) {
          webgl2 = true;
          gl2.getExtension?.('WEBGL_lose_context')?.loseContext?.();
        }
      }
    } catch {
      webgl2 = false;
    }

    try {
      const c2dCanvas = env.createCanvas();
      canvasToBlob = canvasToBlob || typeof c2dCanvas.toBlob === 'function';
      if (typeof c2dCanvas.getContext === 'function') {
        canvas2d = Boolean(c2dCanvas.getContext('2d'));
      }
    } catch {
      canvas2d = false;
    }
  }

  if (env.offscreenCanvasCtor) {
    try {
      const offscreenGl = new env.offscreenCanvasCtor(1, 1);
      offscreenConvertToBlob = typeof offscreenGl.convertToBlob === 'function';
      if (!webgl2 && typeof offscreenGl.getContext === 'function') {
        const gl2 = offscreenGl.getContext('webgl2') as
          | { getExtension?: (name: string) => { loseContext?: () => void } | null }
          | null
          | undefined;
        if (gl2) {
          webgl2 = true;
          gl2.getExtension?.('WEBGL_lose_context')?.loseContext?.();
        }
      }
    } catch {
      // Independent OffscreenCanvas 2D probe below still runs safely
    }

    if (!canvas2d || !offscreenConvertToBlob) {
      try {
        const offscreen2d = new env.offscreenCanvasCtor(1, 1);
        offscreenConvertToBlob =
          offscreenConvertToBlob || typeof offscreen2d.convertToBlob === 'function';
        if (!canvas2d && typeof offscreen2d.getContext === 'function') {
          canvas2d = Boolean(offscreen2d.getContext('2d'));
        }
      } catch {
        // Keep previously determined canvas2d/offscreenConvertToBlob state
      }
    }
  }

  return { webgl2, canvas2d, canvasToBlob, offscreenConvertToBlob };
}

function probeMediaRecorderMime(
  mediaRecorder: CapabilityProbeEnvironment['mediaRecorderClass'],
  mimeType: string,
): boolean {
  if (!mediaRecorder || typeof mediaRecorder.isTypeSupported !== 'function') {
    return false;
  }
  try {
    return mediaRecorder.isTypeSupported(mimeType) === true;
  } catch {
    return false;
  }
}

/**
 * Probes an ordered list of WebCodecs configurations at the specified dimensions/FPS/bitrate
 * (defaulting to baseline 640x640 @ 30 FPS), short-circuiting on the first supported codec
 * without throwing on rejections.
 */
async function probeOrderedWebCodecsCodecs(
  videoEncoder: CapabilityProbeEnvironment['videoEncoderClass'],
  codecs: readonly string[],
  config: {
    readonly width: number;
    readonly height: number;
    readonly bitrate: number;
    readonly framerate: number;
  } = {
    width: BASELINE_VIDEO_PROBE_WIDTH,
    height: BASELINE_VIDEO_PROBE_HEIGHT,
    bitrate: BASELINE_VIDEO_PROBE_BITRATE_BPS,
    framerate: BASELINE_VIDEO_PROBE_FPS,
  },
): Promise<{
  readonly supported: boolean;
  readonly entries: ReadonlyArray<{
    readonly mimeType: string;
    readonly supported: boolean;
    readonly source: 'videoEncoder';
  }>;
}> {
  const entries: Array<{
    readonly mimeType: string;
    readonly supported: boolean;
    readonly source: 'videoEncoder';
  }> = [];
  if (!videoEncoder || typeof videoEncoder.isConfigSupported !== 'function') {
    for (const codec of codecs) {
      entries.push({ mimeType: codec, supported: false, source: 'videoEncoder' });
    }
    return { supported: false, entries };
  }

  for (const codec of codecs) {
    let isSupported: boolean;
    try {
      const result = await videoEncoder.isConfigSupported({
        codec,
        width: config.width,
        height: config.height,
        bitrate: config.bitrate,
        framerate: config.framerate,
      });
      isSupported = Boolean(result?.supported);
    } catch {
      isSupported = false;
    }
    entries.push({ mimeType: codec, supported: isSupported, source: 'videoEncoder' });
    if (isSupported) {
      return { supported: true, entries };
    }
  }

  return { supported: false, entries };
}

function resolveMp4ProbeBitrate(target: VideoCapabilityProbeTarget): number {
  if (
    typeof target.bitrateBps === 'number' &&
    Number.isFinite(target.bitrateBps) &&
    target.bitrateBps > 0
  ) {
    return Math.round(target.bitrateBps);
  }
  return resolveTargetVideoBitrateBps(target.widthPx, target.heightPx, target.fps, {
    format: 'MP4',
    widthPx: target.widthPx,
    heightPx: target.heightPx,
    background: { mode: 'solid', hexColor: '#07080B' },
    animated: true,
    formatOptions: {
      video: { fps: target.fps as 15 | 24 | 30 | 60 },
    },
  });
}

function readMp4Cache(
  videoEncoder: object | undefined,
  key: string,
): Mp4ProbeCacheValue | undefined {
  if (!videoEncoder) {
    return undefined;
  }
  return mp4ProbeCacheByEncoder.get(videoEncoder)?.get(key);
}

function writeMp4Cache(
  videoEncoder: object | undefined,
  key: string,
  value: Mp4ProbeCacheValue,
): void {
  if (!videoEncoder) {
    return;
  }
  let map = mp4ProbeCacheByEncoder.get(videoEncoder);
  if (!map) {
    map = new Map<string, Mp4ProbeCacheValue>();
    mp4ProbeCacheByEncoder.set(videoEncoder, map);
  }
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_MP4_PROBE_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

/**
 * Dimension-aware MP4 (H.264/AVC) WebCodecs capability probe.
 * - Immediately rejects invalid or odd pixel dimensions without calling `VideoEncoder.isConfigSupported()`.
 * - Uses a bounded per-encoder cache keyed by exact dimensions, FPS, and bitrate.
 * - Does not replace the encoder's independent pre-encode verification in `mp4Encoder.ts`.
 */
export async function probeMp4DimensionSupport(
  env: CapabilityProbeEnvironment = resolveDefaultEnvironment(),
  target: VideoCapabilityProbeTarget,
  options: { readonly bypassCache?: boolean | undefined } = {},
): Promise<Mp4DimensionProbeResult> {
  const { widthPx, heightPx, fps } = target;

  if (
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    !Number.isInteger(widthPx) ||
    !Number.isInteger(heightPx) ||
    widthPx <= 0 ||
    heightPx <= 0
  ) {
    return {
      supported: false,
      entries: [],
      supportedMimeTypes: [],
      reason: 'MP4 pixel dimensions must be positive integers.',
      widthPx,
      heightPx,
      fps,
      bitrateBps: 0,
      cacheHit: false,
    };
  }

  if (!Number.isFinite(fps) || fps <= 0) {
    return {
      supported: false,
      entries: [],
      supportedMimeTypes: [],
      reason: 'MP4 frame rate must be a positive number.',
      widthPx,
      heightPx,
      fps,
      bitrateBps: 0,
      cacheHit: false,
    };
  }

  if (widthPx % 2 !== 0 || heightPx % 2 !== 0) {
    return {
      supported: false,
      entries: [],
      supportedMimeTypes: [],
      reason: `MP4 H.264/AVC requires even pixel dimensions (currently ${widthPx}×${heightPx}).`,
      widthPx,
      heightPx,
      fps,
      bitrateBps: 0,
      cacheHit: false,
    };
  }

  const bitrateBps = resolveMp4ProbeBitrate(target);
  const videoEncoder = env.videoEncoderClass;
  if (!videoEncoder || typeof videoEncoder.isConfigSupported !== 'function') {
    return {
      supported: false,
      entries: MP4_AVC_CODEC_PROFILES.map((codec) => ({
        mimeType: codec,
        supported: false,
        source: 'videoEncoder' as const,
      })),
      supportedMimeTypes: [],
      reason: 'WebCodecs VideoEncoder or Canvas/Blob APIs are unavailable in this environment.',
      widthPx,
      heightPx,
      fps,
      bitrateBps,
      cacheHit: false,
    };
  }

  const cacheKey = `${widthPx}x${heightPx}@${fps}:${bitrateBps}`;
  const encoderCacheKey = videoEncoder as object;
  if (!options.bypassCache) {
    const cached = readMp4Cache(encoderCacheKey, cacheKey);
    if (cached) {
      return {
        ...cached,
        widthPx,
        heightPx,
        fps,
        bitrateBps,
        cacheHit: true,
      };
    }
  }

  const probed = await probeOrderedWebCodecsCodecs(videoEncoder, MP4_AVC_CODEC_PROFILES, {
    width: widthPx,
    height: heightPx,
    bitrate: bitrateBps,
    framerate: fps,
  });
  const supportedMimeTypes = probed.entries
    .filter((entry) => entry.supported && entry.mimeType.startsWith('avc1.'))
    .map((entry) => `video/mp4;codecs=${entry.mimeType}`);
  const reason = probed.supported
    ? 'Ready.'
    : `No supported MP4/H.264 WebCodecs AVC codec reported for ${widthPx}×${heightPx} at ${fps} FPS.`;

  const cacheValue: Mp4ProbeCacheValue = {
    supported: probed.supported,
    entries: probed.entries,
    supportedMimeTypes,
    reason,
  };
  writeMp4Cache(encoderCacheKey, cacheKey, cacheValue);

  return {
    ...cacheValue,
    widthPx,
    heightPx,
    fps,
    bitrateBps,
    cacheHit: false,
  };
}

function buildFormatStatusMap(
  apis: ExportCapabilitiesSnapshot['browserApis'],
  codecs: ExportCapabilitiesSnapshot['codecs'],
  implementedExporters: ReadonlySet<ExportFormat>,
  mp4MissingCodecReason = 'No supported MP4/H.264 WebCodecs AVC codec reported by this browser.',
): Readonly<Record<ExportFormat, FormatCapabilityStatus>> {
  const hasDownloadPrimitives = apis.blob && apis.objectUrl;
  const hasRasterEncoderApi = apis.canvas2d && (apis.canvasToBlob || apis.offscreenConvertToBlob);
  const hasRasterSurface = (apis.webgl2 || apis.canvas2d) && hasRasterEncoderApi;

  // Only list exact MediaRecorder container MIME types individually verified by isTypeSupported().
  const probedMap = new Map<string, boolean>();
  for (const entry of codecs.probedEntries) {
    if (entry.source === 'mediaRecorder') {
      probedMap.set(entry.mimeType, entry.supported);
    }
  }

  const webmSupportedMimes = WEBM_CANDIDATE_MIMES.filter((mime) => probedMap.get(mime) === true);
  if (codecs.webCodecsVp9 && !webmSupportedMimes.includes('video/webm;codecs=vp9')) {
    webmSupportedMimes.push('video/webm;codecs=vp9');
  }
  if (codecs.webCodecsVp8 && !webmSupportedMimes.includes('video/webm;codecs=vp8')) {
    webmSupportedMimes.push('video/webm;codecs=vp8');
  }

  const mp4SupportedMimes: string[] = MP4_CANDIDATE_MIMES.filter(
    (mime) => probedMap.get(mime) === true,
  );
  for (const entry of codecs.probedEntries) {
    if (entry.source === 'videoEncoder' && entry.supported && entry.mimeType.startsWith('avc1.')) {
      const mp4Mime = `video/mp4;codecs=${entry.mimeType}`;
      if (!mp4SupportedMimes.includes(mp4Mime)) {
        mp4SupportedMimes.push(mp4Mime);
      }
    }
  }

  const webmCodecSupported =
    webmSupportedMimes.length > 0 || codecs.webCodecsVp8 || codecs.webCodecsVp9;
  const gifApiAvailable = (apis.webgl2 || apis.canvas2d) && hasDownloadPrimitives;
  const gifCodecSupported = gifApiAvailable && apis.blob;

  const makeEntry = (
    format: ExportFormat,
    apiAvailable: boolean,
    codecSupported: boolean,
    supportedMimeTypes: readonly string[],
    missingApiReason: string,
    missingCodecReason: string,
  ): FormatCapabilityStatus => {
    const exporterImplemented = implementedExporters.has(format);
    const usable = apiAvailable && codecSupported && exporterImplemented;
    let reason = 'Ready.';
    if (!apiAvailable) {
      reason = missingApiReason;
    } else if (!codecSupported) {
      reason = missingCodecReason;
    } else if (!exporterImplemented) {
      reason = `${format} encoder is not registered in this coordinator.`;
    }
    return {
      format,
      apiAvailable,
      codecSupported,
      exporterImplemented,
      usable,
      reason,
      supportedMimeTypes,
    };
  };

  return {
    PNG: makeEntry(
      'PNG',
      hasRasterSurface && hasDownloadPrimitives,
      hasRasterSurface,
      hasRasterSurface ? ['image/png'] : [],
      'Canvas/Blob/ObjectURL APIs are unavailable in this environment.',
      'PNG raster encoding API unavailable.',
    ),
    JPEG: makeEntry(
      'JPEG',
      hasRasterSurface && hasDownloadPrimitives,
      hasRasterSurface,
      hasRasterSurface ? ['image/jpeg'] : [],
      'Canvas/Blob/ObjectURL APIs are unavailable in this environment.',
      'JPEG raster encoding API unavailable.',
    ),
    SVG: makeEntry(
      'SVG',
      apis.blob && apis.objectUrl,
      apis.blob,
      apis.blob ? ['image/svg+xml'] : [],
      'Blob/ObjectURL APIs are unavailable in this environment.',
      'SVG serialization primitives unavailable.',
    ),
    WEBM: makeEntry(
      'WEBM',
      (apis.mediaRecorder || apis.videoEncoder) &&
        (apis.webgl2 || apis.canvas2d) &&
        hasDownloadPrimitives,
      webmCodecSupported,
      webmSupportedMimes,
      'MediaRecorder and WebCodecs VideoEncoder APIs are unavailable.',
      'No supported WebM codec (VP8/VP9) reported by this browser.',
    ),
    MP4: makeEntry(
      'MP4',
      apis.videoEncoder && (apis.webgl2 || apis.canvas2d) && hasDownloadPrimitives,
      codecs.webCodecsAvc,
      mp4SupportedMimes,
      'WebCodecs VideoEncoder or Canvas/Blob APIs are unavailable in this environment.',
      mp4MissingCodecReason,
    ),
    GIF: makeEntry(
      'GIF',
      gifApiAvailable,
      gifCodecSupported,
      gifCodecSupported ? ['image/gif'] : [],
      'Canvas/Blob/ObjectURL APIs are unavailable in this environment.',
      'GIF encoding requires browser Canvas and Blob APIs.',
    ),
  };
}

/**
 * Synchronous capability probe checking DOM/Canvas/MediaRecorder availability without async WebCodecs awaits.
 * Separates browser API presence from actual codec support and P8.2+ exporter availability.
 */
export function detectSyncExportCapabilities(
  env: CapabilityProbeEnvironment = resolveDefaultEnvironment(),
  implementedExporters: readonly ExportFormat[] = IMPLEMENTED_EXPORT_FORMATS,
): ExportCapabilitiesSnapshot {
  const canvasCaps = probeCanvasContextCapabilities(env);
  const browserApis: ExportCapabilitiesSnapshot['browserApis'] = {
    webgl2: canvasCaps.webgl2,
    canvas2d: canvasCaps.canvas2d,
    offscreenCanvas: typeof env.offscreenCanvasCtor === 'function',
    webWorker: typeof env.workerCtor === 'function',
    createImageBitmap: typeof env.createImageBitmapFn === 'function',
    canvasToBlob: canvasCaps.canvasToBlob,
    offscreenConvertToBlob: canvasCaps.offscreenConvertToBlob,
    mediaRecorder: Boolean(
      env.mediaRecorderClass && typeof env.mediaRecorderClass.isTypeSupported === 'function',
    ),
    videoEncoder: Boolean(
      env.videoEncoderClass && typeof env.videoEncoderClass.isConfigSupported === 'function',
    ),
    blob: typeof env.blobCtor === 'function',
    objectUrl: Boolean(
      env.urlClass &&
      typeof env.urlClass.createObjectURL === 'function' &&
      typeof env.urlClass.revokeObjectURL === 'function',
    ),
    fontFace: typeof env.fontFaceCtor === 'function',
    xmlSerializer: typeof env.xmlSerializerCtor === 'function',
  };

  const webmEntries = WEBM_CANDIDATE_MIMES.map((mimeType) => ({
    mimeType,
    supported: probeMediaRecorderMime(env.mediaRecorderClass, mimeType),
    source: 'mediaRecorder' as const,
  }));
  const mp4Entries = MP4_CANDIDATE_MIMES.map((mimeType) => ({
    mimeType,
    supported: probeMediaRecorderMime(env.mediaRecorderClass, mimeType),
    source: 'mediaRecorder' as const,
  }));

  const vp8 = webmEntries.some(
    (entry) => entry.mimeType === 'video/webm;codecs=vp8' && entry.supported,
  );
  const vp9 = webmEntries.some(
    (entry) => entry.mimeType === 'video/webm;codecs=vp9' && entry.supported,
  );
  const mp4 = mp4Entries.some((entry) => entry.supported);

  const codecs: ExportCapabilitiesSnapshot['codecs'] = {
    mediaRecorderWebmVp8: vp8,
    mediaRecorderWebmVp9: vp9,
    mediaRecorderMp4Avc: mp4,
    webCodecsVp8: false,
    webCodecsVp9: false,
    webCodecsAvc: false,
    probedEntries: [...webmEntries, ...mp4Entries],
  };

  const formats = buildFormatStatusMap(browserApis, codecs, new Set(implementedExporters));
  return {
    probedAtIso: new Date().toISOString(),
    browserApis,
    codecs,
    formats,
  };
}

/**
 * Full async capability probe verifying both MediaRecorder MIME types and
 * WebCodecs `VideoEncoder.isConfigSupported` without guessing support from API presence alone.
 * When `options.mp4Target` is provided, MP4 AVC capability is probed at the exact target
 * dimensions/FPS (with immediate odd-dimension rejection and bounded caching).
 */
export async function detectExportCapabilitiesAsync(
  env: CapabilityProbeEnvironment = resolveDefaultEnvironment(),
  implementedExporters: readonly ExportFormat[] = IMPLEMENTED_EXPORT_FORMATS,
  options: DetectExportCapabilitiesOptions = {},
): Promise<ExportCapabilitiesSnapshot> {
  const syncSnap = detectSyncExportCapabilities(env, implementedExporters);
  const avcPromise = options.mp4Target
    ? probeMp4DimensionSupport(env, options.mp4Target, {
        bypassCache: options.refreshMp4Cache,
      })
    : probeOrderedWebCodecsCodecs(env.videoEncoderClass, MP4_AVC_CODEC_PROFILES).then((res) => ({
        ...res,
        reason: 'No supported MP4/H.264 WebCodecs AVC codec reported by this browser.',
      }));

  const [vp8Probe, vp9Probe, avcProbe] = await Promise.all([
    probeOrderedWebCodecsCodecs(env.videoEncoderClass, ['vp8']),
    probeOrderedWebCodecsCodecs(
      env.videoEncoderClass,
      WEBM_WEBCODECS_CODEC_PROFILES.filter((c) => c.startsWith('vp09')),
    ),
    avcPromise,
  ]);

  const codecs: ExportCapabilitiesSnapshot['codecs'] = {
    mediaRecorderWebmVp8: syncSnap.codecs.mediaRecorderWebmVp8,
    mediaRecorderWebmVp9: syncSnap.codecs.mediaRecorderWebmVp9,
    mediaRecorderMp4Avc: syncSnap.codecs.mediaRecorderMp4Avc,
    webCodecsVp8: vp8Probe.supported,
    webCodecsVp9: vp9Probe.supported,
    webCodecsAvc: avcProbe.supported,
    probedEntries: [
      ...syncSnap.codecs.probedEntries,
      ...vp8Probe.entries,
      ...vp9Probe.entries,
      ...avcProbe.entries,
    ],
  };

  const formats = buildFormatStatusMap(
    syncSnap.browserApis,
    codecs,
    new Set(implementedExporters),
    avcProbe.supported ? undefined : avcProbe.reason,
  );
  for (const fmt of ALL_EXPORT_FORMATS) {
    if (!formats[fmt]) {
      throw new Error(`Capability map missing format ${fmt}`);
    }
  }

  return {
    probedAtIso: new Date().toISOString(),
    browserApis: syncSnap.browserApis,
    codecs,
    formats,
  };
}
