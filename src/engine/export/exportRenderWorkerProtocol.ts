import { GPU_INSTANCE_BYTES_PER_INSTANCE } from '../../types/contracts';
import { BACKGROUND_RESIDUAL_MAX, BACKGROUND_RESIDUAL_MIN } from '../renderer/backgroundResidual';
import { VIBRANCE_MAX, VIBRANCE_MIN } from '../image/colorMath';
import type { ExportBackgroundConfig } from './exportTypes';
import { EXPORT_LIMITS } from './exportValidation';

export type ExportRenderWorkerErrorCode =
  | 'INVALID_MESSAGE'
  | 'INVALID_JOB'
  | 'INVALID_DIMENSIONS'
  | 'WEBGL2_UNAVAILABLE'
  | 'OFFSCREEN_CANVAS_UNAVAILABLE'
  | 'CONTEXT_LOST'
  | 'RESOURCE_INITIALIZATION_FAILED'
  | 'RENDER_FAILED'
  | 'CANCELLED'
  | 'INTERNAL_ERROR';

export type ExportRenderWorkerLifecycleState =
  'IDLE' | 'INITIALIZING' | 'READY' | 'CANCELLED' | 'DISPOSED' | 'FAILED';

export type ExportRenderOutputMode = 'rgba' | 'blob';
export type ExportRenderBlobMimeType = 'image/png' | 'image/jpeg';

export interface GifRelayFrameDescriptor {
  readonly frameIndex: number;
  readonly delayMs: number;
  readonly renderElapsedMs: number;
  readonly stage: string;
}

export interface VideoExportFrameDescriptor {
  readonly frameIndex: number;
  readonly renderElapsedMs: number;
  readonly timestampUs: number;
  readonly durationUs: number;
  readonly stage: string;
}

export type VideoExportMuxerCodec = 'V_VP9' | 'V_VP8' | 'avc';

export interface ExportRenderAtlasMipPayload {
  readonly level: 0 | 1 | 2 | 3;
  readonly width: number;
  readonly height: number;
  readonly buffer: ArrayBuffer;
}

export interface ExportRenderAtlasPayload {
  readonly textureWidth: number;
  readonly textureHeight: number;
  readonly cellSizePx: number;
  readonly maxMipLevel: 0 | 1 | 2 | 3;
  readonly mipLevels: readonly ExportRenderAtlasMipPayload[];
}

export interface ExportRenderContractCPayload {
  readonly instanceCount: number;
  readonly bytesPerInstance: typeof GPU_INSTANCE_BYTES_PER_INSTANCE;
  readonly maxGlyphSizeNorm: number;
  readonly buffer: ArrayBuffer;
}

export interface ExportRenderCapabilitiesInfo {
  readonly backend: 'webgl2';
  readonly canvasWidthPx: number;
  readonly canvasHeightPx: number;
  readonly maxTextureSizePx: number;
  readonly maxViewportWidthPx: number;
  readonly maxViewportHeightPx: number;
}

/**
 * Discriminated union of Main Thread -> Export Render Worker messages.
 */
export type ExportRenderWorkerRequest =
  | {
      readonly type: 'INIT_EXPORT_SCENE';
      readonly jobId: number;
      readonly widthPx: number;
      readonly heightPx: number;
      readonly widthNorm: number;
      readonly heightNorm: number;
      readonly background: ExportBackgroundConfig;
      readonly colorVibrance: number;
      readonly backgroundResidualStrength: number;
      readonly atlas: ExportRenderAtlasPayload;
      readonly contractC: ExportRenderContractCPayload;
      readonly sourceBitmap?: ImageBitmap | undefined;
      readonly residualBitmap?: ImageBitmap | undefined;
    }
  | {
      readonly type: 'RENDER_FRAME';
      readonly jobId: number;
      readonly requestId: number;
      readonly frameIndex: number;
      readonly elapsedMs: number;
      readonly outputMode: ExportRenderOutputMode;
      readonly mimeType?: ExportRenderBlobMimeType | undefined;
      readonly quality?: number | undefined;
    }
  | {
      readonly type: 'START_GIF_RELAY';
      readonly jobId: number;
      readonly requestId: number;
      readonly gifJobId: number;
      readonly port: MessagePort;
      readonly frames: readonly GifRelayFrameDescriptor[];
    }
  | {
      readonly type: 'RUN_VIDEO_EXPORT';
      readonly jobId: number;
      readonly requestId: number;
      readonly format: 'WEBM' | 'MP4';
      readonly fps: number;
      readonly bitrateBps: number;
      readonly codec: string;
      readonly muxerCodec: VideoExportMuxerCodec;
      readonly outputMimeType: string;
      readonly fallbackOpaqueHex: string;
      readonly frames: readonly VideoExportFrameDescriptor[];
    }
  | {
      readonly type: 'CANCEL';
      readonly jobId: number;
    }
  | {
      readonly type: 'DISPOSE';
      readonly jobId: number;
    };

