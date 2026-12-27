import {
  WORKER_TRANSFER_FLOATS_PER_TARGET,
  type GenerationConfig,
  type GlyphPriority,
  type TypographyMetricsPreflight,
} from '../../types/contracts';
import { createMulberry32 } from '../../utils/prng';
import {
  applyLuminancePreservingVibrance,
  clamp01,
  computeChromaAwarePortraitTargetAlpha,
  linearRgbToLuminance,
  linearToSrgbNorm,
  parseHexToLinearRgb,
  srgbByteToLinear,
} from '../image/colorMath';
import type { ImageAnalysisGrids } from '../image/imageAnalysis';
import { computeCanonicalPortraitDimensions } from '../image/imagePreprocess';
import { buildReadingTokenSequence } from '../typography/typographyPreflight';
import { writeContractBTarget } from './contractB';
import {
  computeEffectiveRadius,
  computeGlyphFootprint,
  type GlyphFootprint,
  SpatialHashGrid,
} from './spatialHash';
import { validateSolvePortraitInputs } from './validation';
import { buildToneAssignmentPool, selectToneAwareGlyph } from './toneAwareAssignment';
import {
  OccupancyGrid,
  StratifiedProposalSampler,
  defaultOccupancyCellSize,
} from './occupancyGrid';
import {
  computePass1AnchorScore,
  computeStructureTensorCoherence,
  isPass1AnchorEligible,
} from './pass1AnchorAllocation';
import {
  buildFocusRegionWeightField,
  computeFocusAcceptanceMultiplier,
  computeFocusSizeScale,
} from './focusRegions';
import {
  FACIAL_DETAIL_ANCHOR_ENERGY_MIN,
  FACIAL_DETAIL_ANCHOR_MASK_MIN,
  buildFacialDetailField,
  computeFacialDetailAcceptMultiplier,
  computeFacialDetailSizeScale,
} from './facialDetailField';
import { clampCenterForFootprint, isFootprintWithinBounds } from './portraitFitCoverage';
import {
  buildSubjectAnalysis,
  buildSubjectAnalysisCacheKey,
  computeSubjectAllocationMultiplier,
} from './subjectAnalysis';
import { getSharedSubjectAnalysisCache } from './subjectAnalysisCache';
import { sampleSubjectWeight, type SubjectWeightMap } from './subjectWeightMap';

export interface PlacementCandidate {
  readonly cx: number;
  readonly cy: number;
  readonly size: number;
  readonly rotation: number;
  readonly priority: GlyphPriority;
  readonly order: number;
  readonly gridIndex: number;
  readonly glyphChar: string;
  readonly glyphAspect: number;
}

export interface PortraitGenerationStats {
  readonly requestedTargetCount: number;
  readonly actualTargetCount: number;
  readonly rejectedCandidateCount: number;
  readonly budgetLimitedByCollision: boolean;
  readonly passCounts: readonly [number, number, number];
  readonly samplingMs: number;
  readonly collisionMs: number;
  readonly serializationMs: number;
  readonly collisionRejectionCount: number;
  readonly boundaryRejectionCount: number;
  readonly candidateExhaustionCount: number;
  /** Phase 5B subject-weighting diagnostics (optional/additive; absent = neutral). */
  readonly subjectConfidence?: number | undefined;
  readonly subjectCacheHit?: boolean | undefined;
  readonly subjectMapMs?: number | undefined;
  /** Phase 12B-3 multi-round Pass 3 diagnostics (optional/additive). */
  readonly pass3RoundsRun?: number | undefined;
  readonly pass3PlacedByRound?: readonly number[] | undefined;
  readonly pass3AttemptsByRound?: readonly number[] | undefined;
  readonly pass3SkippedExhaustedCount?: number | undefined;
}

export interface SolvedPortraitTransferPayload {
  readonly aspectRatio: number;
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly uniqueGraphemes: string[];
  readonly targetCount: number;
  readonly packedTargetsBuffer: ArrayBuffer;
  readonly stats: PortraitGenerationStats;
}

export interface PortraitSolveHooks {
  readonly onStageProgress?: (
    phase: 'PLACING' | 'SEQUENCING' | 'PACKING',
    fraction: number,
  ) => void;
  readonly shouldCancel?: () => boolean;
  readonly yieldToEventLoop?: () => Promise<void>;
}

const YIELD_CHUNK_TIME_MS = 7;

export const PASS2_SHADOW_CUTOFF = 0.035 as const;
export const PASS2_SALIENCY_BYPASS_THRESHOLD = 0.14 as const;
export const PASS3_MAX_ROUNDS = 3 as const;
export const PASS3_ROUND_ATTEMPT_CAPS: readonly [number, number, number] = [
  28_000, 32_000, 28_000,
] as const;
export const PASS3_MAX_GAPS_PER_ROUND = 24_000 as const;

const PASS3_SUBCELL_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [-0.25, -0.25],
  [0.25, -0.25],
  [-0.25, 0.25],
  [0.25, 0.25],
  [-0.4, 0],
  [0.4, 0],
  [0, -0.4],
  [0, 0.4],
] as const;
const PASS3_ROTATIONS_MULTI: readonly number[] = [
  0,
  Math.PI * 0.5,
  Math.PI * 0.25,
  -Math.PI * 0.25,
] as const;
const PASS3_ROTATIONS_ORTHO: readonly number[] = [0, Math.PI * 0.5] as const;
const PASS3_ROTATIONS_UPRIGHT: readonly number[] = [0] as const;

/**
 * Pure Pass 2 base acceptance probability prior to subject-weight scaling.
 *
 * Phase 12B-2 calibration: reduced the luminance slope (`0.42 -> 0.20`), raised
 * the structural saliency weight (`0.55 -> 0.60`), and shifted the intercept
 * (`0.18 -> 0.24`). This curbs bright flat-sky dominance while preserving
 * `bright >= mid >= dark` eligibility and strengthening high-saliency features.
 */
export function computePass2BaseAcceptProb(
  luminance: number,
  saliency: number,
  backgroundFillBias: number,
): number {
  const lum = clamp01(luminance);
  const sal = clamp01(saliency);
  if (lum >= PASS2_SHADOW_CUTOFF || sal >= PASS2_SALIENCY_BYPASS_THRESHOLD) {
    return clamp(0.24 + 0.6 * sal + 0.2 * lum, 0.12, 1.0);
  }
  return backgroundFillBias;
}

