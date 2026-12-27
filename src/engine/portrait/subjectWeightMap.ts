/**
 * SubjectWeightMap — normalized heuristic spatial weight map over the portrait.
 *
 * Representation: a `Float32Array` of `width * height` finite values in `[0, 1]`,
 * row-major, where 0 = minimal subject importance and 1 = maximum subject importance.
 * The map lives in the analysis/allocation layer only; it is never rendered and never
 * enters CharacterTarget/Contract B/Contract C. It is a heuristic derived from generic
 * image-analysis signals — it is NOT face detection or segmentation.
 */

export interface SubjectWeightMap {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

export interface SubjectWeightMapStats {
  readonly mean: number;
  readonly standardDeviation: number;
  readonly min: number;
  readonly max: number;
  /** Share of cells with value <= 0.01. */
  readonly fractionNearZero: number;
  /** Share of cells with value >= 0.99. */
  readonly fractionNearMax: number;
  readonly byteLength: number;
}

export const SUBJECT_WEIGHT_MAP_MAX_DIMENSION = 4096 as const;

function requirePositiveIntDimension(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0 || value > SUBJECT_WEIGHT_MAP_MAX_DIMENSION) {
    throw new RangeError(
      `${label} must be a positive integer <= ${SUBJECT_WEIGHT_MAP_MAX_DIMENSION}; received ${String(value)}.`,
    );
  }
  return value;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/**
 * Creates a SubjectWeightMap. Without `values`, fills with `fill` (default neutral 0.5).
 * Provided values must be finite and of exact length; out-of-range values are clamped
 * into [0, 1] so a constructed map always satisfies the documented invariant.
 */
export function createSubjectWeightMap(
  width: number,
  height: number,
  params?: {
    readonly fill?: number | undefined;
    readonly values?: ArrayLike<number> | undefined;
  },
): SubjectWeightMap {
  requirePositiveIntDimension(width, 'subjectWeightMap.width');
  requirePositiveIntDimension(height, 'subjectWeightMap.height');
  const pixelCount = width * height;
  const data = new Float32Array(pixelCount);
  if (params?.values !== undefined) {
    if (params.values.length !== pixelCount) {
      throw new RangeError(
        `subjectWeightMap values length mismatch: expected ${pixelCount}, received ${params.values.length}.`,
      );
    }
    for (let i = 0; i < pixelCount; i += 1) {
      const value = params.values[i] as number;
      if (!Number.isFinite(value)) {
        throw new RangeError(
          `subjectWeightMap values[${i}] must be finite; received ${String(value)}.`,
        );
      }
      data[i] = clamp01(value);
    }
  } else {
    const fill = params?.fill ?? 0.5;
    if (!Number.isFinite(fill)) {
      throw new RangeError(`subjectWeightMap fill must be finite; received ${String(fill)}.`);
    }
    data.fill(clamp01(fill));
  }
  return { width, height, data };
}

export function validateSubjectWeightMap(map: SubjectWeightMap, label = 'subjectWeightMap'): void {
  if (!map || typeof map !== 'object') {
    throw new RangeError(`${label} is required.`);
  }
  requirePositiveIntDimension(map.width, `${label}.width`);
  requirePositiveIntDimension(map.height, `${label}.height`);
  if (!(map.data instanceof Float32Array)) {
    throw new RangeError(`${label}.data must be a Float32Array.`);
  }
  const expected = map.width * map.height;
  if (map.data.length !== expected) {
    throw new RangeError(
      `${label}.data length mismatch: expected ${expected}, received ${map.data.length}.`,
    );
  }
  for (let i = 0; i < expected; i += 1) {
    const value = map.data[i] as number;
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError(
        `${label}.data[${i}] must be finite and in [0, 1]; received ${String(value)}.`,
      );
    }
  }
}

export function computeSubjectWeightMapStats(map: SubjectWeightMap): SubjectWeightMapStats {
  validateSubjectWeightMap(map);
  const n = map.data.length;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  let nearZero = 0;
  let nearMax = 0;
  for (let i = 0; i < n; i += 1) {
    const v = map.data[i] as number;
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
    if (v <= 0.01) nearZero += 1;
    if (v >= 0.99) nearMax += 1;
  }
  const mean = sum / n;
  let sqSum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = (map.data[i] as number) - mean;
    sqSum += d * d;
  }
  return {
    mean,
    standardDeviation: Math.sqrt(sqSum / n),
    min,
    max,
    fractionNearZero: nearZero / n,
    fractionNearMax: nearMax / n,
    byteLength: map.data.byteLength,
  };
}

