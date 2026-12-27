import {
  QUALITY_TIER_PROFILES,
  type CharacterTarget,
  type GlyphAtlas,
  type PortraitComposition,
  type QualityTier,
} from '../../types/contracts';
import { createMulberry32, normalizeSeed } from '../../utils/prng';
import { DEFAULT_PORTRAIT_FIT_COVERAGE } from '../renderer/coordinates';
import { CANONICAL_STAGE_BOUNDARIES_MS } from './animationTimeline';
import type { CanonicalViewportBounds, ParticleTrajectoryParams } from './animationTypes';

export const SPAWN_SAFETY_EPSILON = 0.02 as const;
export const SPAWN_DEPTH_RANGE = 0.35 as const;
export const ORBITAL_STREAM_COUNT = 6 as const;
export const ORBITAL_ANGLE_JITTER_RAD = 0.22 as const;
export const MIN_SPAWN_SCALE = 0.55 as const;
export const MAX_SPAWN_SCALE = 1.25 as const;

const FINISHING_SAFETY_MAX_ARRIVAL_MS =
  CANONICAL_STAGE_BOUNDARIES_MS.COMPLETED -
  (CANONICAL_STAGE_BOUNDARIES_MS.COMPLETED - CANONICAL_STAGE_BOUNDARIES_MS.FINISHING_EFFECT_START) -
  50;

export interface TrajectoryGenerationInput {
  readonly composition: PortraitComposition;
  readonly atlas?: GlyphAtlas | undefined;
  readonly qualityTier: QualityTier;
  readonly viewportBounds: CanonicalViewportBounds;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

/**
 * Computes canonical orthographic viewport half-extents at camera zoom=1, pan=(0,0)
 * aligned identically with WebGL/Canvas2D fit scaling.
 */
export function computeCanonicalViewportBounds(params: {
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly cssWidthPx: number;
  readonly cssHeightPx: number;
  readonly fitCoverage?: number | undefined;
}): CanonicalViewportBounds {
  const safeCssW = Math.max(1, Number.isFinite(params.cssWidthPx) ? params.cssWidthPx : 1);
  const safeCssH = Math.max(1, Number.isFinite(params.cssHeightPx) ? params.cssHeightPx : 1);
  const safeWidthNorm = Math.max(
    1e-4,
    Number.isFinite(params.widthNorm) && params.widthNorm > 0 ? params.widthNorm : 1,
  );
  const safeHeightNorm = Math.max(
    1e-4,
    Number.isFinite(params.heightNorm) && params.heightNorm > 0 ? params.heightNorm : 1,
  );
  const coverage =
    params.fitCoverage !== undefined &&
    Number.isFinite(params.fitCoverage) &&
    params.fitCoverage > 0 &&
    params.fitCoverage <= 1
      ? params.fitCoverage
      : DEFAULT_PORTRAIT_FIT_COVERAGE;

  const fitScalePx = Math.min(safeCssW / safeWidthNorm, safeCssH / safeHeightNorm) * coverage;
  const halfWidth = safeCssW / (2 * fitScalePx);
  const halfHeight = safeCssH / (2 * fitScalePx);

  return {
    halfWidth,
    halfHeight,
    cssWidthPx: safeCssW,
    cssHeightPx: safeCssH,
    widthNorm: safeWidthNorm,
    heightNorm: safeHeightNorm,
    fitScalePx,
  };
}

function computeRayViewportEdgeDistance(
  dirX: number,
  dirY: number,
  halfWidth: number,
  halfHeight: number,
): { readonly edgeDistance: number; readonly hitAxisComponent: number } {
  const absX = Math.abs(dirX);
  const absY = Math.abs(dirY);

  // Exact IEEE-754 Infinity when a ray axis component is strictly zero.
  const tx = absX > 0 ? halfWidth / absX : Number.POSITIVE_INFINITY;
  const ty = absY > 0 ? halfHeight / absY : Number.POSITIVE_INFINITY;

  if (tx <= ty) {
    return { edgeDistance: tx, hitAxisComponent: absX };
  }
  return { edgeDistance: ty, hitAxisComponent: absY };
}

function computePriorityTiming(
  priority: number,
  dNorm: number,
  r1: number,
  r2: number,
): { readonly startTimeMs: number; readonly durationMs: number } {
  const centerBias = clamp(dNorm, 0, 1);

  let rawStartMs: number;
  let rawDurationMs: number;
  let minArrivalMs: number;
  let maxArrivalMs: number;

  if (priority <= 0) {
    rawStartMs = 950 * r1 + 400 * centerBias;
    rawDurationMs = 2100 + 650 * centerBias + 200 * r2;
    minArrivalMs = 2800;
    maxArrivalMs = 4150;
  } else if (priority === 1) {
    rawStartMs = 750 + 1250 * r1 + 350 * centerBias;
    rawDurationMs = 2100 + 600 * centerBias + 200 * r2;
    minArrivalMs = 4200;
    maxArrivalMs = 5050;
  } else {
    rawStartMs = 1950 + 1200 * r1 + 300 * centerBias;
    rawDurationMs = 1850 + 550 * centerBias + 150 * r2;
    minArrivalMs = 5100;
    maxArrivalMs = FINISHING_SAFETY_MAX_ARRIVAL_MS;
  }

  const arrivalMs = clamp(rawStartMs + rawDurationMs, minArrivalMs, maxArrivalMs);
  const startTimeMs = Math.max(0, Math.min(rawStartMs, arrivalMs - 150));
  const durationMs = Math.max(150, arrivalMs - startTimeMs);

  return { startTimeMs, durationMs };
}

function resolveMaxGlyphEnvelope(
  targets: readonly CharacterTarget[],
  atlas?: GlyphAtlas | undefined,
): { readonly maxGlyphSize: number; readonly maxAspectRatio: number } {
  let maxGlyphSize = 0.025;
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i]!;
    if (Number.isFinite(t.targetSize) && t.targetSize > maxGlyphSize) {
      maxGlyphSize = t.targetSize;
    }
  }

  let maxAspectRatio = 1.0;
  if (atlas) {
    for (let i = 0; i < atlas.indexedEntries.length; i += 1) {
      const entry = atlas.indexedEntries[i]!;
      if (Number.isFinite(entry.aspectRatio) && entry.aspectRatio > maxAspectRatio) {
        maxAspectRatio = entry.aspectRatio;
      }
    }
  }

  return {
    maxGlyphSize,
    maxAspectRatio: Math.min(4.0, maxAspectRatio),
  };
}

