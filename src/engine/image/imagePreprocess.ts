import type { CropRect } from '../../types/contracts';
import { assertFiniteNumber, assertPositiveFiniteNumber } from '../portrait/validation';
import { applyExposureToRgbaInPlace } from './colorMath';

export interface AnalysisDimensions {
  readonly sourceX: number;
  readonly sourceY: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly analysisWidth: number;
  readonly analysisHeight: number;
  readonly aspectRatio: number;
}

export interface CanonicalPortraitDimensions {
  readonly aspectRatio: number;
  readonly widthNorm: number;
  readonly heightNorm: number;
}

export interface PreprocessedRgbaResult {
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: number;
  readonly rgbaPixels: Uint8ClampedArray;
}

const MAX_SAFE_DIMENSION_PX = 32768;

/**
 * Computes exact canonical isotropic portrait dimensions directly from authoritative
 * source/crop aspect ratio without integer raster-rounding distortion.
 */
export function computeCanonicalPortraitDimensions(
  aspectRatio: number,
): CanonicalPortraitDimensions {
  const validAspect = assertPositiveFiniteNumber(aspectRatio, 'aspectRatio');
  const widthNorm = validAspect >= 1 ? 1 : validAspect;
  const heightNorm = validAspect >= 1 ? 1 / validAspect : 1;
  return {
    aspectRatio: validAspect,
    widthNorm,
    heightNorm,
  };
}

/**
 * Validates natural image dimensions, normalized CropRect, and target max analysis edge,
 * computing exact aspect-preserving integer dimensions without accidental stretching.
 */
export function computeAnalysisDimensions(
  naturalWidth: number,
  naturalHeight: number,
  crop: CropRect,
  analysisMaxEdgePx: number,
): AnalysisDimensions {
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth < 1 ||
    naturalHeight < 1 ||
    naturalWidth > MAX_SAFE_DIMENSION_PX ||
    naturalHeight > MAX_SAFE_DIMENSION_PX
  ) {
    throw new RangeError(
      `Invalid source image dimensions: ${String(naturalWidth)}x${String(naturalHeight)}.`,
    );
  }

  if (!Number.isFinite(analysisMaxEdgePx) || analysisMaxEdgePx < 16) {
    throw new RangeError(`Invalid analysis max edge: ${String(analysisMaxEdgePx)}.`);
  }

  assertFiniteNumber(crop.x, 'crop.x');
  assertFiniteNumber(crop.y, 'crop.y');
  assertPositiveFiniteNumber(crop.width, 'crop.width');
  assertPositiveFiniteNumber(crop.height, 'crop.height');

  const safeCropX = Math.min(1, Math.max(0, crop.x));
  const safeCropY = Math.min(1, Math.max(0, crop.y));
  const safeCropW = Math.min(1 - safeCropX, Math.max(1e-4, crop.width));
  const safeCropH = Math.min(1 - safeCropY, Math.max(1e-4, crop.height));

  const sourceX = Math.max(0, Math.min(naturalWidth - 1, Math.round(safeCropX * naturalWidth)));
  const sourceY = Math.max(0, Math.min(naturalHeight - 1, Math.round(safeCropY * naturalHeight)));
  const sourceWidth = Math.max(
    1,
    Math.min(naturalWidth - sourceX, Math.round(safeCropW * naturalWidth)),
  );
  const sourceHeight = Math.max(
    1,
    Math.min(naturalHeight - sourceY, Math.round(safeCropH * naturalHeight)),
  );

  const aspectRatio = sourceWidth / sourceHeight;
  const targetMax = Math.round(analysisMaxEdgePx);

  let analysisWidth: number;
  let analysisHeight: number;
  if (sourceWidth >= sourceHeight) {
    analysisWidth = targetMax;
    analysisHeight = Math.max(1, Math.round(targetMax / aspectRatio));
  } else {
    analysisHeight = targetMax;
    analysisWidth = Math.max(1, Math.round(targetMax * aspectRatio));
  }

  return {
    sourceX,
    sourceY,
    sourceWidth,
    sourceHeight,
    analysisWidth,
    analysisHeight,
    aspectRatio,
  };
}

/**
 * Pure bilinear crop-and-resize kernel operating directly on RGBA Uint8ClampedArray buffers.
 * Allows deterministic preprocessing in headless Node unit tests without browser Canvas APIs.
 */
