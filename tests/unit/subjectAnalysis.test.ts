import { describe, expect, it } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import {
  buildSubjectAnalysis,
  buildSubjectAnalysisCacheKey,
  computeSubjectAllocationMultiplier,
  type SubjectSignalGrids,
} from '../../src/engine/portrait/subjectAnalysis';
import { validateSubjectWeightMap } from '../../src/engine/portrait/subjectWeightMap';

function makePortraitRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ny = (y / (h - 1)) * 2 - 1;
    for (let x = 0; x < w; x += 1) {
      const nx = (x / (w - 1)) * 2 - 1;
      const base = (y * w + x) * 4;
      // Uniform bright window, top-left quadrant (flat: no internal structure).
      const inWindow = nx > -0.85 && nx < -0.3 && ny > -0.9 && ny < -0.45;
      const inFace = Math.hypot(nx * 1.35, ny * 1.05) < 0.62;
      const inHair = Math.hypot(nx * 1.3, (ny + 0.25) * 1.0) < 0.72 && ny < -0.1 && !inFace;
      const inLeftEye = Math.hypot(nx + 0.18, ny + 0.16) < 0.09;
      const inRightEye = Math.hypot(nx - 0.18, ny + 0.16) < 0.09;
      let r = 16;
      let g = 17;
      let b = 22;
      if (inWindow) {
        r = 238;
        g = 240;
        b = 244;
      } else if (inLeftEye || inRightEye) {
        r = 24;
        g = 20;
        b = 18;
      } else if (inFace) {
        r = 218;
        g = 170;
        b = 144;
      } else if (inHair) {
        r = 38;
        g = 30;
        b = 26;
      }
      rgba[base] = r;
      rgba[base + 1] = g;
      rgba[base + 2] = b;
      rgba[base + 3] = 255;
    }
  }
  return rgba;
}

function regionMean(
  data: Float32Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  let sum = 0;
  let count = 0;
  for (let y = Math.floor(y0); y < Math.ceil(y1); y += 1) {
    for (let x = Math.floor(x0); x < Math.ceil(x1); x += 1) {
      sum += data[y * width + x] as number;
      count += 1;
    }
  }
  return count === 0 ? 0 : sum / count;
}

describe('Subject analysis builder (existing signals only)', () => {
  it('produces a valid normalized map favouring structured portrait regions over a flat bright window', async () => {
    const w = 96;
    const h = 128;
    const { grids } = await analyzeImagePixels(makePortraitRgba(w, h), w, h, {
      backgroundColor: '#101116',
      subjectFocusBias: 0.25,
    });
    const result = buildSubjectAnalysis(grids);
    expect(() => validateSubjectWeightMap(result.map)).not.toThrow();
    expect(result.map.width).toBe(w);
    expect(result.map.height).toBe(h);
    expect(result.version).toBe(1);
    expect(result.stats.evidenceP95).toBeGreaterThan(0.06);
    expect(result.confidence).toBeGreaterThan(0.25);
    expect(result.reliable).toBe(true);
    expect(result.neutralFallback).toBe(false);
    expect(result.stats.mean).toBeGreaterThanOrEqual(0);
    expect(result.stats.mean).toBeLessThanOrEqual(1);

    // Face-centre region (nx,ny in [-0.2,0.2]^2) vs window interior (inset from its border).
    const faceMean = regionMean(result.map.data, w, w * 0.4, h * 0.35, w * 0.6, h * 0.55);
    const windowMean = regionMean(result.map.data, w, w * 0.14, h * 0.14, w * 0.3, h * 0.24);
    expect(faceMean).toBeGreaterThan(windowMean);
  });

  it('is deterministic: identical grids produce identical maps', async () => {
    const w = 96;
    const h = 128;
    const { grids } = await analyzeImagePixels(makePortraitRgba(w, h), w, h, {
      backgroundColor: '#101116',
      subjectFocusBias: 0.25,
    });
    const first = buildSubjectAnalysis(grids);
    const second = buildSubjectAnalysis(grids);
    expect(second.confidence).toBe(first.confidence);
    expect(second.map.data).toEqual(first.map.data);
  });

  it('falls back to a neutral uniform map on flat images (weak evidence)', async () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = 128;
      rgba[i * 4 + 1] = 128;
      rgba[i * 4 + 2] = 128;
      rgba[i * 4 + 3] = 255;
    }
    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: '#808080',
      subjectFocusBias: 0.25,
    });
    const result = buildSubjectAnalysis(grids);
    expect(result.neutralFallback).toBe(true);
    expect(result.reliable).toBe(false);
    expect(result.confidence).toBeLessThan(0.25);
    expect([...new Set(result.map.data)]).toEqual([0.5]);
    expect(result.stats.standardDeviation).toBe(0);
  });

  it('does not let a single isolated noisy pixel create extreme weights', async () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = 120;
      rgba[i * 4 + 1] = 120;
      rgba[i * 4 + 2] = 120;
      rgba[i * 4 + 3] = 255;
    }
    const center = (32 * w + 32) * 4;
    rgba[center] = 0;
    rgba[center + 1] = 0;
    rgba[center + 2] = 0;
    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: '#787878',
      subjectFocusBias: 0.25,
    });
    const result = buildSubjectAnalysis(grids);
    // A lone pixel cannot move the opaque-evidence p95: weak evidence => neutral.
    expect(result.neutralFallback).toBe(true);
    expect(result.stats.max).toBeLessThanOrEqual(0.5);
  });

  it('handles fully transparent input consistently (no opaque evidence, no NaN)', async () => {
    const w = 48;
    const h = 48;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = 240;
      rgba[i * 4 + 1] = 200;
      rgba[i * 4 + 2] = 160;
      rgba[i * 4 + 3] = 0;
    }
    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });
    const result = buildSubjectAnalysis(grids);
    expect(result.stats.opaquePixelShare).toBe(0);
    expect(result.neutralFallback).toBe(true);
    expect(Number.isFinite(result.stats.mean)).toBe(true);
    expect(() => validateSubjectWeightMap(result.map)).not.toThrow();
  });

  it('rejects invalid signal grids safely', () => {
    const base: SubjectSignalGrids = {
      width: 2,
      height: 2,
      edgeMagnitude: new Float32Array([0, 0.5, 0.2, 0]),
      localContrast: new Float32Array(4),
      dog: new Float32Array(4),
      alphaMask: new Float32Array([1, 1, 1, 1]),
    };
    expect(() => buildSubjectAnalysis(base)).not.toThrow();
    expect(() => buildSubjectAnalysis({ ...base, edgeMagnitude: new Float32Array(3) })).toThrow(
      RangeError,
    );
    const withNaN: SubjectSignalGrids = {
      ...base,
      dog: new Float32Array([0, Number.NaN, 0, 0]),
    };
    expect(() => buildSubjectAnalysis(withNaN)).toThrow(RangeError);
    expect(() => buildSubjectAnalysis({ ...base, width: 0 })).toThrow(RangeError);
    expect(() => buildSubjectAnalysis({ ...base, height: 1.5 })).toThrow(RangeError);
  });
});