function computeSpawnTint(
  target: CharacterTarget,
  rTint: number,
  streamIndex: number,
): { readonly r: number; readonly g: number; readonly b: number } {
  const luminance = 0.2126 * target.colorR + 0.7152 * target.colorG + 0.0722 * target.colorB;
  const warmthShift = streamIndex % 2 === 0 ? 0.14 : -0.1;
  const lift = 0.25 + 0.2 * rTint;
  const r = clamp(target.colorR * 0.65 + luminance * 0.25 + lift + warmthShift * 0.5, 0.06, 0.98);
  const g = clamp(target.colorG * 0.7 + luminance * 0.25 + lift * 0.8, 0.06, 0.98);
  const b = clamp(target.colorB * 0.75 + luminance * 0.22 + lift - warmthShift * 0.4, 0.06, 0.98);
  return { r, g, b };
}

/**
 * Checks whether a trajectory's spawn quad clears every canonical viewport boundary.
 */
export function verifySpawnOutsideViewport(
  trajectory: ParticleTrajectoryParams,
  target: CharacterTarget,
  bounds: CanonicalViewportBounds,
  aspectRatio = 1,
): boolean {
  const values = [
    trajectory.spawnX,
    trajectory.spawnY,
    trajectory.controlX,
    trajectory.controlY,
    trajectory.spawnRotation,
    trajectory.spawnScale,
    trajectory.startTimeMs,
    trajectory.durationMs,
  ];
  for (let i = 0; i < values.length; i += 1) {
    if (!Number.isFinite(values[i]!)) {
      return false;
    }
  }

  const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const glyphHalfDiag =
    0.5 *
    Math.max(0.001, target.targetSize) *
    Math.max(0.1, trajectory.spawnScale) *
    Math.sqrt(1 + safeAspect * safeAspect);

  const absX = Math.abs(trajectory.spawnX);
  const absY = Math.abs(trajectory.spawnY);
  return absX - glyphHalfDiag > bounds.halfWidth || absY - glyphHalfDiag > bounds.halfHeight;
}

interface PreparedTrajectoryContext {
  readonly rng: ReturnType<typeof createMulberry32>;
  readonly viewportBounds: CanonicalViewportBounds;
  readonly halfDiagonal: number;
  readonly baseClearance: number;
  readonly streamStep: number;
  readonly qualityDepthScale: number;
}

function prepareTrajectoryContext(input: TrajectoryGenerationInput): PreparedTrajectoryContext {
  const { composition, atlas, qualityTier, viewportBounds } = input;
  const targets = composition.targets;
  const profile = QUALITY_TIER_PROFILES[qualityTier];
  const halfDiagonal = Math.max(
    1e-4,
    Math.hypot(viewportBounds.widthNorm * 0.5, viewportBounds.heightNorm * 0.5),
  );
  const { maxGlyphSize, maxAspectRatio } = resolveMaxGlyphEnvelope(targets, atlas);
  const baseUpperScale = Math.max(maxGlyphSize * MAX_SPAWN_SCALE, 0.01);
  const rGlyphMax = 1.4 * baseUpperScale * Math.sqrt(1 + maxAspectRatio * maxAspectRatio);

  return {
    rng: createMulberry32(normalizeSeed(composition.seed) ^ 0x51a7e92d),
    viewportBounds,
    halfDiagonal,
    baseClearance: rGlyphMax + SPAWN_SAFETY_EPSILON,
    streamStep: (Math.PI * 2) / ORBITAL_STREAM_COUNT,
    qualityDepthScale: profile.maxParticles >= 30000 ? 1.1 : 1.0,
  };
}