/**
 * Discriminated union of Export Render Worker -> Main Thread messages.
 */
export type ExportRenderWorkerResponse =
  | {
      readonly type: 'SCENE_READY';
      readonly jobId: number;
      readonly capabilities: ExportRenderCapabilitiesInfo;
    }
  | {
      readonly type: 'FRAME_RGBA';
      readonly jobId: number;
      readonly requestId: number;
      readonly frameIndex: number;
      readonly rgbaBuffer: ArrayBuffer;
      readonly renderMs?: number | undefined;
      readonly readbackMs?: number | undefined;
    }
  | {
      readonly type: 'FRAME_BLOB';
      readonly jobId: number;
      readonly requestId: number;
      readonly frameIndex: number;
      readonly blob: Blob;
      readonly mimeType: ExportRenderBlobMimeType;
      readonly renderMs?: number | undefined;
    }
  | {
      readonly type: 'RELAY_PROGRESS';
      readonly jobId: number;
      readonly requestId: number;
      readonly frameIndex: number;
      readonly totalFrames: number;
      readonly stage: string;
      readonly encodeMs: number;
    }
  | {
      readonly type: 'RELAY_COMPLETE';
      readonly jobId: number;
      readonly requestId: number;
      readonly totalFrames: number;
      readonly renderMs: number;
      readonly readbackMs: number;
    }
  | {
      readonly type: 'VIDEO_PROGRESS';
      readonly jobId: number;
      readonly requestId: number;
      readonly frameIndex: number;
      readonly totalFrames: number;
      readonly stage: string;
    }
  | {
      readonly type: 'VIDEO_COMPLETE';
      readonly jobId: number;
      readonly requestId: number;
      readonly containerBuffer: ArrayBuffer;
      readonly mimeType: string;
      readonly totalFrames: number;
      readonly renderMs: number;
      readonly encodeMs: number;
    }
  | {
      readonly type: 'CANCELLED';
      readonly jobId: number;
    }
  | {
      readonly type: 'DISPOSED';
      readonly jobId: number;
    }
  | {
      readonly type: 'ERROR';
      readonly jobId: number;
      readonly requestId?: number | undefined;
      readonly code: ExportRenderWorkerErrorCode;
      readonly message: string;
    };

export type ProtocolValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly jobId: number;
      readonly code: ExportRenderWorkerErrorCode;
      readonly message: string;
    };

