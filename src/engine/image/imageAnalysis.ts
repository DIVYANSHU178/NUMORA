import { validateAnalysisDimensionsInt, validateSubjectFocusBias } from '../portrait/validation';
import { clamp01, linearRgbToLuminance, parseHexToLinearRgb, srgbByteToLinear } from './colorMath';

export interface ImageAnalysisGrids {
  readonly width: number;
  readonly height: number;
  readonly luminance: Float32Array;
  readonly luminanceSmooth: Float32Array;
  readonly dog: Float32Array;
  readonly edgeMagnitude: Float32Array;
  readonly edgeAngle: Float32Array;
  readonly localContrast: Float32Array;
  readonly saliency: Float32Array;
  readonly alphaMask: Float32Array;
  readonly rgbaPixels: Uint8ClampedArray;
}

export interface ImageAnalysisTimings {
  readonly luminanceMs: number;
  readonly gaussianMs: number;
  readonly edgeAndContrastMs: number;
}

export type AnalysisSubStage =
  | 'LUMINANCE'
  | 'GAUSSIAN_FINE'
  | 'GAUSSIAN_COARSE'
  | 'PERCENTILE'
  | 'SOBEL'
  | 'CONTRAST'
  | 'SALIENCY';

export type ChunkYieldHook = (
  progressFraction: number,
  stage?: AnalysisSubStage,
) => Promise<void> | void;

export interface ImageAnalysisOptions {
  readonly backgroundColor: string;
  readonly subjectFocusBias: number;
  readonly onChunk?: ChunkYieldHook | undefined;
}

/**
 * Generates normalized 1D separable Gaussian kernel of radius `ceil(3 * sigma)`.
 */
export function buildGaussianKernel(sigma: number): {
  readonly radius: number;
  readonly weights: Float32Array;
} {
  const safeSigma = Math.max(0.25, sigma);
  const radius = Math.ceil(3 * safeSigma);
  const length = radius * 2 + 1;
  const weights = new Float32Array(length);
  const denom = 2 * safeSigma * safeSigma;

  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) / denom);
    weights[i + radius] = w;
    sum += w;
  }

  for (let i = 0; i < length; i += 1) {
    weights[i] = (weights[i] ?? 0) / sum;
  }

  return { radius, weights };
}

/**
 * Exact synchronous percentile quantile helper.
 */
export function computePercentileQuantile(values: Float32Array, quantile: number): number {
  const len = values.length;
  if (len === 0) {
    return 0;
  }
  const sorted = Float32Array.from(values);
  sorted.sort();
  const clampedQ = Math.min(1, Math.max(0, quantile));
  const idx = Math.min(len - 1, Math.floor(clampedQ * (len - 1)));
  return sorted[idx] ?? 0;
}

/**
 * Deterministic, bit-exact cooperative radix-bucket selection percentile calculation.
 * Partitions elements in bounded 32,768-element chunks using monotonic 4,096-bin refinement
 * down to a single <= 4,096-element leaf bucket (exact IEEE-754 quantile, ~16 KB scratch memory).
 */
