import type { ExportFormat } from '../../types/contracts';
import { DEFAULT_BACKGROUND_COLOR } from '../../types/contracts';
import { parseHexBackgroundColor } from '../renderer/rendererTypes';
import { EXPORT_MIME_TYPES, isMimeCompatibleWithFormat } from './exportDownload';
import { ExportError, type ExportResourceTracker } from './exportTypes';

export const DEFAULT_JPEG_BACKGROUND_COLOR = DEFAULT_BACKGROUND_COLOR;
export const DEFAULT_JPEG_QUALITY = 0.92 as const;

export interface RasterEncodingContext2DLike {
  putImageData(imageData: ImageData, dx: number, dy: number): void;
  createImageData?: ((width: number, height: number) => ImageData) | undefined;
}

export interface RasterEncodingSurface {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly ctx: RasterEncodingContext2DLike;
  encodeToBlob(mimeType: string, quality?: number): Promise<Blob | null>;
  release(): void;
}

export type RasterSurfaceFactory = (widthPx: number, heightPx: number) => RasterEncodingSurface;

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ExportError('CANCELLED', 'Raster export encoding cancelled.');
  }
}

/**
 * Composites straight RGBA pixels onto an explicit opaque hex background using
 * exact Porter-Duff source-over blending so JPEG never inherits black browser defaults.
 */
export function compositeRgbaOverSolidBackground(
  rgba: Uint8ClampedArray,
  backgroundHex: string = DEFAULT_JPEG_BACKGROUND_COLOR,
  options?: { readonly inPlace?: boolean | undefined },
): Uint8ClampedArray {
  if (rgba.byteLength % 4 !== 0) {
    throw new ExportError(
      'RENDER_FAILED',
      `Invalid RGBA byte length ${rgba.byteLength}; expected a multiple of 4.`,
    );
  }

  const bg = parseHexBackgroundColor(backgroundHex);
  const bgR = Math.round(bg.r * 255);
  const bgG = Math.round(bg.g * 255);
  const bgB = Math.round(bg.b * 255);

  const out = options?.inPlace ? rgba : new Uint8ClampedArray(rgba);
  for (let i = 0; i < out.length; i += 4) {
    const a = out[i + 3] ?? 0;
    if (a === 255) {
      continue;
    }
    if (a === 0) {
      out[i] = bgR;
      out[i + 1] = bgG;
      out[i + 2] = bgB;
      out[i + 3] = 255;
      continue;
    }
    const invA = 255 - a;
    out[i] = Math.min(255, Math.round(((out[i] ?? 0) * a + bgR * invA) / 255));
    out[i + 1] = Math.min(255, Math.round(((out[i + 1] ?? 0) * a + bgG * invA) / 255));
    out[i + 2] = Math.min(255, Math.round(((out[i + 2] ?? 0) * a + bgB * invA) / 255));
    out[i + 3] = 255;
  }
  return out;
}

function createImageDataView(
  ctx: RasterEncodingContext2DLike,
  rgba: Uint8ClampedArray,
  widthPx: number,
  heightPx: number,
): ImageData {
  if (typeof ImageData === 'function') {
    if (rgba.buffer instanceof ArrayBuffer) {
      const zeroCopyView = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
      return new ImageData(zeroCopyView, widthPx, heightPx);
    }
    return new ImageData(new Uint8ClampedArray(rgba), widthPx, heightPx);
  }

  if (typeof ctx.createImageData === 'function') {
    const imageData = ctx.createImageData(widthPx, heightPx);
    imageData.data.set(rgba);
    return imageData;
  }

  throw new ExportError(
    'ENCODING_FAILED',
    'ImageData constructor and Canvas 2D createImageData are unavailable in this environment.',
  );
}

/**
 * Allocates an off-DOM raster encoding surface preferring OffscreenCanvas
 * (`convertToBlob`) with an automatic HTMLCanvasElement (`toBlob`) fallback.
 */
