import type { GlyphFootprint } from './spatialHash';

/**
 * Phase 12B-7: Portrait fit, rotated-footprint boundary containment, and coverage helpers.
 *
 * Ensures accepted glyph footprints (including rotated corners and Contract B Float32
 * rounding margin) remain strictly inside the canonical portrait frame `[-halfW, halfW] x
 * [-halfH, halfH]`, preventing edge clipping and post-serialization out-of-bounds overshoot
 * without stretching proportions, shrinking interior glyphs, or bypassing SAT checks.
 */

/** Small safety epsilon absorbing IEEE-754 Float32 Contract B serialization rounding. */
export const FOOTPRINT_BOUNDS_FLOAT32_EPS = 1e-6 as const;

export interface FootprintExtents {
  readonly extX: number;
  readonly extY: number;
}

export interface GeometricCoverageTarget {
  readonly targetX: number;
  readonly targetY: number;
  readonly footprint: GlyphFootprint;
}

export interface GeometricCoverageSummary {
  readonly targetCount: number;
  readonly sumFootprintArea: number;
  readonly canvasArea: number;
  /** Sum of individual footprint areas / canvas area (clamped [0, 1] for non-overlapping layouts). */
  readonly analyticCoverageFraction: number;
  readonly centerOutOfBoundsCount: number;
  readonly cornerOutOfBoundsCount: number;
  readonly borderGlyphShare: number;
  readonly densityCv4x4: number;
}

/**
 * Computes exact axis-aligned half-extents of a rotated rectangular glyph footprint.
 */
export function computeRotatedFootprintExtents(footprint: GlyphFootprint): FootprintExtents {
  if (
    !Number.isFinite(footprint.halfWidth) ||
    !Number.isFinite(footprint.halfHeight) ||
    !Number.isFinite(footprint.rotation) ||
    footprint.halfWidth < 0 ||
    footprint.halfHeight < 0
  ) {
    throw new RangeError('Footprint dimensions and rotation must be finite and non-negative.');
  }
  const cos = Math.abs(Math.cos(footprint.rotation));
  const sin = Math.abs(Math.sin(footprint.rotation));
  return {
    extX: footprint.halfWidth * cos + footprint.halfHeight * sin,
    extY: footprint.halfWidth * sin + footprint.halfHeight * cos,
  };
}

/**
 * Checks whether all four corners of a rotated glyph footprint stay strictly inside
 * the canonical portrait frame `[-halfWidth, halfWidth] x [-halfHeight, halfHeight]`.
 *
 * Includes a tiny Float32 safety epsilon (`1e-6`) by default so Contract B serialization
 * never rounds an edge-flush center slightly past `±halfWidth` / `±halfHeight`.
 */
export function isFootprintWithinBounds(
  cx: number,
  cy: number,
  footprint: GlyphFootprint,
  halfWidth: number,
  halfHeight: number,
  margin: number = FOOTPRINT_BOUNDS_FLOAT32_EPS,
): boolean {
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(halfWidth) ||
    !Number.isFinite(halfHeight) ||
    !Number.isFinite(margin) ||
    halfWidth <= 0 ||
    halfHeight <= 0 ||
    margin < 0
  ) {
    return false;
  }
  if (
    !Number.isFinite(footprint.halfWidth) ||
    !Number.isFinite(footprint.halfHeight) ||
    !Number.isFinite(footprint.rotation) ||
    footprint.halfWidth < 0 ||
    footprint.halfHeight < 0
  ) {
    return false;
  }
  const { extX, extY } = computeRotatedFootprintExtents(footprint);
  const limitX = halfWidth - margin - extX;
  const limitY = halfHeight - margin - extY;
  if (limitX < 0 || limitY < 0) {
    return false;
  }
  return cx >= -limitX && cx <= limitX && cy >= -limitY && cy <= limitY;
}

/**
 * Clamps a candidate center into the exact rotated-footprint-safe interior of the frame.
 * Returns `null` if the footprint itself is wider or taller than the available frame.
 */