/**
 * Returns whether luminance-driven tone-aware glyph reassignment is permitted
 * for the selected character-source mode. Per `contracts.ts`, `custom` and `words`
 * modes preserve the user's intended character sequence without luminance replacement.
 * Omitted (`undefined`) preserves backward compatibility for legacy callers.
 */
export function isToneAwareAssignmentEnabled(
  mode: GenerationConfig['characterSourceMode'],
): boolean {
  return mode !== 'custom' && mode !== 'words';
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) {
    throw new RangeError(`Expected finite number inside clamp, received ${String(v)}.`);
  }
  return v <= min ? min : v >= max ? max : v;
}

function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function computePercentile(values: Float32Array, q: number): number {
  if (values.length === 0) return 0;
  const copy = Float32Array.from(values);
  copy.sort();
  const idx = Math.min(copy.length - 1, Math.floor(clamp(q, 0, 1) * (copy.length - 1)));
  return copy[idx] ?? 0;
}

function sampleLinearAreaColor(
  grids: ImageAnalysisGrids,
  cx: number,
  cy: number,
  radiusCanonical: number,
  widthNorm: number,
  heightNorm: number,
  bgLinear: { readonly r: number; readonly g: number; readonly b: number },
): {
  readonly rLin: number;
  readonly gLin: number;
  readonly bLin: number;
  readonly alphaMean: number;
} {
  const { width, height, rgbaPixels } = grids;
  const pxCenter = ((cx + widthNorm * 0.5) / widthNorm) * width;
  const pyCenter = ((cy + heightNorm * 0.5) / heightNorm) * height;
  const radiusPx = Math.max(
    0.75,
    radiusCanonical * Math.min(width / widthNorm, height / heightNorm),
  );

  const minX = Math.max(0, Math.floor(pxCenter - radiusPx));
  const maxX = Math.min(width - 1, Math.ceil(pxCenter + radiusPx));
  const minY = Math.max(0, Math.floor(pyCenter - radiusPx));
  const maxY = Math.min(height - 1, Math.ceil(pyCenter + radiusPx));
  const rSqMax = radiusPx * radiusPx;

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumA = 0;
  let count = 0;

  for (let y = minY; y <= maxY; y += 1) {
    const dy = y + 0.5 - pyCenter;
    for (let x = minX; x <= maxX; x += 1) {
      const dx = x + 0.5 - pxCenter;
      if (dx * dx + dy * dy > rSqMax && count > 0) {
        continue;
      }
      const base = (y * width + x) * 4;
      const aNorm = (rgbaPixels[base + 3] ?? 255) / 255;
      const rLin = srgbByteToLinear(rgbaPixels[base] ?? 0);
      const gLin = srgbByteToLinear(rgbaPixels[base + 1] ?? 0);
      const bLin = srgbByteToLinear(rgbaPixels[base + 2] ?? 0);

      sumR += aNorm < 1 ? rLin * aNorm + bgLinear.r * (1 - aNorm) : rLin;
      sumG += aNorm < 1 ? gLin * aNorm + bgLinear.g * (1 - aNorm) : gLin;
      sumB += aNorm < 1 ? bLin * aNorm + bgLinear.b * (1 - aNorm) : bLin;
      sumA += aNorm;
      count += 1;
    }
  }

  if (count === 0) {
    const cxPx = clamp(Math.floor(pxCenter), 0, width - 1);
    const cyPx = clamp(Math.floor(pyCenter), 0, height - 1);
    const base = (cyPx * width + cxPx) * 4;
    const aNorm = (rgbaPixels[base + 3] ?? 255) / 255;
    return {
      rLin: srgbByteToLinear(rgbaPixels[base] ?? 0) * aNorm + bgLinear.r * (1 - aNorm),
      gLin: srgbByteToLinear(rgbaPixels[base + 1] ?? 0) * aNorm + bgLinear.g * (1 - aNorm),
      bLin: srgbByteToLinear(rgbaPixels[base + 2] ?? 0) * aNorm + bgLinear.b * (1 - aNorm),
      alphaMean: aNorm,
    };
  }

  return {
    rLin: sumR / count,
    gLin: sumG / count,
    bLin: sumB / count,
    alphaMean: sumA / count,
  };
}

/**
 * Deterministic 4-pass portrait target solver operating cleanly inside Canonical Isotropic
 * Portrait Space under strict geometric non-overlap (`spacingFactor >= 1.0`, `cellSize = 2*R_max`).
 */
