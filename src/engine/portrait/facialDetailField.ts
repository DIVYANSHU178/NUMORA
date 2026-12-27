/**
 * Phase 12B-10: Hybrid image-derived facial detail field.
 *
 * Combines real detected face bounding boxes (Phase 12B-8 local Pico cascade) with
 * real per-face normalized structural detail energy computed strictly from existing
 * image-analysis grids (`edgeMagnitude`, `localContrast`, `dog`, `alphaMask`).
 *
 * Key properties:
 * - Zero fabricated anatomical landmarks: feature strength comes exclusively from
 *   actual pixel gradient / contrast / DoG evidence inside each detected face box.
 * - Per-face p90 normalization: resolves eyes, eyebrows, glasses, nostrils, mouth lines,
 *   and jaw contours equally well on backlit (`115916053`) and low-key rim-lit
 *   (`dramatic-lighting.webp`) portraits without changing global exposure.
 * - Multi-face safe: overlapping faces combine via `max`, never multiplying/stacking.
 * - Pure, deterministic, zero dependencies, ~0.2 ms overhead.
 * - Returns `null` when no detected faces are active (bit-exact baseline fallback).
 */

import type { DetectedFace } from './faceDetection';
import {
  FOCUS_REGION_FEATHER,
  FOCUS_REGION_MAX_RADIUS,
  FOCUS_REGION_MIN_RADIUS,
} from './focusRegions';

export interface FacialDetailSignalGrids {
  readonly width: number;
  readonly height: number;
  readonly edgeMagnitude: Float32Array;
  readonly localContrast: Float32Array;
  readonly dog: Float32Array;
  readonly alphaMask: Float32Array;
}

export interface PrecomputedFacialDetailField {
  readonly width: number;
  readonly height: number;
  /** Smooth feathered ellipse membership × confidence factor in `[0, 1]`. */
  readonly faceMask: Float32Array;
  /** Smoothed per-face p90-normalized anatomical detail energy inside face boxes `[0, 1]`. */
  readonly featureEnergy: Float32Array;
  readonly faceCount: number;
}

export const FACIAL_DETAIL_EDGE_WEIGHT = 0.45 as const;
export const FACIAL_DETAIL_CONTRAST_WEIGHT = 0.3 as const;
export const FACIAL_DETAIL_DOG_WEIGHT = 0.25 as const;
export const FACIAL_DETAIL_PAD_X = 1.12 as const;
export const FACIAL_DETAIL_PAD_Y = 1.22 as const;
export const FACIAL_DETAIL_MIN_P90 = 0.04 as const;
export const FACIAL_DETAIL_ANCHOR_MASK_MIN = 0.35 as const;
export const FACIAL_DETAIL_ANCHOR_ENERGY_MIN = 0.42 as const;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v <= lo ? lo : v >= hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function histogramPercentile256(values: readonly number[], quantile: number): number {
  if (values.length === 0) return 0;
  const bins = new Uint32Array(256);
  for (let i = 0; i < values.length; i += 1) {
    const v = clamp(values[i] ?? 0, 0, 1);
    const bin = Math.min(255, Math.floor(v * 256));
    bins[bin] = (bins[bin] ?? 0) + 1;
  }
  const target = quantile * (values.length - 1);
  let cum = 0;
  for (let b = 0; b < 256; b += 1) {
    cum += bins[b] ?? 0;
    if (cum > target) {
      return (b + 0.5) / 256;
    }
  }
  return 1;
}

/**
 * Computes the adaptive glyph-size scale factor inside a detected face ellipse.
 *
 * Unlike blind uniform shrinking (`0.74x` everywhere, which lowered `faceGeom` by
 * `-0.5` to `-6.1 pp` on all 5 local portraits in Phase 12B-10 baseline diagnosis),
 * smooth facial planes (cheeks/forehead) stay fuller (`0.88x`) for lush
 * gap-free coverage while genuine high-feature regions (eyes, eyebrows, glasses,
 * nostrils, mouth, jaw contour) tighten smoothly down to `0.72x` for crisp detail.
 */
