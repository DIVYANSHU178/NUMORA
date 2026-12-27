/**
 * Phase 0 — isolated portrait fidelity diagnostics.
 *
 * This module is a diagnostic/test utility only. It is NOT imported by the production
 * portrait generator, renderer, worker, export pipeline, or UI. It provides pure,
 * deterministic, typed-array metric primitives plus a CPU-only diagnostic rasterizer for
 * regression baselines. It must not be used for per-frame rendering or ordinary generation.
 *
 * Coordinate conventions:
 * - Canonical portrait coordinates match Contract A/B: origin at portrait center, +X right,
 *   +Y down, 1.0 unit equals max(widthNorm, heightNorm), max(widthNorm, heightNorm) = 1.
 * - Source analysis grids and the diagnostic output raster are compared in normalized
 *   [0, 1] x [0, 1] portrait space with deterministic area-weighted box resampling.
 *
 * Correlation sign convention (see Phase 0 report):
 * - Tone: desirable dark-region/heavy-glyph matching is negative Pearson correlation between
 *   glyph ink mass and local luminance (dark = low luminance receives heavier glyphs).
 * - Saliency: there is no universal sign; this module reports the raw coefficient only.
 */
import type { PortraitComposition } from '../../types/contracts';
import {
  linearRgbToLuminance,
  linearToSrgbNorm,
  parseHexToLinearRgb,
  srgbByteToLinear,
  srgbNormToLinear,
  type LinearRgb,
} from '../image/colorMath';
import { computeEffectiveRadius } from '../portrait/spatialHash';

export type NumericArray = ArrayLike<number>;

export const PORTRAIT_FIDELITY_SCHEMA_VERSION = 1 as const;
export const LUMINANCE_COMPARISON_RESOLUTIONS = [8, 32, 64, 128] as const;
export const INK_WEIGHTED_RESOLUTIONS = [64, 128] as const;
export const DETAIL_RETENTION_RESOLUTIONS = [128, 256, 512] as const;
export const SUBJECT_REGION_RESOLUTION = 512 as const;
export const DIAGNOSTIC_HIGH_PASS_SIGMA_PX = 1 as const;
export const DEFAULT_DIAGNOSTIC_RASTER_LONG_EDGE_PX = 1024 as const;
export const DEFAULT_DISK_SAMPLE_RADIUS_FACTOR = 0.45 as const;
export const SOURCE_OPAQUE_ALPHA_THRESHOLD = 0.05 as const;
export const HIGHLIGHT_CLIPPING_EPSILON = 1e-6 as const;
export const SHADOW_SRGB_LUMA_BOUND = 0.25 as const;
export const HIGHLIGHT_SRGB_LUMA_BOUND = 0.75 as const;
export const DETAIL_RMS_EPSILON = 1e-9 as const;
export const LUMINANCE_RATIO_EPSILON = 1e-12 as const;

// ============================================================================
// Validation helpers
// ============================================================================

function requireFinite(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number; received ${String(value)}.`);
  }
  return value;
}

function requirePositiveFinite(value: number, label: string): number {
  requireFinite(value, label);
  if (value <= 0) {
    throw new RangeError(`${label} must be positive; received ${String(value)}.`);
  }
  return value;
}

function requirePositiveInt(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive integer; received ${String(value)}.`);
  }
  return value;
}

