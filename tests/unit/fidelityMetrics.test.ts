import { describe, expect, it } from 'vitest';
import {
  compareLuminanceAtResolution,
  cosineSimilarity,
  DETAIL_RETENTION_RESOLUTIONS,
  evaluateColourAndAlpha,
  evaluateDetailRetentionAtResolution,
  evaluateEffectiveInkCoverage,
  evaluateGlyphAssignment,
  evaluateInkWeightedLuminanceComparison,
  evaluatePortraitFidelityCase,
  evaluateSubjectRegions,
  extractDiagnosticGlyphMaskFromCell,
  INK_WEIGHTED_RESOLUTIONS,
  LUMINANCE_COMPARISON_RESOLUTIONS,
  meanAbsoluteError,
  pearsonCorrelation,
  renderDiagnosticPortrait,
  resampleLuminanceGridToSize,
  resampleLuminanceToSquareBox,
  rootMeanSquareError,
  summarizeGlyphInkMask,
  weightedCosineSimilarity,
  weightedPearsonCorrelation,
  type ColourAlphaSourceInput,
  type DiagnosticGlyphInkMask,
  type FidelitySourceAnalysis,
  type GlyphAssignmentInput,
  type LuminanceGrid,
  type SubjectRegionBox,
} from '../../src/engine/diagnostics/portraitFidelity';
import {
  linearRgbToLuminance,
  parseHexToLinearRgb,
  srgbByteToLinear,
  srgbNormToLinear,
} from '../../src/engine/image/colorMath';
import { computeEffectiveRadius } from '../../src/engine/portrait/spatialHash';
import type {
  CharacterTarget,
  GlyphPriority,
  PortraitComposition,
} from '../../src/types/contracts';

function makeGrid(
  width: number,
  height: number,
  fill: (x: number, y: number) => number,
): LuminanceGrid {
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data[y * width + x] = fill(x, y);
    }
  }
  return { width, height, data };
}

function makeMask(
  char: string,
  width: number,
  height: number,
  fill: number | ((x: number, y: number) => number) = 255,
): DiagnosticGlyphInkMask {
  const alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      alpha[y * width + x] = typeof fill === 'number' ? fill : fill(x, y);
    }
  }
  return { char, width, height, alpha };
}

const PRIO_0: GlyphPriority = 0;

interface TargetSpec {
  readonly id: number;
  readonly char: string;
  readonly glyphIndex: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly colorR: number;
  readonly colorG: number;
  readonly colorB: number;
  readonly targetAlpha: number;
  readonly targetSize: number;
  readonly targetRotation: number;
  readonly priority?: GlyphPriority;
}

function target(spec: TargetSpec): CharacterTarget {
  return { ...spec, priority: spec.priority ?? PRIO_0 };
}

function composition(
  widthNorm: number,
  heightNorm: number,
  uniqueGraphemes: readonly string[],
  targets: readonly CharacterTarget[],
): PortraitComposition {
  return {
    generationId: 1,
    seed: 7,
    aspectRatio: widthNorm / heightNorm,
    widthNorm,
    heightNorm,
    uniqueGraphemes,
    targets,
  };
}

function pixelCenterCanonical(
  px: number,
  py: number,
  widthPx: number,
  heightPx: number,
  widthNorm: number,
  heightNorm: number,
): { x: number; y: number } {
  return {
    x: ((px + 0.5) / widthPx - 0.5) * widthNorm,
    y: ((py + 0.5) / heightPx - 0.5) * heightNorm,
  };
}