export async function computePercentileQuantileAsync(
  values: Float32Array,
  quantile: number,
  onChunk?: (() => Promise<void> | void) | undefined,
): Promise<number> {
  const len = values.length;
  if (len === 0) {
    return 0;
  }

  const clampedQ = Math.min(1, Math.max(0, quantile));
  let targetRank = Math.min(len - 1, Math.floor(clampedQ * (len - 1)));
  const CHUNK_SIZE = 32768;
  const BINS = 4096;
  const counts = new Int32Array(BINS);

  // Pass 1: Determine exact global [min, max] safely in chunks
  let curMin = Infinity;
  let curMax = -Infinity;
  for (let i = 0; i < len; i += 1) {
    if (onChunk && (i & (CHUNK_SIZE - 1)) === 0) {
      await onChunk();
    }
    const v = values[i]!;
    if (!Number.isFinite(v)) {
      // Fall back safely to exact total sort order if non-finite sentinel exists
      const fallback = Float32Array.from(values);
      fallback.sort();
      return fallback[targetRank] ?? 0;
    }
    if (v < curMin) curMin = v;
    if (v > curMax) curMax = v;
  }

  if (curMin >= curMax) {
    return curMin;
  }

  // Iterative 4096-bin zoom refinement (typically finishes in 1–2 passes in linear O(N) time)
  for (let depth = 0; depth < 6; depth += 1) {
    const span = curMax - curMin;
    if (span <= 0) {
      return curMin;
    }
    const scale = (BINS - 1) / span;
    counts.fill(0);

    for (let i = 0; i < len; i += 1) {
      if (onChunk && (i & (CHUNK_SIZE - 1)) === 0 && i > 0) {
        await onChunk();
      }
      const v = values[i]!;
      if (v < curMin || v > curMax) {
        continue;
      }
      let b = Math.floor((v - curMin) * scale);
      if (b < 0) b = 0;
      else if (b >= BINS) b = BINS - 1;
      counts[b] = (counts[b] ?? 0) + 1;
    }

    // Track exact rank within the active [curMin, curMax] slice
    let acc = 0;
    let targetBin = 0;
    let binCount = 0;
    for (let b = 0; b < BINS; b += 1) {
      const c = counts[b] ?? 0;
      if (acc + c > targetRank) {
        targetBin = b;
        binCount = c;
        break;
      }
      acc += c;
    }
    targetRank -= acc;

    // If the matching bin is small enough, extract & sort it exactingly in one fast native C++ sort
    if (binCount <= 8192 || depth === 5) {
      const bucket = new Float32Array(binCount);
      let writeIdx = 0;
      for (let i = 0; i < len && writeIdx < binCount; i += 1) {
        if (onChunk && (i & (CHUNK_SIZE - 1)) === 0 && i > 0) {
          await onChunk();
        }
        const v = values[i]!;
        if (v < curMin || v > curMax) {
          continue;
        }
        let b = Math.floor((v - curMin) * scale);
        if (b < 0) b = 0;
        else if (b >= BINS) b = BINS - 1;
        if (b === targetBin) {
          bucket[writeIdx] = v;
          writeIdx += 1;
        }
      }
      bucket.subarray(0, writeIdx).sort();
      return bucket[Math.min(writeIdx - 1, Math.max(0, targetRank))] ?? curMin;
    }

    // Narrow interval tightly to the exact selected bin (inclusive boundary scan handles float rounding)
    let nextMin = Infinity;
    let nextMax = -Infinity;
    for (let i = 0; i < len; i += 1) {
      if (onChunk && (i & (CHUNK_SIZE - 1)) === 0 && i > 0) {
        await onChunk();
      }
      const v = values[i]!;
      if (v < curMin || v > curMax) {
        continue;
      }
      let b = Math.floor((v - curMin) * scale);
      if (b < 0) b = 0;
      else if (b >= BINS) b = BINS - 1;
      if (b === targetBin) {
        if (v < nextMin) nextMin = v;
        if (v > nextMax) nextMax = v;
      }
    }
    if (!Number.isFinite(nextMin) || nextMin >= nextMax) {
      return Number.isFinite(nextMin) ? nextMin : curMin;
    }
    curMin = nextMin;
    curMax = nextMax;
  }

  return curMin;
}

