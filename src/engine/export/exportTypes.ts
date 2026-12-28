import type {
  ExportFormat,
  PortraitComposition,
  QualityTier,
  TypographyMetricsPreflight,
  CropRect,
} from '../../types/contracts';
import type { AnimationStyle, ParticleTrajectoryParams } from '../animation/animationTypes';

export type { ExportFormat };

/** Canonical list of all Phase 8 format identifiers. */
export const ALL_EXPORT_FORMATS: readonly ExportFormat[] = [
  'PNG',
  'JPEG',
  'SVG',
  'WEBM',
  'MP4',
  'GIF',
] as const;

export const STATIC_EXPORT_FORMATS: readonly ExportFormat[] = ['PNG', 'JPEG', 'SVG'] as const;

export const ANIMATED_EXPORT_FORMATS: readonly ExportFormat[] = ['WEBM', 'MP4', 'GIF'] as const;

/** Discriminated export lifecycle statuses. */
export type ExportStatus =
  | 'IDLE'
  | 'VALIDATING'
  | 'PREPARING'
  | 'RENDERING'
  | 'ENCODING'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'ERROR';

export type ExportErrorCode =
  | 'INVALID_REQUEST'
  | 'MISSING_COMPOSITION'
  | 'UNSUPPORTED_FORMAT'
  | 'DIMENSION_EXCEEDED'
  | 'CANVAS_CREATION_FAILED'
  | 'CONTEXT_INITIALIZATION_FAILED'
  | 'CONTEXT_LOST'
  | 'RENDER_FAILED'
  | 'ENCODING_FAILED'
  | 'CANCELLED'
  | 'CONCURRENT_EXPORT'
  | 'DOWNLOAD_FAILED'
  | 'DISPOSED'
  | 'UNKNOWN';

export type ExportErrorDetailValue = string | number | boolean;

/** Structured error thrown across export validation, rendering, and coordination layers. */
export class ExportError extends Error {
  readonly code: ExportErrorCode;
  readonly details: Readonly<Record<string, ExportErrorDetailValue>> | undefined;

  constructor(
    code: ExportErrorCode,
    message: string,
    details?: Readonly<Record<string, ExportErrorDetailValue>>,
  ) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
    this.details = details;
  }
}

/** Formats an arbitrary thrown value into a sanitized public error payload. */
export function formatPublicExportError(error: unknown): {
  readonly code: ExportErrorCode;
  readonly message: string;
} {
  if (error instanceof ExportError) {
    return {
      code: error.code,
      message: error.message,
    };
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return {
      code: 'CANCELLED',
      message: 'Export cancelled.',
    };
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return {
      code: 'UNKNOWN',
      message: error.message.trim().slice(0, 240),
    };
  }
  return {
    code: 'UNKNOWN',
    message: 'Export failed due to an unexpected error.',
  };
}

/** Export canvas background configuration. */
export type ExportBackgroundConfig =
  | {
      readonly mode: 'transparent';
    }
  | {
      readonly mode: 'solid';
      readonly hexColor: string;
    };

/** Format-specific options typed strictly without exposing WebGL internals. */
export interface ExportFormatOptions {
  readonly png?:
    | {
        readonly compressionLevel?: number | undefined;
      }
    | undefined;
  readonly jpeg?:
    | {
        readonly chromaSubsampling?: '4:2:0' | '4:4:4' | undefined;
      }
    | undefined;
  readonly svg?:
    | {
        readonly includeMetadata?: boolean | undefined;
        readonly precision?: number | undefined;
      }
    | undefined;
  readonly video?:
    | {
        readonly fps?: 15 | 24 | 30 | 60 | undefined;
        readonly bitrateBps?: number | undefined;
      }
    | undefined;
  readonly gif?:
    | {
        readonly fps?: number | undefined;
        readonly maxColors?: number | undefined;
      }
    | undefined;
}

/** Validated, pure serializable export request structure. */
export interface ExportRequest {
  readonly format: ExportFormat;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly background: ExportBackgroundConfig;
  readonly quality?: number | undefined;
  readonly animated: boolean;
  readonly elapsedMs?: number | undefined;
  readonly filename?: string | undefined;
  readonly formatOptions?: ExportFormatOptions | undefined;
}

