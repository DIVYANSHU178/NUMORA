import {
  createSubjectWeightMap,
  smoothSubjectValuesInto,
  type SubjectWeightMap,
  type SubjectWeightMapStats,
  computeSubjectWeightMapStats,
} from './subjectWeightMap';

/**
 * Heuristic subject analysis over existing image-analysis signals.
 *
 * This is NOT face detection, segmentation, or semantic understanding. It derives a
 * smooth structural-importance map from edge magnitude, local contrast, and DoG detail
 * (all already computed by `analyzeImagePixels`), moderated by alpha. The existing
 * `saliency` grid is deliberately NOT an input: it already contains a luminance term
 * and a centre-focus prior, both of which this phase aims to avoid amplifying.
 * No centre prior of its own is added, so off-centre subjects are handled symmetrically.
 *
 * Conservative behaviour: when structural evidence is weak (low 95th-percentile raw
 * evidence over opaque pixels), the result is a neutral uniform 0.5 map with low
 * confidence and `neutralFallback = true`; allocation then behaves exactly as before
 * subject weighting existed (multiplier 1.0 — see `computeSubjectAllocationMultiplier`).
 */

export const SUBJECT_ANALYSIS_VERSION = 1 as const;

export const SUBJECT_ANALYSIS_CONSTANTS = {
  /** Weighted blend of normalized structural signals (weights sum to 1). */
  edgeWeight: 0.45,
  localContrastWeight: 0.3,
  dogWeight: 0.25,
  /** Opaque-evidence percentile used for robust scaling. */
  evidencePercentile: 0.95,
  /** Below this raw-evidence p95 the map is treated as neutral evidence-free. */
  weakEvidenceP95Threshold: 0.06,
  /** Confidence reaches 1.0 at/above this p95. */
  fullConfidenceP95: 0.3,
  /** Confidence at/above which the analysis is considered reliable. */
  reliableConfidenceThreshold: 0.25,
  /** Pixels with alpha below this do not contribute evidence. */
  opaqueAlphaThreshold: 0.05,
  /** Max allocation-probability shift at confidence 1 (multiplier range [0.55, 1.45]). */
  maxAllocationShift: 0.45,
  neutralWeight: 0.5,
} as const;

export interface SubjectSignalGrids {
  readonly width: number;
  readonly height: number;
  readonly edgeMagnitude: Float32Array;
  readonly localContrast: Float32Array;
  readonly dog: Float32Array;
  readonly alphaMask: Float32Array;
}

export interface SubjectAnalysisStats extends SubjectWeightMapStats {
  /** Raw-evidence 95th percentile over opaque pixels, before scaling (pre-smoothing). */
  readonly evidenceP95: number;
  /** Share of pixels with alpha >= opaqueAlphaThreshold. */
  readonly opaquePixelShare: number;
}

export interface SubjectAnalysisResult {
  readonly map: SubjectWeightMap;
  /** [0, 1]; 0 = no reliable subject evidence, 1 = strong structural evidence. */
  readonly confidence: number;
  readonly reliable: boolean;
  readonly neutralFallback: boolean;
  readonly version: typeof SUBJECT_ANALYSIS_VERSION;
  readonly stats: SubjectAnalysisStats;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function validateSignalGrids(grids: SubjectSignalGrids): {
  width: number;
  height: number;
  pixelCount: number;
} {
  if (!grids || typeof grids !== 'object') {
    throw new RangeError('subject analysis grids are required.');
  }
  const { width, height } = grids;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(
      `subject analysis dimensions must be positive integers; received ${String(width)}x${String(height)}.`,
    );
  }
  const pixelCount = width * height;
  for (const [name, array] of [
    ['edgeMagnitude', grids.edgeMagnitude],
    ['localContrast', grids.localContrast],
    ['dog', grids.dog],
    ['alphaMask', grids.alphaMask],
  ] as const) {
    if (!(array instanceof Float32Array)) {
      throw new RangeError(`grids.${name} must be a Float32Array.`);
    }
    if (array.length !== pixelCount) {
      throw new RangeError(
        `grids.${name} length mismatch: expected ${pixelCount}, received ${array.length}.`,
      );
    }
  }
  return { width, height, pixelCount };
}

/** Histogram (256-bin over [0,1]) percentile — deterministic, no sort, no amplification surprises. */
function histogramPercentile256(
  values: Float32Array,
  include: (index: number) => boolean,
  quantile: number,
): number {
  const bins = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < values.length; i += 1) {
    if (!include(i)) continue;
    const v = clamp01(values[i] as number);
    const bin = Math.min(255, Math.floor(v * 256));
    bins[bin] = (bins[bin] as number) + 1;
    total += 1;
  }
  if (total === 0) return 0;
  const target = quantile * (total - 1);
  let cumulative = 0;
  for (let b = 0; b < 256; b += 1) {
    cumulative += bins[b] as number;
    if (cumulative > target) {
      return (b + 0.5) / 256;
    }
  }
  return 1;
}

function smoothingRadius(width: number, height: number): number {
  const base = Math.round(Math.min(width, height) / 96);
  return base < 1 ? 1 : base > 4 ? 4 : base;
}