export function createDefaultRasterSurface(
  widthPx: number,
  heightPx: number,
): RasterEncodingSurface {
  if (typeof OffscreenCanvas === 'function') {
    try {
      const offscreen = new OffscreenCanvas(widthPx, heightPx);
      if (typeof offscreen.convertToBlob === 'function') {
        const ctx = offscreen.getContext('2d');
        if (ctx) {
          return {
            canvas: offscreen,
            ctx,
            encodeToBlob: (mimeType, quality) =>
              offscreen.convertToBlob(
                quality !== undefined ? { type: mimeType, quality } : { type: mimeType },
              ),
            release: () => {
              offscreen.width = 0;
              offscreen.height = 0;
            },
          };
        }
      }
      offscreen.width = 0;
      offscreen.height = 0;
    } catch {
      // Fall back to DOM HTMLCanvasElement below if OffscreenCanvas is unavailable or restricted
    }
  }

  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      throw new ExportError(
        'CONTEXT_INITIALIZATION_FAILED',
        'Canvas 2D context is unavailable for binary raster encoding.',
      );
    }
    if (typeof canvas.toBlob !== 'function') {
      canvas.width = 0;
      canvas.height = 0;
      throw new ExportError(
        'ENCODING_FAILED',
        'HTMLCanvasElement.toBlob is unavailable in this environment.',
      );
    }
    return {
      canvas,
      ctx,
      encodeToBlob: (mimeType, quality) =>
        new Promise<Blob | null>((resolve, reject) => {
          try {
            canvas.toBlob((blob) => resolve(blob), mimeType, quality);
          } catch (err) {
            reject(err);
          }
        }),
      release: () => {
        canvas.width = 0;
        canvas.height = 0;
        canvas.remove();
      },
    };
  }

  throw new ExportError(
    'CANVAS_CREATION_FAILED',
    'No OffscreenCanvas or HTMLCanvasElement encoding surface is available.',
  );
}

export interface EncodeRgbaToRasterBlobOptions {
  readonly rgba: Uint8ClampedArray;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly format: 'PNG' | 'JPEG';
  readonly quality?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly resources?: ExportResourceTracker | undefined;
  readonly surfaceFactory?: RasterSurfaceFactory | undefined;
}

/**
 * Encodes top-to-bottom straight RGBA pixels into a validated PNG or JPEG Blob
 * using native browser canvas encoding (no Base64/data URL intermediates).
 */
export async function encodeRgbaToRasterBlob(options: EncodeRgbaToRasterBlobOptions): Promise<{
  readonly blob: Blob;
  readonly mimeType: string;
}> {
  throwIfAborted(options.signal);

  const expectedByteLength = options.widthPx * options.heightPx * 4;
  if (
    !Number.isInteger(options.widthPx) ||
    !Number.isInteger(options.heightPx) ||
    options.widthPx <= 0 ||
    options.heightPx <= 0 ||
    options.rgba.byteLength !== expectedByteLength
  ) {
    throw new ExportError(
      'RENDER_FAILED',
      `Raster buffer mismatch for ${options.format}: expected ${expectedByteLength} bytes (${options.widthPx}x${options.heightPx}), got ${options.rgba.byteLength}.`,
    );
  }

  const targetMimeType = EXPORT_MIME_TYPES[options.format][0]!;
  const factory = options.surfaceFactory ?? createDefaultRasterSurface;
  const surface = factory(options.widthPx, options.heightPx);
  options.resources?.registerCanvas(surface.canvas);
  options.resources?.registerDisposer(() => surface.release());

  try {
    throwIfAborted(options.signal);
    const imageData = createImageDataView(
      surface.ctx,
      options.rgba,
      options.widthPx,
      options.heightPx,
    );
    surface.ctx.putImageData(imageData, 0, 0);

    throwIfAborted(options.signal);
    const blob = await surface.encodeToBlob(targetMimeType, options.quality);
    throwIfAborted(options.signal);

    if (!(blob instanceof Blob) || !Number.isFinite(blob.size) || blob.size <= 0) {
      throw new ExportError(
        'ENCODING_FAILED',
        `${options.format} browser encoder returned an empty or null Blob.`,
        { format: options.format },
      );
    }

    const resolvedMime = blob.type.length > 0 ? blob.type : targetMimeType;
    const targetFormat: ExportFormat = options.format;
    if (!isMimeCompatibleWithFormat(resolvedMime, targetFormat)) {
      throw new ExportError(
        'ENCODING_FAILED',
        `${options.format} encoder returned unexpected MIME type "${resolvedMime}".`,
        { format: options.format, mimeType: resolvedMime },
      );
    }

    return {
      blob,
      mimeType: targetMimeType,
    };
  } catch (error) {
    if (error instanceof ExportError) {
      throw error;
    }
    throw new ExportError(
      'ENCODING_FAILED',
      error instanceof Error ? error.message : `${options.format} binary encoding failed.`,
      { format: options.format },
    );
  } finally {
    surface.release();
  }
}