export function clampCenterForFootprint(
  cx: number,
  cy: number,
  footprint: GlyphFootprint,
  halfWidth: number,
  halfHeight: number,
  margin: number = FOOTPRINT_BOUNDS_FLOAT32_EPS,
): { readonly cx: number; readonly cy: number } | null {
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(halfWidth) ||
    !Number.isFinite(halfHeight) ||
    !Number.isFinite(margin) ||
    halfWidth <= 0 ||
    halfHeight <= 0 ||
    margin < 0
  ) {
    return null;
  }
  const { extX, extY } = computeRotatedFootprintExtents(footprint);
  const limitX = halfWidth - margin - extX;
  const limitY = halfHeight - margin - extY;
  if (limitX < 0 || limitY < 0) {
    return null;
  }
  return {
    cx: cx <= -limitX ? -limitX : cx >= limitX ? limitX : cx,
    cy: cy <= -limitY ? -limitY : cy >= limitY ? limitY : cy,
  };
}

/**
 * Computes deterministic analytic footprint-coverage, bounds, and 4×4 spatial uniformity
 * metrics over a set of placed rotated glyph footprints.
 */
export function computeGeometricCoverageSummary(
  targets: readonly GeometricCoverageTarget[],
  widthNorm: number,
  heightNorm: number,
): GeometricCoverageSummary {
  if (
    !Number.isFinite(widthNorm) ||
    widthNorm <= 0 ||
    !Number.isFinite(heightNorm) ||
    heightNorm <= 0
  ) {
    throw new RangeError(
      `Expected positive finite canonical dimensions; received ${String(widthNorm)}x${String(heightNorm)}.`,
    );
  }
  const canvasArea = widthNorm * heightNorm;
  if (targets.length === 0) {
    return {
      targetCount: 0,
      sumFootprintArea: 0,
      canvasArea,
      analyticCoverageFraction: 0,
      centerOutOfBoundsCount: 0,
      cornerOutOfBoundsCount: 0,
      borderGlyphShare: 0,
      densityCv4x4: 0,
    };
  }

  const halfW = widthNorm * 0.5;
  const halfH = heightNorm * 0.5;
  const bins = new Uint32Array(16);
  let sumArea = 0;
  let centerOob = 0;
  let cornerOob = 0;
  let borderCount = 0;

  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i]!;
    const fp = t.footprint;
    if (
      !Number.isFinite(t.targetX) ||
      !Number.isFinite(t.targetY) ||
      !Number.isFinite(fp.halfWidth) ||
      !Number.isFinite(fp.halfHeight) ||
      !Number.isFinite(fp.rotation) ||
      fp.halfWidth < 0 ||
      fp.halfHeight < 0
    ) {
      continue;
    }
    sumArea += 4 * fp.halfWidth * fp.halfHeight;
    if (t.targetX < -halfW || t.targetX > halfW || t.targetY < -halfH || t.targetY > halfH) {
      centerOob += 1;
    }
    if (!isFootprintWithinBounds(t.targetX, t.targetY, fp, halfW, halfH, 0)) {
      cornerOob += 1;
    }
    const u = Math.min(1, Math.max(0, (t.targetX + halfW) / widthNorm));
    const v = Math.min(1, Math.max(0, (t.targetY + halfH) / heightNorm));
    if (u < 0.05 || u > 0.95 || v < 0.05 || v > 0.95) {
      borderCount += 1;
    }
    const bx = Math.min(3, Math.floor(u * 4));
    const by = Math.min(3, Math.floor(v * 4));
    bins[by * 4 + bx] = (bins[by * 4 + bx] ?? 0) + 1;
  }

  const mean = targets.length / 16;
  let variance = 0;
  for (let i = 0; i < 16; i += 1) {
    const d = (bins[i] ?? 0) - mean;
    variance += d * d;
  }
  const densityCv4x4 = mean > 0 ? Math.sqrt(variance / 16) / mean : 0;

  return {
    targetCount: targets.length,
    sumFootprintArea: sumArea,
    canvasArea,
    analyticCoverageFraction: Math.min(1, Math.max(0, sumArea / canvasArea)),
    centerOutOfBoundsCount: centerOob,
    cornerOutOfBoundsCount: cornerOob,
    borderGlyphShare: borderCount / targets.length,
    densityCv4x4,
  };
}