/**
 * Bilinear sampling at canonical portrait coordinates.
 *
 * Canonical space: origin at portrait centre, +X right, +Y down, longest dimension
 * normalized to 1 (`widthNorm`/`heightNorm` are the canonical portrait dimensions).
 * Mapping: `u = (x + widthNorm/2) / widthNorm`, `v = (y + heightNorm/2) / heightNorm`,
 * clamped to [0, 1] (out-of-range coordinates sample the nearest edge — corners and
 * edges are therefore safe and exact). Bilinear interpolation is over pixel centres:
 * `fx = u * (mapWidth - 1)`, `fy = v * (mapHeight - 1)`. No allocation occurs.
 * Non-finite coordinates or dimensions throw RangeError.
 *
 * Performance contract: sampling performs O(1) structural validation only (dimensions,
 * typed-array type, length) so it is safe to call per placement candidate. Full
 * per-value invariant checking is available via `validateSubjectWeightMap`; maps built
 * by `createSubjectWeightMap`/`buildSubjectAnalysis` already satisfy it. A non-finite
 * interpolated result (only possible from a hand-constructed invalid map) throws.
 */
export function sampleSubjectWeight(
  map: SubjectWeightMap,
  canonicalX: number,
  canonicalY: number,
  widthNorm: number,
  heightNorm: number,
): number {
  if (!map || typeof map !== 'object') {
    throw new RangeError('subjectWeightMap is required.');
  }
  requirePositiveIntDimension(map.width, 'subjectWeightMap.width');
  requirePositiveIntDimension(map.height, 'subjectWeightMap.height');
  if (!(map.data instanceof Float32Array) || map.data.length !== map.width * map.height) {
    throw new RangeError('subjectWeightMap.data must be a Float32Array of width*height length.');
  }
  if (!Number.isFinite(canonicalX) || !Number.isFinite(canonicalY)) {
    throw new RangeError(
      `sampleSubjectWeight coordinates must be finite; received (${String(canonicalX)}, ${String(canonicalY)}).`,
    );
  }
  if (
    !Number.isFinite(widthNorm) ||
    widthNorm <= 0 ||
    !Number.isFinite(heightNorm) ||
    heightNorm <= 0
  ) {
    throw new RangeError(
      `sampleSubjectWeight dimensions must be positive finite; received (${String(widthNorm)}, ${String(heightNorm)}).`,
    );
  }
  const u = clamp01((canonicalX + widthNorm * 0.5) / widthNorm);
  const v = clamp01((canonicalY + heightNorm * 0.5) / heightNorm);
  const fx = u * (map.width - 1);
  const fy = v * (map.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(map.width - 1, x0 + 1);
  const y1 = Math.min(map.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const row0 = y0 * map.width;
  const row1 = y1 * map.width;
  const v00 = map.data[row0 + x0] as number;
  const v10 = map.data[row0 + x1] as number;
  const v01 = map.data[row1 + x0] as number;
  const v11 = map.data[row1 + x1] as number;
  const top = v00 + (v10 - v00) * tx;
  const bottom = v01 + (v11 - v01) * tx;
  const result = top + (bottom - top) * ty;
  if (!Number.isFinite(result)) {
    throw new RangeError(
      'subjectWeightMap contains non-finite values (validate with validateSubjectWeightMap).',
    );
  }
  return clamp01(result);
}

/**
 * One separable box-blur smoothing pass (edge-clamped), written into `target`.
 * Used by subject analysis to resist isolated noisy pixels. `radius = 0` copies input.
 */
export function smoothSubjectValuesInto(
  source: ArrayLike<number>,
  width: number,
  height: number,
  radius: number,
  target: Float32Array,
): void {
  requirePositiveIntDimension(width, 'width');
  requirePositiveIntDimension(height, 'height');
  if (!Number.isInteger(radius) || radius < 0 || radius > 64) {
    throw new RangeError(`radius must be an integer in [0, 64]; received ${String(radius)}.`);
  }
  const pixelCount = width * height;
  if (source.length !== pixelCount) {
    throw new RangeError(
      `source length mismatch: expected ${pixelCount}, received ${source.length}.`,
    );
  }
  if (target.length !== pixelCount) {
    throw new RangeError(
      `target length mismatch: expected ${pixelCount}, received ${target.length}.`,
    );
  }
  if (radius === 0) {
    for (let i = 0; i < pixelCount; i += 1) target[i] = source[i] as number;
    return;
  }
  const temp = new Float32Array(pixelCount);
  const windowSize = radius * 2 + 1;
  // Horizontal pass.
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = x + k < 0 ? 0 : x + k >= width ? width - 1 : x + k;
        acc += source[row + sx] as number;
      }
      temp[row + x] = acc / windowSize;
    }
  }
  // Vertical pass.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = y + k < 0 ? 0 : y + k >= height ? height - 1 : y + k;
        acc += temp[sy * width + x] as number;
      }
      target[y * width + x] = clamp01(acc / windowSize);
    }
  }
}