const VALID_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const VALID_ERROR_CODES: ReadonlySet<string> = new Set<ExportRenderWorkerErrorCode>([
  'INVALID_MESSAGE',
  'INVALID_JOB',
  'INVALID_DIMENSIONS',
  'WEBGL2_UNAVAILABLE',
  'OFFSCREEN_CANVAS_UNAVAILABLE',
  'CONTEXT_LOST',
  'RESOURCE_INITIALIZATION_FAILED',
  'RENDER_FAILED',
  'CANCELLED',
  'INTERNAL_ERROR',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function isDetachedArrayBuffer(buffer: ArrayBuffer): boolean {
  return 'detached' in buffer && buffer.detached === true;
}

function isUsableArrayBuffer(value: unknown): value is ArrayBuffer {
  return value instanceof ArrayBuffer && !isDetachedArrayBuffer(value);
}

function isMipLevel(value: unknown): value is 0 | 1 | 2 | 3 {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

function isBitmapLike(value: unknown): value is ImageBitmap {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value['close'] === 'function' &&
    isPositiveInteger(value['width']) &&
    isPositiveInteger(value['height'])
  );
}

function isMessagePortLike(value: unknown): value is MessagePort {
  if (!isRecord(value)) {
    return false;
  }
  return typeof value['postMessage'] === 'function' && typeof value['close'] === 'function';
}

function isValidMuxerCodec(value: unknown): value is VideoExportMuxerCodec {
  return value === 'V_VP9' || value === 'V_VP8' || value === 'avc';
}

function validateBackground(value: unknown): value is ExportBackgroundConfig {
  if (!isRecord(value)) {
    return false;
  }
  if (value['mode'] === 'transparent') {
    return true;
  }
  if (value['mode'] === 'solid') {
    return typeof value['hexColor'] === 'string' && VALID_HEX_COLOR_RE.test(value['hexColor']);
  }
  return false;
}

export function validateExportDimensions(
  widthPx: unknown,
  heightPx: unknown,
):
  | { readonly ok: true; readonly widthPx: number; readonly heightPx: number }
  | { readonly ok: false; readonly message: string } {
  if (!isPositiveInteger(widthPx) || !isPositiveInteger(heightPx)) {
    return { ok: false, message: 'Export dimensions must be positive integers.' };
  }
  if (
    widthPx < EXPORT_LIMITS.minEdgePx ||
    heightPx < EXPORT_LIMITS.minEdgePx ||
    widthPx > EXPORT_LIMITS.maxStaticEdgePx ||
    heightPx > EXPORT_LIMITS.maxStaticEdgePx
  ) {
    return {
      ok: false,
      message: `Export dimensions (${widthPx}x${heightPx}) fall outside supported bounds (${EXPORT_LIMITS.minEdgePx}..${EXPORT_LIMITS.maxStaticEdgePx} px).`,
    };
  }
  if (widthPx * heightPx > EXPORT_LIMITS.maxStaticPixels) {
    return {
      ok: false,
      message: `Export pixel count (${widthPx * heightPx}) exceeds max static ceiling (${EXPORT_LIMITS.maxStaticPixels}).`,
    };
  }
  return { ok: true, widthPx, heightPx };
}

function validateAtlasPayload(
  raw: unknown,
):
  | { readonly ok: true; readonly atlas: ExportRenderAtlasPayload }
  | { readonly ok: false; readonly message: string } {
  if (!isRecord(raw)) {
    return { ok: false, message: 'Atlas metadata must be a non-null object.' };
  }
  const textureWidth = raw['textureWidth'];
  const textureHeight = raw['textureHeight'];
  const cellSizePx = raw['cellSizePx'];
  const maxMipLevel = raw['maxMipLevel'];
  const mipLevels = raw['mipLevels'];

  if (
    !isPositiveInteger(textureWidth) ||
    !isPositiveInteger(textureHeight) ||
    !isPositiveInteger(cellSizePx) ||
    !isMipLevel(maxMipLevel) ||
    !Array.isArray(mipLevels) ||
    mipLevels.length === 0
  ) {
    return { ok: false, message: 'Atlas metadata fields are invalid or missing mipLevels.' };
  }

  const parsedMips: ExportRenderAtlasMipPayload[] = [];
  for (let i = 0; i < mipLevels.length; i += 1) {
    const mip = mipLevels[i];
    if (!isRecord(mip)) {
      return { ok: false, message: `Atlas mip level ${i} must be an object.` };
    }
    const level = mip['level'];
    const width = mip['width'];
    const height = mip['height'];
    const buffer = mip['buffer'];
    if (
      !isMipLevel(level) ||
      level > maxMipLevel ||
      !isPositiveInteger(width) ||
      !isPositiveInteger(height) ||
      !isUsableArrayBuffer(buffer)
    ) {
      return { ok: false, message: `Atlas mip level ${i} has invalid dimensions or buffer.` };
    }
    const expectedBytes = width * height * 4;
    if (buffer.byteLength !== expectedBytes) {
      return {
        ok: false,
        message: `Atlas mip level ${i} byteLength mismatch (expected ${expectedBytes}, got ${buffer.byteLength}).`,
      };
    }
    parsedMips.push({ level, width, height, buffer });
  }

  return {
    ok: true,
    atlas: { textureWidth, textureHeight, cellSizePx, maxMipLevel, mipLevels: parsedMips },
  };
}

function validateContractCPayload(
  raw: unknown,
):
  | { readonly ok: true; readonly contractC: ExportRenderContractCPayload }
  | { readonly ok: false; readonly message: string } {
  if (!isRecord(raw)) {
    return { ok: false, message: 'Contract C payload must be a non-null object.' };
  }
  const instanceCount = raw['instanceCount'];
  const bytesPerInstance = raw['bytesPerInstance'];
  const maxGlyphSizeNorm = raw['maxGlyphSizeNorm'];
  const buffer = raw['buffer'];

  if (!isNonNegativeInteger(instanceCount)) {
    return { ok: false, message: 'Contract C instanceCount must be a non-negative integer.' };
  }
  if (bytesPerInstance !== GPU_INSTANCE_BYTES_PER_INSTANCE) {
    return {
      ok: false,
      message: `Contract C bytesPerInstance must equal ${GPU_INSTANCE_BYTES_PER_INSTANCE}.`,
    };
  }
  if (!isPositiveFinite(maxGlyphSizeNorm)) {
    return { ok: false, message: 'Contract C maxGlyphSizeNorm must be positive and finite.' };
  }
  if (!isUsableArrayBuffer(buffer)) {
    return { ok: false, message: 'Contract C buffer must be a valid non-detached ArrayBuffer.' };
  }
  const expectedBytes = instanceCount * GPU_INSTANCE_BYTES_PER_INSTANCE;
  if (buffer.byteLength !== expectedBytes) {
    return {
      ok: false,
      message: `Contract C buffer byteLength mismatch (expected ${expectedBytes}, got ${buffer.byteLength}).`,
    };
  }

  return {
    ok: true,
    contractC: {
      instanceCount,
      bytesPerInstance: GPU_INSTANCE_BYTES_PER_INSTANCE,
      maxGlyphSizeNorm,
      buffer,
    },
  };
}

/**
 * Validates incoming untrusted Main -> Worker requests before any state mutation or allocation.
 */
export function validateExportRenderWorkerRequest(
  raw: unknown,
): ProtocolValidationResult<ExportRenderWorkerRequest> {
  if (!isRecord(raw)) {
    return {
      ok: false,
      jobId: -1,
      code: 'INVALID_MESSAGE',
      message: 'Export render worker received a non-object message.',
    };
  }

  const jobId = raw['jobId'];
  if (!isPositiveInteger(jobId)) {
    return {
      ok: false,
      jobId: -1,
      code: 'INVALID_JOB',
      message: 'Export render worker message is missing a valid positive integer jobId.',
    };
  }

  const type = raw['type'];
  if (type === 'CANCEL' || type === 'DISPOSE') {
    return { ok: true, value: { type, jobId } };
  }

  if (type === 'INIT_EXPORT_SCENE') {
    const dims = validateExportDimensions(raw['widthPx'], raw['heightPx']);
    if (!dims.ok) {
      return { ok: false, jobId, code: 'INVALID_DIMENSIONS', message: dims.message };
    }
    const widthNorm = raw['widthNorm'];
    const heightNorm = raw['heightNorm'];
    if (!isPositiveFinite(widthNorm) || !isPositiveFinite(heightNorm)) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_DIMENSIONS',
        message: 'Canonical portrait widthNorm and heightNorm must be positive finite numbers.',
      };
    }
    const background = raw['background'];
    if (!validateBackground(background)) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: 'Invalid export background configuration.',
      };
    }
    const colorVibrance = raw['colorVibrance'];
    if (
      typeof colorVibrance !== 'number' ||
      !Number.isFinite(colorVibrance) ||
      colorVibrance < VIBRANCE_MIN ||
      colorVibrance > VIBRANCE_MAX
    ) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: `colorVibrance must be finite within [${VIBRANCE_MIN}, ${VIBRANCE_MAX}].`,
      };
    }
    const residualStrength = raw['backgroundResidualStrength'];
    if (
      typeof residualStrength !== 'number' ||
      !Number.isFinite(residualStrength) ||
      residualStrength < BACKGROUND_RESIDUAL_MIN ||
      residualStrength > BACKGROUND_RESIDUAL_MAX
    ) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: `backgroundResidualStrength must be finite within [${BACKGROUND_RESIDUAL_MIN}, ${BACKGROUND_RESIDUAL_MAX}].`,
      };
    }

    const atlasRes = validateAtlasPayload(raw['atlas']);
    if (!atlasRes.ok) {
      return { ok: false, jobId, code: 'INVALID_MESSAGE', message: atlasRes.message };
    }

    const contractRes = validateContractCPayload(raw['contractC']);
    if (!contractRes.ok) {
      return { ok: false, jobId, code: 'INVALID_MESSAGE', message: contractRes.message };
    }

    const sourceBitmap = raw['sourceBitmap'];
    if (sourceBitmap !== undefined && !isBitmapLike(sourceBitmap)) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: 'Optional sourceBitmap must be a valid ImageBitmap.',
      };
    }

    const residualBitmap = raw['residualBitmap'];
    if (residualBitmap !== undefined && !isBitmapLike(residualBitmap)) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: 'Optional residualBitmap must be a valid ImageBitmap.',
      };
    }

    return {
      ok: true,
      value: {
        type: 'INIT_EXPORT_SCENE',
        jobId,
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
        widthNorm,
        heightNorm,
        background,
        colorVibrance,
        backgroundResidualStrength: residualStrength,
        atlas: atlasRes.atlas,
        contractC: contractRes.contractC,
        ...(sourceBitmap !== undefined ? { sourceBitmap } : {}),
        ...(residualBitmap !== undefined ? { residualBitmap } : {}),
      },
    };
  }

  if (type === 'RENDER_FRAME') {
    const requestId = raw['requestId'];
    const frameIndex = raw['frameIndex'];
    const elapsedMs = raw['elapsedMs'];
    const outputMode = raw['outputMode'];
    if (!isPositiveInteger(requestId)) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: 'RENDER_FRAME requestId must be a positive integer.',
      };
    }
    if (!isNonNegativeInteger(frameIndex)) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: 'RENDER_FRAME frameIndex must be a non-negative integer.',
      };
    }
    if (!isNonNegativeFinite(elapsedMs)) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: 'RENDER_FRAME elapsedMs must be a non-negative finite number.',
      };
    }
    if (outputMode !== 'rgba' && outputMode !== 'blob') {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: 'RENDER_FRAME outputMode must be "rgba" or "blob".',
      };
    }
    const mimeType = raw['mimeType'];
    const quality = raw['quality'];
    if (outputMode === 'blob') {
      if (mimeType !== 'image/png' && mimeType !== 'image/jpeg') {
        return {
          ok: false,
          jobId,
          code: 'INVALID_MESSAGE',
          message: 'RENDER_FRAME blob mode requires mimeType "image/png" or "image/jpeg".',
        };
      }
      if (
        quality !== undefined &&
        (typeof quality !== 'number' ||
          !Number.isFinite(quality) ||
          quality < EXPORT_LIMITS.minQuality ||
          quality > EXPORT_LIMITS.maxQuality)
      ) {
        return {
          ok: false,
          jobId,
          code: 'INVALID_MESSAGE',
          message: `RENDER_FRAME quality must be finite within [${EXPORT_LIMITS.minQuality}, ${EXPORT_LIMITS.maxQuality}].`,
        };
      }
    }

    return {
      ok: true,
      value: {
        type: 'RENDER_FRAME',
        jobId,
        requestId,
        frameIndex,
        elapsedMs,
        outputMode,
        ...(outputMode === 'blob' && (mimeType === 'image/png' || mimeType === 'image/jpeg')
          ? { mimeType }
          : {}),
        ...(quality !== undefined && typeof quality === 'number' ? { quality } : {}),
      },
    };
  }

  if (type === 'START_GIF_RELAY') {
    const requestId = raw['requestId'];
    const gifJobId = raw['gifJobId'];
    const port = raw['port'];
    const frames = raw['frames'];
    if (
      !isPositiveInteger(requestId) ||
      !isPositiveInteger(gifJobId) ||
      !isMessagePortLike(port) ||
      !Array.isArray(frames) ||
      frames.length === 0
    ) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: 'START_GIF_RELAY payload is missing valid requestId, gifJobId, port, or frames.',
      };
    }
    const parsedFrames: GifRelayFrameDescriptor[] = [];
    for (let i = 0; i < frames.length; i += 1) {
      const f = frames[i];
      if (
        !isRecord(f) ||
        f['frameIndex'] !== i ||
        !isNonNegativeFinite(f['delayMs']) ||
        !isNonNegativeFinite(f['renderElapsedMs']) ||
        typeof f['stage'] !== 'string'
      ) {
        return {
          ok: false,
          jobId,
          code: 'INVALID_MESSAGE',
          message: `START_GIF_RELAY frame descriptor at index ${i} is invalid or out of order.`,
        };
      }
      parsedFrames.push({
        frameIndex: i,
        delayMs: f['delayMs'],
        renderElapsedMs: f['renderElapsedMs'],
        stage: f['stage'],
      });
    }
    return {
      ok: true,
      value: {
        type: 'START_GIF_RELAY',
        jobId,
        requestId,
        gifJobId,
        port,
        frames: parsedFrames,
      },
    };
  }

  if (type === 'RUN_VIDEO_EXPORT') {
    const requestId = raw['requestId'];
    const format = raw['format'];
    const fps = raw['fps'];
    const bitrateBps = raw['bitrateBps'];
    const codec = raw['codec'];
    const muxerCodec = raw['muxerCodec'];
    const outputMimeType = raw['outputMimeType'];
    const fallbackOpaqueHex = raw['fallbackOpaqueHex'];
    const frames = raw['frames'];
    if (
      !isPositiveInteger(requestId) ||
      (format !== 'WEBM' && format !== 'MP4') ||
      !isPositiveFinite(fps) ||
      !isPositiveFinite(bitrateBps) ||
      typeof codec !== 'string' ||
      codec.length === 0 ||
      !isValidMuxerCodec(muxerCodec) ||
      typeof outputMimeType !== 'string' ||
      outputMimeType.length === 0 ||
      typeof fallbackOpaqueHex !== 'string' ||
      !VALID_HEX_COLOR_RE.test(fallbackOpaqueHex) ||
      !Array.isArray(frames) ||
      frames.length === 0
    ) {
      return {
        ok: false,
        jobId,
        code: 'INVALID_MESSAGE',
        message: 'RUN_VIDEO_EXPORT payload is invalid.',
      };
    }
    const parsedFrames: VideoExportFrameDescriptor[] = [];
    for (let i = 0; i < frames.length; i += 1) {
      const f = frames[i];
      if (
        !isRecord(f) ||
        f['frameIndex'] !== i ||
        !isNonNegativeFinite(f['renderElapsedMs']) ||
        !isNonNegativeFinite(f['timestampUs']) ||
        !isPositiveFinite(f['durationUs']) ||
        typeof f['stage'] !== 'string'
      ) {
        return {
          ok: false,
          jobId,
          code: 'INVALID_MESSAGE',
          message: `RUN_VIDEO_EXPORT frame descriptor at index ${i} is invalid or out of order.`,
        };
      }
      parsedFrames.push({
        frameIndex: i,
        renderElapsedMs: f['renderElapsedMs'],
        timestampUs: f['timestampUs'],
        durationUs: f['durationUs'],
        stage: f['stage'],
      });
    }
    return {
      ok: true,
      value: {
        type: 'RUN_VIDEO_EXPORT',
        jobId,
        requestId,
        format,
        fps,
        bitrateBps,
        codec,
        muxerCodec,
        outputMimeType,
        fallbackOpaqueHex,
        frames: parsedFrames,
      },
    };
  }

  return {
    ok: false,
    jobId,
    code: 'INVALID_MESSAGE',
    message: `Export render worker received unsupported message type "${String(type)}".`,
  };
}