function computeNextParticleTrajectory(
  target: CharacterTarget,
  ctx: PreparedTrajectoryContext,
): ParticleTrajectoryParams {
  const { rng, viewportBounds, halfDiagonal, baseClearance, streamStep, qualityDepthScale } = ctx;
  const rStream = rng.next();
  const rJitter = rng.next();
  const rDepth = rng.next();
  const rSwirl = rng.next();
  const rKappa = rng.next();
  const rRot = rng.next();
  const rScale = rng.next();
  const rTint = rng.next();
  const r1 = rng.next();
  const r2 = rng.next();

  const streamIndex = Math.floor(rStream * ORBITAL_STREAM_COUNT) % ORBITAL_STREAM_COUNT;
  const baseAngle = streamIndex * streamStep;
  const jitter = (rJitter * 2 - 1) * ORBITAL_ANGLE_JITTER_RAD;
  const thetaSpawn = baseAngle + jitter;

  const dirX = Math.cos(thetaSpawn);
  const dirY = Math.sin(thetaSpawn);

  const { edgeDistance, hitAxisComponent } = computeRayViewportEdgeDistance(
    dirX,
    dirY,
    viewportBounds.halfWidth,
    viewportBounds.halfHeight,
  );

  const projectedClearance = baseClearance / Math.max(0.25, hitAxisComponent);
  const rSpawn = edgeDistance + projectedClearance + SPAWN_DEPTH_RANGE * qualityDepthScale * rDepth;

  const spawnX = dirX * rSpawn;
  const spawnY = dirY * rSpawn;

  const dx = target.targetX - spawnX;
  const dy = target.targetY - spawnY;
  const dist = Math.hypot(dx, dy);
  const perpX = dist > 1e-6 ? -dy / dist : -dirY;
  const perpY = dist > 1e-6 ? dx / dist : dirX;

  const swirlSign = rSwirl >= 0.5 ? 1 : -1;
  const curvature = swirlSign * (0.14 + 0.22 * rKappa) * dist;

  const midX = 0.5 * (spawnX + target.targetX);
  const midY = 0.5 * (spawnY + target.targetY);
  const controlX = midX + curvature * perpX;
  const controlY = midY + curvature * perpY;

  const dNorm = clamp(Math.hypot(target.targetX, target.targetY) / halfDiagonal, 0, 1);
  const { startTimeMs, durationMs } = computePriorityTiming(target.priority, dNorm, r1, r2);

  const spawnRotation = target.targetRotation + swirlSign * (0.65 + 1.85 * rRot);
  const spawnScale = MIN_SPAWN_SCALE + (MAX_SPAWN_SCALE - MIN_SPAWN_SCALE) * rScale;
  const tint = computeSpawnTint(target, rTint, streamIndex);

  return {
    targetId: target.id,
    spawnX,
    spawnY,
    controlX,
    controlY,
    spawnRotation,
    spawnScale,
    spawnTintR: tint.r,
    spawnTintG: tint.g,
    spawnTintB: tint.b,
    startTimeMs,
    durationMs,
  };
}

/**
 * Generates deterministic per-glyph curved off-viewport trajectories for a composition.
 */
export function generateParticleTrajectories(
  input: TrajectoryGenerationInput,
): ParticleTrajectoryParams[] {
  const targets = input.composition.targets;
  const ctx = prepareTrajectoryContext(input);
  const result = new Array<ParticleTrajectoryParams>(targets.length);

  for (let i = 0; i < targets.length; i += 1) {
    result[i] = computeNextParticleTrajectory(targets[i]!, ctx);
  }

  return result;
}

/**
 * Cooperatively yields across macro-task boundaries (`setTimeout(0)`) so computing 30k–55k
 * HIGH/ULTRA trajectories produces zero >50ms main-thread long tasks while preserving exact determinism.
 */
export async function generateParticleTrajectoriesCooperative(
  input: TrajectoryGenerationInput,
  options?: { readonly chunkSize?: number | undefined; readonly signal?: AbortSignal | undefined },
): Promise<ParticleTrajectoryParams[] | null> {
  if (options?.signal?.aborted) {
    return null;
  }

  const targets = input.composition.targets;
  const ctx = prepareTrajectoryContext(input);
  const chunkSize = Math.max(500, options?.chunkSize ?? 3000);
  const result = new Array<ParticleTrajectoryParams>(targets.length);

  for (let start = 0; start < targets.length; start += chunkSize) {
    const end = Math.min(targets.length, start + chunkSize);
    for (let i = start; i < end; i += 1) {
      result[i] = computeNextParticleTrajectory(targets[i]!, ctx);
    }
    if (end < targets.length) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      if (options?.signal?.aborted) {
        return null;
      }
    }
  }

  return result;
}