function clampCoord(val: number, maxExclusive: number): number {
  return val <= 0 ? 0 : val >= maxExclusive ? maxExclusive - 1 : val;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Pure IEC luminance + linear-alpha blending against canvas background color.
 */
export function computeLinearLuminanceAndAlpha(
  rgbaPixels: Uint8ClampedArray,
  width: number,
  height: number,
  backgroundColor: string,
): { readonly luminance: Float32Array; readonly alphaMask: Float32Array } {
  validateAnalysisDimensionsInt(width, height);
  const pixelCount = width * height;
  if (rgbaPixels.length !== pixelCount * 4) {
    throw new RangeError(
      `RGBA buffer size mismatch: expected ${pixelCount * 4}, received ${rgbaPixels.length}.`,
    );
  }

  const luminance = new Float32Array(pixelCount);
  const alphaMask = new Float32Array(pixelCount);
  const bg = parseHexToLinearRgb(backgroundColor);

  for (let i = 0; i < pixelCount; i += 1) {
    const base = i * 4;
    const alpha = (rgbaPixels[base + 3] ?? 255) / 255;
    alphaMask[i] = alpha;

    const rLin = srgbByteToLinear(rgbaPixels[base] ?? 0);
    const gLin = srgbByteToLinear(rgbaPixels[base + 1] ?? 0);
    const bLin = srgbByteToLinear(rgbaPixels[base + 2] ?? 0);

    const effR = alpha < 1 ? rLin * alpha + bg.r * (1 - alpha) : rLin;
    const effG = alpha < 1 ? gLin * alpha + bg.g * (1 - alpha) : gLin;
    const effB = alpha < 1 ? bLin * alpha + bg.b * (1 - alpha) : bLin;

    luminance[i] = linearRgbToLuminance(effR, effG, effB);
  }

  return { luminance, alphaMask };
}

async function computeLinearLuminanceAndAlphaAsync(
  rgbaPixels: Uint8ClampedArray,
  width: number,
  height: number,
  backgroundColor: string,
  onRowChunk?: (() => Promise<void> | void) | undefined,
): Promise<{ readonly luminance: Float32Array; readonly alphaMask: Float32Array }> {
  const pixelCount = width * height;
  const luminance = new Float32Array(pixelCount);
  const alphaMask = new Float32Array(pixelCount);
  const bg = parseHexToLinearRgb(backgroundColor);

  for (let y = 0; y < height; y += 1) {
    if (onRowChunk && (y === 0 || (y & 31) === 31)) {
      await onRowChunk();
    }
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      const i = rowOff + x;
      const base = i * 4;
      const alpha = (rgbaPixels[base + 3] ?? 255) / 255;
      alphaMask[i] = alpha;

      const rLin = srgbByteToLinear(rgbaPixels[base] ?? 0);
      const gLin = srgbByteToLinear(rgbaPixels[base + 1] ?? 0);
      const bLin = srgbByteToLinear(rgbaPixels[base + 2] ?? 0);

      const effR = alpha < 1 ? rLin * alpha + bg.r * (1 - alpha) : rLin;
      const effG = alpha < 1 ? gLin * alpha + bg.g * (1 - alpha) : gLin;
      const effB = alpha < 1 ? bLin * alpha + bg.b * (1 - alpha) : bLin;

      luminance[i] = linearRgbToLuminance(effR, effG, effB);
    }
  }

  return { luminance, alphaMask };
}

/**
 * Separable Gaussian blur with clamp-to-edge boundaries.
 */
export function applySeparableGaussianBlur(
  input: Float32Array,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  validateAnalysisDimensionsInt(width, height);
  const { radius, weights } = buildGaussianKernel(sigma);
  const pixelCount = width * height;
  const horizontal = new Float32Array(pixelCount);
  const output = new Float32Array(pixelCount);

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = clampCoord(x + k, width);
        acc += (input[rowOffset + sx] ?? 0) * (weights[k + radius] ?? 0);
      }
      horizontal[rowOffset + x] = acc;
    }
  }

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = clampCoord(y + k, height);
        acc += (horizontal[sy * width + x] ?? 0) * (weights[k + radius] ?? 0);
      }
      output[rowOffset + x] = clamp01(acc);
    }
  }

  return output;
}

async function applySeparableGaussianBlurAsync(
  input: Float32Array,
  width: number,
  height: number,
  sigma: number,
  rowMask: number,
  onRowChunk?: ((passProgress: number) => Promise<void> | void) | undefined,
): Promise<Float32Array> {
  const { radius, weights } = buildGaussianKernel(sigma);
  const pixelCount = width * height;
  const horizontal = new Float32Array(pixelCount);
  const output = new Float32Array(pixelCount);

  for (let y = 0; y < height; y += 1) {
    if (onRowChunk && (y === 0 || (y & rowMask) === rowMask)) {
      await onRowChunk((y / Math.max(1, height)) * 0.5);
    }
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = clampCoord(x + k, width);
        acc += (input[rowOffset + sx] ?? 0) * (weights[k + radius] ?? 0);
      }
      horizontal[rowOffset + x] = acc;
    }
  }

  for (let y = 0; y < height; y += 1) {
    if (onRowChunk && (y === 0 || (y & rowMask) === rowMask)) {
      await onRowChunk(0.5 + (y / Math.max(1, height)) * 0.5);
    }
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = clampCoord(y + k, height);
        acc += (horizontal[sy * width + x] ?? 0) * (weights[k + radius] ?? 0);
      }
      output[rowOffset + x] = clamp01(acc);
    }
  }

  return output;
}