describe('subject allocation multiplier', () => {
  it('is exactly neutral at weight 0.5 or zero confidence', () => {
    expect(computeSubjectAllocationMultiplier(0.5, 1)).toBe(1);
    expect(computeSubjectAllocationMultiplier(1, 0)).toBe(1);
    expect(computeSubjectAllocationMultiplier(0, 0)).toBe(1);
  });

  it('is bounded to [0.55, 1.45] at full confidence', () => {
    expect(computeSubjectAllocationMultiplier(1, 1)).toBeCloseTo(1.45, 6);
    expect(computeSubjectAllocationMultiplier(0, 1)).toBeCloseTo(0.55, 6);
    expect(computeSubjectAllocationMultiplier(0.75, 0.5)).toBeCloseTo(1.1125, 6);
    expect(computeSubjectAllocationMultiplier(2, 2)).toBeCloseTo(1.45, 6);
  });

  it('rejects non-finite inputs', () => {
    expect(() => computeSubjectAllocationMultiplier(Number.NaN, 1)).toThrow(RangeError);
    expect(() => computeSubjectAllocationMultiplier(0.5, Infinity)).toThrow(RangeError);
  });
});

describe('subject cache key', () => {
  it('is stable for identical content and differs for content or dimensions', () => {
    const a = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]);
    const b = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]);
    const different = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 7, 255]);
    const keyA = buildSubjectAnalysisCacheKey({ width: 2, height: 1, rgbaPixels: a });
    expect(buildSubjectAnalysisCacheKey({ width: 2, height: 1, rgbaPixels: b })).toBe(keyA);
    expect(buildSubjectAnalysisCacheKey({ width: 2, height: 1, rgbaPixels: different })).not.toBe(
      keyA,
    );
    expect(buildSubjectAnalysisCacheKey({ width: 1, height: 2, rgbaPixels: a })).not.toBe(keyA);
    expect(keyA.startsWith('subject-v1:')).toBe(true);
  });

  it('rejects malformed inputs', () => {
    expect(() =>
      buildSubjectAnalysisCacheKey({ width: 2, height: 1, rgbaPixels: new Uint8ClampedArray(4) }),
    ).toThrow(RangeError);
    expect(() =>
      buildSubjectAnalysisCacheKey({ width: 0, height: 1, rgbaPixels: new Uint8ClampedArray(0) }),
    ).toThrow(RangeError);
  });
});