function requireNonNegativeInt(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer; received ${String(value)}.`);
  }
  return value;
}

function validateFiniteArray(values: NumericArray, label: string): number {
  if (!values || typeof values.length !== 'number') {
    throw new RangeError(`${label} must be an array-like numeric sequence.`);
  }
  const n = values.length;
  for (let i = 0; i < n; i += 1) {
    const value = values[i] as number;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new RangeError(`${label}[${i}] must be a finite number; received ${String(value)}.`);
    }
  }
  return n;
}

function validatePairedFiniteArrays(x: NumericArray, y: NumericArray): number {
  const nx = validateFiniteArray(x, 'x');
  const ny = validateFiniteArray(y, 'y');
  if (nx !== ny) {
    throw new RangeError(`Array length mismatch: x has ${nx} values, y has ${ny} values.`);
  }
  return nx;
}

function validateWeights(weights: NumericArray, expectedLength: number): number {
  const n = validateFiniteArray(weights, 'weights');
  if (n !== expectedLength) {
    throw new RangeError(
      `Weight length mismatch: expected ${expectedLength} weights, received ${n}.`,
    );
  }
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    const w = weights[i] as number;
    if (w < 0) {
      throw new RangeError(`weights[${i}] must be non-negative; received ${String(w)}.`);
    }
    total += w;
  }
  return total;
}

function clampCorrelation(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return value <= -1 ? -1 : value >= 1 ? 1 : value;
}

// ============================================================================
// Core statistical primitives
// All non-finite inputs throw RangeError. Degenerate but valid inputs (empty,
// zero variance, zero norm) return null instead of NaN/Infinity.
// ============================================================================

export function pearsonCorrelation(x: NumericArray, y: NumericArray): number | null {
  const n = validatePairedFiniteArrays(x, y);
  if (n < 2) {
    return null;
  }
  let sumX = 0;
  let sumY = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i += 1) {
    const xi = x[i] as number;
    const yi = y[i] as number;
    sumX += xi;
    sumY += yi;
    if (xi < minX) minX = xi;
    if (xi > maxX) maxX = xi;
    if (yi < minY) minY = yi;
    if (yi > maxY) maxY = yi;
  }
  if (minX === maxX || minY === maxY) {
    return null;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let maxDx = 0;
  let maxDy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = Math.abs((x[i] as number) - meanX);
    const dy = Math.abs((y[i] as number) - meanY);
    if (dx > maxDx) maxDx = dx;
    if (dy > maxDy) maxDy = dy;
  }
  if (maxDx === 0 || maxDy === 0) {
    return null;
  }
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const ax = ((x[i] as number) - meanX) / maxDx;
    const ay = ((y[i] as number) - meanY) / maxDy;
    cov += ax * ay;
    varX += ax * ax;
    varY += ay * ay;
  }
  const denom = Math.sqrt(varX * varY);
  if (!(denom > 0) || !Number.isFinite(denom)) {
    return null;
  }
  return clampCorrelation(cov / denom);
}

export function cosineSimilarity(x: NumericArray, y: NumericArray): number | null {
  const n = validatePairedFiniteArrays(x, y);
  if (n === 0) {
    return null;
  }
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < n; i += 1) {
    const ax = Math.abs(x[i] as number);
    const ay = Math.abs(y[i] as number);
    if (ax > maxX) maxX = ax;
    if (ay > maxY) maxY = ay;
  }
  if (maxX === 0 || maxY === 0) {
    return null;
  }
  let dot = 0;
  let normX = 0;
  let normY = 0;
  for (let i = 0; i < n; i += 1) {
    const ax = (x[i] as number) / maxX;
    const ay = (y[i] as number) / maxY;
    dot += ax * ay;
    normX += ax * ax;
    normY += ay * ay;
  }
  const denom = Math.sqrt(normX * normY);
  if (!(denom > 0) || !Number.isFinite(denom)) {
    return null;
  }
  return clampCorrelation(dot / denom);
}

export function weightedPearsonCorrelation(
  x: NumericArray,
  y: NumericArray,
  weights: NumericArray,
): number | null {
  const n = validatePairedFiniteArrays(x, y);
  const totalWeight = validateWeights(weights, n);
  if (n < 2 || !(totalWeight > 0)) {
    return null;
  }
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i += 1) {
    const w = weights[i] as number;
    if (w <= 0) continue;
    sumX += w * (x[i] as number);
    sumY += w * (y[i] as number);
  }
  const meanX = sumX / totalWeight;
  const meanY = sumY / totalWeight;
  let maxDx = 0;
  let maxDy = 0;
  for (let i = 0; i < n; i += 1) {
    if ((weights[i] as number) <= 0) continue;
    const dx = Math.abs((x[i] as number) - meanX);
    const dy = Math.abs((y[i] as number) - meanY);
    if (dx > maxDx) maxDx = dx;
    if (dy > maxDy) maxDy = dy;
  }
  if (maxDx === 0 || maxDy === 0) {
    return null;
  }
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const w = weights[i] as number;
    if (w <= 0) continue;
    const ax = ((x[i] as number) - meanX) / maxDx;
    const ay = ((y[i] as number) - meanY) / maxDy;
    cov += w * ax * ay;
    varX += w * ax * ax;
    varY += w * ay * ay;
  }
  const denom = Math.sqrt(varX * varY);
  if (!(denom > 0) || !Number.isFinite(denom)) {
    return null;
  }
  return clampCorrelation(cov / denom);
}

export function weightedCosineSimilarity(
  x: NumericArray,
  y: NumericArray,
  weights: NumericArray,
): number | null {
  const n = validatePairedFiniteArrays(x, y);
  const totalWeight = validateWeights(weights, n);
  if (n === 0 || !(totalWeight > 0)) {
    return null;
  }
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < n; i += 1) {
    if ((weights[i] as number) <= 0) continue;
    const ax = Math.abs(x[i] as number);
    const ay = Math.abs(y[i] as number);
    if (ax > maxX) maxX = ax;
    if (ay > maxY) maxY = ay;
  }
  if (maxX === 0 || maxY === 0) {
    return null;
  }
  let dot = 0;
  let normX = 0;
  let normY = 0;
  for (let i = 0; i < n; i += 1) {
    const w = weights[i] as number;
    if (w <= 0) continue;
    const ax = (x[i] as number) / maxX;
    const ay = (y[i] as number) / maxY;
    dot += w * ax * ay;
    normX += w * ax * ax;
    normY += w * ay * ay;
  }
  const denom = Math.sqrt(normX * normY);
  if (!(denom > 0) || !Number.isFinite(denom)) {
    return null;
  }
  return clampCorrelation(dot / denom);
}

export function meanAbsoluteError(x: NumericArray, y: NumericArray): number | null {
  const n = validatePairedFiniteArrays(x, y);
  if (n === 0) {
    return null;
  }
  let sumAbs = 0;
  for (let i = 0; i < n; i += 1) {
    sumAbs += Math.abs((x[i] as number) - (y[i] as number));
  }
  return sumAbs / n;
}

export function rootMeanSquareError(x: NumericArray, y: NumericArray): number | null {
  const n = validatePairedFiniteArrays(x, y);
  if (n === 0) {
    return null;
  }
  let maxAbsDiff = 0;
  for (let i = 0; i < n; i += 1) {
    const diff = Math.abs((x[i] as number) - (y[i] as number));
    if (diff > maxAbsDiff) maxAbsDiff = diff;
  }
  if (maxAbsDiff === 0) {
    return 0;
  }
  let sumSq = 0;
  for (let i = 0; i < n; i += 1) {
    const scaled = ((x[i] as number) - (y[i] as number)) / maxAbsDiff;
    sumSq += scaled * scaled;
  }
  return maxAbsDiff * Math.sqrt(sumSq / n);
}

function sortedPercentile(sorted: NumericArray, quantile: number): number | null {
  const n = sorted.length;
  if (n === 0) {
    return null;
  }
  const q = quantile <= 0 ? 0 : quantile >= 1 ? 1 : quantile;
  const rank = q * (n - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const frac = rank - lo;
  const loVal = sorted[lo] as number;
  const hiVal = sorted[hi] as number;
  return loVal + (hiVal - loVal) * frac;
}

// ============================================================================
// Deterministic area-weighted box resampling
// ============================================================================

export interface LuminanceGrid {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

interface AxisSpan {
  readonly srcStart: number;
  readonly weights: Float64Array;
}

function validateLuminanceGrid(grid: LuminanceGrid, label: string): void {
  if (!grid) {
    throw new RangeError(`${label} grid is required.`);
  }
  requirePositiveInt(grid.width, `${label}.width`);
  requirePositiveInt(grid.height, `${label}.height`);
  if (!(grid.data instanceof Float32Array)) {
    throw new RangeError(`${label}.data must be a Float32Array.`);
  }
  const expected = grid.width * grid.height;
  if (grid.data.length !== expected) {
    throw new RangeError(
      `${label}.data length mismatch: expected ${expected}, received ${grid.data.length}.`,
    );
  }
  for (let i = 0; i < expected; i += 1) {
    const value = grid.data[i] as number;
    if (!Number.isFinite(value)) {
      throw new RangeError(`${label}.data[${i}] must be finite; received ${String(value)}.`);
    }
  }
}

function buildAxisSpans(sourceSize: number, targetSize: number): AxisSpan[] {
  const spans: AxisSpan[] = new Array(targetSize);
  for (let t = 0; t < targetSize; t += 1) {
    const t0 = t / targetSize;
    const t1 = (t + 1) / targetSize;
    const srcStart = Math.min(sourceSize - 1, Math.floor(t0 * sourceSize));
    const srcEnd = Math.min(
      sourceSize - 1,
      Math.min(sourceSize - 1, Math.ceil(t1 * sourceSize) - 1),
    );
    const count = Math.max(1, srcEnd - srcStart + 1);
    const weights = new Float64Array(count);
    let sum = 0;
    for (let k = 0; k < count; k += 1) {
      const s = srcStart + k;
      const s0 = s / sourceSize;
      const s1 = (s + 1) / sourceSize;
      const overlap = Math.max(0, Math.min(t1, s1) - Math.max(t0, s0));
      weights[k] = overlap;
      sum += overlap;
    }
    if (sum > 0) {
      for (let k = 0; k < count; k += 1) {
        weights[k] = (weights[k] as number) / sum;
      }
    } else {
      weights[0] = 1;
    }
    spans[t] = { srcStart, weights };
  }
  return spans;
}

/**
 * Exact area-weighted box resample of a piecewise-constant luminance grid onto a target
 * grid covering the same normalized [0,1] x [0,1] domain. Deterministic; no randomness.
 */
export function resampleLuminanceGridToSize(
  grid: LuminanceGrid,
  targetWidth: number,
  targetHeight: number,
): Float32Array {
  validateLuminanceGrid(grid, 'grid');
  requirePositiveInt(targetWidth, 'targetWidth');
  requirePositiveInt(targetHeight, 'targetHeight');
  const out = new Float32Array(targetWidth * targetHeight);
  const ySpans = buildAxisSpans(grid.height, targetHeight);
  const xSpans = buildAxisSpans(grid.width, targetWidth);
  for (let ty = 0; ty < targetHeight; ty += 1) {
    const ySpan = ySpans[ty] as AxisSpan;
    const outRow = ty * targetWidth;
    for (let tx = 0; tx < targetWidth; tx += 1) {
      const xSpan = xSpans[tx] as AxisSpan;
      let acc = 0;
      for (let ky = 0; ky < ySpan.weights.length; ky += 1) {
        const rowBase = (ySpan.srcStart + ky) * grid.width;
        let rowAcc = 0;
        for (let kx = 0; kx < xSpan.weights.length; kx += 1) {
          rowAcc +=
            (xSpan.weights[kx] as number) * (grid.data[rowBase + xSpan.srcStart + kx] as number);
        }
        acc += (ySpan.weights[ky] as number) * rowAcc;
      }
      out[outRow + tx] = acc;
    }
  }
  return out;
}

export function resampleLuminanceToSquareBox(
  grid: LuminanceGrid,
  resolution: number,
): Float32Array {
  requirePositiveInt(resolution, 'resolution');
  return resampleLuminanceGridToSize(grid, resolution, resolution);
}

export interface LuminanceComparisonResult {
  readonly resolution: number;
  readonly pearson: number | null;
  readonly cosine: number | null;
  readonly mae: number | null;
  readonly rmse: number | null;
}

/**
 * Multi-resolution normalized source/output luminance comparison. Both grids are box-resampled
 * independently to resolution x resolution in linear light before Pearson, cosine, MAE, RMSE.
 * MAE/RMSE are in linear luminance units [0,1]. Pearson/cosine are null for degenerate grids.
 */
export function compareLuminanceAtResolution(
  source: LuminanceGrid,
  output: LuminanceGrid,
  resolution: number,
): LuminanceComparisonResult {
  requirePositiveInt(resolution, 'resolution');
  validateLuminanceGrid(source, 'source');
  validateLuminanceGrid(output, 'output');
  const src = resampleLuminanceToSquareBox(source, resolution);
  const out = resampleLuminanceToSquareBox(output, resolution);
  return {
    resolution,
    pearson: pearsonCorrelation(src, out),
    cosine: cosineSimilarity(src, out),
    mae: meanAbsoluteError(src, out),
    rmse: rootMeanSquareError(src, out),
  };
}

// ============================================================================
// Ink-weighted luminance comparison
// ============================================================================

export interface InkWeightedComparison {
  readonly resolution: number;
  readonly valid: boolean;
  readonly reason: string;
  readonly cellsWithInk: number;
  readonly totalCells: number;
  readonly meanInkCoverage: number | null;
  readonly pearson: number | null;
  readonly cosine: number | null;
  readonly weightedSourceMean: number | null;
  readonly weightedOutputMean: number | null;
}

/**
 * Ink-weighted luminance correlation/cosine at resolution x resolution.
 * All three grids share identical pixel dimensions in the same normalized portrait space.
 * Each target cell computes cell-mean ink coverage W_c and ink-weighted luminance means
 * x_c = mean(v*cov)/W_c, y_c = mean(v*cov)/W_c; weighted Pearson/cosine then use weights W_c.
 * Background-only pixels have zero coverage and do not contribute. Cell area is uniform,
 * so no area weight is needed beyond W_c. Zero-coverage inputs return valid=false, nulls.
 */
export function evaluateInkWeightedLuminanceComparison(
  source: LuminanceGrid,
  output: LuminanceGrid,
  inkCoverage: LuminanceGrid,
  resolution: number,
): InkWeightedComparison {
  requirePositiveInt(resolution, 'resolution');
  validateLuminanceGrid(source, 'source');
  validateLuminanceGrid(output, 'output');
  validateLuminanceGrid(inkCoverage, 'inkCoverage');
  if (
    source.width !== output.width ||
    source.height !== output.height ||
    source.width !== inkCoverage.width ||
    source.height !== inkCoverage.height
  ) {
    throw new RangeError('source, output, and inkCoverage grids must have identical dimensions.');
  }
  const pixelCount = source.width * source.height;
  for (let i = 0; i < pixelCount; i += 1) {
    const c = inkCoverage.data[i] as number;
    if (c < 0 || c > 1) {
      throw new RangeError(`inkCoverage.data[${i}] must be in [0, 1]; received ${String(c)}.`);
    }
  }

  const width = source.width;
  const height = source.height;
  const ySpans = buildAxisSpans(height, resolution);
  const xSpans = buildAxisSpans(width, resolution);
  const totalCells = resolution * resolution;
  const cellWeights = new Float64Array(totalCells);
  const cellX = new Float64Array(totalCells);
  const cellY = new Float64Array(totalCells);
  let cellsWithInk = 0;
  let totalWeight = 0;

  for (let ty = 0; ty < resolution; ty += 1) {
    const ySpan = ySpans[ty] as AxisSpan;
    for (let tx = 0; tx < resolution; tx += 1) {
      const xSpan = xSpans[tx] as AxisSpan;
      let accW = 0;
      let accX = 0;
      let accY = 0;
      for (let ky = 0; ky < ySpan.weights.length; ky += 1) {
        const wy = ySpan.weights[ky] as number;
        const rowBase = (ySpan.srcStart + ky) * width;
        for (let kx = 0; kx < xSpan.weights.length; kx += 1) {
          const p = rowBase + xSpan.srcStart + kx;
          const c = inkCoverage.data[p] as number;
          if (c <= 0) continue;
          const a = wy * (xSpan.weights[kx] as number);
          accW += a * c;
          accX += a * c * (source.data[p] as number);
          accY += a * c * (output.data[p] as number);
        }
      }
      if (accW > 0) {
        const cellIndex = ty * resolution + tx;
        cellWeights[cellIndex] = accW;
        cellX[cellIndex] = accX / accW;
        cellY[cellIndex] = accY / accW;
        totalWeight += accW;
        cellsWithInk += 1;
      }
    }
  }

  if (cellsWithInk === 0 || !(totalWeight > 0)) {
    return {
      resolution,
      valid: false,
      reason: 'NO_INK_COVERAGE',
      cellsWithInk: 0,
      totalCells,
      meanInkCoverage: 0,
      pearson: null,
      cosine: null,
      weightedSourceMean: null,
      weightedOutputMean: null,
    };
  }

  const weights = cellWeights.subarray(0, cellsWithInk);
  const x = cellX.subarray(0, cellsWithInk);
  const y = cellY.subarray(0, cellsWithInk);
  let weightedSource = 0;
  let weightedOutput = 0;
  for (let i = 0; i < cellsWithInk; i += 1) {
    const w = weights[i] as number;
    weightedSource += w * (x[i] as number);
    weightedOutput += w * (y[i] as number);
  }

  return {
    resolution,
    valid: true,
    reason: 'OK',
    cellsWithInk,
    totalCells,
    meanInkCoverage: totalWeight / totalCells,
    pearson: weightedPearsonCorrelation(x, y, weights),
    cosine: weightedCosineSimilarity(x, y, weights),
    weightedSourceMean: weightedSource / totalWeight,
    weightedOutputMean: weightedOutput / totalWeight,
  };
}

// ============================================================================
// Multi-scale high-pass detail retention + gradients (no SSIM claim)
// ============================================================================

interface GradientSummary {
  readonly magnitude: Float32Array;
  readonly energySum: number;
}

function buildHighPassResidual(luminance: Float32Array, size: number): Float32Array {
  // Separable Gaussian blur with clamp-to-edge boundaries, sigma = 1 px, radius = 3 px.
  const sigma = DIAGNOSTIC_HIGH_PASS_SIGMA_PX;
  const radius = 3;
  const kernel = new Float64Array(radius * 2 + 1);
  let kernelSum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = w;
    kernelSum += w;
  }
  for (let i = 0; i < kernel.length; i += 1) {
    kernel[i] = (kernel[i] as number) / kernelSum;
  }

  const temp = new Float32Array(size * size);
  const blurred = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * size;
    for (let x = 0; x < size; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = x + k < 0 ? 0 : x + k >= size ? size - 1 : x + k;
        acc += (kernel[k + radius] as number) * (luminance[row + sx] as number);
      }
      temp[row + x] = acc;
    }
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = y + k < 0 ? 0 : y + k >= size ? size - 1 : y + k;
        acc += (kernel[k + radius] as number) * (temp[sy * size + x] as number);
      }
      blurred[y * size + x] = acc;
    }
  }

  const highPass = new Float32Array(size * size);
  for (let i = 0; i < highPass.length; i += 1) {
    highPass[i] = (luminance[i] as number) - (blurred[i] as number);
  }
  return highPass;
}

function rootMeanSquare(values: Float32Array): number {
  const n = values.length;
  if (n === 0) return 0;
  let maxAbs = 0;
  for (let i = 0; i < n; i += 1) {
    const a = Math.abs(values[i] as number);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < n; i += 1) {
    const scaled = (values[i] as number) / maxAbs;
    sumSq += scaled * scaled;
  }
  return maxAbs * Math.sqrt(sumSq / n);
}

/**
 * Central-difference gradient of a square luminance grid (clamped boundaries).
 * Near edges the denominator is the actual pixel-center distance (1 at boundary, 2 interior).
 */
function computeGradientSummary(luminance: Float32Array, size: number): GradientSummary {
  const magnitude = new Float32Array(size * size);
  let energySum = 0;
  for (let y = 0; y < size; y += 1) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < size - 1 ? y + 1 : size - 1;
    const dyDen = yp - ym;
    for (let x = 0; x < size; x += 1) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < size - 1 ? x + 1 : size - 1;
      const dxDen = xp - xm;
      const gx =
        ((luminance[y * size + xp] as number) - (luminance[y * size + xm] as number)) / dxDen;
      const gy =
        ((luminance[yp * size + x] as number) - (luminance[ym * size + x] as number)) / dyDen;
      const mag = Math.sqrt(gx * gx + gy * gy);
      magnitude[y * size + x] = mag;
      energySum += gx * gx + gy * gy;
    }
  }
  return { magnitude, energySum };
}

/**
 * Gradient directional cosine uses central-difference gradient dot product normalized by
 * sqrt(sum |g_src|^2 * sum |g_out|^2). Gradient magnitude RMS uses sqrt(mean |g|^2).
 */
function computeGradientDirectionalCosine(
  luminanceSource: Float32Array,
  luminanceOutput: Float32Array,
  size: number,
): { readonly directionalCosine: number | null; readonly sourceEnergy: number } {
  let sourceEnergy = 0;
  let outputEnergy = 0;
  let dot = 0;
  for (let y = 0; y < size; y += 1) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < size - 1 ? y + 1 : size - 1;
    const dyDen = yp - ym;
    for (let x = 0; x < size; x += 1) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < size - 1 ? x + 1 : size - 1;
      const dxDen = xp - xm;
      const gsx =
        ((luminanceSource[y * size + xp] as number) - (luminanceSource[y * size + xm] as number)) /
        dxDen;
      const gsy =
        ((luminanceSource[yp * size + x] as number) - (luminanceSource[ym * size + x] as number)) /
        dyDen;
      const gox =
        ((luminanceOutput[y * size + xp] as number) - (luminanceOutput[y * size + xm] as number)) /
        dxDen;
      const goy =
        ((luminanceOutput[yp * size + x] as number) - (luminanceOutput[ym * size + x] as number)) /
        dyDen;
      sourceEnergy += gsx * gsx + gsy * gsy;
      outputEnergy += gox * gox + goy * goy;
      dot += gsx * gox + gsy * goy;
    }
  }
  if (Math.sqrt(sourceEnergy) <= DETAIL_RMS_EPSILON) {
    return { directionalCosine: null, sourceEnergy };
  }
  if (Math.sqrt(outputEnergy) <= DETAIL_RMS_EPSILON) {
    return { directionalCosine: null, sourceEnergy };
  }
  const denom = Math.sqrt(sourceEnergy * outputEnergy);
  return {
    directionalCosine: Number.isFinite(denom) && denom > 0 ? clampCorrelation(dot / denom) : null,
    sourceEnergy,
  };
}

export interface DetailScaleMetrics {
  readonly resolution: number;
  readonly valid: boolean;
  readonly reason: string;
  readonly sourceHighPassRms: number | null;
  readonly outputHighPassRms: number | null;
  readonly highPassRetentionRatio: number | null;
  readonly highPassCorrelation: number | null;
  readonly sourceGradientMagnitudeRms: number | null;
  readonly outputGradientMagnitudeRms: number | null;
  readonly gradientMagnitudeRatio: number | null;
  readonly gradientMagnitudeCorrelation: number | null;
  readonly gradientDirectionalCosine: number | null;
}

/**
 * Multi-scale detail retention at resolution x resolution. High-pass = luminance minus
 * Gaussian blur (sigma = 1 px at that resolution, clamped boundaries). Retention ratio =
 * RMS(output high-pass) / RMS(source high-pass). Ratios/correlations are null when source
 * detail energy is at/below DETAIL_RMS_EPSILON. This is not SSIM and makes no SSIM claim.
 */
export function evaluateDetailRetentionAtResolution(
  source: LuminanceGrid,
  output: LuminanceGrid,
  resolution: number,
): DetailScaleMetrics {
  requirePositiveInt(resolution, 'resolution');
  validateLuminanceGrid(source, 'source');
  validateLuminanceGrid(output, 'output');
  const srcLum = resampleLuminanceToSquareBox(source, resolution);
  const outLum = resampleLuminanceToSquareBox(output, resolution);
  const srcHp = buildHighPassResidual(srcLum, resolution);
  const outHp = buildHighPassResidual(outLum, resolution);
  const srcRms = rootMeanSquare(srcHp);
  const outRms = rootMeanSquare(outHp);
  const srcGradient = computeGradientSummary(srcLum, resolution);
  const outGradient = computeGradientSummary(outLum, resolution);
  const srcGradientRms = Math.sqrt(srcGradient.energySum / (resolution * resolution));
  const outGradientRms = Math.sqrt(outGradient.energySum / (resolution * resolution));
  const directional = computeGradientDirectionalCosine(srcLum, outLum, resolution);

  const valid = srcRms > DETAIL_RMS_EPSILON;
  if (!valid) {
    return {
      resolution,
      valid: false,
      reason: 'SOURCE_DETAIL_BELOW_EPSILON',
      sourceHighPassRms: srcRms,
      outputHighPassRms: outRms,
      highPassRetentionRatio: null,
      highPassCorrelation: null,
      sourceGradientMagnitudeRms: srcGradientRms,
      outputGradientMagnitudeRms: outGradientRms,
      gradientMagnitudeRatio: null,
      gradientMagnitudeCorrelation: null,
      gradientDirectionalCosine: null,
    };
  }

  return {
    resolution,
    valid: true,
    reason: 'OK',
    sourceHighPassRms: srcRms,
    outputHighPassRms: outRms,
    highPassRetentionRatio: outRms / srcRms,
    highPassCorrelation: pearsonCorrelation(srcHp, outHp),
    sourceGradientMagnitudeRms: srcGradientRms,
    outputGradientMagnitudeRms: outGradientRms,
    gradientMagnitudeRatio:
      srcGradientRms > DETAIL_RMS_EPSILON ? outGradientRms / srcGradientRms : null,
    gradientMagnitudeCorrelation:
      srcGradientRms > DETAIL_RMS_EPSILON
        ? pearsonCorrelation(srcGradient.magnitude, outGradient.magnitude)
        : null,
    gradientDirectionalCosine: directional.directionalCosine,
  };
}

// ============================================================================
// Manually defined subject-region detail retention
// ============================================================================

export interface SubjectRegionBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SubjectRegionDetail {
  readonly id: string;
  readonly resolution: number;
  readonly box: SubjectRegionBox;
  readonly inBounds: boolean;
  readonly valid: boolean;
  readonly reason: string;
  readonly pixelCount: number;
  readonly sourceHighPassRms: number | null;
  readonly outputHighPassRms: number | null;
  readonly highPassRetentionRatio: number | null;
  readonly highPassCorrelation: number | null;
  readonly luminanceCorrelation: number | null;
  readonly sourceMeanLuminance: number | null;
  readonly outputMeanLuminance: number | null;
  readonly gradientMagnitudeCorrelation: number | null;
  readonly gradientDirectionalCosine: number | null;
  readonly effectiveInkCoverage: number | null;
}

function validateSubjectRegionBox(box: SubjectRegionBox, index: number): void {
  if (!box || typeof box.id !== 'string' || box.id.length === 0) {
    throw new RangeError(`subject box[${index}].id must be a non-empty string.`);
  }
  requireFinite(box.x, `subject box[${index}].x`);
  requireFinite(box.y, `subject box[${index}].y`);
  requirePositiveFinite(box.width, `subject box[${index}].width`);
  requirePositiveFinite(box.height, `subject box[${index}].height`);
}

function isBoxInUnitSquare(box: SubjectRegionBox): boolean {
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= 1 && box.y + box.height <= 1;
}

/**
 * Evaluates manually specified subject/face rectangles (normalized [0,1] relative to the
 * cropped portrait). Boxes are never auto-detected. A box is in bounds only when wholly
 * inside [0,1]^2; partially/fully out-of-bounds boxes return valid=false without measurement.
 * Pixel inclusion uses pixel centers with half-open intervals [x, x+width) etc.
 * Boxes with no source detail energy return valid=false and null derived metrics.
 */
export function evaluateSubjectRegions(
  source: LuminanceGrid,
  output: LuminanceGrid,
  inkCoverage: LuminanceGrid,
  boxes: readonly SubjectRegionBox[],
  resolution: number,
): SubjectRegionDetail[] {
  requirePositiveInt(resolution, 'resolution');
  validateLuminanceGrid(source, 'source');
  validateLuminanceGrid(output, 'output');
  validateLuminanceGrid(inkCoverage, 'inkCoverage');
  for (let i = 0; i < boxes.length; i += 1) {
    validateSubjectRegionBox(boxes[i] as SubjectRegionBox, i);
  }
  for (let i = 0; i < inkCoverage.data.length; i += 1) {
    const c = inkCoverage.data[i] as number;
    if (c < 0 || c > 1) {
      throw new RangeError(`inkCoverage.data[${i}] must be in [0, 1]; received ${String(c)}.`);
    }
  }

  const srcLum = resampleLuminanceToSquareBox(source, resolution);
  const outLum = resampleLuminanceToSquareBox(output, resolution);
  const cov = resampleLuminanceToSquareBox(inkCoverage, resolution);
  const srcHp = buildHighPassResidual(srcLum, resolution);
  const outHp = buildHighPassResidual(outLum, resolution);

  const results: SubjectRegionDetail[] = [];
  for (const box of boxes) {
    const base = {
      id: box.id,
      resolution,
      box: { id: box.id, x: box.x, y: box.y, width: box.width, height: box.height },
    };
    if (!isBoxInUnitSquare(box)) {
      results.push({
        ...base,
        inBounds: false,
        valid: false,
        reason: 'OUT_OF_BOUNDS',
        pixelCount: 0,
        sourceHighPassRms: null,
        outputHighPassRms: null,
        highPassRetentionRatio: null,
        highPassCorrelation: null,
        luminanceCorrelation: null,
        sourceMeanLuminance: null,
        outputMeanLuminance: null,
        gradientMagnitudeCorrelation: null,
        gradientDirectionalCosine: null,
        effectiveInkCoverage: null,
      });
      continue;
    }

    const xStart = Math.max(0, Math.min(resolution, Math.ceil(box.x * resolution - 0.5)));
    const xEnd = Math.max(
      0,
      Math.min(resolution, Math.ceil((box.x + box.width) * resolution - 0.5)),
    );
    const yStart = Math.max(0, Math.min(resolution, Math.ceil(box.y * resolution - 0.5)));
    const yEnd = Math.max(
      0,
      Math.min(resolution, Math.ceil((box.y + box.height) * resolution - 0.5)),
    );
    const count = Math.max(0, xEnd - xStart) * Math.max(0, yEnd - yStart);
    if (count === 0) {
      results.push({
        ...base,
        inBounds: true,
        valid: false,
        reason: 'NO_PIXELS_IN_REGION',
        pixelCount: 0,
        sourceHighPassRms: null,
        outputHighPassRms: null,
        highPassRetentionRatio: null,
        highPassCorrelation: null,
        luminanceCorrelation: null,
        sourceMeanLuminance: null,
        outputMeanLuminance: null,
        gradientMagnitudeCorrelation: null,
        gradientDirectionalCosine: null,
        effectiveInkCoverage: null,
      });
      continue;
    }

    const srcRegionLum = new Float64Array(count);
    const outRegionLum = new Float64Array(count);
    const srcRegionHp = new Float64Array(count);
    const outRegionHp = new Float64Array(count);
    const srcRegionMag = new Float64Array(count);
    const outRegionMag = new Float64Array(count);
    let idx = 0;
    let sumSrcLum = 0;
    let sumOutLum = 0;
    let sumSrcHpSq = 0;
    let sumOutHpSq = 0;
    let sumCov = 0;
    let srcGradEnergy = 0;
    let outGradEnergy = 0;
    let gradDot = 0;

    for (let y = yStart; y < yEnd; y += 1) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y < resolution - 1 ? y + 1 : resolution - 1;
      const dyDen = yp - ym;
      for (let x = xStart; x < xEnd; x += 1) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < resolution - 1 ? x + 1 : resolution - 1;
        const dxDen = xp - xm;
        const p = y * resolution + x;
        const sl = srcLum[p] as number;
        const ol = outLum[p] as number;
        const sh = srcHp[p] as number;
        const oh = outHp[p] as number;
        srcRegionLum[idx] = sl;
        outRegionLum[idx] = ol;
        srcRegionHp[idx] = sh;
        outRegionHp[idx] = oh;
        sumSrcLum += sl;
        sumOutLum += ol;
        sumSrcHpSq += sh * sh;
        sumOutHpSq += oh * oh;
        sumCov += cov[p] as number;

        const gsx =
          ((srcLum[y * resolution + xp] as number) - (srcLum[y * resolution + xm] as number)) /
          dxDen;
        const gsy =
          ((srcLum[yp * resolution + x] as number) - (srcLum[ym * resolution + x] as number)) /
          dyDen;
        const gox =
          ((outLum[y * resolution + xp] as number) - (outLum[y * resolution + xm] as number)) /
          dxDen;
        const goy =
          ((outLum[yp * resolution + x] as number) - (outLum[ym * resolution + x] as number)) /
          dyDen;
        const sm = Math.sqrt(gsx * gsx + gsy * gsy);
        const om = Math.sqrt(gox * gox + goy * goy);
        srcRegionMag[idx] = sm;
        outRegionMag[idx] = om;
        srcGradEnergy += gsx * gsx + gsy * gsy;
        outGradEnergy += gox * gox + goy * goy;
        gradDot += gsx * gox + gsy * goy;
        idx += 1;
      }
    }

    const srcRms = Math.sqrt(sumSrcHpSq / count);
    const outRms = Math.sqrt(sumOutHpSq / count);
    const meanSrc = sumSrcLum / count;
    const meanOut = sumOutLum / count;
    const valid = srcRms > DETAIL_RMS_EPSILON;
    const srcGradRms = Math.sqrt(srcGradEnergy / count);
    const outGradRms = Math.sqrt(outGradEnergy / count);
    const gradientDirectionalCosine =
      valid && srcGradRms > DETAIL_RMS_EPSILON && outGradRms > DETAIL_RMS_EPSILON
        ? clampCorrelation(gradDot / Math.sqrt(srcGradEnergy * outGradEnergy))
        : null;

    results.push({
      ...base,
      inBounds: true,
      valid,
      reason: valid ? 'OK' : 'SOURCE_REGION_DETAIL_BELOW_EPSILON',
      pixelCount: count,
      sourceHighPassRms: srcRms,
      outputHighPassRms: outRms,
      highPassRetentionRatio: valid ? outRms / srcRms : null,
      highPassCorrelation: valid ? pearsonCorrelation(srcRegionHp, outRegionHp) : null,
      luminanceCorrelation: valid ? pearsonCorrelation(srcRegionLum, outRegionLum) : null,
      sourceMeanLuminance: meanSrc,
      outputMeanLuminance: meanOut,
      gradientMagnitudeCorrelation:
        valid && srcGradRms > DETAIL_RMS_EPSILON
          ? pearsonCorrelation(srcRegionMag, outRegionMag)
          : null,
      gradientDirectionalCosine,
      effectiveInkCoverage: sumCov / count,
    });
  }
  return results;
}

// ============================================================================
// Glyph ink masks, normalized ink mass, and deterministic CPU diag raster
// ============================================================================

export interface DiagnosticGlyphInkMask {
  readonly char: string;
  readonly width: number;
  readonly height: number;
  /** Tight ink-bbox alpha mask (`width * height`, row-major, 0..255), matching atlas UV bounds. */
  readonly alpha: Uint8Array;
}

export interface GlyphInkMassSummary {
  readonly char: string;
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: number;
  readonly meanInkAlpha: number;
  readonly normalizedAlphaSum: number;
  readonly glyphInkMass: number;
}

function validateGlyphInkMask(mask: DiagnosticGlyphInkMask, label: string): void {
  if (!mask || typeof mask.char !== 'string' || mask.char.length === 0) {
    throw new RangeError(`${label}.char must be a non-empty string.`);
  }
  requirePositiveInt(mask.width, `${label}.width`);
  requirePositiveInt(mask.height, `${label}.height`);
  if (!(mask.alpha instanceof Uint8Array)) {
    throw new RangeError(`${label}.alpha must be a Uint8Array.`);
  }
  if (mask.alpha.length !== mask.width * mask.height) {
    throw new RangeError(
      `${label}.alpha length mismatch: expected ${mask.width * mask.height}, received ${mask.alpha.length}.`,
    );
  }
}

/**
 * Derives the tight diagnostic glyph mask from a production rasterized atlas cell.
 * Uses the same ink bbox fields consumed by the glyph atlas UV mapping.
 */
export function extractDiagnosticGlyphMaskFromCell(params: {
  readonly char: string;
  readonly cellMaskAlpha: Uint8Array;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly inkMinX: number;
  readonly inkMinY: number;
  readonly inkWidth: number;
  readonly inkHeight: number;
}): DiagnosticGlyphInkMask {
  const { char, cellMaskAlpha, cellWidth, cellHeight, inkMinX, inkMinY, inkWidth, inkHeight } =
    params;
  if (typeof char !== 'string' || char.length === 0) {
    throw new RangeError('char must be a non-empty string.');
  }
  requirePositiveInt(cellWidth, 'cellWidth');
  requirePositiveInt(cellHeight, 'cellHeight');
  requireNonNegativeInt(inkMinX, 'inkMinX');
  requireNonNegativeInt(inkMinY, 'inkMinY');
  requirePositiveInt(inkWidth, 'inkWidth');
  requirePositiveInt(inkHeight, 'inkHeight');
  if (!(cellMaskAlpha instanceof Uint8Array)) {
    throw new RangeError('cellMaskAlpha must be a Uint8Array.');
  }
  if (cellMaskAlpha.length !== cellWidth * cellHeight) {
    throw new RangeError(
      `cellMaskAlpha length mismatch: expected ${cellWidth * cellHeight}, received ${cellMaskAlpha.length}.`,
    );
  }
  if (inkMinX + inkWidth > cellWidth) {
    throw new RangeError('Ink bbox exceeds cell width.');
  }
  if (inkMinY + inkHeight > cellHeight) {
    throw new RangeError('Ink bbox exceeds cell height.');
  }
  const alpha = new Uint8Array(inkWidth * inkHeight);
  for (let y = 0; y < inkHeight; y += 1) {
    const srcRow = (inkMinY + y) * cellWidth + inkMinX;
    const dstRow = y * inkWidth;
    for (let x = 0; x < inkWidth; x += 1) {
      alpha[dstRow + x] = cellMaskAlpha[srcRow + x] as number;
    }
  }
  return { char, width: inkWidth, height: inkHeight, alpha };
}

/**
 * Glyph ink mass for the atlas quad mapping (UV region = tight ink bbox):
 * normalizedAlphaSum = sum(alpha / 255);
 * aspectRatio = width / height;
 * meanInkAlpha = normalizedAlphaSum / (width * height) (quad fill ratio);
 * glyphInkMass = normalizedAlphaSum / height^2 = actual ink area / targetSize^2.
 * An all-zero alpha mask is valid with zero mass/fill (no NaN).
 */
export function summarizeGlyphInkMask(mask: DiagnosticGlyphInkMask): GlyphInkMassSummary {
  validateGlyphInkMask(mask, 'glyphMask');
  let sum = 0;
  for (let i = 0; i < mask.alpha.length; i += 1) {
    sum += (mask.alpha[i] as number) / 255;
  }
  const pixelCount = mask.width * mask.height;
  return {
    char: mask.char,
    width: mask.width,
    height: mask.height,
    aspectRatio: mask.width / mask.height,
    meanInkAlpha: sum / pixelCount,
    normalizedAlphaSum: sum,
    glyphInkMass: sum / (mask.height * mask.height),
  };
}

function validateGlyphIdentityAgainstComposition(
  composition: PortraitComposition,
  glyphMasks: readonly DiagnosticGlyphInkMask[],
): void {
  if (
    !composition ||
    !Array.isArray(composition.uniqueGraphemes) ||
    !Array.isArray(composition.targets)
  ) {
    throw new RangeError('composition must provide uniqueGraphemes and targets arrays.');
  }
  requirePositiveFinite(composition.widthNorm, 'composition.widthNorm');
  requirePositiveFinite(composition.heightNorm, 'composition.heightNorm');
  if (glyphMasks.length !== composition.uniqueGraphemes.length) {
    throw new RangeError(
      `glyphMasks count (${glyphMasks.length}) must match uniqueGraphemes count (${composition.uniqueGraphemes.length}).`,
    );
  }
  for (let i = 0; i < glyphMasks.length; i += 1) {
    const mask = glyphMasks[i] as DiagnosticGlyphInkMask;
    validateGlyphInkMask(mask, `glyphMasks[${i}]`);
    if (mask.char !== composition.uniqueGraphemes[i]) {
      throw new RangeError(
        `glyphMasks[${i}].char (${mask.char}) does not match uniqueGraphemes[${i}] (${String(composition.uniqueGraphemes[i])}).`,
      );
    }
  }
  for (let i = 0; i < composition.targets.length; i += 1) {
    const target = composition.targets[i] as PortraitComposition['targets'][number];
    const mask = glyphMasks[target.glyphIndex];
    if (
      !Number.isInteger(target.glyphIndex) ||
      target.glyphIndex < 0 ||
      target.glyphIndex >= glyphMasks.length ||
      !mask ||
      mask.char !== target.char ||
      composition.uniqueGraphemes[target.glyphIndex] !== target.char
    ) {
      throw new RangeError(
        `Target ${i} actual assigned glyph identity mismatch (glyphIndex=${String(target.glyphIndex)}, char=${String(target.char)}).`,
      );
    }
  }
}

function validateTargetNumericFields(
  target: PortraitComposition['targets'][number],
  index: number,
): void {
  requireFinite(target.targetX, `targets[${index}].targetX`);
  requireFinite(target.targetY, `targets[${index}].targetY`);
  requirePositiveFinite(target.targetSize, `targets[${index}].targetSize`);
  requireFinite(target.targetRotation, `targets[${index}].targetRotation`);
  for (const [name, value] of [
    ['colorR', target.colorR],
    ['colorG', target.colorG],
    ['colorB', target.colorB],
    ['targetAlpha', target.targetAlpha],
  ] as const) {
    requireFinite(value, `targets[${index}].${name}`);
    if (value < 0 || value > 1) {
      throw new RangeError(
        `targets[${index}].${name} must be in [0, 1]; received ${String(value)}.`,
      );
    }
  }
}

export interface DiagnosticRasterResult {
  readonly width: number;
  readonly height: number;
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly longEdgePx: number;
  readonly backgroundHex: string;
  readonly backgroundLinearRgb: LinearRgb;
  /** Linear-light luminance of the emulated sRGB framebuffer output. */
  readonly luminance: Float32Array;
  /** Effective rendered opacity per pixel (after fragment discard threshold). */
  readonly effectiveCoverage: Float32Array;
  /** Union of glyph mask alpha coverage per pixel (geometric/Boolean ink mask). */
  readonly maskCoverage: Float32Array;
  readonly quadUnionPixels: number;
  readonly quadUnionAreaShare: number;
  readonly inkMaskCoverage: number;
  readonly effectiveInkCoverage: number;
  readonly retainedBytes: number;
  readonly transientPeakBytes: number;
}

export interface RenderDiagnosticPortraitParams {
  readonly targets: readonly PortraitComposition['targets'][number][];
  readonly glyphMasks: readonly DiagnosticGlyphInkMask[];
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly backgroundColor: string;
  readonly longEdgePx?: number | undefined;
  readonly source?: FidelitySourceAnalysis | undefined;
  readonly sourceTextured?: boolean | undefined;
}

function bilinearMaskAlpha(mask: DiagnosticGlyphInkMask, u: number, v: number): number {
  const fx = u * mask.width - 0.5;
  const fy = v * mask.height - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const clampX = (x: number): number => (x < 0 ? 0 : x >= mask.width ? mask.width - 1 : x);
  const clampY = (y: number): number => (y < 0 ? 0 : y >= mask.height ? mask.height - 1 : y);
  const xa = clampX(x0);
  const xb = clampX(x0 + 1);
  const ya = clampY(y0);
  const yb = clampY(y0 + 1);
  const a00 = (mask.alpha[ya * mask.width + xa] as number) / 255;
  const a10 = (mask.alpha[ya * mask.width + xb] as number) / 255;
  const a01 = (mask.alpha[yb * mask.width + xa] as number) / 255;
  const a11 = (mask.alpha[yb * mask.width + xb] as number) / 255;
  return a00 * (1 - tx) * (1 - ty) + a10 * tx * (1 - ty) + a01 * (1 - tx) * ty + a11 * tx * ty;
}

/**
 * Deterministic CPU diagnostic rasterizer approximating the settled static WebGL renderer:
 * - canonical target quad: width = targetSize * (mask.width / mask.height), height = targetSize;
 * - UV-mapped bilinear sampling of the tight glyph alpha mask, clamp-to-edge;
 * - premultiplied "over" blend of sRGB-encoded target channels into the encoded background
 *   (the production shader outputs vColor directly to an RGBA8 canvas), with the fragment
 *   discard threshold outAlpha <= 0.001;
 * - final linear-light luminance = Rec.709 luminance of decoded sRGB framebuffer channels.
 * It intentionally omits GPU hardware effects (finishing sweep/glow, mip/LOD, DPR, MSAA,
 * animation paths, colour-break) and is not a hardware capture.
 */
export function renderDiagnosticPortrait(
  params: RenderDiagnosticPortraitParams,
): DiagnosticRasterResult {
  const { targets, glyphMasks, backgroundColor, source, sourceTextured } = params;
  const widthNorm = requirePositiveFinite(params.widthNorm, 'widthNorm');
  const heightNorm = requirePositiveFinite(params.heightNorm, 'heightNorm');
  const longEdgePx = requirePositiveInt(
    params.longEdgePx ?? DEFAULT_DIAGNOSTIC_RASTER_LONG_EDGE_PX,
    'longEdgePx',
  );
  if (!Array.isArray(targets) || !Array.isArray(glyphMasks)) {
    throw new RangeError('targets and glyphMasks must be arrays.');
  }
  for (let i = 0; i < glyphMasks.length; i += 1) {
    validateGlyphInkMask(glyphMasks[i] as DiagnosticGlyphInkMask, `glyphMasks[${i}]`);
  }
  if (typeof backgroundColor !== 'string') {
    throw new RangeError('backgroundColor must be a hex colour string.');
  }

  const width =
    widthNorm >= heightNorm
      ? longEdgePx
      : Math.max(1, Math.round((longEdgePx * widthNorm) / heightNorm));
  const height =
    widthNorm >= heightNorm
      ? Math.max(1, Math.round((longEdgePx * heightNorm) / widthNorm))
      : longEdgePx;
  const pixelCount = width * height;

  const backgroundLinearRgb = parseHexToLinearRgb(backgroundColor);
  const bgEncR = linearToSrgbNorm(backgroundLinearRgb.r);
  const bgEncG = linearToSrgbNorm(backgroundLinearRgb.g);
  const bgEncB = linearToSrgbNorm(backgroundLinearRgb.b);
  const backgroundLuminance = linearRgbToLuminance(
    backgroundLinearRgb.r,
    backgroundLinearRgb.g,
    backgroundLinearRgb.b,
  );

  const accumR = new Float32Array(pixelCount);
  const accumG = new Float32Array(pixelCount);
  const accumB = new Float32Array(pixelCount);
  accumR.fill(bgEncR);
  accumG.fill(bgEncG);
  accumB.fill(bgEncB);
  const effectiveCoverage = new Float32Array(pixelCount);
  const maskCoverage = new Float32Array(pixelCount);
  const luminance = new Float32Array(pixelCount);
  luminance.fill(backgroundLuminance);
  const quadFlag = new Uint8Array(pixelCount);
  let quadUnionPixels = 0;

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i] as PortraitComposition['targets'][number];
    validateTargetNumericFields(target, i);
    const mask = glyphMasks[target.glyphIndex];
    if (
      !Number.isInteger(target.glyphIndex) ||
      target.glyphIndex < 0 ||
      target.glyphIndex >= glyphMasks.length ||
      !mask ||
      mask.char !== target.char
    ) {
      throw new RangeError(
        `targets[${i}] glyph index/identity mismatch (glyphIndex=${String(target.glyphIndex)}, char=${String(target.char)}).`,
      );
    }
    // Vertex shader discards quads whose aTargetColor.a <= 0.001.
    if (target.targetAlpha <= 0.001) {
      continue;
    }

    const aspect = mask.width / mask.height;
    const quadHeight = target.targetSize;
    const quadWidth = quadHeight * aspect;
    const halfW = quadWidth * 0.5;
    const halfH = quadHeight * 0.5;
    const cosR = Math.cos(target.targetRotation);
    const sinR = Math.sin(target.targetRotation);
    const extX = Math.abs(halfW * cosR) + Math.abs(halfH * sinR);
    const extY = Math.abs(halfW * sinR) + Math.abs(halfH * cosR);
    const minX = target.targetX - extX;
    const maxX = target.targetX + extX;
    const minY = target.targetY - extY;
    const maxY = target.targetY + extY;

    // Pixel centers: canonical x = ((px + 0.5) / width - 0.5) * widthNorm.
    const pxStartF = Math.floor(((minX + widthNorm * 0.5) / widthNorm) * width - 0.5);
    const pxEndF = Math.ceil(((maxX + widthNorm * 0.5) / widthNorm) * width - 0.5);
    const pyStartF = Math.floor(((minY + heightNorm * 0.5) / heightNorm) * height - 0.5);
    const pyEndF = Math.ceil(((maxY + heightNorm * 0.5) / heightNorm) * height - 0.5);
    if (pxEndF < 0 || pyEndF < 0 || pxStartF > width - 1 || pyStartF > height - 1) {
      continue;
    }
    const pxStart = Math.max(0, pxStartF);
    const pxEnd = Math.min(width - 1, pxEndF);
    const pyStart = Math.max(0, pyStartF);
    const pyEnd = Math.min(height - 1, pyEndF);

    for (let py = pyStart; py <= pyEnd; py += 1) {
      const cy = ((py + 0.5) / height - 0.5) * heightNorm;
      const dy = cy - target.targetY;
      const row = py * width;
      for (let px = pxStart; px <= pxEnd; px += 1) {
        const cx = ((px + 0.5) / width - 0.5) * widthNorm;
        const dx = cx - target.targetX;
        const lx = dx * cosR + dy * sinR;
        if (lx < -halfW || lx > halfW) continue;
        const ly = -dx * sinR + dy * cosR;
        if (ly < -halfH || ly > halfH) continue;

        const p = row + px;
        if (quadFlag[p] === 0) {
          quadFlag[p] = 1;
          quadUnionPixels += 1;
        }
        const u = lx / quadWidth + 0.5;
        const v = ly / quadHeight + 0.5;
        const m = bilinearMaskAlpha(mask, u, v);
        if (m > 0) {
          const prevMask = maskCoverage[p] as number;
          maskCoverage[p] = prevMask + m * (1 - prevMask);
        }
        const outAlpha = target.targetAlpha * m;
        if (outAlpha <= 0.001) {
          continue;
        }
        const prevEff = effectiveCoverage[p] as number;
        effectiveCoverage[p] = prevEff + outAlpha * (1 - prevEff);
        let fillR = target.colorR;
        let fillG = target.colorG;
        let fillB = target.colorB;
        if (sourceTextured === true && source) {
          const sx = Math.min(
            source.width - 1,
            Math.max(0, Math.floor(((cx + widthNorm * 0.5) / widthNorm) * source.width)),
          );
          const sy = Math.min(
            source.height - 1,
            Math.max(0, Math.floor(((cy + heightNorm * 0.5) / heightNorm) * source.height)),
          );
          const base = (sy * source.width + sx) * 4;
          fillR = (source.rgbaPixels[base] ?? 0) / 255;
          fillG = (source.rgbaPixels[base + 1] ?? 0) / 255;
          fillB = (source.rgbaPixels[base + 2] ?? 0) / 255;
        }
        accumR[p] = (accumR[p] as number) + (fillR - (accumR[p] as number)) * outAlpha;
        accumG[p] = (accumG[p] as number) + (fillG - (accumG[p] as number)) * outAlpha;
        accumB[p] = (accumB[p] as number) + (fillB - (accumB[p] as number)) * outAlpha;
      }
    }
  }

  let maskCoverageSum = 0;
  let effectiveCoverageSum = 0;
  for (let p = 0; p < pixelCount; p += 1) {
    const eff = effectiveCoverage[p] as number;
    maskCoverageSum += maskCoverage[p] as number;
    effectiveCoverageSum += eff;
    if (eff > 0) {
      const rLin = srgbNormToLinear(accumR[p] as number);
      const gLin = srgbNormToLinear(accumG[p] as number);
      const bLin = srgbNormToLinear(accumB[p] as number);
      luminance[p] = linearRgbToLuminance(rLin, gLin, bLin);
    }
  }

  return {
    width,
    height,
    widthNorm,
    heightNorm,
    longEdgePx,
    backgroundHex: backgroundColor,
    backgroundLinearRgb,
    luminance,
    effectiveCoverage,
    maskCoverage,
    quadUnionPixels,
    quadUnionAreaShare: quadUnionPixels / pixelCount,
    inkMaskCoverage: maskCoverageSum / pixelCount,
    effectiveInkCoverage: effectiveCoverageSum / pixelCount,
    retainedBytes: pixelCount * 4 * 3,
    transientPeakBytes: pixelCount * (4 * 6 + 1),
  };
}

export interface EffectiveCoverageReport {
  readonly requestedTargetCount: number;
  readonly actualTargetCount: number;
  readonly placementAttainment: number | null;
  readonly circleAreaShare: number;
  readonly quadUnionAreaShare: number;
  readonly inkMaskCoverage: number;
  readonly effectiveInkCoverage: number;
  readonly emptyInsideCircleShare: number;
  readonly circleFillEfficiency: number | null;
  readonly effectiveToMaskInkRatio: number | null;
  readonly rasterWidth: number;
  readonly rasterHeight: number;
  readonly rasterLongEdgePx: number;
}

/**
 * Summary coverage diagnostics. Circle area uses the production collision reserve radius
 * `computeEffectiveRadius(targetSize, maxGlyphAspectRatio, spacingFactor)` and is analytic
 * (unclipped by canvas edges). Quad union and ink coverage come from deterministic raster
 * union (no double-counting of overlapping pixels). Empty-inside-circle = max(0, circle -
 * rasterized union glyph mask coverage), clamped at 0 for pixel quantization.
 */
export function evaluateEffectiveInkCoverage(params: {
  readonly targets: readonly PortraitComposition['targets'][number][];
  readonly requestedTargetCount: number;
  readonly maxGlyphAspectRatio: number;
  readonly spacingFactor: number;
  readonly raster: DiagnosticRasterResult;
}): EffectiveCoverageReport {
  const { targets, raster } = params;
  const requestedTargetCount = requireNonNegativeInt(
    params.requestedTargetCount,
    'requestedTargetCount',
  );
  const spacingFactor = requirePositiveFinite(params.spacingFactor, 'spacingFactor');
  if (spacingFactor < 1) {
    throw new RangeError(`spacingFactor must be >= 1; received ${String(spacingFactor)}.`);
  }
  const maxAspect = requirePositiveFinite(params.maxGlyphAspectRatio, 'maxGlyphAspectRatio');
  const canvasArea = raster.widthNorm * raster.heightNorm;
  let circleArea = 0;
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i] as PortraitComposition['targets'][number];
    requirePositiveFinite(target.targetSize, `targets[${i}].targetSize`);
    const radius = computeEffectiveRadius(target.targetSize, maxAspect, spacingFactor);
    circleArea += Math.PI * radius * radius;
  }
  const circleAreaShare = circleArea / canvasArea;
  return {
    requestedTargetCount,
    actualTargetCount: targets.length,
    placementAttainment: requestedTargetCount > 0 ? targets.length / requestedTargetCount : null,
    circleAreaShare,
    quadUnionAreaShare: raster.quadUnionAreaShare,
    inkMaskCoverage: raster.inkMaskCoverage,
    effectiveInkCoverage: raster.effectiveInkCoverage,
    emptyInsideCircleShare: Math.max(0, circleAreaShare - raster.inkMaskCoverage),
    circleFillEfficiency: circleAreaShare > 0 ? raster.inkMaskCoverage / circleAreaShare : null,
    effectiveToMaskInkRatio:
      raster.inkMaskCoverage > 0 ? raster.effectiveInkCoverage / raster.inkMaskCoverage : null,
    rasterWidth: raster.width,
    rasterHeight: raster.height,
    rasterLongEdgePx: raster.longEdgePx,
  };
}

// ============================================================================
// Glyph-mass assignment diagnostics (actual assigned glyph identity)
// ============================================================================

export interface GlyphAssignmentInput {
  readonly composition: PortraitComposition;
  readonly glyphMasks: readonly DiagnosticGlyphInkMask[];
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly luminanceSmooth: NumericArray;
  readonly saliency: NumericArray;
  readonly minGlyphSize: number;
  readonly maxGlyphSize: number;
}

export interface GlyphMassDistribution {
  readonly glyphIndex: number;
  readonly char: string;
  readonly targetCount: number;
  readonly targetShare: number;
  readonly glyphInkMass: number;
  readonly glyphQuadFillRatio: number;
  readonly glyphAspectRatio: number;
  readonly glyphMaskWidth: number;
  readonly glyphMaskHeight: number;
}

export interface ReadingBandStat {
  readonly bandIndex: number;
  readonly targetCount: number;
  readonly targetShare: number;
  readonly meanGlyphInkMass: number;
  readonly minGlyphInkMass: number;
  readonly maxGlyphInkMass: number;
  readonly meanLocalLuminanceSmooth: number;
  readonly meanLocalSaliency: number;
}

export interface GlyphAssignmentDiagnostics {
  readonly valid: boolean;
  readonly reason: string;
  readonly assignedGlyphIdentityVerified: boolean;
  readonly glyphCount: number;
  readonly actualTargetCount: number;
  readonly readingBandHeightNorm: number;
  readonly glyphDistributions: readonly GlyphMassDistribution[];
  readonly minGlyphTargetShare: number | null;
  readonly maxGlyphTargetShare: number | null;
  readonly minGlyphInkMass: number | null;
  readonly maxGlyphInkMass: number | null;
  readonly glyphMassMaxToMinRatio: number | null;
  readonly pearsonMassVsLocalLuminance: number | null;
  readonly pearsonMassVsSaliency: number | null;
  readonly meanLocalLuminanceSmooth: number | null;
  readonly meanLocalSaliency: number | null;
  readonly readingBandCount: number;
  readonly readingBands: readonly ReadingBandStat[];
}

/**
 * Reading-band height mirrors the production solver layout formula (not an export of it):
 * sUpper = min(maxGlyphSize, 0.12 * min(widthNorm, heightNorm));
 * sMin = min(minGlyphSize, 0.85 * sUpper); sMid = (sMin + sUpper) / 2;
 * bandHeight = max(1.25 * sMid, heightNorm / 64).
 */
function computeReadingBandHeightNorm(input: {
  readonly minGlyphSize: number;
  readonly maxGlyphSize: number;
  readonly widthNorm: number;
  readonly heightNorm: number;
}): number {
  const widthNorm = requirePositiveFinite(input.widthNorm, 'widthNorm');
  const heightNorm = requirePositiveFinite(input.heightNorm, 'heightNorm');
  const minGlyphSize = requirePositiveFinite(input.minGlyphSize, 'minGlyphSize');
  const maxGlyphSize = requirePositiveFinite(input.maxGlyphSize, 'maxGlyphSize');
  const sUpper = Math.min(maxGlyphSize, 0.12 * Math.min(widthNorm, heightNorm));
  const sMin = Math.min(minGlyphSize, 0.85 * sUpper);
  const sMid = 0.5 * (sMin + sUpper);
  return Math.max(sMid * 1.25, heightNorm / 64);
}

interface ReadingBandAccumulator {
  count: number;
  massSum: number;
  minMass: number;
  maxMass: number;
  lumSum: number;
  salSum: number;
}

/**
 * Measures glyph ink mass assignment against the actual emitted target identity
 * (`target.glyphIndex` -> uniqueGraphemes[index], validated against target.char and the
 * glyph mask char). Local luminance is the nearest analysis-grid value from the source
 * `luminanceSmooth` grid; local saliency is the nearest value from the `saliency` grid.
 * Reading bands are reported for bands containing at least one target, ascending by band index.
 *
 * Sign note: for tone-aware matching (dark -> heavier) the desirable sign is NEGATIVE
 * Pearson(mass, luminance). For saliency (high saliency -> heavier) the desirable sign is
 * POSITIVE; Phase 0 reports raw values without prescribing threshold targets.
 */
export function evaluateGlyphAssignment(input: GlyphAssignmentInput): GlyphAssignmentDiagnostics {
  const { composition, glyphMasks } = input;
  validateGlyphIdentityAgainstComposition(composition, glyphMasks);
  const gridWidth = requirePositiveInt(input.gridWidth, 'gridWidth');
  const gridHeight = requirePositiveInt(input.gridHeight, 'gridHeight');
  const gridPixels = gridWidth * gridHeight;
  const lumN = validateFiniteArray(input.luminanceSmooth, 'luminanceSmooth');
  const salN = validateFiniteArray(input.saliency, 'saliency');
  if (lumN !== gridPixels || salN !== gridPixels) {
    throw new RangeError('luminanceSmooth and saliency arrays must match gridWidth * gridHeight.');
  }
  requirePositiveFinite(input.minGlyphSize, 'minGlyphSize');
  requirePositiveFinite(input.maxGlyphSize, 'maxGlyphSize');

  const { widthNorm, heightNorm, targets } = composition;
  const halfW = widthNorm * 0.5;
  const halfH = heightNorm * 0.5;
  const bandHeight = computeReadingBandHeightNorm({
    minGlyphSize: input.minGlyphSize,
    maxGlyphSize: input.maxGlyphSize,
    widthNorm,
    heightNorm,
  });

  const summaries = glyphMasks.map((mask) => summarizeGlyphInkMask(mask));
  const counts = new Array<number>(summaries.length).fill(0);
  const targetCount = targets.length;
  const targetMass = new Float64Array(targetCount);
  const targetLum = new Float64Array(targetCount);
  const targetSal = new Float64Array(targetCount);
  const bandAcc = new Map<number, ReadingBandAccumulator>();
  let sumLum = 0;
  let sumSal = 0;

  for (let i = 0; i < targetCount; i += 1) {
    const target = targets[i] as PortraitComposition['targets'][number];
    validateTargetNumericFields(target, i);
    if (
      target.targetX < -halfW ||
      target.targetX > halfW ||
      target.targetY < -halfH ||
      target.targetY > halfH
    ) {
      throw new RangeError(
        `targets[${i}] center (${target.targetX}, ${target.targetY}) is outside canonical bounds.`,
      );
    }
    const summary = summaries[target.glyphIndex];
    if (!summary) {
      throw new RangeError(`targets[${i}] glyphIndex out of range.`);
    }
    const px = Math.min(
      gridWidth - 1,
      Math.max(0, Math.floor(((target.targetX + halfW) / widthNorm) * gridWidth)),
    );
    const py = Math.min(
      gridHeight - 1,
      Math.max(0, Math.floor(((target.targetY + halfH) / heightNorm) * gridHeight)),
    );
    const pixelIndex = py * gridWidth + px;
    const localLum = input.luminanceSmooth[pixelIndex] as number;
    const localSal = input.saliency[pixelIndex] as number;
    const mass = summary.glyphInkMass;
    targetMass[i] = mass;
    targetLum[i] = localLum;
    targetSal[i] = localSal;
    sumLum += localLum;
    sumSal += localSal;
    counts[target.glyphIndex] = (counts[target.glyphIndex] as number) + 1;

    const bandIndex = Math.floor((target.targetY + halfH) / bandHeight);
    const existing = bandAcc.get(bandIndex);
    if (existing) {
      existing.count += 1;
      existing.massSum += mass;
      if (mass < existing.minMass) existing.minMass = mass;
      if (mass > existing.maxMass) existing.maxMass = mass;
      existing.lumSum += localLum;
      existing.salSum += localSal;
    } else {
      bandAcc.set(bandIndex, {
        count: 1,
        massSum: mass,
        minMass: mass,
        maxMass: mass,
        lumSum: localLum,
        salSum: localSal,
      });
    }
  }

  const glyphDistributions: GlyphMassDistribution[] = summaries.map((summary, index) => ({
    glyphIndex: index,
    char: summary.char,
    targetCount: counts[index] as number,
    targetShare: targetCount > 0 ? (counts[index] as number) / targetCount : 0,
    glyphInkMass: summary.glyphInkMass,
    glyphQuadFillRatio: summary.meanInkAlpha,
    glyphAspectRatio: summary.aspectRatio,
    glyphMaskWidth: summary.width,
    glyphMaskHeight: summary.height,
  }));

  let minShare: number | null = null;
  let maxShare: number | null = null;
  let minMass: number | null = null;
  let maxMass: number | null = null;
  for (const dist of glyphDistributions) {
    if (minShare === null || dist.targetShare < minShare) minShare = dist.targetShare;
    if (maxShare === null || dist.targetShare > maxShare) maxShare = dist.targetShare;
    if (minMass === null || dist.glyphInkMass < minMass) minMass = dist.glyphInkMass;
    if (maxMass === null || dist.glyphInkMass > maxMass) maxMass = dist.glyphInkMass;
  }

  const readingBands: ReadingBandStat[] = Array.from(bandAcc.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([bandIndex, acc]) => ({
      bandIndex,
      targetCount: acc.count,
      targetShare: acc.count / targetCount,
      meanGlyphInkMass: acc.massSum / acc.count,
      minGlyphInkMass: acc.minMass,
      maxGlyphInkMass: acc.maxMass,
      meanLocalLuminanceSmooth: acc.lumSum / acc.count,
      meanLocalSaliency: acc.salSum / acc.count,
    }));

  const valid = targetCount > 0;
  return {
    valid,
    reason: valid ? 'OK' : 'NO_TARGETS',
    assignedGlyphIdentityVerified: true,
    glyphCount: glyphDistributions.length,
    actualTargetCount: targetCount,
    readingBandHeightNorm: bandHeight,
    glyphDistributions,
    minGlyphTargetShare: minShare,
    maxGlyphTargetShare: maxShare,
    minGlyphInkMass: minMass,
    maxGlyphInkMass: maxMass,
    glyphMassMaxToMinRatio:
      minMass !== null && maxMass !== null && minMass > 0 ? maxMass / minMass : null,
    pearsonMassVsLocalLuminance: pearsonCorrelation(targetMass, targetLum),
    pearsonMassVsSaliency: pearsonCorrelation(targetMass, targetSal),
    meanLocalLuminanceSmooth: targetCount > 0 ? sumLum / targetCount : null,
    meanLocalSaliency: targetCount > 0 ? sumSal / targetCount : null,
    readingBandCount: readingBands.length,
    readingBands,
  };
}

// ============================================================================
// Colour and alpha diagnostics
// ============================================================================

export interface ColourAlphaSourceInput {
  readonly width: number;
  readonly height: number;
  /** Source linear effective luminance grid (`ImageAnalysisGrids.luminance`). */
  readonly luminance: NumericArray;
  /** Source alpha mask grid (`ImageAnalysisGrids.alphaMask`). */
  readonly alphaMask: NumericArray;
  /** Raw unpremultiplied sRGB RGBA bytes (`ImageAnalysisGrids.rgbaPixels`). */
  readonly rgbaPixels: Uint8ClampedArray;
  readonly backgroundColor: string;
}

export interface ColourAlphaDiagnostics {
  readonly valid: boolean;
  readonly reason: string;
  readonly targetCount: number;
  readonly opaqueSourcePixelShare: number;
  readonly inkAreaWeightTotal: number;
  readonly inkWeightedOutputsValid: boolean;
  readonly meanSourceLinearLuminance: number | null;
  readonly meanOutputLinearLuminance: number | null;
  readonly outputToSourceLuminanceRatio: number | null;
  readonly sampledSourceInkWeightedLinearLuminance: number | null;
  readonly outputToSampledSourceLuminanceRatio: number | null;
  readonly emittedMeanLinearR: number | null;
  readonly emittedMeanLinearG: number | null;
  readonly emittedMeanLinearB: number | null;
  readonly sampledSourceMeanLinearR: number | null;
  readonly sampledSourceMeanLinearG: number | null;
  readonly sampledSourceMeanLinearB: number | null;
  readonly channelBiasR: number | null;
  readonly channelBiasG: number | null;
  readonly channelBiasB: number | null;
  readonly highlightClippingShare: number | null;
  readonly highlightClippingTargetCount: number | null;
  readonly shadowTargetCount: number | null;
  readonly midtoneTargetCount: number | null;
  readonly highlightTargetCount: number | null;
  readonly shadowLuminanceRatio: number | null;
  readonly midtoneLuminanceRatio: number | null;
  readonly highlightLuminanceRatio: number | null;
  readonly alphaMin: number | null;
  readonly alphaP05: number | null;
  readonly alphaMedian: number | null;
  readonly alphaP95: number | null;
  readonly alphaP99: number | null;
  readonly meanTargetAlpha: number | null;
  readonly targetAlphaShareAtLeast099: number | null;
  readonly pearsonAlphaVsSampledSourceLuminance: number | null;
}

interface SampledLinearColor {
  readonly rLin: number;
  readonly gLin: number;
  readonly bLin: number;
  readonly alphaMean: number;
}

/**
 * Diagnostic replica of the production deterministic disk sampler at the target center
 * (`radiusCanonical = targetSize * 0.45`, disk in analysis pixels, minimum radius 0.75 px,
 * linear RGBA composited over background). Replicated here to keep diagnostics isolated.
 */
function sampleSourceDiskColorForDiagnostics(
  source: ColourAlphaSourceInput,
  cx: number,
  cy: number,
  radiusCanonical: number,
  widthNorm: number,
  heightNorm: number,
  bgLinear: LinearRgb,
): SampledLinearColor {
  const { width, height, rgbaPixels } = source;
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
    const cxPx = Math.min(width - 1, Math.max(0, Math.floor(pxCenter)));
    const cyPx = Math.min(height - 1, Math.max(0, Math.floor(pyCenter)));
    const base = (cyPx * width + cxPx) * 4;
    const aNorm = (rgbaPixels[base + 3] ?? 255) / 255;
    return {
      rLin: srgbByteToLinear(rgbaPixels[base] ?? 0) * aNorm + bgLinear.r * (1 - aNorm),
      gLin: srgbByteToLinear(rgbaPixels[base + 1] ?? 0) * aNorm + bgLinear.g * (1 - aNorm),
      bLin: srgbByteToLinear(rgbaPixels[base + 2] ?? 0) * aNorm + bgLinear.b * (1 - aNorm),
      alphaMean: aNorm,
    };
  }
  return { rLin: sumR / count, gLin: sumG / count, bLin: sumB / count, alphaMean: sumA / count };
}

function makeInvalidColourAlpha(
  reason: string,
  targetCount: number,
  opaqueSourcePixelShare: number,
  inkAreaWeightTotal: number,
): ColourAlphaDiagnostics {
  return {
    valid: false,
    reason,
    targetCount,
    opaqueSourcePixelShare,
    inkAreaWeightTotal,
    inkWeightedOutputsValid: false,
    meanSourceLinearLuminance: null,
    meanOutputLinearLuminance: null,
    outputToSourceLuminanceRatio: null,
    sampledSourceInkWeightedLinearLuminance: null,
    outputToSampledSourceLuminanceRatio: null,
    emittedMeanLinearR: null,
    emittedMeanLinearG: null,
    emittedMeanLinearB: null,
    sampledSourceMeanLinearR: null,
    sampledSourceMeanLinearG: null,
    sampledSourceMeanLinearB: null,
    channelBiasR: null,
    channelBiasG: null,
    channelBiasB: null,
    highlightClippingShare: null,
    highlightClippingTargetCount: null,
    shadowTargetCount: null,
    midtoneTargetCount: null,
    highlightTargetCount: null,
    shadowLuminanceRatio: null,
    midtoneLuminanceRatio: null,
    highlightLuminanceRatio: null,
    alphaMin: null,
    alphaP05: null,
    alphaMedian: null,
    alphaP95: null,
    alphaP99: null,
    meanTargetAlpha: null,
    targetAlphaShareAtLeast099: null,
    pearsonAlphaVsSampledSourceLuminance: null,
  };
}

/**
 * Colour/alpha diagnostics:
 * - Source full-frame mean linear luminance = arithmetic mean of source luminance over pixels
 *   whose alpha >= 0.05. Fully transparent sources (zero such pixels) are invalid and return
 *   all-null statistics rather than misleading background-only values.
 * - Emitted linear RGB/luminance = per-target sRGB-normalized channels decoded with IEC sRGB,
 *   weighted by actual ink area weight = targetSize^2 * glyphInkMass.
 * - Sampled source colour = replicated production disk sampler at the target center.
 * - outputToSourceLuminanceRatio = emitted ink-area-weighted mean luminance / source mean luminance.
 * - outputToSampledSourceLuminanceRatio = emitted mean luminance / ink-area-weighted sampled
 *   source mean luminance.
 * - Channel bias = emitted ink-area-weighted mean linear channel - sampled source ink-area-
 *   weighted mean linear channel.
 * - Region buckets use sRGB-encoded luminance of the sampled source center:
 *   shadow < 0.25, midtone [0.25, 0.75), highlight >= 0.75. Region ratio = ink-area-weighted
 *   emitted linear luminance / ink-area-weighted sampled source linear luminance in the bucket.
 * - Highlight clipping = targets with any sRGB-normalized emitted channel >= 1 - 1e-6.
 * - Alpha percentiles use linear interpolation at rank p*(n-1) over sorted target alphas.
 * - alpha correlation is unweighted Pearson(targetAlpha, sampled source linear luminance).
 * - If total ink area weight is zero (e.g. all glyph masks empty), weighted colour outputs are
 *   null with inkWeightedOutputsValid=false while unweighted alpha/clipping stats remain finite.
 */
export function evaluateColourAndAlpha(params: {
  readonly composition: PortraitComposition;
  readonly glyphMasks: readonly DiagnosticGlyphInkMask[];
  readonly source: ColourAlphaSourceInput;
}): ColourAlphaDiagnostics {
  const { composition, glyphMasks, source } = params;
  validateGlyphIdentityAgainstComposition(composition, glyphMasks);
  const width = requirePositiveInt(source.width, 'source.width');
  const height = requirePositiveInt(source.height, 'source.height');
  const pixelCount = width * height;
  const luminanceN = validateFiniteArray(source.luminance, 'source.luminance');
  const alphaN = validateFiniteArray(source.alphaMask, 'source.alphaMask');
  if (luminanceN !== pixelCount || alphaN !== pixelCount) {
    throw new RangeError('source.luminance and source.alphaMask must match width * height.');
  }
  for (let i = 0; i < pixelCount; i += 1) {
    const a = source.alphaMask[i] as number;
    if (a < 0 || a > 1) {
      throw new RangeError(`source.alphaMask[${i}] must be in [0, 1]; received ${String(a)}.`);
    }
  }
  if (!(source.rgbaPixels instanceof Uint8ClampedArray)) {
    throw new RangeError('source.rgbaPixels must be a Uint8ClampedArray.');
  }
  if (source.rgbaPixels.length !== pixelCount * 4) {
    throw new RangeError(
      `source.rgbaPixels length mismatch: expected ${pixelCount * 4}, received ${source.rgbaPixels.length}.`,
    );
  }
  if (typeof source.backgroundColor !== 'string') {
    throw new RangeError('source.backgroundColor must be a hex colour string.');
  }
  const { widthNorm, heightNorm, targets } = composition;
  const halfW = widthNorm * 0.5;
  const halfH = heightNorm * 0.5;

  const summaries = glyphMasks.map((mask) => summarizeGlyphInkMask(mask));
  let inkAreaWeightTotal = 0;
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i] as PortraitComposition['targets'][number];
    validateTargetNumericFields(target, i);
    if (
      target.targetX < -halfW ||
      target.targetX > halfW ||
      target.targetY < -halfH ||
      target.targetY > halfH
    ) {
      throw new RangeError(
        `targets[${i}] center (${target.targetX}, ${target.targetY}) is outside canonical bounds.`,
      );
    }
    const summary = summaries[target.glyphIndex];
    if (!summary) {
      throw new RangeError(`targets[${i}] glyphIndex out of range.`);
    }
    inkAreaWeightTotal += target.targetSize * target.targetSize * summary.glyphInkMass;
  }

  let opaqueCount = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    if ((source.alphaMask[i] as number) >= SOURCE_OPAQUE_ALPHA_THRESHOLD) {
      opaqueCount += 1;
    }
  }
  const opaqueShare = opaqueCount / pixelCount;
  if (opaqueCount === 0) {
    return makeInvalidColourAlpha(
      'NO_OPAQUE_SOURCE_PIXELS',
      targets.length,
      opaqueShare,
      inkAreaWeightTotal,
    );
  }
  if (targets.length === 0) {
    return makeInvalidColourAlpha('NO_TARGETS', 0, opaqueShare, inkAreaWeightTotal);
  }

  const bgLinear = parseHexToLinearRgb(source.backgroundColor);
  const targetCount = targets.length;
  const emittedMean = { r: 0, g: 0, b: 0 };
  const sampledMean = { r: 0, g: 0, b: 0 };
  let emittedLumAll = 0;
  let sampledLumAll = 0;
  const buckets = {
    shadow: { count: 0, weight: 0, targetLum: 0, sourceLum: 0 },
    midtone: { count: 0, weight: 0, targetLum: 0, sourceLum: 0 },
    highlight: { count: 0, weight: 0, targetLum: 0, sourceLum: 0 },
  };
  let highlightClipCount = 0;
  let alphaSum = 0;
  let alphaAtLeast099Count = 0;
  const alphas = new Float64Array(targetCount);
  const sampledLums = new Float64Array(targetCount);

  for (let i = 0; i < targetCount; i += 1) {
    const target = targets[i] as PortraitComposition['targets'][number];
    const summary = summaries[target.glyphIndex];
    if (!summary) {
      throw new RangeError(`targets[${i}] glyphIndex out of range.`);
    }
    const weight = target.targetSize * target.targetSize * summary.glyphInkMass;
    const rLin = srgbNormToLinear(target.colorR);
    const gLin = srgbNormToLinear(target.colorG);
    const bLin = srgbNormToLinear(target.colorB);
    const emittedLum = linearRgbToLuminance(rLin, gLin, bLin);
    const sampled = sampleSourceDiskColorForDiagnostics(
      source,
      target.targetX,
      target.targetY,
      target.targetSize * DEFAULT_DISK_SAMPLE_RADIUS_FACTOR,
      widthNorm,
      heightNorm,
      bgLinear,
    );
    const sampledLum = linearRgbToLuminance(sampled.rLin, sampled.gLin, sampled.bLin);

    alphas[i] = target.targetAlpha;
    sampledLums[i] = sampledLum;
    alphaSum += target.targetAlpha;
    if (target.targetAlpha >= 0.99) {
      alphaAtLeast099Count += 1;
    }
    if (Math.max(target.colorR, target.colorG, target.colorB) >= 1 - HIGHLIGHT_CLIPPING_EPSILON) {
      highlightClipCount += 1;
    }

    const srgbLuma = linearToSrgbNorm(sampledLum);
    const bucket =
      srgbLuma < SHADOW_SRGB_LUMA_BOUND
        ? buckets.shadow
        : srgbLuma >= HIGHLIGHT_SRGB_LUMA_BOUND
          ? buckets.highlight
          : buckets.midtone;
    bucket.count += 1;

    if (weight > 0) {
      emittedMean.r += weight * rLin;
      emittedMean.g += weight * gLin;
      emittedMean.b += weight * bLin;
      sampledMean.r += weight * sampled.rLin;
      sampledMean.g += weight * sampled.gLin;
      sampledMean.b += weight * sampled.bLin;
      emittedLumAll += weight * emittedLum;
      sampledLumAll += weight * sampledLum;
      bucket.weight += weight;
      bucket.targetLum += weight * emittedLum;
      bucket.sourceLum += weight * sampledLum;
    }
  }

  let sourceLumSum = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    if ((source.alphaMask[i] as number) >= SOURCE_OPAQUE_ALPHA_THRESHOLD) {
      sourceLumSum += source.luminance[i] as number;
    }
  }
  const meanSourceLinearLuminance = sourceLumSum / opaqueCount;
  const weightedValid = inkAreaWeightTotal > 0;
  const meanOutputLinearLuminance = weightedValid ? emittedLumAll / inkAreaWeightTotal : null;
  const sampledWeightedLum = weightedValid ? sampledLumAll / inkAreaWeightTotal : null;

  const sortedAlphas = Float64Array.from(alphas).sort();
  const sortedAlphasRef: NumericArray = sortedAlphas;
  const alphaCorr = pearsonCorrelation(alphas, sampledLums);

  const regionRatio = (bucket: (typeof buckets)['shadow']): number | null =>
    bucket.weight > 0 && bucket.sourceLum > LUMINANCE_RATIO_EPSILON
      ? bucket.targetLum / bucket.sourceLum
      : null;

  return {
    valid: true,
    reason: 'OK',
    targetCount,
    opaqueSourcePixelShare: opaqueShare,
    inkAreaWeightTotal,
    inkWeightedOutputsValid: weightedValid,
    meanSourceLinearLuminance,
    meanOutputLinearLuminance,
    outputToSourceLuminanceRatio:
      meanOutputLinearLuminance !== null && meanSourceLinearLuminance > LUMINANCE_RATIO_EPSILON
        ? meanOutputLinearLuminance / meanSourceLinearLuminance
        : null,
    sampledSourceInkWeightedLinearLuminance: sampledWeightedLum,
    outputToSampledSourceLuminanceRatio:
      meanOutputLinearLuminance !== null &&
      sampledWeightedLum !== null &&
      sampledWeightedLum > LUMINANCE_RATIO_EPSILON
        ? meanOutputLinearLuminance / sampledWeightedLum
        : null,
    emittedMeanLinearR: weightedValid ? emittedMean.r / inkAreaWeightTotal : null,
    emittedMeanLinearG: weightedValid ? emittedMean.g / inkAreaWeightTotal : null,
    emittedMeanLinearB: weightedValid ? emittedMean.b / inkAreaWeightTotal : null,
    sampledSourceMeanLinearR: weightedValid ? sampledMean.r / inkAreaWeightTotal : null,
    sampledSourceMeanLinearG: weightedValid ? sampledMean.g / inkAreaWeightTotal : null,
    sampledSourceMeanLinearB: weightedValid ? sampledMean.b / inkAreaWeightTotal : null,
    channelBiasR: weightedValid ? (emittedMean.r - sampledMean.r) / inkAreaWeightTotal : null,
    channelBiasG: weightedValid ? (emittedMean.g - sampledMean.g) / inkAreaWeightTotal : null,
    channelBiasB: weightedValid ? (emittedMean.b - sampledMean.b) / inkAreaWeightTotal : null,
    highlightClippingShare: highlightClipCount / targetCount,
    highlightClippingTargetCount: highlightClipCount,
    shadowTargetCount: buckets.shadow.count,
    midtoneTargetCount: buckets.midtone.count,
    highlightTargetCount: buckets.highlight.count,
    shadowLuminanceRatio: regionRatio(buckets.shadow),
    midtoneLuminanceRatio: regionRatio(buckets.midtone),
    highlightLuminanceRatio: regionRatio(buckets.highlight),
    alphaMin: sortedAlphasRef[0] ?? null,
    alphaP05: sortedPercentile(sortedAlphasRef, 0.05),
    alphaMedian: sortedPercentile(sortedAlphasRef, 0.5),
    alphaP95: sortedPercentile(sortedAlphasRef, 0.95),
    alphaP99: sortedPercentile(sortedAlphasRef, 0.99),
    meanTargetAlpha: alphaSum / targetCount,
    targetAlphaShareAtLeast099: alphaAtLeast099Count / targetCount,
    pearsonAlphaVsSampledSourceLuminance: alphaCorr,
  };
}

// ============================================================================
// Top-level isolated case evaluator (source analysis -> diagnostics)
// ============================================================================

export interface FidelitySourceAnalysis {
  readonly width: number;
  readonly height: number;
  /** Linear effective luminance grid composited over background (`grids.luminance`). */
  readonly luminance: Float32Array;
  /** Smoothed linear luminance grid used by the solver for local tone (`luminanceSmooth`). */
  readonly luminanceSmooth: Float32Array;
  /** Saliency grid (`grids.saliency`). */
  readonly saliency: Float32Array;
  /** Source alpha grid (`grids.alphaMask`). */
  readonly alphaMask: Float32Array;
  /** Raw sRGB RGBA bytes (`grids.rgbaPixels`). */
  readonly rgbaPixels: Uint8ClampedArray;
}

export interface PortraitFidelityCaseInput {
  readonly composition: PortraitComposition;
  readonly source: FidelitySourceAnalysis;
  /** Glyph ink masks aligned 1:1 with `composition.uniqueGraphemes` (same indices). */
  readonly glyphMasks: readonly DiagnosticGlyphInkMask[];
  readonly requestedTargetCount: number;
  readonly maxGlyphAspectRatio: number;
  readonly spacingFactor: number;
  readonly minGlyphSize: number;
  readonly maxGlyphSize: number;
  readonly backgroundColor: string;
  readonly subjectBoxes?: readonly SubjectRegionBox[] | undefined;
  readonly rasterLongEdgePx?: number | undefined;
  readonly sourceTextured?: boolean | undefined;
}

export interface PortraitFidelityCaseDiagnostics {
  readonly schemaVersion: typeof PORTRAIT_FIDELITY_SCHEMA_VERSION;
  readonly targetSummary: {
    readonly requestedTargetCount: number;
    readonly actualTargetCount: number;
    readonly placementAttainment: number | null;
    readonly uniqueGraphemeCount: number;
  };
  readonly sourceOpaquePixelShare: number;
  readonly fidelityComparisonsMeaningful: boolean;
  readonly luminanceComparisons: readonly LuminanceComparisonResult[];
  readonly inkWeightedComparisons: readonly InkWeightedComparison[];
  readonly detailRetention: readonly DetailScaleMetrics[];
  readonly subjectRegions: readonly SubjectRegionDetail[];
  readonly effectiveCoverage: EffectiveCoverageReport;
  readonly glyphAssignment: GlyphAssignmentDiagnostics;
  readonly colourAlpha: ColourAlphaDiagnostics;
  readonly diagnosticRaster: {
    readonly width: number;
    readonly height: number;
    readonly longEdgePx: number;
    readonly widthNorm: number;
    readonly heightNorm: number;
    readonly backgroundHex: string;
    readonly backgroundLinearRgb: LinearRgb;
    readonly retainedBytes: number;
    readonly transientPeakBytes: number;
  };
}

function validateFidelitySourceAnalysis(source: FidelitySourceAnalysis): number {
  if (!source) {
    throw new RangeError('source analysis is required.');
  }
  const width = requirePositiveInt(source.width, 'source.width');
  const height = requirePositiveInt(source.height, 'source.height');
  const expected = width * height;
  for (const [name, array] of [
    ['luminance', source.luminance],
    ['luminanceSmooth', source.luminanceSmooth],
    ['saliency', source.saliency],
    ['alphaMask', source.alphaMask],
  ] as const) {
    if (!(array instanceof Float32Array)) {
      throw new RangeError(`source.${name} must be a Float32Array.`);
    }
    validateFiniteArray(array, `source.${name}`);
    if (array.length !== expected) {
      throw new RangeError(
        `source.${name} length mismatch: expected ${expected}, received ${array.length}.`,
      );
    }
  }
  if (!(source.rgbaPixels instanceof Uint8ClampedArray)) {
    throw new RangeError('source.rgbaPixels must be a Uint8ClampedArray.');
  }
  if (source.rgbaPixels.length !== expected * 4) {
    throw new RangeError(
      `source.rgbaPixels length mismatch: expected ${expected * 4}, received ${source.rgbaPixels.length}.`,
    );
  }
  return expected;
}

/**
 * Runs the complete isolated Phase 0 diagnostic suite for one generated case:
 * CPU diagnostic rasterization + multi-resolution luminance, ink-weighted, detail/subject
 * retention, coverage, glyph assignment, and colour/alpha metrics.
 * Pure and deterministic: no clocks, random IDs, network, DOM, or production renderer calls.
 * When the source has no opaque pixels, comparison sections are marked non-meaningful and
 * weighted/colour statistics are null rather than reported as meaningful fidelity.
 */
export function evaluatePortraitFidelityCase(
  input: PortraitFidelityCaseInput,
): PortraitFidelityCaseDiagnostics {
  const { composition, glyphMasks, source } = input;
  validateGlyphIdentityAgainstComposition(composition, glyphMasks);
  const pixelCount = validateFidelitySourceAnalysis(source);
  const requestedTargetCount = requireNonNegativeInt(
    input.requestedTargetCount,
    'requestedTargetCount',
  );
  const spacingFactor = requirePositiveFinite(input.spacingFactor, 'spacingFactor');
  if (spacingFactor < 1) {
    throw new RangeError(`spacingFactor must be >= 1; received ${String(spacingFactor)}.`);
  }
  const maxGlyphAspectRatio = requirePositiveFinite(
    input.maxGlyphAspectRatio,
    'maxGlyphAspectRatio',
  );
  requirePositiveFinite(input.minGlyphSize, 'minGlyphSize');
  requirePositiveFinite(input.maxGlyphSize, 'maxGlyphSize');
  if (typeof input.backgroundColor !== 'string') {
    throw new RangeError('backgroundColor must be a hex colour string.');
  }
  if (input.rasterLongEdgePx !== undefined) {
    requirePositiveInt(input.rasterLongEdgePx, 'rasterLongEdgePx');
  }
  const subjectBoxes = input.subjectBoxes ?? [];
  if (!Array.isArray(subjectBoxes)) {
    throw new RangeError('subjectBoxes must be an array when provided.');
  }

  let opaquePixelCount = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    if ((source.alphaMask[i] as number) >= SOURCE_OPAQUE_ALPHA_THRESHOLD) {
      opaquePixelCount += 1;
    }
  }
  const sourceOpaquePixelShare = opaquePixelCount / pixelCount;
  const hasOpaque = opaquePixelCount > 0;

  const raster = renderDiagnosticPortrait({
    targets: composition.targets,
    glyphMasks,
    widthNorm: composition.widthNorm,
    heightNorm: composition.heightNorm,
    backgroundColor: input.backgroundColor,
    longEdgePx: input.rasterLongEdgePx,
    source,
    sourceTextured: input.sourceTextured,
  });

  const sourceLumGrid: LuminanceGrid = {
    width: source.width,
    height: source.height,
    data: source.luminance,
  };
  const outputLumGrid: LuminanceGrid = {
    width: raster.width,
    height: raster.height,
    data: raster.luminance,
  };
  const effectiveCoverageGrid: LuminanceGrid = {
    width: raster.width,
    height: raster.height,
    data: raster.effectiveCoverage,
  };

  const luminanceComparisons: LuminanceComparisonResult[] = LUMINANCE_COMPARISON_RESOLUTIONS.map(
    (resolution) =>
      hasOpaque
        ? compareLuminanceAtResolution(sourceLumGrid, outputLumGrid, resolution)
        : { resolution, pearson: null, cosine: null, mae: null, rmse: null },
  );

  let inkWeightedComparisons: InkWeightedComparison[];
  if (hasOpaque) {
    const sourceAtRasterGrid: LuminanceGrid = {
      width: raster.width,
      height: raster.height,
      data: resampleLuminanceGridToSize(sourceLumGrid, raster.width, raster.height),
    };
    inkWeightedComparisons = INK_WEIGHTED_RESOLUTIONS.map((resolution) =>
      evaluateInkWeightedLuminanceComparison(
        sourceAtRasterGrid,
        outputLumGrid,
        effectiveCoverageGrid,
        resolution,
      ),
    );
  } else {
    inkWeightedComparisons = INK_WEIGHTED_RESOLUTIONS.map((resolution) => ({
      resolution,
      valid: false,
      reason: 'NO_OPAQUE_SOURCE_PIXELS',
      cellsWithInk: 0,
      totalCells: resolution * resolution,
      meanInkCoverage: null,
      pearson: null,
      cosine: null,
      weightedSourceMean: null,
      weightedOutputMean: null,
    }));
  }

  const detailRetention: DetailScaleMetrics[] = DETAIL_RETENTION_RESOLUTIONS.map((resolution) =>
    hasOpaque
      ? evaluateDetailRetentionAtResolution(sourceLumGrid, outputLumGrid, resolution)
      : {
          resolution,
          valid: false,
          reason: 'NO_OPAQUE_SOURCE_PIXELS',
          sourceHighPassRms: null,
          outputHighPassRms: null,
          highPassRetentionRatio: null,
          highPassCorrelation: null,
          sourceGradientMagnitudeRms: null,
          outputGradientMagnitudeRms: null,
          gradientMagnitudeRatio: null,
          gradientMagnitudeCorrelation: null,
          gradientDirectionalCosine: null,
        },
  );

  const subjectRegions = evaluateSubjectRegions(
    sourceLumGrid,
    outputLumGrid,
    effectiveCoverageGrid,
    subjectBoxes,
    SUBJECT_REGION_RESOLUTION,
  );

  const effectiveCoverage = evaluateEffectiveInkCoverage({
    targets: composition.targets,
    requestedTargetCount,
    maxGlyphAspectRatio,
    spacingFactor,
    raster,
  });

  const glyphAssignment = evaluateGlyphAssignment({
    composition,
    glyphMasks,
    gridWidth: source.width,
    gridHeight: source.height,
    luminanceSmooth: source.luminanceSmooth,
    saliency: source.saliency,
    minGlyphSize: input.minGlyphSize,
    maxGlyphSize: input.maxGlyphSize,
  });

  const colourAlpha = evaluateColourAndAlpha({
    composition,
    glyphMasks,
    source: {
      width: source.width,
      height: source.height,
      luminance: source.luminance,
      alphaMask: source.alphaMask,
      rgbaPixels: source.rgbaPixels,
      backgroundColor: input.backgroundColor,
    },
  });

  return {
    schemaVersion: PORTRAIT_FIDELITY_SCHEMA_VERSION,
    targetSummary: {
      requestedTargetCount,
      actualTargetCount: composition.targets.length,
      placementAttainment:
        requestedTargetCount > 0 ? composition.targets.length / requestedTargetCount : null,
      uniqueGraphemeCount: composition.uniqueGraphemes.length,
    },
    sourceOpaquePixelShare,
    fidelityComparisonsMeaningful: hasOpaque && composition.targets.length > 0,
    luminanceComparisons,
    inkWeightedComparisons,
    detailRetention,
    subjectRegions,
    effectiveCoverage,
    glyphAssignment,
    colourAlpha,
    diagnosticRaster: {
      width: raster.width,
      height: raster.height,
      longEdgePx: raster.longEdgePx,
      widthNorm: raster.widthNorm,
      heightNorm: raster.heightNorm,
      backgroundHex: raster.backgroundHex,
      backgroundLinearRgb: {
        r: raster.backgroundLinearRgb.r,
        g: raster.backgroundLinearRgb.g,
        b: raster.backgroundLinearRgb.b,
      },
      retainedBytes: raster.retainedBytes,
      transientPeakBytes: raster.transientPeakBytes,
    },
  };
}
