import type { CropRect } from '../../types/contracts';
import { applyExposureToRgbaInPlace } from '../image/colorMath';

export interface PreparedSourceTexture {
  readonly canvas: HTMLCanvasElement;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly crop: CropRect;
  readonly naturalWidthPx: number;
  readonly naturalHeightPx: number;
  readonly revision: number;
  close(): void;
}

export interface PrepareSourceTextureOptions {
  readonly objectUrl: string;
  readonly crop: CropRect;
  readonly naturalWidthPx: number;
  readonly naturalHeightPx: number;
  readonly maxTextureSizePx: number;
  /** Phase 6F-B exposure compensation in EV stops; omitted/0 = identity. */
  readonly exposureEV?: number | undefined;
  readonly revision?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
}

export function canonicalPortraitToSourceUv(
  x: number,
  y: number,
  widthNorm: number,
  heightNorm: number,
): { readonly u: number; readonly v: number } {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new RangeError('Canonical position must be finite.');
  }
  if (!(widthNorm > 0) || !(heightNorm > 0)) {
    throw new RangeError('Canonical portrait dimensions must be positive.');
  }
  return {
    u: Math.min(1, Math.max(0, (x + widthNorm * 0.5) / widthNorm)),
    v: Math.min(1, Math.max(0, (y + heightNorm * 0.5) / heightNorm)),
  };
}

export function validateCropRect(
  crop: CropRect,
  naturalWidthPx: number,
  naturalHeightPx: number,
): CropRect {
  if (
    !Number.isFinite(crop.x) ||
    !Number.isFinite(crop.y) ||
    !Number.isFinite(crop.width) ||
    !Number.isFinite(crop.height) ||
    crop.x < 0 ||
    crop.y < 0 ||
    crop.width <= 0 ||
    crop.height <= 0 ||
    crop.x + crop.width > 1.000001 ||
    crop.y + crop.height > 1.000001 ||
    !Number.isInteger(naturalWidthPx) ||
    !Number.isInteger(naturalHeightPx) ||
    naturalWidthPx <= 0 ||
    naturalHeightPx <= 0
  ) {
    throw new RangeError('Invalid source crop or natural dimensions.');
  }
  return crop;
}

export async function prepareCroppedSourceTexture(
  options: PrepareSourceTextureOptions,
): Promise<PreparedSourceTexture> {
  throwIfAborted(options.signal);
  if (!options.objectUrl.startsWith('blob:')) {
    throw new Error('Refusing non-local source URL.');
  }
  const crop = validateCropRect(options.crop, options.naturalWidthPx, options.naturalHeightPx);
  const maxTextureSizePx =
    Number.isInteger(options.maxTextureSizePx) && options.maxTextureSizePx > 0
      ? options.maxTextureSizePx
      : 2048;

  const response = await fetch(options.objectUrl);
  throwIfAborted(options.signal);
  if (!response.ok) {
    throw new Error(`Failed to load local source texture (${response.status}).`);
  }
  const blob = await response.blob();
  throwIfAborted(options.signal);
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    throwIfAborted(options.signal);
    const sx = Math.max(0, Math.round(crop.x * options.naturalWidthPx));
    const sy = Math.max(0, Math.round(crop.y * options.naturalHeightPx));
    const sw = Math.max(1, Math.round(crop.width * options.naturalWidthPx));
    const sh = Math.max(1, Math.round(crop.height * options.naturalHeightPx));
    const sourceAspect = sw / sh;
    let widthPx = sw;
    let heightPx = sh;
    if (Math.max(widthPx, heightPx) > maxTextureSizePx) {
      if (widthPx >= heightPx) {
        widthPx = maxTextureSizePx;
        heightPx = Math.max(1, Math.round(widthPx / sourceAspect));
      } else {
        heightPx = maxTextureSizePx;
        widthPx = Math.max(1, Math.round(heightPx * sourceAspect));
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext('2d', { willReadFrequently: false });
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      throw new Error('Canvas 2D is unavailable for source texture preparation.');
    }
    ctx.clearRect(0, 0, widthPx, heightPx);
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, widthPx, heightPx);
    throwIfAborted(options.signal);
    const exposureEV = options.exposureEV ?? 0;
    if (exposureEV !== 0) {
      // Same canonical transform as worker preprocessing (single implementation in
      // colorMath): linear-light EV multiplier with soft highlight shoulder.
      const imageData = ctx.getImageData(0, 0, widthPx, heightPx);
      applyExposureToRgbaInPlace(imageData.data, exposureEV);
      ctx.putImageData(imageData, 0, 0);
      throwIfAborted(options.signal);
    }
    return {
      canvas,
      widthPx,
      heightPx,
      crop,
      naturalWidthPx: options.naturalWidthPx,
      naturalHeightPx: options.naturalHeightPx,
      revision: options.revision ?? 0,
      close() {
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  } finally {
    bitmap.close();
  }
}