function expectNoNonFinite(value: unknown, path = 'root'): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${path} must be finite, got ${String(value)}`).toBe(true);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => expectNoNonFinite(entry, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      expectNoNonFinite(entry, `${path}.${key}`);
    }
  }
}

function makeBox(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
): SubjectRegionBox {
  return { id, x, y, width, height };
}

describe('Phase 0 fidelity metrics — statistical primitives', () => {
  it('Pearson: known ±1 and 0.8 fixtures, constant/empty null, invalid throws', () => {
    expect(pearsonCorrelation([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 12);
    expect(pearsonCorrelation([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1, 12);
    expect(pearsonCorrelation([1, 2, 3, 4], [1, 2, 4, 3])).toBeCloseTo(0.8, 12);
    // Inverted luminance convention: output = 1 - source gives negative correlation.
    expect(pearsonCorrelation([0.1, 0.4, 0.8, 0.2], [0.9, 0.6, 0.2, 0.8])).toBeCloseTo(-1, 12);

    expect(pearsonCorrelation([0.5, 0.5, 0.5], [0.1, 0.2, 0.3])).toBeNull();
    expect(pearsonCorrelation([0.1, 0.2, 0.3], [0.5, 0.5, 0.5])).toBeNull();
    expect(pearsonCorrelation([], [])).toBeNull();
    expect(pearsonCorrelation([1], [2])).toBeNull();

    expect(() => pearsonCorrelation([1, Number.NaN], [1, 2])).toThrow(RangeError);
    expect(() => pearsonCorrelation([1, Number.POSITIVE_INFINITY], [1, 2])).toThrow(RangeError);
    expect(() => pearsonCorrelation([1, 2], [1, 2, 3])).toThrow(RangeError);
  });

  it('Cosine similarity and weighted variants handle zero norm/zero weight safely', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([1, 2], [2, 4])).toBeCloseTo(1, 12);
    expect(cosineSimilarity([1, 2], [-1, -2])).toBeCloseTo(-1, 12);
    expect(cosineSimilarity([0, 0], [1, 2])).toBeNull();
    expect(cosineSimilarity([], [])).toBeNull();
    expect(() => cosineSimilarity([1, Number.NaN], [1, 2])).toThrow(RangeError);

    expect(weightedPearsonCorrelation([0, 1, 2], [0, 2, 4], [1, 0, 3])).toBeCloseTo(1, 12);
    expect(weightedPearsonCorrelation([0, 1, 2], [0, 3, 4], [1, 0, 0])).toBeNull();
    expect(weightedPearsonCorrelation([0, 1, 2], [0, 2, 4], [0, 0, 0])).toBeNull();
    expect(weightedCosineSimilarity([1, 2, 3], [-1, -2, -3], [0, 1, 0])).toBeCloseTo(-1, 12);
    expect(weightedCosineSimilarity([1, 2, 3], [1, 2, 3], [0, 0, 0])).toBeNull();
    expect(() => weightedPearsonCorrelation([1, 2], [1, 2], [1, -1])).toThrow(RangeError);
    expect(() => weightedCosineSimilarity([1, 2], [1, 2], [1, 0, 1])).toThrow(RangeError);
  });

  it('MAE/RMSE: analytic expected values, empty null, invalid finite throws', () => {
    expect(meanAbsoluteError([1, 2, 3], [2, 4, 6])).toBe(2);
    expect(rootMeanSquareError([1, 2, 3], [2, 4, 6])).toBeCloseTo(Math.sqrt(14 / 3), 12);
    expect(meanAbsoluteError([0.2, 0.7], [0.2, 0.7])).toBe(0);
    expect(rootMeanSquareError([0.2, 0.7], [0.2, 0.7])).toBe(0);
    expect(meanAbsoluteError([], [])).toBeNull();
    expect(rootMeanSquareError([], [])).toBeNull();
    expect(() => meanAbsoluteError([1, Number.NaN], [1, 2])).toThrow(RangeError);
    expect(() => rootMeanSquareError([1, 2], [1, Number.POSITIVE_INFINITY])).toThrow(RangeError);
  });
});

describe('Phase 0 fidelity metrics — deterministic area-weighted resampling + luminance', () => {
  it('box resampling matches known area averages and replication', () => {
    const twoByTwo = makeGrid(2, 2, (x, y) => y * 2 + x);
    expect(Array.from(resampleLuminanceToSquareBox(twoByTwo, 1))).toEqual([1.5]);
    const fourByFour = resampleLuminanceToSquareBox(twoByTwo, 4);
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        expect(fourByFour[y * 4 + x]).toBe(Math.floor(y / 2) * 2 + Math.floor(x / 2));
      }
    }
    // 2x1 [0, 2] -> 3 target cells: each target cell averages overlaps => [0, 1, 2].
    const twoToOne = makeGrid(2, 1, (x) => x * 2);
    expect(Array.from(resampleLuminanceGridToSize(twoToOne, 3, 1))).toEqual([0, 1, 2]);
    expect(() => resampleLuminanceToSquareBox(twoByTwo, 0)).toThrow(RangeError);
    expect(() =>
      resampleLuminanceToSquareBox({ width: 2, height: 2, data: new Float32Array(3) }, 2),
    ).toThrow(RangeError);
    expect(() =>
      resampleLuminanceToSquareBox(
        { width: 2, height: 2, data: new Float32Array([1, 2, Number.NaN, 4]) },
        2,
      ),
    ).toThrow(RangeError);
  });

  it('identical source/output gives perfect similarity at all multi-resolution scales', () => {
    for (const res of [8, 32, 64, 128]) {
      const source = makeGrid(16, 16, (x, y) => 0.1 + 0.03 * ((x * 7 + y * 3) % 11));
      const output: LuminanceGrid = { ...source, data: Float32Array.from(source.data) };
      const result = compareLuminanceAtResolution(source, output, res);
      expect(result.resolution).toBe(res);
      expect(result.pearson).toBeCloseTo(1, 6);
      expect(result.cosine).toBeCloseTo(1, 6);
      expect(result.mae).toBeCloseTo(0, 7);
      expect(result.rmse).toBeCloseTo(0, 7);
    }
    expect(Array.from(LUMINANCE_COMPARISON_RESOLUTIONS)).toEqual([8, 32, 64, 128]);
  });

  it('inverted luminance yields Pearson -1, and constant images avoid NaN', () => {
    const source = makeGrid(8, 8, (x, y) => ((x + y) % 2 === 0 ? 0.2 : 0.8));
    const inverted = makeGrid(8, 8, (x, y) => 1 - ((x + y) % 2 === 0 ? 0.2 : 0.8));
    const invResult = compareLuminanceAtResolution(source, inverted, 8);
    expect(invResult.pearson).toBeCloseTo(-1, 6);
    // Both all-positive grids: uncentered cosine stays positive at 2*0.2*0.8/(0.2^2+0.8^2).
    expect(invResult.cosine).toBeCloseTo((2 * 0.2 * 0.8) / (0.2 * 0.2 + 0.8 * 0.8), 6);
    expect(invResult.mae).toBeCloseTo(0.6, 6);
    expect(invResult.rmse).toBeCloseTo(0.6, 6);

    const constant = makeGrid(4, 4, () => 0.4);
    const constantResult = compareLuminanceAtResolution(constant, constant, 8);
    expect(constantResult.pearson).toBeNull();
    expect(constantResult.cosine).toBeCloseTo(1, 6);
    expect(constantResult.mae).toBe(0);
    expect(constantResult.rmse).toBe(0);
    expectNoNonFinite(constantResult);

    const black = makeGrid(4, 4, () => 0);
    const blackResult = compareLuminanceAtResolution(black, black, 8);
    expect(blackResult.pearson).toBeNull();
    expect(blackResult.cosine).toBeNull();
    expect(blackResult.mae).toBe(0);
    expect(blackResult.rmse).toBe(0);
    expectNoNonFinite(blackResult);
    expect(() => compareLuminanceAtResolution(source, inverted, Number.NaN)).toThrow(RangeError);
  });
});

describe('Phase 0 fidelity metrics — ink-weighted luminance comparison', () => {
  it('ignores background-only pixels and equals unweighted comparison when fully inked', () => {
    const src = makeGrid(8, 8, (x, y) => 0.1 + 0.05 * x + 0.02 * y);
    const out = makeGrid(8, 8, (x, y) => 0.8 * (0.1 + 0.05 * x + 0.02 * y));
    const fullCoverage = makeGrid(8, 8, () => 1);
    const weighted = evaluateInkWeightedLuminanceComparison(src, out, fullCoverage, 8);
    const unweighted = compareLuminanceAtResolution(src, out, 8);
    expect(weighted.valid).toBe(true);
    expect(weighted.cellsWithInk).toBe(64);
    expect(weighted.totalCells).toBe(64);
    expect(weighted.meanInkCoverage).toBeCloseTo(1, 12);
    expect(weighted.pearson).toBeCloseTo(unweighted.pearson as number, 10);
    expect(weighted.cosine).toBeCloseTo(unweighted.cosine as number, 10);

    // Coverage only on the left half. Right-half background is deliberately corrupted.
    const leftCoverage = makeGrid(8, 8, (x) => (x < 4 ? 1 : 0));
    const outCorrupted = makeGrid(8, 8, (x, y) =>
      x < 4 ? out.data[y * 8 + x]! : 1 - out.data[y * 8 + x]!,
    );
    const leftA = evaluateInkWeightedLuminanceComparison(src, out, leftCoverage, 4);
    const leftB = evaluateInkWeightedLuminanceComparison(src, outCorrupted, leftCoverage, 4);
    expect(leftA.pearson).toBeCloseTo(1, 10);
    expect(leftA.cosine).toBeCloseTo(1, 10);
    expect(leftA.meanInkCoverage).toBeCloseTo(0.5, 12);
    expect(leftA.cellsWithInk).toBe(leftB.cellsWithInk);
    expect(leftA.pearson).toBeCloseTo(leftB.pearson as number, 12);
    expect(leftA.cosine).toBeCloseTo(leftB.cosine as number, 12);
    expect(leftA.weightedSourceMean).toBeCloseTo(leftB.weightedSourceMean as number, 12);
    expect(leftA.weightedOutputMean).toBeCloseTo(leftB.weightedOutputMean as number, 12);
  });

  it('empty ink coverage is valid=false with null statistics; invalid inputs throw', () => {
    const src = makeGrid(8, 8, () => 0.5);
    const out = makeGrid(8, 8, () => 0.5);
    const empty = makeGrid(8, 8, () => 0);
    const none = evaluateInkWeightedLuminanceComparison(src, out, empty, 8);
    expect(none.valid).toBe(false);
    expect(none.reason).toBe('NO_INK_COVERAGE');
    expect(none.cellsWithInk).toBe(0);
    expect(none.meanInkCoverage).toBe(0);
    expect(none.pearson).toBeNull();
    expect(none.cosine).toBeNull();
    expect(none.weightedSourceMean).toBeNull();
    expect(none.weightedOutputMean).toBeNull();
    expectNoNonFinite(none);

    expect(() =>
      evaluateInkWeightedLuminanceComparison(
        src,
        makeGrid(4, 4, () => 0.5),
        empty,
        8,
      ),
    ).toThrow(RangeError);
    expect(() =>
      evaluateInkWeightedLuminanceComparison(
        src,
        out,
        makeGrid(8, 8, (x) => (x === 0 ? 1.5 : 0)),
        8,
      ),
    ).toThrow(RangeError);
    expect(Array.from(INK_WEIGHTED_RESOLUTIONS)).toEqual([64, 128]);
  });
});

function checkerGrid(size: number, low = 0.2, high = 0.8): LuminanceGrid {
  return makeGrid(size, size, (x, y) => ((x + y) % 2 === 0 ? low : high));
}

function boxBlurGrid(grid: LuminanceGrid): LuminanceGrid {
  const data = new Float32Array(grid.width * grid.height);
  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const sx = Math.min(grid.width - 1, Math.max(0, x + dx));
          const sy = Math.min(grid.height - 1, Math.max(0, y + dy));
          sum += grid.data[sy * grid.width + sx]!;
          count += 1;
        }
      }
      data[y * grid.width + x] = sum / count;
    }
  }
  return { width: grid.width, height: grid.height, data };
}

describe('Phase 0 fidelity metrics — high-pass detail retention + gradients', () => {
  it('identical detail: ratio/correlation/cosine = 1; supports multi-scale resolutions', () => {
    for (const res of DETAIL_RETENTION_RESOLUTIONS) {
      const source = checkerGrid(16);
      const output: LuminanceGrid = { ...source, data: Float32Array.from(source.data) };
      const metrics = evaluateDetailRetentionAtResolution(source, output, res);
      expect(metrics.valid).toBe(true);
      expect(metrics.sourceHighPassRms).toBeGreaterThan(0.05);
      expect(metrics.highPassRetentionRatio).toBeCloseTo(1, 5);
      expect(metrics.highPassCorrelation).toBeCloseTo(1, 5);
      expect(metrics.gradientMagnitudeRatio).toBeCloseTo(1, 5);
      expect(metrics.gradientMagnitudeCorrelation).toBeCloseTo(1, 5);
      expect(metrics.gradientDirectionalCosine).toBeCloseTo(1, 5);
    }
    expect(Array.from(DETAIL_RETENTION_RESOLUTIONS)).toEqual([128, 256, 512]);
  });

  it('inverted luminance flips high-pass/gradient sign conventions and reciprocal correlations', () => {
    const source = checkerGrid(32);
    const inverted = makeGrid(32, 32, (x, y) => 1 - source.data[y * 32 + x]!);
    const metrics = evaluateDetailRetentionAtResolution(source, inverted, 32);
    expect(metrics.valid).toBe(true);
    expect(metrics.highPassRetentionRatio).toBeCloseTo(1, 4);
    expect(metrics.highPassCorrelation).toBeCloseTo(-1, 4);
    expect(metrics.gradientMagnitudeRatio).toBeCloseTo(1, 5);
    expect(metrics.gradientMagnitudeCorrelation).toBeCloseTo(1, 5);
    expect(metrics.gradientDirectionalCosine).toBeCloseTo(-1, 5);
  });

  it('blurred/removed output detail reduces retention; flat source returns valid=false', () => {
    const source = checkerGrid(48);
    const blurred = boxBlurGrid(source);
    const blurredMetrics = evaluateDetailRetentionAtResolution(source, blurred, 48);
    expect(blurredMetrics.valid).toBe(true);
    expect(blurredMetrics.highPassRetentionRatio).toBeLessThan(1);
    expect(blurredMetrics.highPassRetentionRatio).toBeGreaterThan(0);

    const flatOutput = makeGrid(48, 48, () => 0.5);
    const removed = evaluateDetailRetentionAtResolution(source, flatOutput, 48);
    expect(removed.valid).toBe(true);
    expect(removed.outputHighPassRms).toBeLessThan(1e-9);
    expect(removed.highPassRetentionRatio).toBeLessThan(1e-6);
    expect(removed.highPassCorrelation).toBeNull();
    expect(removed.gradientMagnitudeCorrelation).toBeNull();
    expect(removed.gradientDirectionalCosine).toBeNull();
    expectNoNonFinite(removed);

    const constantSource = makeGrid(32, 32, () => 0.5);
    const constMetrics = evaluateDetailRetentionAtResolution(constantSource, source, 32);
    expect(constMetrics.valid).toBe(false);
    expect(constMetrics.reason).toBe('SOURCE_DETAIL_BELOW_EPSILON');
    expect(constMetrics.highPassRetentionRatio).toBeNull();
    expect(constMetrics.highPassCorrelation).toBeNull();
    expect(constMetrics.gradientMagnitudeRatio).toBeNull();
    expect(constMetrics.gradientMagnitudeCorrelation).toBeNull();
    expect(constMetrics.gradientDirectionalCosine).toBeNull();
    expectNoNonFinite(constMetrics);

    expect(() => evaluateDetailRetentionAtResolution(source, source, 0)).toThrow(RangeError);
    expect(() =>
      evaluateDetailRetentionAtResolution(
        { width: 2, height: 2, data: new Float32Array([1, 2, 3, Number.NaN]) },
        source,
        16,
      ),
    ).toThrow(RangeError);
  });
});

describe('Phase 0 fidelity metrics — subject-region detail retention', () => {
  it('evaluates only pixel centers inside the manually defined box', () => {
    const source = checkerGrid(32);
    const output: LuminanceGrid = { ...source, data: Float32Array.from(source.data) };
    const coverage = makeGrid(32, 32, (x) => (x < 16 ? 1 : 0));
    const boxes = [makeBox('left-face', 0, 0, 0.5, 1), makeBox('right-face', 0.5, 0, 0.5, 1)];
    const results = evaluateSubjectRegions(source, output, coverage, boxes, 32);
    expect(results).toHaveLength(2);
    const left = results[0]!;
    expect(left.inBounds).toBe(true);
    expect(left.valid).toBe(true);
    expect(left.pixelCount).toBe(16 * 32);
    expect(left.sourceHighPassRms).toBeGreaterThan(0.1);
    expect(left.highPassRetentionRatio).toBeCloseTo(1, 5);
    expect(left.highPassCorrelation).toBeCloseTo(1, 5);
    expect(left.luminanceCorrelation).toBeCloseTo(1, 5);
    expect(left.gradientMagnitudeCorrelation).toBeCloseTo(1, 5);
    expect(left.gradientDirectionalCosine).toBeCloseTo(1, 5);
    expect(left.effectiveInkCoverage).toBeCloseTo(1, 12);
    expect(left.sourceMeanLuminance).toBeCloseTo(0.5, 6);
    const right = results[1]!;
    expect(right.valid).toBe(true);
    expect(right.pixelCount).toBe(16 * 32);
    expect(right.effectiveInkCoverage).toBeCloseTo(0, 12);
  });

  it('handles out-of-bounds boxes, empty pixel boxes, and flat source regions safely', () => {
    const source = checkerGrid(32);
    const coverage = makeGrid(32, 32, () => 1);
    const boxes: SubjectRegionBox[] = [
      makeBox('out-left', -0.1, 0, 0.2, 0.2),
      makeBox('out-right', 0.9, 0, 0.2, 0.2),
      makeBox('out-top-end', 0.2, 0.9, 0.2, 0.2),
      makeBox('tiny-empty', 0.5, 0.5, 1e-12, 1e-12),
    ];
    const results = evaluateSubjectRegions(source, source, coverage, boxes, 32);
    for (const bad of results.slice(0, 3)) {
      expect(bad.inBounds).toBe(false);
      expect(bad.valid).toBe(false);
      expect(bad.reason).toBe('OUT_OF_BOUNDS');
      expect(bad.pixelCount).toBe(0);
      expect(bad.sourceHighPassRms).toBeNull();
      expect(bad.outputHighPassRms).toBeNull();
      expect(bad.effectiveInkCoverage).toBeNull();
      expectNoNonFinite(bad);
    }
    const tiny = results[3]!;
    expect(tiny.inBounds).toBe(true);
    expect(tiny.valid).toBe(false);
    expect(tiny.reason).toBe('NO_PIXELS_IN_REGION');
    expect(tiny.pixelCount).toBe(0);
    expectNoNonFinite(tiny);

    // Source flat in left region (checker only starts at x=16, >3 px away from box x<8),
    // output checker everywhere: no source region detail => invalid, derived metrics null.
    const halfFlatSource = makeGrid(32, 32, (x, y) =>
      x < 16 ? 0.5 : (x + y) % 2 === 0 ? 0.2 : 0.8,
    );
    const region = evaluateSubjectRegions(
      halfFlatSource,
      source,
      coverage,
      [makeBox('flat-region', 0, 0, 0.25, 1)],
      32,
    )[0]!;
    expect(region.valid).toBe(false);
    expect(region.reason).toBe('SOURCE_REGION_DETAIL_BELOW_EPSILON');
    expect(region.sourceHighPassRms).toBeLessThan(1e-9);
    expect(region.outputHighPassRms).toBeGreaterThan(0.05);
    expect(region.highPassRetentionRatio).toBeNull();
    expect(region.highPassCorrelation).toBeNull();
    expect(region.luminanceCorrelation).toBeNull();
    expect(region.gradientMagnitudeCorrelation).toBeNull();
    expect(region.gradientDirectionalCosine).toBeNull();
    expect(region.effectiveInkCoverage).toBeCloseTo(1, 12);
    expectNoNonFinite(region);

    expect(() =>
      evaluateSubjectRegions(source, source, coverage, [makeBox('bad', 0.1, 0.1, 0, 0.2)], 32),
    ).toThrow(RangeError);
    expect(() =>
      evaluateSubjectRegions(
        source,
        source,
        coverage,
        [makeBox('bad', Number.NaN, 0.1, 0.2, 0.2)],
        32,
      ),
    ).toThrow(RangeError);
    expect(() =>
      evaluateSubjectRegions(
        source,
        source,
        coverage,
        [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 } as SubjectRegionBox],
        32,
      ),
    ).toThrow(RangeError);
  });
});

describe('Phase 0 fidelity metrics — glyph ink masks, masses, rasterizer + coverage', () => {
  it('computes analytic normalized glyph ink mass and handles empty masks safely', () => {
    const full2x1 = summarizeGlyphInkMask(makeMask('A', 2, 1, 255));
    expect(full2x1.aspectRatio).toBe(2);
    expect(full2x1.meanInkAlpha).toBe(1);
    expect(full2x1.normalizedAlphaSum).toBe(2);
    expect(full2x1.glyphInkMass).toBe(2);

    const full1x2 = summarizeGlyphInkMask(makeMask('B', 1, 2, 255));
    expect(full1x2.aspectRatio).toBe(0.5);
    expect(full1x2.glyphInkMass).toBe(0.5);

    const half = summarizeGlyphInkMask(makeMask('C', 2, 1, 128));
    expect(half.meanInkAlpha).toBeCloseTo(128 / 255, 12);
    expect(half.normalizedAlphaSum).toBeCloseTo(256 / 255, 12);
    expect(half.glyphInkMass).toBeCloseTo(256 / 255, 12);

    const empty = summarizeGlyphInkMask(makeMask('D', 2, 2, 0));
    expect(empty.glyphInkMass).toBe(0);
    expect(empty.meanInkAlpha).toBe(0);
    expect(empty.aspectRatio).toBe(1);
    expectNoNonFinite(empty);

    expect(() =>
      summarizeGlyphInkMask({ char: 'A', width: 0, height: 1, alpha: new Uint8Array() }),
    ).toThrow(RangeError);
    expect(() =>
      summarizeGlyphInkMask({ char: 'A', width: 2, height: 1, alpha: new Uint8Array(1) }),
    ).toThrow(RangeError);
    expect(() =>
      summarizeGlyphInkMask({ char: '', width: 1, height: 1, alpha: new Uint8Array(1) }),
    ).toThrow(RangeError);
    expect(() =>
      summarizeGlyphInkMask({
        char: 'A',
        width: 1,
        height: 1,
        alpha: [255] as unknown as Uint8Array,
      }),
    ).toThrow(RangeError);
  });

  it('extracts the tight diagnostic mask from a production rasterized cell', () => {
    const cellAlpha = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) cellAlpha[i] = i + 1;
    const mask = extractDiagnosticGlyphMaskFromCell({
      char: 'Z',
      cellMaskAlpha: cellAlpha,
      cellWidth: 4,
      cellHeight: 4,
      inkMinX: 1,
      inkMinY: 1,
      inkWidth: 2,
      inkHeight: 2,
    });
    expect(mask.char).toBe('Z');
    expect(mask.width).toBe(2);
    expect(mask.height).toBe(2);
    expect(Array.from(mask.alpha)).toEqual([6, 7, 10, 11]);
    expect(() =>
      extractDiagnosticGlyphMaskFromCell({
        char: 'Z',
        cellMaskAlpha: cellAlpha,
        cellWidth: 4,
        cellHeight: 4,
        inkMinX: 3,
        inkMinY: 0,
        inkWidth: 2,
        inkHeight: 2,
      }),
    ).toThrow(RangeError);
    expect(() =>
      extractDiagnosticGlyphMaskFromCell({
        char: 'Z',
        cellMaskAlpha: new Uint8Array(4),
        cellWidth: 4,
        cellHeight: 4,
        inkMinX: 0,
        inkMinY: 0,
        inkWidth: 1,
        inkHeight: 1,
      }),
    ).toThrow(RangeError);
  });

  it('diagnostic rasterizer: full/partial/semi-transparent glyphs and no double-counting', () => {
    const glyphA = makeMask('A', 2, 2, 255);
    const baseTarget = target({
      id: 0,
      char: 'A',
      glyphIndex: 0,
      targetX: 0,
      targetY: 0,
      colorR: 1,
      colorG: 1,
      colorB: 1,
      targetAlpha: 1,
      targetSize: 0.5,
      targetRotation: 0,
    });
    const params = {
      targets: [baseTarget],
      glyphMasks: [glyphA],
      widthNorm: 0.75,
      heightNorm: 1,
      backgroundColor: '#000000',
      longEdgePx: 16,
    };
    const raster = renderDiagnosticPortrait(params);
    expect(raster.width).toBe(12);
    expect(raster.height).toBe(16);
    expect(raster.quadUnionPixels).toBe(64);
    expect(raster.quadUnionAreaShare).toBeCloseTo(1 / 3, 12);
    expect(raster.inkMaskCoverage).toBeCloseTo(1 / 3, 12);
    expect(raster.effectiveInkCoverage).toBeCloseTo(1 / 3, 12);
    expect(raster.retainedBytes).toBe(12 * 16 * 12);
    expect(raster.transientPeakBytes).toBe(12 * 16 * 25);
    expect(raster.luminance[8 * 12 + 5]).toBeCloseTo(1, 6);
    expect(raster.luminance[0]).toBe(0);
    let litPixels = 0;
    for (const lum of raster.luminance) if (lum > 0.999) litPixels += 1;
    expect(litPixels).toBe(64);
    expectNoNonFinite(raster.luminance);

    // Raw alpha mask of 128/255 reduces both mask and effective coverage proportionally.
    const partialMask = renderDiagnosticPortrait({
      ...params,
      glyphMasks: [makeMask('A', 2, 2, 128)],
    });
    const expectedFraction = 128 / 255;
    expect(partialMask.inkMaskCoverage).toBeCloseTo((1 / 3) * expectedFraction, 4);
    expect(partialMask.effectiveInkCoverage).toBeCloseTo((1 / 3) * expectedFraction, 4);
    expect(partialMask.luminance[8 * 12 + 5]).toBeCloseTo(srgbNormToLinear(expectedFraction), 4);

    // Target alpha 0.5: geometric mask union stays, effective coverage = alpha * mask.
    const semi = renderDiagnosticPortrait({
      ...params,
      targets: [{ ...baseTarget, targetAlpha: 0.5 }],
    });
    expect(semi.quadUnionPixels).toBe(64);
    expect(semi.inkMaskCoverage).toBeCloseTo(1 / 3, 12);
    expect(semi.effectiveInkCoverage).toBeCloseTo(1 / 6, 12);
    expect(semi.luminance[8 * 12 + 5]).toBeCloseTo(srgbNormToLinear(0.5), 5);

    // Two identical overlapping targets: quad union and mask union not double-counted;
    // premultiplied-sRGB encoded over-blend yields 0.75 encoded coverage (alpha 0.5 twice).
    const doubled = renderDiagnosticPortrait({
      ...params,
      targets: [
        { ...baseTarget, targetAlpha: 0.5 },
        { ...baseTarget, id: 1, targetAlpha: 0.5 },
      ],
    });
    expect(doubled.quadUnionPixels).toBe(64);
    expect(doubled.quadUnionAreaShare).toBeCloseTo(1 / 3, 12);
    expect(doubled.inkMaskCoverage).toBeCloseTo(1 / 3, 12);
    expect(doubled.effectiveInkCoverage).toBeCloseTo(0.75 / 3, 10);
    expect(doubled.luminance[8 * 12 + 5]).toBeCloseTo(srgbNormToLinear(0.75), 5);
  });

  it('handles empty masks, background luminance, discard threshold, rotation and repeat runs', () => {
    const emptyGlyph = makeMask('A', 2, 2, 0);
    const background = target({
      id: 0,
      char: 'A',
      glyphIndex: 0,
      targetX: 0,
      targetY: 0,
      colorR: 1,
      colorG: 0,
      colorB: 0,
      targetAlpha: 1,
      targetSize: 0.5,
      targetRotation: 0.4,
    });
    const baseParams = {
      targets: [background],
      glyphMasks: [emptyGlyph],
      widthNorm: 0.75,
      heightNorm: 1,
      backgroundColor: '#808080',
      longEdgePx: 16,
    };
    const empty = renderDiagnosticPortrait(baseParams);
    const bgLinear = parseHexToLinearRgb('#808080');
    const bgLum = linearRgbToLuminance(bgLinear.r, bgLinear.g, bgLinear.b);
    expect(empty.quadUnionPixels).toBeGreaterThan(0);
    expect(empty.inkMaskCoverage).toBe(0);
    expect(empty.effectiveInkCoverage).toBe(0);
    for (const lum of empty.luminance) expect(lum).toBeCloseTo(bgLum, 6);
    expectNoNonFinite(empty.luminance);

    const fullGlyph = makeMask('A', 2, 2, 255);
    const discarded = renderDiagnosticPortrait({
      ...baseParams,
      glyphMasks: [fullGlyph],
      targets: [{ ...background, targetAlpha: 0.001 }],
    });
    expect(discarded.quadUnionPixels).toBe(0);
    expect(discarded.inkMaskCoverage).toBe(0);
    expect(discarded.effectiveInkCoverage).toBe(0);

    const rotatedParams = {
      ...baseParams,
      glyphMasks: [fullGlyph],
      targets: [{ ...background, targetRotation: Math.PI / 4 }],
    };
    const runA = renderDiagnosticPortrait(rotatedParams);
    const runB = renderDiagnosticPortrait(rotatedParams);
    expect(runA.quadUnionPixels).toBeGreaterThan(0);
    expect(Array.from(runA.luminance)).toEqual(Array.from(runB.luminance));
    expect(Array.from(runA.effectiveCoverage)).toEqual(Array.from(runB.effectiveCoverage));
    expect(Array.from(runA.maskCoverage)).toEqual(Array.from(runB.maskCoverage));
  });

  it('effective ink coverage report: circle/quad/mask/effective/empty/placement efficiency', () => {
    const glyphA = makeMask('A', 2, 2, 255);
    const fullTarget = target({
      id: 0,
      char: 'A',
      glyphIndex: 0,
      targetX: 0,
      targetY: 0,
      colorR: 1,
      colorG: 1,
      colorB: 1,
      targetAlpha: 1,
      targetSize: 0.5,
      targetRotation: 0,
    });
    const raster = renderDiagnosticPortrait({
      targets: [fullTarget],
      glyphMasks: [glyphA],
      widthNorm: 0.75,
      heightNorm: 1,
      backgroundColor: '#000000',
      longEdgePx: 16,
    });
    const radius = computeEffectiveRadius(0.5, 1, 1);
    const expectedCircleShare = (Math.PI * radius * radius) / 0.75;
    const report = evaluateEffectiveInkCoverage({
      targets: [fullTarget],
      requestedTargetCount: 10,
      maxGlyphAspectRatio: 1,
      spacingFactor: 1,
      raster,
    });
    expect(report.requestedTargetCount).toBe(10);
    expect(report.actualTargetCount).toBe(1);
    expect(report.placementAttainment).toBeCloseTo(0.1, 12);
    expect(report.circleAreaShare).toBeCloseTo(expectedCircleShare, 12);
    expect(report.quadUnionAreaShare).toBeCloseTo(1 / 3, 12);
    expect(report.inkMaskCoverage).toBeCloseTo(1 / 3, 12);
    expect(report.effectiveInkCoverage).toBeCloseTo(1 / 3, 12);
    expect(report.emptyInsideCircleShare).toBeCloseTo(expectedCircleShare - 1 / 3, 12);
    expect(report.circleFillEfficiency).toBeCloseTo(1 / 3 / expectedCircleShare, 12);
    expect(report.effectiveToMaskInkRatio).toBeCloseTo(1, 12);
    expect(report.rasterWidth).toBe(12);
    expect(report.rasterHeight).toBe(16);
    expectNoNonFinite(report);

    const emptyRaster = renderDiagnosticPortrait({
      targets: [fullTarget],
      glyphMasks: [makeMask('A', 2, 2, 0)],
      widthNorm: 0.75,
      heightNorm: 1,
      backgroundColor: '#000000',
      longEdgePx: 16,
    });
    const emptyReport = evaluateEffectiveInkCoverage({
      targets: [fullTarget],
      requestedTargetCount: 0,
      maxGlyphAspectRatio: 1,
      spacingFactor: 1,
      raster: emptyRaster,
    });
    expect(emptyReport.placementAttainment).toBeNull();
    expect(emptyReport.circleFillEfficiency).toBe(0);
    expect(emptyReport.effectiveToMaskInkRatio).toBeNull();
    expect(emptyReport.emptyInsideCircleShare).toBeCloseTo(expectedCircleShare, 12);
    expectNoNonFinite(emptyReport);

    expect(() =>
      evaluateEffectiveInkCoverage({
        targets: [fullTarget],
        requestedTargetCount: 1,
        maxGlyphAspectRatio: 1,
        spacingFactor: 0.5,
        raster,
      }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateEffectiveInkCoverage({
        targets: [fullTarget],
        requestedTargetCount: -1,
        maxGlyphAspectRatio: 1,
        spacingFactor: 1,
        raster,
      }),
    ).toThrow(RangeError);
  });

  it('rejects invalid target/raster numeric inputs', () => {
    const glyphA = makeMask('A', 2, 2, 255);
    const baseTarget = target({
      id: 0,
      char: 'A',
      glyphIndex: 0,
      targetX: 0,
      targetY: 0,
      colorR: 1,
      colorG: 1,
      colorB: 1,
      targetAlpha: 1,
      targetSize: 0.5,
      targetRotation: 0,
    });
    const base = {
      targets: [baseTarget],
      glyphMasks: [glyphA],
      widthNorm: 0.75,
      heightNorm: 1,
      backgroundColor: '#000000',
      longEdgePx: 16,
    };
    expect(() =>
      renderDiagnosticPortrait({ ...base, targets: [{ ...baseTarget, char: 'B' }] }),
    ).toThrow(RangeError);
    expect(() => renderDiagnosticPortrait({ ...base, glyphMasks: [] })).toThrow(RangeError);
    expect(() =>
      renderDiagnosticPortrait({ ...base, targets: [{ ...baseTarget, targetX: Number.NaN }] }),
    ).toThrow(RangeError);
    expect(() =>
      renderDiagnosticPortrait({ ...base, targets: [{ ...baseTarget, targetSize: 0 }] }),
    ).toThrow(RangeError);
    expect(() =>
      renderDiagnosticPortrait({ ...base, targets: [{ ...baseTarget, colorR: -0.1 }] }),
    ).toThrow(RangeError);
    expect(() =>
      renderDiagnosticPortrait({ ...base, targets: [{ ...baseTarget, targetAlpha: 1.2 }] }),
    ).toThrow(RangeError);
    expect(() =>
      renderDiagnosticPortrait({
        ...base,
        targets: [{ ...baseTarget, targetRotation: Number.POSITIVE_INFINITY }],
      }),
    ).toThrow(RangeError);
    expect(() => renderDiagnosticPortrait({ ...base, longEdgePx: 0 })).toThrow(RangeError);
    expect(() => renderDiagnosticPortrait({ ...base, widthNorm: -0.75 })).toThrow(RangeError);
  });
});

describe('Phase 0 fidelity metrics — glyph-mass assignment diagnostics', () => {
  const masks = [makeMask('A', 1, 2, 255), makeMask('B', 2, 1, 255), makeMask('C', 2, 1, 128)];
  const glyphs = ['A', 'B', 'C'];
  const topLeft = pixelCenterCanonical(0, 0, 2, 2, 0.75, 1);
  const bottomRight = pixelCenterCanonical(1, 1, 2, 2, 0.75, 1);

  function assignmentInput(overrides: Partial<GlyphAssignmentInput> = {}): GlyphAssignmentInput {
    return {
      composition: composition(0.75, 1, glyphs, []),
      glyphMasks: masks,
      gridWidth: 2,
      gridHeight: 2,
      luminanceSmooth: [0.1, 0.3, 0.6, 0.9],
      saliency: [0.8, 0.4, 0.3, 0.2],
      minGlyphSize: 0.005,
      maxGlyphSize: 0.017,
      ...overrides,
    };
  }

  it('maps mass, luminance, saliency, shares and reading bands from actual assigned glyphs', () => {
    const comp = composition(0.75, 1, glyphs, [
      target({
        id: 0,
        char: 'B',
        glyphIndex: 1,
        targetX: topLeft.x,
        targetY: topLeft.y,
        colorR: 0.5,
        colorG: 0.5,
        colorB: 0.5,
        targetAlpha: 0.8,
        targetSize: 0.02,
        targetRotation: 0,
      }),
      target({
        id: 1,
        char: 'A',
        glyphIndex: 0,
        targetX: bottomRight.x,
        targetY: bottomRight.y,
        colorR: 0.5,
        colorG: 0.5,
        colorB: 0.5,
        targetAlpha: 0.4,
        targetSize: 0.02,
        targetRotation: 0,
      }),
    ]);
    const result = evaluateGlyphAssignment(assignmentInput({ composition: comp }));
    expect(result.valid).toBe(true);
    expect(result.assignedGlyphIdentityVerified).toBe(true);
    expect(result.actualTargetCount).toBe(2);
    expect(result.glyphCount).toBe(3);
    expect(result.glyphDistributions.map((d) => d.char)).toEqual(['A', 'B', 'C']);
    expect(result.glyphDistributions.map((d) => d.targetCount)).toEqual([1, 1, 0]);
    expect(result.glyphDistributions.map((d) => d.targetShare)).toEqual([0.5, 0.5, 0]);
    expect(result.minGlyphTargetShare).toBe(0);
    expect(result.maxGlyphTargetShare).toBe(0.5);
    expect(result.minGlyphInkMass).toBeCloseTo(0.5, 12);
    expect(result.maxGlyphInkMass).toBeCloseTo(2, 12);
    expect(result.glyphMassMaxToMinRatio).toBeCloseTo(4, 12);
    // Dark pixel gets heavy B; bright pixel gets light A => negative tone correlation.
    expect(result.pearsonMassVsLocalLuminance).toBeCloseTo(-1, 12);
    // High-saliency pixel gets heavy B; low-saliency gets light A => positive saliency correlation.
    expect(result.pearsonMassVsSaliency).toBeCloseTo(1, 12);
    expect(result.meanLocalLuminanceSmooth).toBeCloseTo(0.5, 12);
    expect(result.meanLocalSaliency).toBeCloseTo(0.5, 12);
    expect(result.readingBandHeightNorm).toBeCloseTo(0.015625, 12);
    expect(result.readingBandCount).toBe(2);
    expect(result.readingBands.map((band) => band.bandIndex)).toEqual([16, 48]);
    expect(result.readingBands.map((band) => band.targetCount)).toEqual([1, 1]);
    expect(result.readingBands[0]!.meanGlyphInkMass).toBeCloseTo(2, 12);
    expect(result.readingBands[1]!.meanGlyphInkMass).toBeCloseTo(0.5, 12);
    expect(result.readingBands[0]!.meanLocalLuminanceSmooth).toBeCloseTo(0.1, 12);
    expect(result.readingBands[1]!.meanLocalSaliency).toBeCloseTo(0.2, 12);
    expectNoNonFinite(result);
  });

  it('content-blind equal-mass round-robin gives null mass correlations (uniform shares)', () => {
    const equalMasks = [
      makeMask('A', 2, 1, 255),
      makeMask('B', 2, 1, 255),
      makeMask('C', 2, 1, 255),
    ];
    const positions = [topLeft, bottomRight];
    const comp = composition(
      0.75,
      1,
      ['A', 'B', 'C'],
      [
        target({
          id: 0,
          char: 'A',
          glyphIndex: 0,
          targetX: positions[0]!.x,
          targetY: positions[0]!.y,
          colorR: 0.5,
          colorG: 0.5,
          colorB: 0.5,
          targetAlpha: 0.9,
          targetSize: 0.02,
          targetRotation: 0,
        }),
        target({
          id: 1,
          char: 'B',
          glyphIndex: 1,
          targetX: positions[1]!.x,
          targetY: positions[1]!.y,
          colorR: 0.5,
          colorG: 0.5,
          colorB: 0.5,
          targetAlpha: 0.9,
          targetSize: 0.02,
          targetRotation: 0,
        }),
      ],
    );
    const result = evaluateGlyphAssignment(
      assignmentInput({ composition: comp, glyphMasks: equalMasks }),
    );
    expect(result.pearsonMassVsLocalLuminance).toBeNull();
    expect(result.pearsonMassVsSaliency).toBeNull();
    expect(result.glyphMassMaxToMinRatio).toBeCloseTo(1, 12);
    expect(result.glyphDistributions.map((d) => d.targetShare)).toEqual([0.5, 0.5, 0]);
    expectNoNonFinite(result);
  });

  it('handles no targets/empty glyphs and rejects identity/grid/numeric violations', () => {
    const emptyTargets = evaluateGlyphAssignment(assignmentInput());
    expect(emptyTargets.valid).toBe(false);
    expect(emptyTargets.reason).toBe('NO_TARGETS');
    expect(emptyTargets.pearsonMassVsLocalLuminance).toBeNull();
    expect(emptyTargets.pearsonMassVsSaliency).toBeNull();
    expect(emptyTargets.readingBands).toEqual([]);
    expect(emptyTargets.meanLocalLuminanceSmooth).toBeNull();
    expect(emptyTargets.glyphDistributions.map((d) => d.targetShare)).toEqual([0, 0, 0]);
    expect(emptyTargets.minGlyphTargetShare).toBe(0);
    expect(emptyTargets.maxGlyphTargetShare).toBe(0);
    expectNoNonFinite(emptyTargets);

    const noGlyphs = evaluateGlyphAssignment(
      assignmentInput({
        composition: composition(0.75, 1, [], []),
        glyphMasks: [],
      }),
    );
    expect(noGlyphs.glyphCount).toBe(0);
    expect(noGlyphs.minGlyphTargetShare).toBeNull();
    expect(noGlyphs.minGlyphInkMass).toBeNull();
    expect(noGlyphs.glyphMassMaxToMinRatio).toBeNull();
    expectNoNonFinite(noGlyphs);

    const targetAtCenter = target({
      id: 0,
      char: 'A',
      glyphIndex: 0,
      targetX: 0,
      targetY: 0,
      colorR: 0.5,
      colorG: 0.5,
      colorB: 0.5,
      targetAlpha: 0.9,
      targetSize: 0.02,
      targetRotation: 0,
    });
    expect(() =>
      evaluateGlyphAssignment(
        assignmentInput({
          composition: composition(0.75, 1, glyphs, [{ ...targetAtCenter, glyphIndex: 1 }]),
        }),
      ),
    ).toThrow(RangeError);
    expect(() =>
      evaluateGlyphAssignment(
        assignmentInput({
          composition: composition(0.75, 1, glyphs, [targetAtCenter]),
          glyphMasks: [masks[0]!, makeMask('X', 2, 1, 255), masks[2]!],
        }),
      ),
    ).toThrow(RangeError);
    expect(() =>
      evaluateGlyphAssignment(assignmentInput({ glyphMasks: [masks[0]!, masks[1]!] })),
    ).toThrow(RangeError);
    expect(() => evaluateGlyphAssignment(assignmentInput({ luminanceSmooth: [0.1, 0.2] }))).toThrow(
      RangeError,
    );
    expect(() =>
      evaluateGlyphAssignment(assignmentInput({ saliency: [0.1, Number.NaN, 0.3, 0.4] })),
    ).toThrow(RangeError);
    expect(() => evaluateGlyphAssignment(assignmentInput({ gridWidth: 0 }))).toThrow(RangeError);
    expect(() => evaluateGlyphAssignment(assignmentInput({ minGlyphSize: 0 }))).toThrow(RangeError);
    expect(() =>
      evaluateGlyphAssignment(
        assignmentInput({
          composition: composition(0.75, 1, glyphs, [{ ...targetAtCenter, targetX: 0.9 }]),
        }),
      ),
    ).toThrow(RangeError);
  });
});

function makeUniformGreySource(size = 8): ColourAlphaSourceInput {
  const bytes = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    bytes[i * 4] = 128;
    bytes[i * 4 + 1] = 128;
    bytes[i * 4 + 2] = 128;
    bytes[i * 4 + 3] = 255;
  }
  const lin = srgbByteToLinear(128);
  const lum = linearRgbToLuminance(lin, lin, lin);
  return {
    width: size,
    height: size,
    luminance: new Float32Array(size * size).fill(lum),
    alphaMask: new Float32Array(size * size).fill(1),
    rgbaPixels: bytes,
    backgroundColor: '#07080B',
  };
}

function colorTarget(
  id: number,
  char: string,
  glyphIndex: number,
  px: number,
  py: number,
  gridW: number,
  gridH: number,
  color: readonly [number, number, number],
  alpha: number,
  size = 0.02,
): CharacterTarget {
  const center = pixelCenterCanonical(px, py, gridW, gridH, 0.75, 1);
  return target({
    id,
    char,
    glyphIndex,
    targetX: center.x,
    targetY: center.y,
    colorR: color[0],
    colorG: color[1],
    colorB: color[2],
    targetAlpha: alpha,
    targetSize: size,
    targetRotation: 0,
  });
}

describe('Phase 0 fidelity metrics — colour and alpha diagnostics', () => {
  const glyphA = makeMask('A', 2, 1, 255);
  const glyphsA = ['A'];

  it('neutral uniform source: ratios = 1, zero bias, exact alpha percentiles', () => {
    const source = makeUniformGreySource(8);
    const comp = composition(0.75, 1, glyphsA, [
      colorTarget(0, 'A', 0, 3, 3, 8, 8, [128 / 255, 128 / 255, 128 / 255], 0.5),
      colorTarget(1, 'A', 0, 4, 3, 8, 8, [128 / 255, 128 / 255, 128 / 255], 1),
    ]);
    const result = evaluateColourAndAlpha({ composition: comp, glyphMasks: [glyphA], source });
    const lin = linearRgbToLuminance(
      srgbNormToLinear(128 / 255),
      srgbNormToLinear(128 / 255),
      srgbNormToLinear(128 / 255),
    );
    expect(result.valid).toBe(true);
    expect(result.reason).toBe('OK');
    expect(result.targetCount).toBe(2);
    expect(result.opaqueSourcePixelShare).toBe(1);
    expect(result.inkAreaWeightTotal).toBeCloseTo(2 * (0.02 * 0.02 * 2), 12);
    expect(result.inkWeightedOutputsValid).toBe(true);
    expect(result.meanSourceLinearLuminance).toBeCloseTo(lin, 8);
    expect(result.meanOutputLinearLuminance).toBeCloseTo(lin, 8);
    expect(result.outputToSourceLuminanceRatio).toBeCloseTo(1, 8);
    expect(result.sampledSourceInkWeightedLinearLuminance).toBeCloseTo(lin, 8);
    expect(result.outputToSampledSourceLuminanceRatio).toBeCloseTo(1, 8);
    expect(result.emittedMeanLinearR).toBeCloseTo(lin, 8);
    expect(result.sampledSourceMeanLinearR).toBeCloseTo(lin, 8);
    expect(result.channelBiasR).toBeCloseTo(0, 8);
    expect(result.channelBiasG).toBeCloseTo(0, 8);
    expect(result.channelBiasB).toBeCloseTo(0, 8);
    expect(result.highlightClippingShare).toBe(0);
    expect(result.highlightClippingTargetCount).toBe(0);
    expect(result.shadowTargetCount).toBe(0);
    expect(result.midtoneTargetCount).toBe(2);
    expect(result.highlightTargetCount).toBe(0);
    expect(result.shadowLuminanceRatio).toBeNull();
    expect(result.midtoneLuminanceRatio).toBeCloseTo(1, 8);
    expect(result.highlightLuminanceRatio).toBeNull();
    expect(result.alphaMin).toBeCloseTo(0.5, 12);
    expect(result.alphaP05).toBeCloseTo(0.525, 12);
    expect(result.alphaMedian).toBeCloseTo(0.75, 12);
    expect(result.alphaP95).toBeCloseTo(0.975, 12);
    expect(result.alphaP99).toBeCloseTo(0.995, 12);
    expect(result.meanTargetAlpha).toBeCloseTo(0.75, 12);
    expect(result.targetAlphaShareAtLeast099).toBeCloseTo(0.5, 12);
    expect(result.pearsonAlphaVsSampledSourceLuminance).toBeNull();
    expectNoNonFinite(result);
  });

  it('two-tone source: bucket ratios, alpha/luminance correlation and clipping threshold', () => {
    const size = 16;
    const bytes = new Uint8ClampedArray(size * size * 4);
    const darkLin = srgbNormToLinear(32 / 255);
    const brightLin = srgbNormToLinear(240 / 255);
    const luminance = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const v = x < 8 ? 32 : 240;
        const base = (y * size + x) * 4;
        bytes[base] = v;
        bytes[base + 1] = v;
        bytes[base + 2] = v;
        bytes[base + 3] = 255;
        luminance[y * size + x] = x < 8 ? darkLin : brightLin;
      }
    }
    const source: ColourAlphaSourceInput = {
      width: size,
      height: size,
      luminance,
      alphaMask: new Float32Array(size * size).fill(1),
      rgbaPixels: bytes,
      backgroundColor: '#07080B',
    };
    const comp = composition(0.75, 1, glyphsA, [
      colorTarget(0, 'A', 0, 3, 8, size, size, [32 / 255, 32 / 255, 32 / 255], 0.4, 0.01),
      colorTarget(1, 'A', 0, 11, 8, size, size, [240 / 255, 240 / 255, 240 / 255], 0.8, 0.01),
    ]);
    const result = evaluateColourAndAlpha({ composition: comp, glyphMasks: [glyphA], source });
    const darkLum = linearRgbToLuminance(darkLin, darkLin, darkLin);
    const brightLum = linearRgbToLuminance(brightLin, brightLin, brightLin);
    const mean = (darkLum + brightLum) / 2;
    expect(result.valid).toBe(true);
    expect(result.meanSourceLinearLuminance).toBeCloseTo(mean, 6);
    expect(result.meanOutputLinearLuminance).toBeCloseTo(mean, 6);
    expect(result.outputToSourceLuminanceRatio).toBeCloseTo(1, 6);
    expect(result.sampledSourceInkWeightedLinearLuminance).toBeCloseTo(mean, 6);
    expect(result.outputToSampledSourceLuminanceRatio).toBeCloseTo(1, 6);
    expect(result.channelBiasR).toBeCloseTo(0, 6);
    expect(result.shadowTargetCount).toBe(1);
    expect(result.midtoneTargetCount).toBe(0);
    expect(result.highlightTargetCount).toBe(1);
    expect(result.shadowLuminanceRatio).toBeCloseTo(1, 6);
    expect(result.midtoneLuminanceRatio).toBeNull();
    expect(result.highlightLuminanceRatio).toBeCloseTo(1, 6);
    expect(result.highlightClippingShare).toBe(0);
    expect(result.alphaMin).toBeCloseTo(0.4, 12);
    expect(result.alphaP05).toBeCloseTo(0.42, 12);
    expect(result.alphaMedian).toBeCloseTo(0.6, 12);
    expect(result.alphaP95).toBeCloseTo(0.78, 12);
    expect(result.alphaP99).toBeCloseTo(0.796, 12);
    expect(result.meanTargetAlpha).toBeCloseTo(0.6, 12);
    expect(result.targetAlphaShareAtLeast099).toBe(0);
    expect(result.pearsonAlphaVsSampledSourceLuminance).toBeCloseTo(1, 10);

    // Highlight clipping threshold uses any sRGB target channel >= 1 - 1e-6.
    const clipComp = composition(0.75, 1, glyphsA, [
      colorTarget(0, 'A', 0, 3, 3, 8, 8, [1, 0.4, 0.4], 0.5),
      colorTarget(1, 'A', 0, 4, 3, 8, 8, [1 - 5e-7, 0.4, 0.4], 0.5),
      colorTarget(2, 'A', 0, 5, 3, 8, 8, [1 - 2e-6, 0.4, 0.4], 0.5),
    ]);
    const clipResult = evaluateColourAndAlpha({
      composition: clipComp,
      glyphMasks: [glyphA],
      source: makeUniformGreySource(8),
    });
    expect(clipResult.valid).toBe(true);
    expect(clipResult.highlightClippingTargetCount).toBe(2);
    expect(clipResult.highlightClippingShare).toBeCloseTo(2 / 3, 12);
    expectNoNonFinite(clipResult);
  });

  it('fully transparent / sub-threshold source and no-targets are invalid with all-null stats', () => {
    const source = makeUniformGreySource(4);
    const transparent: ColourAlphaSourceInput = {
      ...source,
      luminance: new Float32Array(16),
      alphaMask: new Float32Array(16),
      rgbaPixels: new Uint8ClampedArray(16 * 4),
    };
    const comp = composition(0.75, 1, glyphsA, [
      colorTarget(0, 'A', 0, 1, 1, 4, 4, [0.5, 0.5, 0.5], 0.8),
    ]);
    const invalid = evaluateColourAndAlpha({
      composition: comp,
      glyphMasks: [glyphA],
      source: transparent,
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.reason).toBe('NO_OPAQUE_SOURCE_PIXELS');
    expect(invalid.opaqueSourcePixelShare).toBe(0);
    expect(invalid.targetCount).toBe(1);
    for (const [key, value] of Object.entries(invalid)) {
      if (
        typeof value === 'number' &&
        !['targetCount', 'opaqueSourcePixelShare', 'inkAreaWeightTotal'].includes(key)
      ) {
        expect(value, key).toBeNull();
      }
    }
    expectNoNonFinite(invalid);

    const subThreshold: ColourAlphaSourceInput = {
      ...makeUniformGreySource(4),
      alphaMask: new Float32Array(16).fill(0.04),
    };
    const sub = evaluateColourAndAlpha({
      composition: comp,
      glyphMasks: [glyphA],
      source: subThreshold,
    });
    expect(sub.valid).toBe(false);
    expect(sub.reason).toBe('NO_OPAQUE_SOURCE_PIXELS');

    const noTargets = evaluateColourAndAlpha({
      composition: composition(0.75, 1, glyphsA, []),
      glyphMasks: [glyphA],
      source: makeUniformGreySource(4),
    });
    expect(noTargets.valid).toBe(false);
    expect(noTargets.reason).toBe('NO_TARGETS');
    expect(noTargets.opaqueSourcePixelShare).toBe(1);
    expect(noTargets.meanSourceLinearLuminance).toBeNull();
    expect(noTargets.alphaMedian).toBeNull();
    expectNoNonFinite(noTargets);
  });

  it('empty ink mask keeps safe color/alpha stats with null weighted outputs; invalid inputs throw', () => {
    const emptyGlyph = makeMask('A', 2, 1, 0);
    const comp = composition(0.75, 1, glyphsA, [
      colorTarget(0, 'A', 0, 3, 3, 8, 8, [0.6, 0.6, 0.6], 0.5),
      colorTarget(1, 'A', 0, 4, 3, 8, 8, [0.7, 0.7, 0.7], 0.9),
    ]);
    const result = evaluateColourAndAlpha({
      composition: comp,
      glyphMasks: [emptyGlyph],
      source: makeUniformGreySource(8),
    });
    expect(result.valid).toBe(true);
    expect(result.inkAreaWeightTotal).toBe(0);
    expect(result.inkWeightedOutputsValid).toBe(false);
    expect(result.meanSourceLinearLuminance).not.toBeNull();
    expect(result.meanOutputLinearLuminance).toBeNull();
    expect(result.outputToSourceLuminanceRatio).toBeNull();
    expect(result.sampledSourceInkWeightedLinearLuminance).toBeNull();
    expect(result.outputToSampledSourceLuminanceRatio).toBeNull();
    expect(result.channelBiasR).toBeNull();
    expect(result.emittedMeanLinearR).toBeNull();
    expect(result.sampledSourceMeanLinearR).toBeNull();
    expect(result.shadowLuminanceRatio).toBeNull();
    expect(result.midtoneLuminanceRatio).toBeNull();
    expect(result.highlightLuminanceRatio).toBeNull();
    expect(result.midtoneTargetCount).toBe(2);
    expect(result.highlightClippingShare).toBe(0);
    expect(result.alphaMedian).toBeCloseTo(0.7, 12);
    expect(result.meanTargetAlpha).toBeCloseTo(0.7, 12);
    expectNoNonFinite(result);

    const source = makeUniformGreySource(8);
    const maskList = [glyphA];
    const badColor = composition(0.75, 1, glyphsA, [
      colorTarget(0, 'A', 0, 3, 3, 8, 8, [Number.NaN, 0.5, 0.5], 0.5),
    ]);
    expect(() =>
      evaluateColourAndAlpha({ composition: badColor, glyphMasks: maskList, source }),
    ).toThrow(RangeError);
    const badAlpha = composition(0.75, 1, glyphsA, [
      colorTarget(0, 'A', 0, 3, 3, 8, 8, [0.5, 0.5, 0.5], 1.5),
    ]);
    expect(() =>
      evaluateColourAndAlpha({ composition: badAlpha, glyphMasks: maskList, source }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateColourAndAlpha({
        composition: comp,
        glyphMasks: maskList,
        source: { ...source, alphaMask: new Float32Array(64).fill(1.2) },
      }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateColourAndAlpha({
        composition: comp,
        glyphMasks: maskList,
        source: { ...source, luminance: new Float32Array(64).fill(Number.NaN) },
      }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateColourAndAlpha({
        composition: comp,
        glyphMasks: maskList,
        source: { ...source, rgbaPixels: new Uint8ClampedArray(10) },
      }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateColourAndAlpha({
        composition: comp,
        glyphMasks: maskList,
        source: { ...source, rgbaPixels: new Uint8Array(64 * 4) as unknown as Uint8ClampedArray },
      }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateColourAndAlpha({
        composition: composition(0.75, 1, ['A', 'B'], []),
        glyphMasks: [glyphA, makeMask('X', 2, 1, 255)],
        source,
      }),
    ).toThrow(RangeError);
  });
});

function makeSyntheticSource(size = 16): FidelitySourceAnalysis {
  const bytes = new Uint8ClampedArray(size * size * 4);
  const luminance = new Float32Array(size * size);
  const saliency = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      const r = (x * 13 + y * 7 + 20) % 256;
      const g = (x * 5 + y * 17 + 50) % 256;
      const b = (x * 11 + y * 3 + 90) % 256;
      bytes[i * 4] = r;
      bytes[i * 4 + 1] = g;
      bytes[i * 4 + 2] = b;
      bytes[i * 4 + 3] = 255;
      luminance[i] = linearRgbToLuminance(
        srgbByteToLinear(r),
        srgbByteToLinear(g),
        srgbByteToLinear(b),
      );
      saliency[i] = ((x * 5 + y * 3) % 17) / 16;
    }
  }
  return {
    width: size,
    height: size,
    luminance,
    luminanceSmooth: Float32Array.from(luminance),
    saliency,
    alphaMask: new Float32Array(size * size).fill(1),
    rgbaPixels: bytes,
  };
}

describe('Phase 0 fidelity metrics — isolated top-level case evaluator', () => {
  const source = makeSyntheticSource(16);
  const masks = [makeMask('A', 2, 2, 255)];
  const targetA = colorTarget(0, 'A', 0, 4, 4, 16, 16, [0.5, 0.25, 0.75], 0.8, 0.05);
  const targetB = colorTarget(1, 'A', 0, 10, 10, 16, 16, [0.2, 0.6, 0.4], 0.6, 0.05);
  const comp = composition(0.75, 1, ['A'], [targetA, targetB]);
  const baseInput = {
    composition: comp,
    source,
    glyphMasks: masks,
    requestedTargetCount: 5,
    maxGlyphAspectRatio: 1,
    spacingFactor: 1,
    minGlyphSize: 0.005,
    maxGlyphSize: 0.017,
    backgroundColor: '#07080B',
    subjectBoxes: [makeBox('synthetic-face', 0.2, 0.2, 0.5, 0.5)],
    rasterLongEdgePx: 64,
  };

  it('produces complete deterministic results with repeatable diagnostic inputs', () => {
    const first = evaluatePortraitFidelityCase(baseInput);
    const second = evaluatePortraitFidelityCase(baseInput);
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expectNoNonFinite(first);

    expect(first.schemaVersion).toBe(1);
    expect(first.targetSummary).toEqual({
      requestedTargetCount: 5,
      actualTargetCount: 2,
      placementAttainment: 0.4,
      uniqueGraphemeCount: 1,
    });
    expect(first.sourceOpaquePixelShare).toBe(1);
    expect(first.fidelityComparisonsMeaningful).toBe(true);
    expect(first.luminanceComparisons.map((c) => c.resolution)).toEqual([8, 32, 64, 128]);
    expect(first.inkWeightedComparisons.map((c) => c.resolution)).toEqual([64, 128]);
    expect(first.detailRetention.map((c) => c.resolution)).toEqual([128, 256, 512]);
    expect(first.detailRetention.every((entry) => entry.sourceHighPassRms !== null)).toBe(true);
    expect(first.subjectRegions).toHaveLength(1);
    expect(first.subjectRegions[0]!.id).toBe('synthetic-face');
    expect(first.subjectRegions[0]!.inBounds).toBe(true);
    expect(first.subjectRegions[0]!.pixelCount).toBeGreaterThan(0);
    expect(first.effectiveCoverage.requestedTargetCount).toBe(5);
    expect(first.effectiveCoverage.actualTargetCount).toBe(2);
    expect(first.effectiveCoverage.placementAttainment).toBeCloseTo(0.4, 12);
    expect(first.effectiveCoverage.rasterWidth).toBe(48);
    expect(first.effectiveCoverage.rasterHeight).toBe(64);
    expect(first.effectiveCoverage.quadUnionAreaShare).toBeGreaterThan(0);
    expect(first.effectiveCoverage.inkMaskCoverage).toBeGreaterThan(0);
    expect(first.effectiveCoverage.effectiveInkCoverage).toBeGreaterThan(0);
    expect(first.glyphAssignment.valid).toBe(true);
    expect(first.glyphAssignment.actualTargetCount).toBe(2);
    expect(first.glyphAssignment.glyphDistributions[0]!.targetShare).toBe(1);
    expect(first.colourAlpha.valid).toBe(true);
    expect(first.colourAlpha.targetCount).toBe(2);
    expect(first.colourAlpha.opaqueSourcePixelShare).toBe(1);
    expect(first.diagnosticRaster).toMatchObject({
      width: 48,
      height: 64,
      longEdgePx: 64,
      widthNorm: 0.75,
      heightNorm: 1,
      backgroundHex: '#07080B',
      retainedBytes: 48 * 64 * 12,
      transientPeakBytes: 48 * 64 * 25,
    });

    // Different seed of target geometry changes diagnostic raster results deterministically.
    const movedComp = composition(
      0.75,
      1,
      ['A'],
      [{ ...targetA, targetX: targetA.targetX + 0.02 }, targetB],
    );
    const moved = evaluatePortraitFidelityCase({ ...baseInput, composition: movedComp });
    expect(JSON.stringify(moved)).not.toBe(JSON.stringify(first));
  }, 20_000);

  it('fully transparent source is marked non-meaningful with null comparisons', () => {
    const transparentSource: FidelitySourceAnalysis = {
      ...source,
      luminance: new Float32Array(source.width * source.height),
      luminanceSmooth: new Float32Array(source.width * source.height),
      alphaMask: new Float32Array(source.width * source.height),
      rgbaPixels: new Uint8ClampedArray(source.width * source.height * 4),
    };
    const result = evaluatePortraitFidelityCase({ ...baseInput, source: transparentSource });
    expect(result.sourceOpaquePixelShare).toBe(0);
    expect(result.fidelityComparisonsMeaningful).toBe(false);
    for (const entry of result.luminanceComparisons) {
      expect(entry.pearson).toBeNull();
      expect(entry.cosine).toBeNull();
      expect(entry.mae).toBeNull();
      expect(entry.rmse).toBeNull();
    }
    for (const entry of result.inkWeightedComparisons) {
      expect(entry.valid).toBe(false);
      expect(entry.reason).toBe('NO_OPAQUE_SOURCE_PIXELS');
      expect(entry.pearson).toBeNull();
      expect(entry.cosine).toBeNull();
    }
    for (const entry of result.detailRetention) {
      expect(entry.valid).toBe(false);
      expect(entry.reason).toBe('NO_OPAQUE_SOURCE_PIXELS');
      expect(entry.highPassRetentionRatio).toBeNull();
    }
    expect(result.colourAlpha.valid).toBe(false);
    expect(result.colourAlpha.reason).toBe('NO_OPAQUE_SOURCE_PIXELS');
    expect(result.colourAlpha.meanSourceLinearLuminance).toBeNull();
    expectNoNonFinite(result);
  });

  it('rejects invalid arguments with RangeError', () => {
    expect(() => evaluatePortraitFidelityCase({ ...baseInput, spacingFactor: 0.5 })).toThrow(
      RangeError,
    );
    expect(() => evaluatePortraitFidelityCase({ ...baseInput, requestedTargetCount: -1 })).toThrow(
      RangeError,
    );
    expect(() => evaluatePortraitFidelityCase({ ...baseInput, rasterLongEdgePx: 0 })).toThrow(
      RangeError,
    );
    expect(() => evaluatePortraitFidelityCase({ ...baseInput, maxGlyphAspectRatio: 0 })).toThrow(
      RangeError,
    );
    expect(() =>
      evaluatePortraitFidelityCase({
        ...baseInput,
        subjectBoxes: [makeBox('bad', 0.2, 0.2, 0, 0.3)],
      }),
    ).toThrow(RangeError);
    expect(() =>
      evaluatePortraitFidelityCase({
        ...baseInput,
        source: { ...source, saliency: new Float32Array(source.saliency.length).fill(Number.NaN) },
      }),
    ).toThrow(RangeError);
  });
});