/**
 * Executes complete Phase 3 image analysis asynchronously with fine-grained cooperative chunking
 * (~16-32 row chunks & cooperative merge-sort P99.5) so Worker cancellation latency remains bounded.
 */
export async function analyzeImagePixels(
  rgbaPixels: Uint8ClampedArray,
  width: number,
  height: number,
  options: ImageAnalysisOptions,
): Promise<{ readonly grids: ImageAnalysisGrids; readonly timings: ImageAnalysisTimings }> {
  validateAnalysisDimensionsInt(width, height);
  const focusBias = validateSubjectFocusBias(options.subjectFocusBias);
  const pixelCount = width * height;
  if (rgbaPixels.length !== pixelCount * 4) {
    throw new RangeError(
      `RGBA buffer size mismatch: expected ${pixelCount * 4}, received ${rgbaPixels.length}.`,
    );
  }

  const t0 = performance.now();
  const onChunk = options.onChunk;

  // Stage A: IEC luminance + linear background compositing
  const { luminance, alphaMask } = await computeLinearLuminanceAndAlphaAsync(
    rgbaPixels,
    width,
    height,
    options.backgroundColor,
    onChunk ? () => onChunk(0.12, 'LUMINANCE') : undefined,
  );
  if (onChunk) {
    await onChunk(0.18, 'LUMINANCE');
  }
  const t1 = performance.now();

  // Stage B: Separable Gaussian pyramid (sigma1=1.0 r=3, sigma2=3.2 r=10) + cooperative P99.5 DoG
  const luminanceSmooth = await applySeparableGaussianBlurAsync(
    luminance,
    width,
    height,
    1.0,
    31,
    onChunk ? (p) => onChunk(0.18 + p * 0.16, 'GAUSSIAN_FINE') : undefined,
  );

  const luminanceCoarse = await applySeparableGaussianBlurAsync(
    luminance,
    width,
    height,
    3.2,
    7,
    onChunk ? (p) => onChunk(0.34 + p * 0.24, 'GAUSSIAN_COARSE') : undefined,
  );

  const rawDog = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    if (onChunk && (i & 65535) === 65535) {
      await onChunk(0.58 + 0.02 * (i / pixelCount), 'PERCENTILE');
    }
    rawDog[i] = Math.abs((luminanceSmooth[i] ?? 0) - (luminanceCoarse[i] ?? 0));
  }
  const dogP995 = await computePercentileQuantileAsync(
    rawDog,
    0.995,
    onChunk ? () => onChunk(0.61, 'PERCENTILE') : undefined,
  );
  const dogNormDenom = Math.max(dogP995, 0.05);
  const dog = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    if (onChunk && (i & 65535) === 65535) {
      await onChunk(0.62, 'PERCENTILE');
    }
    dog[i] = clamp01((rawDog[i] ?? 0) / dogNormDenom);
  }
  if (onChunk) {
    await onChunk(0.63, 'PERCENTILE');
  }
  const t2 = performance.now();

  // Stage C: Row-chunked 3x3 Sobel + cooperative P99.5 normalization
  const rawSobel = new Float32Array(pixelCount);
  const edgeAngle = new Float32Array(pixelCount);

  for (let y = 0; y < height; y += 1) {
    if (onChunk && (y === 0 || (y & 15) === 15)) {
      await onChunk(0.64 + 0.12 * (y / Math.max(1, height)), 'SOBEL');
    }
    const ym1 = clampCoord(y - 1, height);
    const yp1 = clampCoord(y + 1, height);
    for (let x = 0; x < width; x += 1) {
      const xm1 = clampCoord(x - 1, width);
      const xp1 = clampCoord(x + 1, width);

      const tl = luminanceSmooth[ym1 * width + xm1] ?? 0;
      const tc = luminanceSmooth[ym1 * width + x] ?? 0;
      const tr = luminanceSmooth[ym1 * width + xp1] ?? 0;
      const ml = luminanceSmooth[y * width + xm1] ?? 0;
      const mr = luminanceSmooth[y * width + xp1] ?? 0;
      const bl = luminanceSmooth[yp1 * width + xm1] ?? 0;
      const bc = luminanceSmooth[yp1 * width + x] ?? 0;
      const br = luminanceSmooth[yp1 * width + xp1] ?? 0;

      const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      const mag = Math.hypot(gx, gy);

      const idx = y * width + x;
      rawSobel[idx] = mag;
      edgeAngle[idx] = mag > 1e-6 ? Math.atan2(gy, gx) : 0;
    }
  }

  const edgeP995 = await computePercentileQuantileAsync(
    rawSobel,
    0.995,
    onChunk ? () => onChunk(0.79, 'PERCENTILE') : undefined,
  );
  const edgeNormDenom = Math.max(edgeP995, 0.35);
  const edgeMagnitude = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    if (onChunk && (i & 65535) === 65535) {
      await onChunk(0.795, 'PERCENTILE');
    }
    edgeMagnitude[i] = clamp01((rawSobel[i] ?? 0) / edgeNormDenom);
  }
  if (onChunk) {
    await onChunk(0.8, 'PERCENTILE');
  }

  // Stage D: Row-chunked separable 5x5 local RMS contrast on luminanceSmooth
  const meanH = new Float32Array(pixelCount);
  const meanSqH = new Float32Array(pixelCount);
  for (let y = 0; y < height; y += 1) {
    if (onChunk && (y === 0 || (y & 15) === 15)) {
      await onChunk(0.81 + 0.06 * (y / Math.max(1, height)), 'CONTRAST');
    }
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let sumSq = 0;
      for (let k = -2; k <= 2; k += 1) {
        const l = luminanceSmooth[rowOff + clampCoord(x + k, width)] ?? 0;
        sum += l;
        sumSq += l * l;
      }
      meanH[rowOff + x] = sum / 5;
      meanSqH[rowOff + x] = sumSq / 5;
    }
  }

  const localContrast = new Float32Array(pixelCount);
  for (let y = 0; y < height; y += 1) {
    if (onChunk && (y === 0 || (y & 15) === 15)) {
      await onChunk(0.87 + 0.06 * (y / Math.max(1, height)), 'CONTRAST');
    }
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      let sumMean = 0;
      let sumMeanSq = 0;
      for (let k = -2; k <= 2; k += 1) {
        const syOff = clampCoord(y + k, height) * width + x;
        sumMean += meanH[syOff] ?? 0;
        sumMeanSq += meanSqH[syOff] ?? 0;
      }
      const m = sumMean / 5;
      const mSq = sumMeanSq / 5;
      const variance = Math.max(0, mSq - m * m);
      localContrast[rowOff + x] = clamp01(Math.sqrt(variance) / 0.35);
    }
  }

  // Stage E: Row-chunked composite saliency with mild center focus bias [0..0.5]
  const saliency = new Float32Array(pixelCount);
  for (let y = 0; y < height; y += 1) {
    if (onChunk && (y === 0 || (y & 31) === 31)) {
      await onChunk(0.93 + 0.06 * (y / Math.max(1, height)), 'SALIENCY');
    }
    const ny = ((y + 0.5) / height) * 2 - 1;
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      const nx = ((x + 0.5) / width) * 2 - 1;
      const idx = rowOff + x;
      // Phase 12B-2: remove +0.10 * luminanceSmooth so flat bright backgrounds
      // do not receive spurious structural saliency; renormalize structural weights to 1.0.
      const base =
        (0.42 / 0.9) * (edgeMagnitude[idx] ?? 0) +
        (0.28 / 0.9) * (dog[idx] ?? 0) +
        (0.2 / 0.9) * (localContrast[idx] ?? 0);
      const rNorm = Math.hypot(nx, ny);
      const mFocus = 1.0 - focusBias * smoothstep(0.25, 0.85, rNorm);
      saliency[idx] = clamp01(base * mFocus * (alphaMask[idx] ?? 1));
    }
  }

  if (onChunk) {
    await onChunk(1.0, 'SALIENCY');
  }
  const t3 = performance.now();

  return {
    grids: {
      width,
      height,
      luminance,
      luminanceSmooth,
      dog,
      edgeMagnitude,
      edgeAngle,
      localContrast,
      saliency,
      alphaMask,
      rgbaPixels,
    },
    timings: {
      luminanceMs: t1 - t0,
      gaussianMs: t2 - t1,
      edgeAndContrastMs: t3 - t2,
    },
  };
}