/** Finite, bounded export progress snapshot reported to UI callers. */
export interface ExportProgress {
  readonly jobId: number;
  readonly stage: ExportStatus;
  readonly percent: number;
  readonly completedWork: number;
  readonly totalWork: number;
  readonly statusText: string;
}

/** Output payload produced when an encoder produces a downloadable asset. */
export interface ExportResult {
  readonly jobId: number;
  readonly format: ExportFormat;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly filename: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly byteSize: number;
  readonly durationMs: number;
  readonly animated: boolean;
}

/** Discriminated state snapshot exposed by ExportCoordinator. */
export type ExportJobSnapshot =
  | {
      readonly status: 'IDLE';
      readonly jobId: null;
      readonly progress: null;
      readonly result: null;
      readonly error: null;
    }
  | {
      readonly status: 'VALIDATING' | 'PREPARING' | 'RENDERING' | 'ENCODING';
      readonly jobId: number;
      readonly progress: ExportProgress;
      readonly result: null;
      readonly error: null;
    }
  | {
      readonly status: 'COMPLETED';
      readonly jobId: number;
      readonly progress: ExportProgress;
      readonly result: ExportResult;
      readonly error: null;
    }
  | {
      readonly status: 'CANCELLED';
      readonly jobId: number;
      readonly progress: ExportProgress | null;
      readonly result: null;
      readonly error: null;
    }
  | {
      readonly status: 'ERROR';
      readonly jobId: number;
      readonly progress: ExportProgress | null;
      readonly result: null;
      readonly error: {
        readonly code: ExportErrorCode;
        readonly message: string;
      };
    };

/** Individual codec query probe result. */
export interface CodecSupportEntry {
  readonly mimeType: string;
  readonly supported: boolean;
  readonly source: 'mediaRecorder' | 'videoEncoder' | 'nativeApi';
}

/** Per-format browser capability separation: API vs codec vs P8.2+ exporter status. */
export interface FormatCapabilityStatus {
  readonly format: ExportFormat;
  readonly apiAvailable: boolean;
  readonly codecSupported: boolean;
  readonly exporterImplemented: boolean;
  readonly usable: boolean;
  readonly reason: string;
  readonly supportedMimeTypes: readonly string[];
}

/** Full browser capability snapshot probed locally without network calls. */
export interface ExportCapabilitiesSnapshot {
  readonly probedAtIso: string;
  readonly browserApis: {
    readonly webgl2: boolean;
    readonly canvas2d: boolean;
    readonly offscreenCanvas: boolean;
    readonly webWorker: boolean;
    readonly createImageBitmap: boolean;
    readonly canvasToBlob: boolean;
    readonly offscreenConvertToBlob: boolean;
    readonly mediaRecorder: boolean;
    readonly videoEncoder: boolean;
    readonly blob: boolean;
    readonly objectUrl: boolean;
    readonly fontFace: boolean;
    readonly xmlSerializer: boolean;
  };
  readonly codecs: {
    readonly mediaRecorderWebmVp8: boolean;
    readonly mediaRecorderWebmVp9: boolean;
    readonly mediaRecorderMp4Avc: boolean;
    readonly webCodecsVp8: boolean;
    readonly webCodecsVp9: boolean;
    readonly webCodecsAvc: boolean;
    readonly probedEntries: readonly CodecSupportEntry[];
  };
  readonly formats: Readonly<Record<ExportFormat, FormatCapabilityStatus>>;
}

/** Immutable composition source input provided to the export pipeline. */
export interface ExportCompositionInput {
  readonly composition: PortraitComposition;
  readonly qualityTier: QualityTier;
  readonly fontFamily: string;
  readonly fontWeight: 400 | 600 | 700;
  readonly uniqueGraphemes: readonly string[];
  readonly preflightMetrics?: TypographyMetricsPreflight | undefined;
  readonly animationStyle?: AnimationStyle | undefined;
  readonly trajectories?: readonly ParticleTrajectoryParams[] | undefined;
  readonly sourceObjectUrl?: string | undefined;
  readonly sourceCrop?: CropRect | undefined;
  readonly sourceNaturalWidthPx?: number | undefined;
  readonly sourceNaturalHeightPx?: number | undefined;
  /** Phase 6F-B: exposure applied to the export source texture (0 = identity). */
  readonly exposureEV?: number | undefined;
  /** CF-04B: softly blurred, highlight-damped background residual strength [0..0.25]. */
  readonly backgroundResidualStrength?: number | undefined;
  /** CF-05B: source-texture vibrance [0.8..1.5] (1.0 = neutral; residual uses 50%-damped value). */
  readonly colorVibrance?: number | undefined;
}