export function cropAndResizeRgbaBuffer(
  sourceRgba: Uint8ClampedArray,
  sourceNaturalWidth: number,
  sourceNaturalHeight: number,
  crop: CropRect,
  analysisMaxEdgePx: number,
  exposureEV = 0,
): PreprocessedRgbaResult {
  const expectedBytes = sourceNaturalWidth * sourceNaturalHeight * 4;
  if (sourceRgba.length !== expectedBytes) {
    throw new Error(
      `Source RGBA byte length mismatch: expected ${expectedBytes}, received ${sourceRgba.length}.`,
    );
  }

  const dims = computeAnalysisDimensions(
    sourceNaturalWidth,
    sourceNaturalHeight,
    crop,
    analysisMaxEdgePx,
  );
  const out = new Uint8ClampedArray(dims.analysisWidth * dims.analysisHeight * 4);

  for (let y = 0; y < dims.analysisHeight; y += 1) {
    const srcFy = dims.sourceY + ((y + 0.5) / dims.analysisHeight) * dims.sourceHeight - 0.5;
    const y0 = Math.max(0, Math.min(sourceNaturalHeight - 1, Math.floor(srcFy)));
    const y1 = Math.max(0, Math.min(sourceNaturalHeight - 1, y0 + 1));
    const ty = Math.max(0, Math.min(1, srcFy - y0));

    for (let x = 0; x < dims.analysisWidth; x += 1) {
      const srcFx = dims.sourceX + ((x + 0.5) / dims.analysisWidth) * dims.sourceWidth - 0.5;
      const x0 = Math.max(0, Math.min(sourceNaturalWidth - 1, Math.floor(srcFx)));
      const x1 = Math.max(0, Math.min(sourceNaturalWidth - 1, x0 + 1));
      const tx = Math.max(0, Math.min(1, srcFx - x0));

      const i00 = (y0 * sourceNaturalWidth + x0) * 4;
      const i10 = (y0 * sourceNaturalWidth + x1) * 4;
      const i01 = (y1 * sourceNaturalWidth + x0) * 4;
      const i11 = (y1 * sourceNaturalWidth + x1) * 4;
      const dstIdx = (y * dims.analysisWidth + x) * 4;

      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;

      for (let ch = 0; ch < 4; ch += 1) {
        const val =
          (sourceRgba[i00 + ch] ?? 0) * w00 +
          (sourceRgba[i10 + ch] ?? 0) * w10 +
          (sourceRgba[i01 + ch] ?? 0) * w01 +
          (sourceRgba[i11 + ch] ?? 0) * w11;
        out[dstIdx + ch] = Math.round(val);
      }
    }
  }

  if (exposureEV !== 0) {
    applyExposureToRgbaInPlace(out, exposureEV);
  }

  return {
    width: dims.analysisWidth,
    height: dims.analysisHeight,
    aspectRatio: dims.aspectRatio,
    rgbaPixels: out,
  };
}

/**
 * Extracts cropped & normalized RGBA pixels from an ImageBitmap inside a Web Worker (OffscreenCanvas)
 * or main-thread HTMLCanvasElement fallback. Always closes owned bitmap if `closeBitmap` is true.
 */
export function extractCroppedRgbaFromBitmap(
  bitmap: ImageBitmap,
  crop: CropRect,
  analysisMaxEdgePx: number,
  options: { readonly closeBitmap?: boolean; readonly exposureEV?: number | undefined } = {},
): PreprocessedRgbaResult {
  const closeBitmap = options.closeBitmap ?? false;
  const exposureEV = options.exposureEV ?? 0;
  try {
    const dims = computeAnalysisDimensions(bitmap.width, bitmap.height, crop, analysisMaxEdgePx);

    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(dims.analysisWidth, dims.analysisHeight);
      try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          throw new Error('Failed to obtain OffscreenCanvas 2D context for image preprocessing.');
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.clearRect(0, 0, dims.analysisWidth, dims.analysisHeight);
        ctx.drawImage(
          bitmap,
          dims.sourceX,
          dims.sourceY,
          dims.sourceWidth,
          dims.sourceHeight,
          0,
          0,
          dims.analysisWidth,
          dims.analysisHeight,
        );
        const imageData = ctx.getImageData(0, 0, dims.analysisWidth, dims.analysisHeight);
        if (exposureEV !== 0) {
          applyExposureToRgbaInPlace(imageData.data, exposureEV);
        }
        return {
          width: dims.analysisWidth,
          height: dims.analysisHeight,
          aspectRatio: dims.aspectRatio,
          rgbaPixels: imageData.data,
        };
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    }

    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = dims.analysisWidth;
      canvas.height = dims.analysisHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        throw new Error('Failed to obtain Canvas 2D context for image preprocessing.');
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, dims.analysisWidth, dims.analysisHeight);
      ctx.drawImage(
        bitmap,
        dims.sourceX,
        dims.sourceY,
        dims.sourceWidth,
        dims.sourceHeight,
        0,
        0,
        dims.analysisWidth,
        dims.analysisHeight,
      );
      const imageData = ctx.getImageData(0, 0, dims.analysisWidth, dims.analysisHeight);
      if (exposureEV !== 0) {
        applyExposureToRgbaInPlace(imageData.data, exposureEV);
      }
      canvas.width = 0;
      canvas.height = 0;
      return {
        width: dims.analysisWidth,
        height: dims.analysisHeight,
        aspectRatio: dims.aspectRatio,
        rgbaPixels: imageData.data,
      };
    }

    throw new Error('No OffscreenCanvas or Canvas 2D context available to decode ImageBitmap.');
  } finally {
    if (closeBitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }
  }
}