/**
 * Builds the subject analysis result from existing analysis grids.
 * Deterministic: identical grids produce identical maps, confidence, and stats.
 * Throws RangeError on malformed/non-finite inputs (callers may catch and fall back
 * to neutral allocation; the solver does exactly that).
 */
export function buildSubjectAnalysis(grids: SubjectSignalGrids): SubjectAnalysisResult {
  const { width, height, pixelCount } = validateSignalGrids(grids);
  const c = SUBJECT_ANALYSIS_CONSTANTS;

  const raw = new Float32Array(pixelCount);
  let opaqueCount = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    // Single-pass finiteness validation fused with raw-signal computation.
    const edge = grids.edgeMagnitude[i] as number;
    const contrast = grids.localContrast[i] as number;
    const dogValue = grids.dog[i] as number;
    const alphaValue = grids.alphaMask[i] as number;
    if (
      !Number.isFinite(edge) ||
      !Number.isFinite(contrast) ||
      !Number.isFinite(dogValue) ||
      !Number.isFinite(alphaValue)
    ) {
      throw new RangeError(`subject signal grids must be finite (first bad index ${i}).`);
    }
    const alpha = clamp01(alphaValue);
    if (alpha >= c.opaqueAlphaThreshold) opaqueCount += 1;
    const structural =
      c.edgeWeight * clamp01(edge) +
      c.localContrastWeight * clamp01(contrast) +
      c.dogWeight * clamp01(dogValue);
    raw[i] = clamp01(structural) * alpha;
  }
  const opaquePixelShare = opaqueCount / pixelCount;
  const evidenceP95 =
    opaqueCount === 0
      ? 0
      : histogramPercentile256(
          raw,
          (i) => (grids.alphaMask[i] as number) >= c.opaqueAlphaThreshold,
          c.evidencePercentile,
        );
  const confidence = clamp01(evidenceP95 / c.fullConfidenceP95);
  const neutralFallback = evidenceP95 < c.weakEvidenceP95Threshold || opaqueCount === 0;

  let map: SubjectWeightMap;
  if (neutralFallback) {
    map = createSubjectWeightMap(width, height, { fill: c.neutralWeight });
  } else {
    const denom = Math.max(evidenceP95, 1e-6);
    const scaled = new Float32Array(pixelCount);
    for (let i = 0; i < pixelCount; i += 1) {
      scaled[i] = clamp01((raw[i] as number) / denom);
    }
    const smoothed = new Float32Array(pixelCount);
    smoothSubjectValuesInto(scaled, width, height, smoothingRadius(width, height), smoothed);
    map = createSubjectWeightMap(width, height, { values: smoothed });
  }

  const stats = computeSubjectWeightMapStats(map);
  return {
    map,
    confidence,
    reliable: !neutralFallback && confidence >= c.reliableConfidenceThreshold,
    neutralFallback,
    version: SUBJECT_ANALYSIS_VERSION,
    stats: { ...stats, evidenceP95, opaquePixelShare },
  };
}

/**
 * Allocation multiplier for a sampled subject weight.
 * `1 + confidence * maxShift * (2*weight - 1)` — neutral (weight 0.5) or zero
 * confidence yields exactly 1.0 (pre-existing allocation behaviour); the range is
 * bounded to [1 - maxShift, 1 + maxShift]. Pure and allocation-free.
 */
export function computeSubjectAllocationMultiplier(weight: number, confidence: number): number {
  if (!Number.isFinite(weight)) {
    throw new RangeError(`subject weight must be finite; received ${String(weight)}.`);
  }
  if (!Number.isFinite(confidence)) {
    throw new RangeError(`subject confidence must be finite; received ${String(confidence)}.`);
  }
  const w = clamp01(weight);
  const conf = clamp01(confidence);
  return 1 + conf * SUBJECT_ANALYSIS_CONSTANTS.maxAllocationShift * (2 * w - 1);
}

/**
 * Deterministic cache key for subject analysis.
 * Identity = algorithm version + analysis dimensions + FNV-1a 32-bit hash over the
 * full RGBA byte buffer (the actual analysed pixels, hence image + crop content).
 * Different crops produce different pixels and therefore different keys; filenames and
 * object identity are never used. No randomness, no timestamps.
 */
export function buildSubjectAnalysisCacheKey(input: {
  readonly width: number;
  readonly height: number;
  readonly rgbaPixels: Uint8ClampedArray;
}): string {
  const { width, height, rgbaPixels } = input;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(
      `subject cache key dimensions must be positive integers; received ${String(width)}x${String(height)}.`,
    );
  }
  if (!(rgbaPixels instanceof Uint8ClampedArray)) {
    throw new RangeError('subject cache key rgbaPixels must be a Uint8ClampedArray.');
  }
  const expected = width * height * 4;
  if (rgbaPixels.length !== expected) {
    throw new RangeError(
      `subject cache key rgbaPixels length mismatch: expected ${expected}, received ${rgbaPixels.length}.`,
    );
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < rgbaPixels.length; i += 1) {
    hash ^= rgbaPixels[i] as number;
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `subject-v${SUBJECT_ANALYSIS_VERSION}:${width}x${height}:${hex}:${rgbaPixels.length}`;
}