/** Isolated offscreen canvas surface managed via ExportResourceRegistry. */
export interface ExportRenderSurface {
  readonly surfaceType: 'html-canvas' | 'offscreen-canvas';
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly contextMode: 'webgl2' | 'canvas2d';
}

/** Resource cleanup tracking contract used by coordinators and exporters. */
export interface ExportResourceTracker {
  registerCanvas(canvas: HTMLCanvasElement | OffscreenCanvas): void;
  registerWebGLContext(gl: WebGL2RenderingContext): void;
  registerWebGLTexture(gl: WebGL2RenderingContext, texture: WebGLTexture): void;
  registerWebGLBuffer(gl: WebGL2RenderingContext, buffer: WebGLBuffer): void;
  registerWebGLVertexArray(gl: WebGL2RenderingContext, vao: WebGLVertexArrayObject): void;
  registerWebGLFramebuffer(gl: WebGL2RenderingContext, framebuffer: WebGLFramebuffer): void;
  registerWebGLProgram(gl: WebGL2RenderingContext, program: WebGLProgram): void;
  registerImageBitmap(bitmap: ImageBitmap): void;
  registerObjectUrl(url: string): void;
  registerDisposer(disposer: () => void): void;
  releaseAll(): void;
}

/** Optional direct worker-to-worker GIF frame relay parameters (M7C-3). */
export interface ExportGifWorkerRelayParams {
  readonly gifJobId: number;
  readonly port: MessagePort;
  readonly frames: readonly {
    readonly frameIndex: number;
    readonly delayMs: number;
    readonly renderElapsedMs: number;
    readonly stage: string;
  }[];
  readonly onFrameEncoded: (
    frameIndex: number,
    totalFrames: number,
    stage: string,
    encodeMs: number,
  ) => void;
}

/** Optional worker-side WebCodecs video encoding parameters (M7C-3). */
export interface ExportVideoWorkerParams {
  readonly format: 'WEBM' | 'MP4';
  readonly fps: number;
  readonly bitrateBps: number;
  readonly codec: string;
  readonly muxerCodec: 'V_VP9' | 'V_VP8' | 'avc';
  readonly outputMimeType: string;
  readonly fallbackOpaqueHex: string;
  readonly frames: readonly {
    readonly frameIndex: number;
    readonly renderElapsedMs: number;
    readonly timestampUs: number;
    readonly durationUs: number;
    readonly stage: string;
  }[];
  readonly onFrameEncoded: (frameIndex: number, totalFrames: number, stage: string) => void;
}

/** Extension hook implemented by Phase 8.2+ format encoders without modifying P8.1 coordinator. */
export interface ExportEncoderAdapter {
  readonly format: ExportFormat;
  encode(context: {
    readonly request: ExportRequest;
    readonly compositionInput: ExportCompositionInput;
    readonly signal: AbortSignal;
    readonly resources: ExportResourceTracker;
    readonly renderFrameRgba: (elapsedMs: number) => Promise<Uint8ClampedArray>;
    /** M7C-3: optional direct worker OffscreenCanvas.convertToBlob() hook (returns null when unavailable pre-frame-0). */
    readonly renderFrameBlob?:
      | ((
          elapsedMs: number,
          mimeType: 'image/png' | 'image/jpeg',
          quality?: number,
        ) => Promise<Blob | null>)
      | undefined;
    /** M7C-3: optional direct worker-to-worker MessageChannel GIF relay (returns false when unavailable pre-frame-0). */
    readonly runGifWorkerRelay?:
      ((params: ExportGifWorkerRelayParams) => Promise<boolean>) | undefined;
    /** M7C-3: optional worker-side WebCodecs + muxer video encoding (returns null when unavailable pre-frame-0). */
    readonly runVideoWorkerExport?:
      | ((
          params: ExportVideoWorkerParams,
        ) => Promise<{ readonly buffer: ArrayBuffer; readonly mimeType: string } | null>)
      | undefined;
    readonly onProgress: (completedWork: number, totalWork: number, statusText: string) => void;
  }): Promise<{
    readonly blob: Blob;
    readonly mimeType: string;
    readonly filename?: string | undefined;
  }>;
}