export function computeFacialDetailSizeScale(faceMask: number, featureEnergy: number): number {
  const m = clamp(faceMask, 0, 1);
  if (m <= 0) {
    return 1;
  }
  const f = clamp(featureEnergy, 0, 1);
  const targetScale = 0.88 - (0.88 - 0.72) * f;
  return 1 - (1 - targetScale) * m;
}

/**
 * Computes Pass 2 acceptance probability multiplier from the hybrid facial detail field.
 * Bounded to `[1.0, 1.70]` inside faces and gentle `0.90` outside faces (matching P6's
 * bounded non-focus reduction invariant so backgrounds never disappear).
 */
export function computeFacialDetailAcceptMultiplier(
  faceMask: number,
  featureEnergy: number,
): number {
  const m = clamp(faceMask, 0, 1);
  if (m <= 0) {
    return 0.9;
  }
  const f = clamp(featureEnergy, 0, 1);
  return 1 + 0.35 * m + 0.35 * m * f;
}

/**
 * Builds the O(1)-lookup hybrid facial detail field from existing analysis grids and
 * detected face bounding boxes. Returns `null` when no valid faces are supplied.
 */
export function buildFacialDetailField(
  grids: FacialDetailSignalGrids,
  faces: readonly DetectedFace[] | undefined | null,
): PrecomputedFacialDetailField | null {
  if (!Array.isArray(faces) || faces.length === 0) {
    return null;
  }
  const { width, height, edgeMagnitude, localContrast, dog, alphaMask } = grids;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(
      `Expected positive integer facial-detail dimensions; received ${String(width)}x${String(height)}.`,
    );
  }
  const pixelCount = width * height;
  const faceMask = new Float32Array(pixelCount);
  const featureEnergy = new Float32Array(pixelCount);
  const innerEdge = 1 - FOCUS_REGION_FEATHER;
  let validFaceCount = 0;

  for (let fi = 0; fi < faces.length && validFaceCount < 8; fi += 1) {
    const face = faces[fi];
    if (
      !face ||
      !Number.isFinite(face.centerX) ||
      !Number.isFinite(face.centerY) ||
      !Number.isFinite(face.width) ||
      !Number.isFinite(face.height) ||
      face.width <= 0 ||
      face.height <= 0
    ) {
      continue;
    }

    const cx = clamp(face.centerX, 0, 1);
    const cy = clamp(face.centerY, 0, 1);
    const rx = clamp(
      face.width * 0.5 * FACIAL_DETAIL_PAD_X,
      FOCUS_REGION_MIN_RADIUS,
      FOCUS_REGION_MAX_RADIUS,
    );
    const ry = clamp(
      face.height * 0.5 * FACIAL_DETAIL_PAD_Y,
      FOCUS_REGION_MIN_RADIUS,
      FOCUS_REGION_MAX_RADIUS,
    );
    const conf = Number.isFinite(face.confidence) ? clamp(face.confidence, 0, 1) : 0.5;
    const confWeight = 0.5 + 0.5 * conf;

    const x0 = Math.max(0, Math.floor((cx - rx) * width));
    const x1 = Math.min(width - 1, Math.ceil((cx + rx) * width));
    const y0 = Math.max(0, Math.floor((cy - ry) * height));
    const y1 = Math.min(height - 1, Math.ceil((cy + ry) * height));

    const samples: number[] = [];
    for (let y = y0; y <= y1; y += 1) {
      const v = (y + 0.5) / height;
      const dy = (v - cy) / ry;
      const rowOff = y * width;
      for (let x = x0; x <= x1; x += 1) {
        const u = (x + 0.5) / width;
        const dx = (u - cx) / rx;
        if (dx * dx + dy * dy >= 1) continue;
        const idx = rowOff + x;
        const alpha = clamp(alphaMask[idx] ?? 1, 0, 1);
        if (alpha < 0.05) continue;
        const raw =
          (FACIAL_DETAIL_EDGE_WEIGHT * clamp(edgeMagnitude[idx] ?? 0, 0, 1) +
            FACIAL_DETAIL_CONTRAST_WEIGHT * clamp(localContrast[idx] ?? 0, 0, 1) +
            FACIAL_DETAIL_DOG_WEIGHT * clamp(dog[idx] ?? 0, 0, 1)) *
          alpha;
        samples.push(raw);
      }
    }

    if (samples.length === 0) {
      continue;
    }

    validFaceCount += 1;
    const p90 = Math.max(FACIAL_DETAIL_MIN_P90, histogramPercentile256(samples, 0.9));

    // Write local smoothed raw energy inside face bbox via max-merge across faces.
    const localW = x1 - x0 + 1;
    const localH = y1 - y0 + 1;
    const localRaw = new Float32Array(localW * localH);
    const localMask = new Float32Array(localW * localH);

    for (let y = y0; y <= y1; y += 1) {
      const v = (y + 0.5) / height;
      const dy = (v - cy) / ry;
      const rowOff = y * width;
      const lOff = (y - y0) * localW;
      for (let x = x0; x <= x1; x += 1) {
        const u = (x + 0.5) / width;
        const dx = (u - cx) / rx;
        const distSq = dx * dx + dy * dy;
        if (distSq >= 1) continue;
        const dist = Math.sqrt(distSq);
        const falloff = dist <= innerEdge ? 1 : 1 - smoothstep(innerEdge, 1, dist);
        const m = falloff * confWeight;
        const idx = rowOff + x;
        const alpha = clamp(alphaMask[idx] ?? 1, 0, 1);
        const raw =
          (FACIAL_DETAIL_EDGE_WEIGHT * clamp(edgeMagnitude[idx] ?? 0, 0, 1) +
            FACIAL_DETAIL_CONTRAST_WEIGHT * clamp(localContrast[idx] ?? 0, 0, 1) +
            FACIAL_DETAIL_DOG_WEIGHT * clamp(dog[idx] ?? 0, 0, 1)) *
          alpha;
        localMask[lOff + (x - x0)] = m;
        localRaw[lOff + (x - x0)] = clamp(raw / p90, 0, 1);
      }
    }

    // Gentle deterministic 3x3 smoothing eliminates single-pixel noise spikes.
    for (let y = y0; y <= y1; y += 1) {
      const ly = y - y0;
      const rowOff = y * width;
      for (let x = x0; x <= x1; x += 1) {
        const lx = x - x0;
        const m = localMask[ly * localW + lx] ?? 0;
        if (m <= 0) continue;
        let sum = 0;
        let cnt = 0;
        for (let oy = -1; oy <= 1; oy += 1) {
          const ny = ly + oy;
          if (ny < 0 || ny >= localH) continue;
          const nRow = ny * localW;
          for (let ox = -1; ox <= 1; ox += 1) {
            const nx = lx + ox;
            if (nx < 0 || nx >= localW) continue;
            if ((localMask[nRow + nx] ?? 0) <= 0) continue;
            sum += localRaw[nRow + nx] ?? 0;
            cnt += 1;
          }
        }
        const smoothed = cnt > 0 ? clamp(sum / cnt, 0, 1) : 0;
        const idx = rowOff + x;
        if (m > (faceMask[idx] ?? 0)) {
          faceMask[idx] = m;
        }
        const energyVal = smoothed * m;
        if (energyVal > (featureEnergy[idx] ?? 0)) {
          featureEnergy[idx] = energyVal;
        }
      }
    }
  }

  if (validFaceCount === 0) {
    return null;
  }

  return {
    width,
    height,
    faceMask,
    featureEnergy,
    faceCount: validFaceCount,
  };
}