/**
 * Validates Worker -> Main Thread response payloads before resolving client promises.
 */
export function validateExportRenderWorkerResponse(
  raw: unknown,
): ProtocolValidationResult<ExportRenderWorkerResponse> {
  if (!isRecord(raw)) {
    return {
      ok: false,
      jobId: -1,
      code: 'INVALID_MESSAGE',
      message: 'Export render worker returned a non-object response.',
    };
  }

  const rawJobId = raw['jobId'];
  const type = raw['type'];
  if (typeof type !== 'string') {
    return {
      ok: false,
      jobId: -1,
      code: 'INVALID_MESSAGE',
      message: 'Export render worker response is missing a string type.',
    };
  }

  if (type === 'ERROR') {
    const errorJobId =
      typeof rawJobId === 'number' && Number.isInteger(rawJobId) && rawJobId >= -1 ? rawJobId : -1;
    const code = raw['code'];
    const message = raw['message'];
    const requestId = raw['requestId'];
    if (
      typeof code !== 'string' ||
      !VALID_ERROR_CODES.has(code) ||
      typeof message !== 'string' ||
      (requestId !== undefined && !isPositiveInteger(requestId))
    ) {
      return {
        ok: false,
        jobId: errorJobId,
        code: 'INVALID_MESSAGE',
        message: 'Export render worker ERROR payload is malformed.',
      };
    }
    return {
      ok: true,
      value: {
        type: 'ERROR',
        jobId: errorJobId,
        code: code as ExportRenderWorkerErrorCode,
        message,
        ...(requestId !== undefined ? { requestId } : {}),
      },
    };
  }

  if (!isPositiveInteger(rawJobId)) {
    return {
      ok: false,
      jobId: -1,
      code: 'INVALID_JOB',
      message: 'Export render worker response is missing a valid positive integer jobId.',
    };
  }

  if (type === 'CANCELLED' || type === 'DISPOSED') {
    return { ok: true, value: { type, jobId: rawJobId } };
  }

  if (type === 'SCENE_READY') {
    const caps = raw['capabilities'];
    if (
      !isRecord(caps) ||
      caps['backend'] !== 'webgl2' ||
      !isPositiveInteger(caps['canvasWidthPx']) ||
      !isPositiveInteger(caps['canvasHeightPx']) ||
      !isPositiveInteger(caps['maxTextureSizePx']) ||
      !isPositiveInteger(caps['maxViewportWidthPx']) ||
      !isPositiveInteger(caps['maxViewportHeightPx'])
    ) {
      return {
        ok: false,
        jobId: rawJobId,
        code: 'INVALID_MESSAGE',
        message: 'SCENE_READY capabilities payload is invalid.',
      };
    }
    return {
      ok: true,
      value: {
        type: 'SCENE_READY',
        jobId: rawJobId,
        capabilities: {
          backend: 'webgl2',
          canvasWidthPx: caps['canvasWidthPx'],
          canvasHeightPx: caps['canvasHeightPx'],
          maxTextureSizePx: caps['maxTextureSizePx'],
          maxViewportWidthPx: caps['maxViewportWidthPx'],
          maxViewportHeightPx: caps['maxViewportHeightPx'],
        },
      },
    };
  }

  if (type === 'FRAME_RGBA') {
    const requestId = raw['requestId'];
    const frameIndex = raw['frameIndex'];
    const rgbaBuffer = raw['rgbaBuffer'];
    const renderMs = raw['renderMs'];
    const readbackMs = raw['readbackMs'];
    if (
      !isPositiveInteger(requestId) ||
      !isNonNegativeInteger(frameIndex) ||
      !isUsableArrayBuffer(rgbaBuffer) ||
      (renderMs !== undefined && !isNonNegativeFinite(renderMs)) ||
      (readbackMs !== undefined && !isNonNegativeFinite(readbackMs))
    ) {
      return {
        ok: false,
        jobId: rawJobId,
        code: 'INVALID_MESSAGE',
        message: 'FRAME_RGBA payload is invalid.',
      };
    }
    return {
      ok: true,
      value: {
        type: 'FRAME_RGBA',
        jobId: rawJobId,
        requestId,
        frameIndex,
        rgbaBuffer,
        ...(renderMs !== undefined ? { renderMs } : {}),
        ...(readbackMs !== undefined ? { readbackMs } : {}),
      },
    };
  }

  if (type === 'FRAME_BLOB') {
    const requestId = raw['requestId'];
    const frameIndex = raw['frameIndex'];
    const blob = raw['blob'];
    const mimeType = raw['mimeType'];
    const renderMs = raw['renderMs'];
    if (
      !isPositiveInteger(requestId) ||
      !isNonNegativeInteger(frameIndex) ||
      !(blob instanceof Blob) ||
      (mimeType !== 'image/png' && mimeType !== 'image/jpeg') ||
      (renderMs !== undefined && !isNonNegativeFinite(renderMs))
    ) {
      return {
        ok: false,
        jobId: rawJobId,
        code: 'INVALID_MESSAGE',
        message: 'FRAME_BLOB payload is invalid.',
      };
    }
    return {
      ok: true,
      value: {
        type: 'FRAME_BLOB',
        jobId: rawJobId,
        requestId,
        frameIndex,
        blob,
        mimeType,
        ...(renderMs !== undefined ? { renderMs } : {}),
      },
    };
  }

  if (type === 'RELAY_PROGRESS') {
    const requestId = raw['requestId'];
    const frameIndex = raw['frameIndex'];
    const totalFrames = raw['totalFrames'];
    const stage = raw['stage'];
    const encodeMs = raw['encodeMs'];
    if (
      !isPositiveInteger(requestId) ||
      !isNonNegativeInteger(frameIndex) ||
      !isPositiveInteger(totalFrames) ||
      typeof stage !== 'string' ||
      !isNonNegativeFinite(encodeMs)
    ) {
      return {
        ok: false,
        jobId: rawJobId,
        code: 'INVALID_MESSAGE',
        message: 'RELAY_PROGRESS payload is invalid.',
      };
    }
    return {
      ok: true,
      value: {
        type: 'RELAY_PROGRESS',
        jobId: rawJobId,
        requestId,
        frameIndex,
        totalFrames,
        stage,
        encodeMs,
      },
    };
  }

  if (type === 'RELAY_COMPLETE') {
    const requestId = raw['requestId'];
    const totalFrames = raw['totalFrames'];
    const renderMs = raw['renderMs'];
    const readbackMs = raw['readbackMs'];
    if (
      !isPositiveInteger(requestId) ||
      !isPositiveInteger(totalFrames) ||
      !isNonNegativeFinite(renderMs) ||
      !isNonNegativeFinite(readbackMs)
    ) {
      return {
        ok: false,
        jobId: rawJobId,
        code: 'INVALID_MESSAGE',
        message: 'RELAY_COMPLETE payload is invalid.',
      };
    }
    return {
      ok: true,
      value: {
        type: 'RELAY_COMPLETE',
        jobId: rawJobId,
        requestId,
        totalFrames,
        renderMs,
        readbackMs,
      },
    };
  }

  if (type === 'VIDEO_PROGRESS') {
    const requestId = raw['requestId'];
    const frameIndex = raw['frameIndex'];
    const totalFrames = raw['totalFrames'];
    const stage = raw['stage'];
    if (
      !isPositiveInteger(requestId) ||
      !isNonNegativeInteger(frameIndex) ||
      !isPositiveInteger(totalFrames) ||
      typeof stage !== 'string'
    ) {
      return {
        ok: false,
        jobId: rawJobId,
        code: 'INVALID_MESSAGE',
        message: 'VIDEO_PROGRESS payload is invalid.',
      };
    }
    return {
      ok: true,
      value: {
        type: 'VIDEO_PROGRESS',
        jobId: rawJobId,
        requestId,
        frameIndex,
        totalFrames,
        stage,
      },
    };
  }

  if (type === 'VIDEO_COMPLETE') {
    const requestId = raw['requestId'];
    const containerBuffer = raw['containerBuffer'];
    const mimeType = raw['mimeType'];
    const totalFrames = raw['totalFrames'];
    const renderMs = raw['renderMs'];
    const encodeMs = raw['encodeMs'];
    if (
      !isPositiveInteger(requestId) ||
      !isUsableArrayBuffer(containerBuffer) ||
      typeof mimeType !== 'string' ||
      mimeType.length === 0 ||
      !isPositiveInteger(totalFrames) ||
      !isNonNegativeFinite(renderMs) ||
      !isNonNegativeFinite(encodeMs)
    ) {
      return {
        ok: false,
        jobId: rawJobId,
        code: 'INVALID_MESSAGE',
        message: 'VIDEO_COMPLETE payload is invalid.',
      };
    }
    return {
      ok: true,
      value: {
        type: 'VIDEO_COMPLETE',
        jobId: rawJobId,
        requestId,
        containerBuffer,
        mimeType,
        totalFrames,
        renderMs,
        encodeMs,
      },
    };
  }

  return {
    ok: false,
    jobId: rawJobId,
    code: 'INVALID_MESSAGE',
    message: `Export render worker returned unsupported response type "${type}".`,
  };
}