export async function solvePortraitTargets(
  grids: ImageAnalysisGrids,
  sourceAspectRatio: number,
  config: GenerationConfig,
  preflight: TypographyMetricsPreflight,
  hooks: PortraitSolveHooks = {},
): Promise<SolvedPortraitTransferPayload> {
  if (preflight.visibleSequence.length === 0 || preflight.uniqueGraphemes.length === 0) {
    throw new Error('NO_VALID_GRAPHEMES: Character source contains zero renderable graphemes.');
  }

  const checkCancel = () => {
    if (hooks.shouldCancel?.()) {
      throw new Error('CANCELLED');
    }
  };
  let lastYieldTs = performance.now();
  const maybeYield = async () => {
    checkCancel();
    if (hooks.yieldToEventLoop && performance.now() - lastYieldTs >= YIELD_CHUNK_TIME_MS) {
      await hooks.yieldToEventLoop();
      lastYieldTs = performance.now();
      checkCancel();
    }
  };

  checkCancel();

  const validated = validateSolvePortraitInputs(
    grids.width,
    grids.height,
    sourceAspectRatio,
    config,
    preflight.maxGlyphAspectRatio,
  );
  const { width, height } = grids;
  const { widthNorm, heightNorm } = computeCanonicalPortraitDimensions(validated.aspectRatio);
  const halfW = widthNorm * 0.5;
  const halfH = heightNorm * 0.5;

  const sUpper = Math.min(validated.maxGlyphSize, 0.12 * Math.min(widthNorm, heightNorm));
  const sMin = Math.min(validated.minGlyphSize, 0.85 * sUpper);
  const sMid = 0.5 * (sMin + sUpper);
  const spacing = validated.spacingFactor;
  const aMax = validated.maxGlyphAspectRatio;
  // Phase 7 normalized edge-alignment strength; 0 disables extra contour influence; no contract change.
  const rawEdgeAlignment = (
    config as GenerationConfig & { readonly edgeAlignmentStrength?: number }
  ).edgeAlignmentStrength;
  const edgeAlignmentStrength = config.alignToEdges
    ? rawEdgeAlignment !== undefined && Number.isFinite(rawEdgeAlignment)
      ? Math.max(0, Math.min(1, rawEdgeAlignment))
      : 1
    : 0;

  const requestedTargetCount = validated.requestedTargetCount;

  const rMax = computeEffectiveRadius(sUpper, aMax, spacing);
  const spatialHash = new SpatialHashGrid(widthNorm, heightNorm, rMax, requestedTargetCount);

  const prng = createMulberry32(config.seed);
  const candidates: PlacementCandidate[] = [];
  let rejectedCandidateCount = 0;
  let collisionRejectionCount = 0;
  let boundaryRejectionCount = 0;
  let candidateExhaustionCount = 0;
  let collisionCheckTimeMs = 0;

  const supportedSet = new Set(preflight.uniqueGraphemes);
  const readingTokens = config.preserveWordSpaces
    ? buildReadingTokenSequence(config.characterSource, true, supportedSet)
    : [...preflight.visibleSequence];
  const activeTokens = readingTokens.length > 0 ? readingTokens : [...preflight.visibleSequence];
  const glyphAspectByChar = new Map(
    preflight.metricsByGlyph.map((metric) => [metric.char, metric.aspectRatio]),
  );
  // Map unique grapheme -> glyphIndex (needed before Pass 1 so placement uses actual tone-aware glyph geometry).
  const graphemeIndexMap = new Map<string, number>();
  for (let i = 0; i < preflight.uniqueGraphemes.length; i += 1) {
    graphemeIndexMap.set(preflight.uniqueGraphemes[i]!, i);
  }
  const toneAssignmentEnabled = isToneAwareAssignmentEnabled(config.characterSourceMode);
  const tonePool = buildToneAssignmentPool(
    activeTokens,
    preflight.uniqueGraphemes,
    preflight.metricsByGlyph,
    graphemeIndexMap,
  );
  // In sequence-preserving modes (`custom` / `words`), reserve the widest active glyph
  // aspect during Pass 1–3 so Pass 4 reading-band sequencing never drops or swaps characters
  // to avoid rotated-rectangle collisions.
  let sequenceMaxAspect = 0;
  if (!toneAssignmentEnabled) {
    for (const token of activeTokens) {
      if (token === ' ') continue;
      const asp = Math.min(aMax, glyphAspectByChar.get(token) ?? aMax);
      if (asp > sequenceMaxAspect) sequenceMaxAspect = asp;
    }
    if (sequenceMaxAspect <= 0) sequenceMaxAspect = aMax;
  }
  let placementGlyphCursor = 0;
  const nextReadingGlyph = (): string => {
    if (activeTokens.length === 0) return preflight.uniqueGraphemes[0]!;
    for (let tries = 0; tries < activeTokens.length; tries += 1) {
      const token = activeTokens[placementGlyphCursor % activeTokens.length]!;
      placementGlyphCursor += 1;
      if (token !== ' ') {
        return token;
      }
    }
    return preflight.uniqueGraphemes[0]!;
  };
  const resolvePlacementGlyph = (
    altCx: number,
    altCy: number,
    seedIdx: number,
  ): { readonly char: string; readonly aspect: number } => {
    if (toneAssignmentEnabled && tonePool.weighted.length > 0) {
      const gx = clamp(Math.floor(((altCx + halfW) / widthNorm) * width), 0, width - 1);
      const gy = clamp(Math.floor(((altCy + halfH) / heightNorm) * height), 0, height - 1);
      const localLum = grids.luminanceSmooth[gy * width + gx] ?? 0;
      const chosen = selectToneAwareGlyph(tonePool, localLum, seedIdx);
      if (chosen) {
        return {
          char: chosen.char,
          aspect: Math.min(aMax, glyphAspectByChar.get(chosen.char) ?? aMax),
        };
      }
    }
    const fallbackChar = nextReadingGlyph();
    return {
      char: fallbackChar,
      aspect: toneAssignmentEnabled
        ? Math.min(aMax, glyphAspectByChar.get(fallbackChar) ?? aMax)
        : sequenceMaxAspect,
    };
  };
  const makePlacementFootprint = (size: number, aspect: number, rotation: number): GlyphFootprint =>
    computeGlyphFootprint(size, Math.min(aMax, aspect), rotation, spacing);

  // Phase 5B: subject weighting (allocation only; never overrides tone assignment or
  // collision checks). Obtained through the shared cache keyed by the actual analysis
  // pixels. Any failure degrades to neutral (multiplier 1.0 = pre-5B behaviour).
  let subjectMap: SubjectWeightMap | null;
  let subjectConfidence: number;
  let subjectCacheHit: boolean;
  let subjectMapMs: number;
  try {
    const tSubject0 = performance.now();
    const subjectKey = buildSubjectAnalysisCacheKey(grids);
    const obtained = getSharedSubjectAnalysisCache().getOrCompute(subjectKey, () =>
      buildSubjectAnalysis(grids),
    );
    subjectMap = obtained.result.map;
    subjectConfidence = obtained.result.confidence;
    subjectCacheHit = obtained.cacheHit;
    subjectMapMs = Math.max(0, performance.now() - tSubject0);
  } catch {
    subjectMap = null;
    subjectConfidence = 0;
    subjectCacheHit = false;
    subjectMapMs = 0;
  }
  checkCancel();
  const subjectMultiplierAt = (x: number, y: number): number =>
    subjectMap === null
      ? 1
      : computeSubjectAllocationMultiplier(
          sampleSubjectWeight(subjectMap, x, y, widthNorm, heightNorm),
          subjectConfidence,
        );

  // Phase 12B-6: optional precomputed O(1)-lookup manual focus-region weight field.
  // Phase 12B-10: hybrid image-derived facial detail field built strictly from active
  // detected faces + real local edge/contrast/DoG signals (per-face p90 normalized).
  // Manual focus regions are NEVER overwritten or evicted. When both are absent or
  // face-aware is disabled, returns null for zero overhead and bit-exact baseline behavior.
  const manualFocusField = buildFocusRegionWeightField(width, height, config.focusRegions);
  const facialDetailField =
    config.faceAwareEnabled === false ? null : buildFacialDetailField(grids, config.detectedFaces);
  const focusBoostAtIndex = (gridIdx: number): number =>
    manualFocusField === null ? 0 : (manualFocusField.boostMap[gridIdx] ?? 0);
  const faceMaskAtIndex = (gridIdx: number): number =>
    facialDetailField === null ? 0 : (facialDetailField.faceMask[gridIdx] ?? 0);
  const faceFeatureAtIndex = (gridIdx: number): number =>
    facialDetailField === null ? 0 : (facialDetailField.featureEnergy[gridIdx] ?? 0);

  // Phase 6D: shared advisory occupancy grid + stratified proposal sampler.
  // Occupancy only *proposes* better candidate locations; SpatialHashGrid + SAT
  // remain the sole collision authority for every accepted placement.
  const occupancy = new OccupancyGrid(
    widthNorm,
    heightNorm,
    defaultOccupancyCellSize(widthNorm, heightNorm),
  );
  const proposalSampler = new StratifiedProposalSampler(occupancy, prng);

  const tPlacementStart = performance.now();

  // Compute raster pixel-center to exact canonical isotropic portrait coordinates
  const pixelToCanonicalX = (px: number) => ((px + 0.5) / width - 0.5) * widthNorm;
  const pixelToCanonicalY = (py: number) => ((py + 0.5) / height - 0.5) * heightNorm;
  const pxStepX = widthNorm / width;
  const pxStepY = heightNorm / height;

  // ================================================================
  // PASS 1: Structural Edge Anchors (Priority 0, up to 30% budget)
  // ================================================================
  const pass1Cap = Math.floor(0.3 * requestedTargetCount);
  let maxSaliency = 0;
  for (let i = 0; i < grids.saliency.length; i += 1) {
    const s = grids.saliency[i] ?? 0;
    if (s > maxSaliency) maxSaliency = s;
  }

  const ridgeIndices: number[] = [];
  let pass1Scores: Float32Array | null = null;
  if (maxSaliency > 0.02) {
    const adaptiveFloor = Math.min(0.25, maxSaliency * 0.55);
    const tauHigh = clamp(computePercentile(grids.saliency, 0.8), adaptiveFloor, 0.65);
    // Phase 12B-5 (P5): filter isotropic repetitive texture clutter (e.g. dense foliage interiors)
    // via O(N) structure-tensor orientation coherence so Pass 1 anchors trace coherent structural
    // boundaries while Pass 2 fills texture interiors with cleaner, better-spaced typography.
    const pass1Coherence = computeStructureTensorCoherence(
      grids.edgeMagnitude,
      grids.edgeAngle,
      width,
      height,
    );
    pass1Scores = new Float32Array(width * height);
    for (let idx = 0; idx < width * height; idx += 1) {
      const s = grids.saliency[idx] ?? 0;
      if ((grids.alphaMask[idx] ?? 1) < 0.1) {
        continue;
      }
      const focusBoost = focusBoostAtIndex(idx);
      const fMask = faceMaskAtIndex(idx);
      const fFeat = faceFeatureAtIndex(idx);
      const coh = pass1Coherence[idx] ?? 0;
      const eMag = grids.edgeMagnitude[idx] ?? 0;
      const standardRidge = s >= tauHigh && isPass1AnchorEligible(coh, eMag);
      const focusedDetailRidge =
        focusBoost >= 0.25 && s >= tauHigh * 0.65 && (coh >= 0.42 || eMag >= 0.65);
      // Phase 12B-10: real image-derived anatomical facial features (eyes, eyebrows,
      // glasses, nostrils, mouth line, jaw contour) qualify for Pass 1 anchors even on
      // backlit portraits where bright skies suppress global saliency.
      const facialDetailRidge =
        fMask >= FACIAL_DETAIL_ANCHOR_MASK_MIN && fFeat >= FACIAL_DETAIL_ANCHOR_ENERGY_MIN;
      if (standardRidge || focusedDetailRidge || facialDetailRidge) {
        const baseScore = facialDetailRidge ? Math.max(s, 0.35 + 0.65 * fFeat) : s;
        pass1Scores[idx] =
          computePass1AnchorScore(baseScore, Math.max(coh, facialDetailRidge ? 0.65 : 0)) *
          (1 + 0.75 * focusBoost + 0.85 * fMask * (facialDetailRidge ? 1 : 0.4));
        ridgeIndices.push(idx);
      }
    }
  }

  // Deterministic tie-broken ridge ordering (highest coherence-weighted score, then scanline top-left)
  ridgeIndices.sort((a, b) => {
    const scoreA = pass1Scores ? (pass1Scores[a] ?? 0) : (grids.saliency[a] ?? 0);
    const scoreB = pass1Scores ? (pass1Scores[b] ?? 0) : (grids.saliency[b] ?? 0);
    const diff = scoreB - scoreA;
    if (Math.abs(diff) > 1e-6) {
      return diff;
    }
    return a - b;
  });

  let pass1Placed = 0;
  for (let i = 0; i < ridgeIndices.length; i += 1) {
    if (candidates.length >= pass1Cap) {
      break;
    }
    if ((i & 1023) === 0) {
      hooks.onStageProgress?.('PLACING', 0.3 * (i / Math.max(1, ridgeIndices.length)));
      await maybeYield();
    }

    const idx = ridgeIndices[i]!;
    const py = Math.floor(idx / width);
    const px = idx - py * width;
    const eMag = grids.edgeMagnitude[idx] ?? 0;

    const jitterX = (prng.next() - 0.5) * 0.7 * pxStepX;
    const jitterY = (prng.next() - 0.5) * 0.7 * pxStepY;
    const cx = clamp(pixelToCanonicalX(px) + jitterX, -halfW, halfW);
    const cy = clamp(pixelToCanonicalY(py) + jitterY, -halfH, halfH);

    const focusBoostP1 = focusBoostAtIndex(idx);
    const fMaskP1 = faceMaskAtIndex(idx);
    const fFeatP1 = faceFeatureAtIndex(idx);
    const sizeScaleP1 =
      focusBoostP1 > 0
        ? computeFocusSizeScale(focusBoostP1, 0.82)
        : fMaskP1 > 0
          ? computeFacialDetailSizeScale(fMaskP1, fFeatP1)
          : 1;
    const sizeBase = clamp(lerp(sMin, sMid, 0.55 * (1.0 - eMag)) * sizeScaleP1, sMin, sUpper);
    let size = sizeBase;
    let rot =
      edgeAlignmentStrength > 0 && eMag > 0.05
        ? wrapAngleRad((grids.edgeAngle[idx] ?? 0) + Math.PI * 0.5) * edgeAlignmentStrength
        : 0;

    const tc0 = performance.now();
    let accepted = false;
    for (let alternative = 0; alternative < 4 && !accepted; alternative += 1) {
      let altCx = cx;
      let altCy = cy;
      let altSize = alternative === 0 ? size : alternative === 1 ? sMin : size;
      let altRot = rot;
      if (alternative === 2) {
        altCx = clamp(cx + (prng.next() - 0.5) * pxStepX * 2, -halfW, halfW);
        altCy = clamp(cy + (prng.next() - 0.5) * pxStepY * 2, -halfH, halfH);
      } else if (alternative === 3) {
        altCx = clamp(cx + (prng.next() - 0.5) * pxStepX * 4, -halfW, halfW);
        altCy = clamp(cy + (prng.next() - 0.5) * pxStepY * 4, -halfH, halfH);
      }
      altSize = clamp(altSize, sMin, sUpper);
      const chosen = resolvePlacementGlyph(altCx, altCy, candidates.length);
      const footprint = makePlacementFootprint(altSize, chosen.aspect, altRot);
      // Phase 12B-7: keep rotated glyph corners strictly inside the canonical frame
      // (including Float32 serialization margin) so edge glyphs fit flush without clipping.
      const safePos = clampCenterForFootprint(altCx, altCy, footprint, halfW, halfH);
      if (!safePos) {
        boundaryRejectionCount += 1;
        continue;
      }
      altCx = safePos.cx;
      altCy = safePos.cy;
      if (spatialHash.canPlaceFootprint(altCx, altCy, footprint)) {
        const gridIndex = spatialHash.insertFootprint(altCx, altCy, footprint);
        candidates.push({
          cx: altCx,
          cy: altCy,
          size: altSize,
          rotation: altRot,
          priority: 0,
          order: candidates.length,
          gridIndex,
          glyphChar: chosen.char,
          glyphAspect: chosen.aspect,
        });
        occupancy.registerFootprint(altCx, altCy, footprint);
        pass1Placed += 1;
        accepted = true;
      } else {
        collisionRejectionCount += 1;
      }
    }
    if (!accepted) {
      rejectedCandidateCount += 1;
      candidateExhaustionCount += 1;
    }
    collisionCheckTimeMs += performance.now() - tc0;
  }

  // ================================================================
  // PASS 2: Adaptive Mid-Tone Volume (Priority 1, up to 78% budget)
  // ================================================================
  const pass2Cap = Math.floor(0.78 * requestedTargetCount);
  const maxPass2Attempts = Math.min(requestedTargetCount * 4, 140_000);
  const maxConsecutivePass2Rejects = Math.max(4_000, Math.min(12_000, requestedTargetCount));
  let consecutivePass2Rejects = 0;
  let pass2Placed = 0;
  const shadowCutoff = PASS2_SHADOW_CUTOFF;

  for (let attempt = 0; attempt < maxPass2Attempts; attempt += 1) {
    if (candidates.length >= pass2Cap || consecutivePass2Rejects >= maxConsecutivePass2Rejects) {
      break;
    }
    if ((attempt & 2047) === 0) {
      hooks.onStageProgress?.('PLACING', 0.3 + 0.45 * (attempt / Math.max(1, maxPass2Attempts)));
      await maybeYield();
    }

    // Phase 6D: stratified occupancy-guided centre. All existing gates (alpha,
    // luminance/saliency acceptance, subject multiplier, detail sizing, edge
    // rotation) below are unchanged and still decide acceptance.
    const proposal = proposalSampler.nextCenter();
    const cx = proposal.cx;
    const cy = proposal.cy;

    const px = clamp(Math.floor(((cx + halfW) / widthNorm) * width), 0, width - 1);
    const py = clamp(Math.floor(((cy + halfH) / heightNorm) * height), 0, height - 1);
    const idx = py * width + px;

    const alpha = grids.alphaMask[idx] ?? 1;
    if (alpha < 0.05) {
      continue;
    }

    const lum = grids.luminanceSmooth[idx] ?? 0;
    const sal = grids.saliency[idx] ?? 0;
    const eMag = grids.edgeMagnitude[idx] ?? 0;

    // Phase 12B-2: favor structural saliency over raw luminance so flat bright backgrounds
    // do not crowd out midtones and dark subject regions.
    // Phase 5B: subject weight scales acceptance likelihood (bounded [0.55, 1.45] at full confidence).
    const baseAcceptProb = computePass2BaseAcceptProb(lum, sal, validated.backgroundFillBias);
    const focusBoostP2 = focusBoostAtIndex(idx);
    const fMaskP2 = faceMaskAtIndex(idx);
    const fFeatP2 = faceFeatureAtIndex(idx);
    const manualMultP2 =
      manualFocusField === null
        ? 1
        : computeFocusAcceptanceMultiplier(focusBoostP2, manualFocusField.maxBoost);
    const faceMultP2 =
      facialDetailField === null ? 1 : computeFacialDetailAcceptMultiplier(fMaskP2, fFeatP2);
    const focusMultP2 = Math.max(manualMultP2, faceMultP2);
    const acceptProb = clamp(baseAcceptProb * subjectMultiplierAt(cx, cy) * focusMultP2, 0, 1);
    if (prng.next() > acceptProb) {
      continue;
    }

    const detailDrive = clamp01(0.75 * sal + 0.25 * lum);
    // Phase 12B-10: manual focus keeps exact P6 sizing; detected faces shrink ONLY on
    // high-feature facial detail (eyes/glasses/brows/mouth/contour), preserving lush
    // full-size coverage on smooth cheeks and forehead.
    const sizeScaleP2 =
      focusBoostP2 > 0
        ? computeFocusSizeScale(focusBoostP2, 0.74)
        : fMaskP2 > 0
          ? computeFacialDetailSizeScale(fMaskP2, fFeatP2)
          : 1;
    let size = clamp(
      lerp(sMin, sUpper, Math.pow(1.0 - detailDrive, 1.35)) * sizeScaleP2,
      sMin,
      sUpper,
    );
    const rot =
      edgeAlignmentStrength > 0 && eMag > 0.12
        ? wrapAngleRad((grids.edgeAngle[idx] ?? 0) + Math.PI * 0.5) * edgeAlignmentStrength
        : 0;
    const tc0 = performance.now();
    let accepted = false;
    for (let alternative = 0; alternative < 5 && !accepted; alternative += 1) {
      let altCx = cx;
      let altCy = cy;
      let altSize = size;
      if (alternative === 1) {
        altCx = clamp(cx + (prng.next() - 0.5) * pxStepX * 3, -halfW, halfW);
        altCy = clamp(cy + (prng.next() - 0.5) * pxStepY * 3, -halfH, halfH);
        altSize = Math.max(sMin, size * 0.72);
      } else if (alternative === 2) {
        altCx = clamp(cx + (prng.next() - 0.5) * pxStepX * 6, -halfW, halfW);
        altCy = clamp(cy + (prng.next() - 0.5) * pxStepY * 6, -halfH, halfH);
        altSize = sMin;
      } else if (alternative === 3) {
        const altProposal = proposalSampler.nextCenter();
        altCx = altProposal.cx;
        altCy = altProposal.cy;
        altSize = Math.max(sMin, size * 0.58);
      } else if (alternative === 4) {
        const altProposal = proposalSampler.nextCenter();
        altCx = altProposal.cx;
        altCy = altProposal.cy;
        altSize = sMin;
      }
      altSize = clamp(altSize, sMin, sUpper);
      const chosen = resolvePlacementGlyph(altCx, altCy, candidates.length);
      const footprint = makePlacementFootprint(altSize, chosen.aspect, rot);
      const safePos = clampCenterForFootprint(altCx, altCy, footprint, halfW, halfH);
      if (!safePos) {
        boundaryRejectionCount += 1;
        continue;
      }
      altCx = safePos.cx;
      altCy = safePos.cy;
      if (spatialHash.canPlaceFootprint(altCx, altCy, footprint)) {
        const gridIndex = spatialHash.insertFootprint(altCx, altCy, footprint);
        candidates.push({
          cx: altCx,
          cy: altCy,
          size: altSize,
          rotation: rot,
          priority: 1,
          order: candidates.length,
          gridIndex,
          glyphChar: chosen.char,
          glyphAspect: chosen.aspect,
        });
        occupancy.registerFootprint(altCx, altCy, footprint);
        pass2Placed += 1;
        consecutivePass2Rejects = 0;
        accepted = true;
      } else {
        collisionRejectionCount += 1;
      }
    }
    if (!accepted) {
      rejectedCandidateCount += 1;
      candidateExhaustionCount += 1;
      consecutivePass2Rejects += 1;
    }
    collisionCheckTimeMs += performance.now() - tc0;
  }

  // ================================================================
  // PASS 3: Bounded Multi-Round Rotation-Aware Gap Refinement (Priority 2, up to 100% budget)
  // Phase 6D introduced occupancy-guided gap detection; Phase 12B-3 adds bounded
  // multi-round sub-cell probing, rotation-aware candidate fits (honoring
  // edgeAlignmentStrength === 0), and per-cell exhaustion tracking so dead cells
  // are never repeatedly retried. Every candidate still passes strict SpatialHash + SAT.
  // ================================================================
  let pass3Placed = 0;
  let pass3RoundsRun = 0;
  const pass3PlacedByRound: number[] = [];
  const pass3AttemptsByRound: number[] = [];
  let pass3SkippedExhaustedCount = 0;
  {
    const totalCells = occupancy.cols * occupancy.rows;
    const cellExhausted = new Uint8Array(totalCells);
    for (
      let round = 0;
      round < PASS3_MAX_ROUNDS && candidates.length < requestedTargetCount;
      round += 1
    ) {
      const remainingForGaps = requestedTargetCount - candidates.length;
      const gaps = occupancy.findGaps(
        Math.min(Math.max(remainingForGaps * 2, totalCells), PASS3_MAX_GAPS_PER_ROUND),
        {
          maxCellOccupancy: 1.01,
          freeWindowThreshold: round === 0 ? 0.85 : 0.95,
          suppressWithinCells: 0,
        },
      );
      if (gaps.length === 0) {
        break;
      }
      // Phase 12B-10: refine unoccupied face & high-feature facial sub-cells FIRST so
      // sky/wall/foliage background cannot exhaust Pass 3 attempt caps before faces fill.
      if (facialDetailField !== null) {
        const gapPriority = (g: (typeof gaps)[number]): number => {
          const gpx = clamp(Math.floor(((g.cx + halfW) / widthNorm) * width), 0, width - 1);
          const gpy = clamp(Math.floor(((g.cy + halfH) / heightNorm) * height), 0, height - 1);
          const gidx = gpy * width + gpx;
          const m = facialDetailField.faceMask[gidx] ?? 0;
          if (m < 0.15) return 0;
          return m + 0.5 * (facialDetailField.featureEnergy[gidx] ?? 0);
        };
        gaps.sort((a, b) => {
          const pa = gapPriority(a);
          const pb = gapPriority(b);
          if (Math.abs(pb - pa) > 1e-4) return pb - pa;
          if (Math.abs(a.occupancy - b.occupancy) > 1e-4) return a.occupancy - b.occupancy;
          return a.cellIndex - b.cellIndex;
        });
      }
      pass3RoundsRun += 1;
      const roundAttemptCap = Math.min(
        PASS3_ROUND_ATTEMPT_CAPS[round] ?? PASS3_ROUND_ATTEMPT_CAPS[2],
        Math.max(remainingForGaps * 6, 3_000),
      );
      const maxPerCell = round === 0 ? 2 : round === 1 ? 2 : 1;
      const offsetCount = round === 0 ? 5 : round === 1 ? 7 : 5;
      let roundAttempts = 0;
      let roundPlaced = 0;

      for (
        let gi = 0;
        gi < gaps.length &&
        candidates.length < requestedTargetCount &&
        roundAttempts < roundAttemptCap;
        gi += 1
      ) {
        if ((gi & 31) === 0) {
          const baseProgress = 0.75 + 0.25 * (round / PASS3_MAX_ROUNDS);
          const roundProgress = (0.25 / PASS3_MAX_ROUNDS) * (gi / Math.max(1, gaps.length));
          hooks.onStageProgress?.('PLACING', baseProgress + roundProgress);
          await maybeYield();
        }
        const gap = gaps[gi]!;
        if (cellExhausted[gap.cellIndex] === 1) {
          pass3SkippedExhaustedCount += 1;
          continue;
        }

        const px = clamp(Math.floor(((gap.cx + halfW) / widthNorm) * width), 0, width - 1);
        const py = clamp(Math.floor(((gap.cy + halfH) / heightNorm) * height), 0, height - 1);
        const idx = py * width + px;

        if ((grids.alphaMask[idx] ?? 1) < 0.05) {
          cellExhausted[gap.cellIndex] = 1;
          continue;
        }
        const lum = grids.luminanceSmooth[idx] ?? 0;
        const sal = grids.saliency[idx] ?? 0;
        const focusBoostP3 = focusBoostAtIndex(idx);
        const fMaskP3 = faceMaskAtIndex(idx);
        const fFeatP3 = faceFeatureAtIndex(idx);
        if (lum < shadowCutoff && sal < 0.1 && fMaskP3 < 0.25) {
          // Phase 5B: subject weight scales the shadow-gap fill bias (draw pattern unchanged).
          const effectiveBias = clamp(
            validated.backgroundFillBias * subjectMultiplierAt(gap.cx, gap.cy) * (1 + focusBoostP3),
            0,
            1,
          );
          if (prng.next() >= effectiveBias) {
            continue;
          }
        }

        const eMag = grids.edgeMagnitude[idx] ?? 0;
        const detailCap = eMag > 0.5 ? sMid : sUpper;
        const sizeScaleP3 =
          focusBoostP3 > 0
            ? computeFocusSizeScale(focusBoostP3, 0.82)
            : fMaskP3 > 0
              ? computeFacialDetailSizeScale(fMaskP3, fFeatP3)
              : 1;
        const primarySize =
          round === 0
            ? clamp(
                Math.max(sMin * 1.35, Math.min(gap.freeRadius * 1.3, detailCap)) * sizeScaleP3,
                sMin,
                sUpper,
              )
            : sMin;
        const cellMaxPerRound = fMaskP3 >= 0.25 ? Math.min(3, maxPerCell + 1) : maxPerCell;
        const cellOffsetCount = fMaskP3 >= 0.25 ? Math.max(offsetCount, 7) : offsetCount;
        const rotList =
          edgeAlignmentStrength <= 0
            ? PASS3_ROTATIONS_UPRIGHT
            : round === 0
              ? eMag > 0.12
                ? [
                    wrapAngleRad((grids.edgeAngle[idx] ?? 0) + Math.PI * 0.5) *
                      edgeAlignmentStrength,
                    0,
                  ]
                : PASS3_ROTATIONS_ORTHO
              : PASS3_ROTATIONS_MULTI;

        const tc0 = performance.now();
        let cellPlaced = 0;
        for (
          let oi = 0;
          oi < cellOffsetCount &&
          cellPlaced < cellMaxPerRound &&
          candidates.length < requestedTargetCount;
          oi += 1
        ) {
          const offset = PASS3_SUBCELL_OFFSETS[oi]!;
          const altCx = clamp(gap.cx + offset[0] * occupancy.cellW, -halfW, halfW);
          const altCy = clamp(gap.cy + offset[1] * occupancy.cellH, -halfH, halfH);
          const altSize = clamp(oi === 0 ? primarySize : sMin, sMin, sUpper);
          if (!spatialHash.isWithinBounds(altCx, altCy)) {
            boundaryRejectionCount += 1;
            continue;
          }
          const chosen = resolvePlacementGlyph(altCx, altCy, candidates.length);
          let placedThisOffset = false;
          for (let ri = 0; ri < rotList.length && !placedThisOffset; ri += 1) {
            if (roundAttempts >= roundAttemptCap) {
              break;
            }
            roundAttempts += 1;
            const altRot = rotList[ri]!;
            const footprint = makePlacementFootprint(altSize, chosen.aspect, altRot);
            const safePos = clampCenterForFootprint(altCx, altCy, footprint, halfW, halfH);
            if (!safePos) {
              boundaryRejectionCount += 1;
              continue;
            }
            if (spatialHash.canPlaceFootprint(safePos.cx, safePos.cy, footprint)) {
              const gridIndex = spatialHash.insertFootprint(safePos.cx, safePos.cy, footprint);
              candidates.push({
                cx: safePos.cx,
                cy: safePos.cy,
                size: altSize,
                rotation: altRot,
                priority: 2,
                order: candidates.length,
                gridIndex,
                glyphChar: chosen.char,
                glyphAspect: chosen.aspect,
              });
              occupancy.registerFootprint(safePos.cx, safePos.cy, footprint);
              pass3Placed += 1;
              roundPlaced += 1;
              cellPlaced += 1;
              placedThisOffset = true;
            } else {
              collisionRejectionCount += 1;
            }
          }
          if (roundAttempts >= roundAttemptCap) {
            break;
          }
        }
        if (cellPlaced === 0) {
          cellExhausted[gap.cellIndex] = 1;
          rejectedCandidateCount += 1;
          candidateExhaustionCount += 1;
        }
        collisionCheckTimeMs += performance.now() - tc0;
      }

      pass3AttemptsByRound.push(roundAttempts);
      pass3PlacedByRound.push(roundPlaced);
      if (roundPlaced === 0) {
        break;
      }
    }
  }

  const tPlacementEnd = performance.now();

  // ================================================================
  // PASS 4: Reading-Band Sequencing & Linear-Avg sRGB Contract B Pack
  // ================================================================
  hooks.onStageProgress?.('SEQUENCING', 0.1);
  await maybeYield();

  const bandHeight = Math.max(sMid * 1.25, heightNorm / 64);
  const sortedCandidates = [...candidates].sort((a, b) => {
    const bandA = Math.floor((a.cy + halfH) / bandHeight);
    const bandB = Math.floor((b.cy + halfH) / bandHeight);
    if (bandA !== bandB) return bandA - bandB;
    if (a.cx !== b.cx) return a.cx - b.cx;
    if (a.cy !== b.cy) return a.cy - b.cy;
    return a.order - b.order;
  });

  const tSerializeStart = performance.now();
  const bgLinear = parseHexToLinearRgb(config.backgroundColor);
  const tokenLen = activeTokens.length;
  const vibrance = validated.vibrance;
  const inkFloor = validated.inkFloor;

  const emittedTargets: Array<{
    readonly targetX: number;
    readonly targetY: number;
    readonly colorR: number;
    readonly colorG: number;
    readonly colorB: number;
    readonly targetAlpha: number;
    readonly targetSize: number;
    readonly targetRotation: number;
    readonly glyphIndex: number;
    readonly priority: GlyphPriority;
  }> = [];

  let seqCursor = 0;
  let prevBand = -1;
  let prevToneGlyphChar = '';

  for (let i = 0; i < sortedCandidates.length; i += 1) {
    if ((i & 1023) === 0) {
      hooks.onStageProgress?.('PACKING', i / Math.max(1, sortedCandidates.length));
      await maybeYield();
    }

    const cand = sortedCandidates[i]!;
    const band = Math.floor((cand.cy + halfH) / bandHeight);

    let glyphChar = activeTokens[seqCursor % tokenLen]!;
    seqCursor += 1;
    if (glyphChar === ' ') {
      if (band === prevBand && (emittedTargets.length > 0 || i + 1 < sortedCandidates.length)) {
        prevBand = band;
        continue;
      }
      glyphChar = activeTokens[seqCursor % tokenLen]!;
      seqCursor += 1;
      if (glyphChar === ' ') {
        continue;
      }
    }
    prevBand = band;

    const sampled = sampleLinearAreaColor(
      grids,
      cand.cx,
      cand.cy,
      cand.size * 0.45,
      widthNorm,
      heightNorm,
      bgLinear,
    );

    const luma = linearRgbToLuminance(sampled.rLin, sampled.gLin, sampled.bLin);
    const vibranced = applyLuminancePreservingVibrance(
      sampled.rLin,
      sampled.gLin,
      sampled.bLin,
      vibrance,
    );
    const baseR = linearToSrgbNorm(vibranced.r);
    const baseG = linearToSrgbNorm(vibranced.g);
    const baseB = linearToSrgbNorm(vibranced.b);
    let rSrgb = baseR;
    let gSrgb = baseG;
    let bSrgb = baseB;

    if (inkFloor > 0) {
      const toeRange = Math.max(0.08, inkFloor * 2.5);
      const srgbLuma = clamp01(0.2126 * baseR + 0.7152 * baseG + 0.0722 * baseB);
      if (srgbLuma < toeRange) {
        const t = clamp01(srgbLuma / toeRange);
        const minShadowBase = inkFloor * 0.35 * (0.45 + 0.55 * t);
        const lift = Math.max(0, minShadowBase - srgbLuma);
        rSrgb = clamp01(baseR + lift * 0.88);
        gSrgb = clamp01(baseG + lift * 0.92);
        bSrgb = clamp01(baseB + lift);
      }
    }

    const targetAlpha = computeChromaAwarePortraitTargetAlpha(
      luma,
      sampled.rLin,
      sampled.gLin,
      sampled.bLin,
      sampled.alphaMean,
      inkFloor,
    );
    const toneGlyph = toneAssignmentEnabled
      ? selectToneAwareGlyph(tonePool, luma, i, prevToneGlyphChar)
      : null;
    if (toneGlyph) {
      const preferredAspect = Math.min(
        aMax,
        glyphAspectByChar.get(toneGlyph.char) ?? cand.glyphAspect,
      );
      if (toneGlyph.char === cand.glyphChar) {
        glyphChar = toneGlyph.char;
      } else if (preferredAspect <= cand.glyphAspect) {
        const shrunkFootprint = makePlacementFootprint(cand.size, preferredAspect, cand.rotation);
        spatialHash.updateFootprint(cand.gridIndex, shrunkFootprint);
        glyphChar = toneGlyph.char;
      } else {
        const candidateFootprint = makePlacementFootprint(
          cand.size,
          preferredAspect,
          cand.rotation,
        );
        if (
          isFootprintWithinBounds(cand.cx, cand.cy, candidateFootprint, halfW, halfH) &&
          spatialHash.canPlaceFootprint(cand.cx, cand.cy, candidateFootprint, cand.gridIndex)
        ) {
          spatialHash.updateFootprint(cand.gridIndex, candidateFootprint);
          glyphChar = toneGlyph.char;
        } else {
          glyphChar = cand.glyphChar;
        }
      }
      prevToneGlyphChar = glyphChar;
    } else if (!toneAssignmentEnabled) {
      // Sequence-preserving modes (`custom` / `words`): retain the exact reading-order token.
      // Because placement reserved `sequenceMaxAspect`, shrinking or checking here preserves
      // zero rotated-rectangle collisions without altering character order.
      const preferredAspect = Math.min(aMax, glyphAspectByChar.get(glyphChar) ?? cand.glyphAspect);
      if (preferredAspect <= cand.glyphAspect) {
        const shrunkFootprint = makePlacementFootprint(cand.size, preferredAspect, cand.rotation);
        spatialHash.updateFootprint(cand.gridIndex, shrunkFootprint);
      } else {
        const candidateFootprint = makePlacementFootprint(
          cand.size,
          preferredAspect,
          cand.rotation,
        );
        if (
          isFootprintWithinBounds(cand.cx, cand.cy, candidateFootprint, halfW, halfH) &&
          spatialHash.canPlaceFootprint(cand.cx, cand.cy, candidateFootprint, cand.gridIndex)
        ) {
          spatialHash.updateFootprint(cand.gridIndex, candidateFootprint);
        } else {
          glyphChar = cand.glyphChar;
        }
      }
    } else if (tonePool.weighted.length === 0) {
      // Fallback pool: keep the exact glyph whose aspect ratio was checked during placement.
      glyphChar = cand.glyphChar;
    }
    const glyphIndex = graphemeIndexMap.get(glyphChar) ?? 0;

    emittedTargets.push({
      targetX: cand.cx,
      targetY: cand.cy,
      colorR: rSrgb,
      colorG: gSrgb,
      colorB: bSrgb,
      targetAlpha,
      targetSize: cand.size,
      targetRotation: wrapAngleRad(cand.rotation),
      glyphIndex,
      priority: cand.priority,
    });
  }

  const packedArray = new Float32Array(emittedTargets.length * WORKER_TRANSFER_FLOATS_PER_TARGET);
  for (let i = 0; i < emittedTargets.length; i += 1) {
    writeContractBTarget(packedArray, i, emittedTargets[i]!, preflight.uniqueGraphemes.length);
  }

  hooks.onStageProgress?.('PACKING', 1.0);
  checkCancel();
  const tSerializeEnd = performance.now();

  return {
    aspectRatio: sourceAspectRatio,
    widthNorm,
    heightNorm,
    uniqueGraphemes: [...preflight.uniqueGraphemes],
    targetCount: emittedTargets.length,
    packedTargetsBuffer: packedArray.buffer,
    stats: {
      requestedTargetCount,
      actualTargetCount: emittedTargets.length,
      rejectedCandidateCount,
      budgetLimitedByCollision: emittedTargets.length < requestedTargetCount,
      passCounts: [pass1Placed, pass2Placed, pass3Placed],
      samplingMs: Math.max(0, tPlacementEnd - tPlacementStart - collisionCheckTimeMs),
      collisionMs: collisionCheckTimeMs,
      serializationMs: tSerializeEnd - tSerializeStart,
      collisionRejectionCount,
      boundaryRejectionCount,
      candidateExhaustionCount,
      subjectConfidence,
      subjectCacheHit,
      subjectMapMs,
      pass3RoundsRun,
      pass3PlacedByRound,
      pass3AttemptsByRound,
      pass3SkippedExhaustedCount,
    },
  };
}
