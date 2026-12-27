import { CANONICAL_STAGE_BOUNDARIES_MS, type CharacterTarget } from '../../../types/contracts';
import type { CanonicalViewportBounds, ParticleTrajectoryParams } from '../animationTypes';
import {
  MAX_SPAWN_SCALE,
  SPAWN_SAFETY_EPSILON,
  verifySpawnOutsideViewport,
} from '../particleTrajectory';
import type { PreparedStyleContext, StyleTrajectoryGenerationInput } from '../animationStyles';

export const STAGE_7_SAFETY_MAX_ARRIVAL_MS =
  CANONICAL_STAGE_BOUNDARIES_MS.FINISHING_EFFECT_START - 50; // 5700ms

export function clampFinite(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

export function mixValue(a: number, b: number, t: number): number {
  return a + (b - a) * clampFinite(t, 0, 1);
}

/** Deterministic [0..1) uniform float for an index + salt derived purely from normalized seed. */
export function deterministicUnitFloat(seed: number, index: number, salt: number): number {
  let x = (seed ^ Math.imul(index + 1, 0x9e3779b1) ^ salt) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x / 4294967296;
}

export function prepareSharedStyleContext(
  input: StyleTrajectoryGenerationInput,
  seedSalt: number,
): PreparedStyleContext {
  const { composition, atlas, qualityTier, viewportBounds } = input;
  const targets = composition.targets;

  let maxGlyphSize = 0.025;
  for (let i = 0; i < targets.length; i += 1) {
    const s = targets[i]!.targetSize;
    if (Number.isFinite(s) && s > maxGlyphSize) {
      maxGlyphSize = s;
    }
  }

  let maxAspectRatio = 1.0;
  if (atlas) {
    for (let i = 0; i < atlas.indexedEntries.length; i += 1) {
      const ar = atlas.indexedEntries[i]!.aspectRatio;
      if (Number.isFinite(ar) && ar > maxAspectRatio) {
        maxAspectRatio = ar;
      }
    }
  }
  const safeMaxAspect = Math.min(4.0, maxAspectRatio);
  const rGlyphMax =
    1.4 *
    Math.max(maxGlyphSize * MAX_SPAWN_SCALE, 0.01) *
    Math.sqrt(1 + safeMaxAspect * safeMaxAspect);

  return {
    seed: ((composition.seed >>> 0) ^ seedSalt) >>> 0,
    composition,
    qualityTier,
    viewportBounds,
    baseClearance: rGlyphMax + SPAWN_SAFETY_EPSILON,
    maxAspectRatio: safeMaxAspect,
    halfDiagonal: Math.max(
      1e-4,
      Math.hypot(viewportBounds.widthNorm * 0.5, viewportBounds.heightNorm * 0.5),
    ),
    finSafetyMaxArrivalMs: STAGE_7_SAFETY_MAX_ARRIVAL_MS,
  };
}

export function rayViewportEdgeClearance(
  dirX: number,
  dirY: number,
  halfWidth: number,
  halfHeight: number,
  baseClearance: number,
): number {
  const absX = Math.abs(dirX);
  const absY = Math.abs(dirY);
  const tx = absX > 1e-8 ? halfWidth / absX : Number.POSITIVE_INFINITY;
  const ty = absY > 1e-8 ? halfHeight / absY : Number.POSITIVE_INFINITY;
  const edgeDistance = Math.min(tx, ty);
  const hitAxis = tx <= ty ? absX : absY;
  return edgeDistance + baseClearance / Math.max(0.25, hitAxis);
}

/**
 * Guarantees every style trajectory clears all canonical viewport edges even under wide glyph aspect ratios.
 */
export function enforceOutsideViewportSpawn(
  raw: ParticleTrajectoryParams,
  target: CharacterTarget,
  bounds: CanonicalViewportBounds,
  baseClearance: number,
  maxAspectRatio: number,
): ParticleTrajectoryParams {
  if (verifySpawnOutsideViewport(raw, target, bounds, maxAspectRatio)) {
    return raw;
  }

  const glyphHalfDiag =
    0.5 *
    Math.max(0.001, target.targetSize) *
    Math.max(0.1, raw.spawnScale) *
    Math.sqrt(1 + maxAspectRatio * maxAspectRatio);

  if (raw.spawnY <= -bounds.halfHeight * 0.5 && Math.abs(raw.spawnY) >= Math.abs(raw.spawnX)) {
    return {
      ...raw,
      spawnY: -(bounds.halfHeight + glyphHalfDiag + baseClearance),
    };
  }

  const dirLen = Math.hypot(raw.spawnX, raw.spawnY);
  const dx = dirLen > 1e-6 ? raw.spawnX / dirLen : 1;
  const dy = dirLen > 1e-6 ? raw.spawnY / dirLen : 0;
  const safeDist =
    rayViewportEdgeClearance(
      dx,
      dy,
      bounds.halfWidth,
      bounds.halfHeight,
      glyphHalfDiag + baseClearance,
    ) + SPAWN_SAFETY_EPSILON;

  return {
    ...raw,
    spawnX: dx * safeDist,
    spawnY: dy * safeDist,
  };
}

export function clampTimingWindow(
  startMs: number,
  durationMs: number,
  maxArrivalMs: number,
): { readonly startTimeMs: number; readonly durationMs: number } {
  const safeArrival = clampFinite(startMs + durationMs, 200, maxArrivalMs);
  const safeStart = clampFinite(startMs, 0, Math.max(0, safeArrival - 150));
  const safeDur = Math.max(150, safeArrival - safeStart);
  return { startTimeMs: safeStart, durationMs: safeDur };
}
