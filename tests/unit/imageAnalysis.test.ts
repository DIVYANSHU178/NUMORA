import { describe, expect, it } from 'vitest';
import {
  linearRgbToLuminance,
  linearToSrgbNorm,
  parseHexToLinearRgb,
  srgbByteToLinear,
  srgbNormToLinear,
} from '../../src/engine/image/colorMath';
import {
  analyzeImagePixels,
  applySeparableGaussianBlur,
  buildGaussianKernel,
  computeLinearLuminanceAndAlpha,
  computePercentileQuantile,
  computePercentileQuantileAsync,
} from '../../src/engine/image/imageAnalysis';
import {
  computeAnalysisDimensions,
  cropAndResizeRgbaBuffer,
} from '../../src/engine/image/imagePreprocess';

function makeSolidRgba(
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): Uint8ClampedArray {
  const arr = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    arr[i * 4] = r;
    arr[i * 4 + 1] = g;
    arr[i * 4 + 2] = b;
    arr[i * 4 + 3] = a;
  }
  return arr;
}

describe('Phase 3 colour math, preprocessing, and CV edge analysis', () => {
  it('implements exact IEC 61966-2-1 sRGB <-> linear RGB conversions and Rec. 709 luminance', () => {
    expect(srgbNormToLinear(0)).toBe(0);
    expect(srgbNormToLinear(1)).toBeCloseTo(1, 6);
    expect(srgbNormToLinear(0.03)).toBeCloseTo(0.03 / 12.92, 6);
    expect(srgbNormToLinear(0.5)).toBeCloseTo(Math.pow((0.5 + 0.055) / 1.055, 2.4), 6);

    for (let u8 = 0; u8 <= 255; u8 += 17) {
      const lin = srgbByteToLinear(u8);
      const rt = linearToSrgbNorm(lin);
      expect(Math.abs(rt - u8 / 255)).toBeLessThan(1e-5);
    }

    const lBlack = linearRgbToLuminance(0, 0, 0);
    const lWhite = linearRgbToLuminance(1, 1, 1);
    const lRed = linearRgbToLuminance(1, 0, 0);
    const lGreen = linearRgbToLuminance(0, 1, 0);
    const lBlue = linearRgbToLuminance(0, 0, 1);

    expect(lBlack).toBe(0);
    expect(lWhite).toBe(1);
    expect(lGreen).toBeGreaterThan(lRed);
    expect(lRed).toBeGreaterThan(lBlue);
    expect(parseHexToLinearRgb('#07080B').b).toBeGreaterThan(parseHexToLinearRgb('#07080B').r);
  });

  it('validates analysis dimensions, crop geometry, aspect preservation, and invalid sizes', () => {
    const dLandscape = computeAnalysisDimensions(
      1920,
      1080,
      { x: 0, y: 0, width: 1, height: 1 },
      512,
    );
    expect(dLandscape.analysisWidth).toBe(512);
    expect(dLandscape.analysisHeight).toBe(288);

    const dPortrait = computeAnalysisDimensions(
      1200,
      1800,
      { x: 0, y: 0, width: 1, height: 1 },
      640,
    );
    expect(dPortrait.analysisHeight).toBe(640);
    expect(dPortrait.analysisWidth).toBe(427);

    const dWide = computeAnalysisDimensions(3060, 273, { x: 0, y: 0, width: 1, height: 1 }, 512);
    expect(dWide.analysisWidth).toBe(512);
    expect(dWide.analysisHeight).toBe(Math.max(1, Math.round(512 * (273 / 3060))));

    const dTall = computeAnalysisDimensions(106, 2426, { x: 0, y: 0, width: 1, height: 1 }, 512);
    expect(dTall.analysisHeight).toBe(512);
    expect(dTall.analysisWidth).toBe(Math.max(1, Math.round(512 * (106 / 2426))));

    const src = makeSolidRgba(100, 80, 128, 64, 32, 255);
    const cropped = cropAndResizeRgbaBuffer(
      src,
      100,
      80,
      { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
      384,
    );
    expect(cropped.width).toBe(384);
    expect(cropped.height).toBe(307);
    expect(cropped.rgbaPixels[0]).toBe(128);

    // Minimum 16x16 succeeds cleanly
    const minImg = makeSolidRgba(16, 16, 200, 150, 120, 255);
    const minPrepped = cropAndResizeRgbaBuffer(
      minImg,
      16,
      16,
      { x: 0, y: 0, width: 1, height: 1 },
      384,
    );
    expect(minPrepped.width).toBe(384);
    expect(minPrepped.height).toBe(384);

    // Invalid dims rejected
    expect(() =>
      computeAnalysisDimensions(0, 100, { x: 0, y: 0, width: 1, height: 1 }, 384),
    ).toThrow();
    expect(() =>
      computeAnalysisDimensions(-10, 100, { x: 0, y: 0, width: 1, height: 1 }, 384),
    ).toThrow();
    expect(() =>
      computeAnalysisDimensions(50000, 100, { x: 0, y: 0, width: 1, height: 1 }, 384),
    ).toThrow();
  });

  it('verifies normalized Gaussian kernels and transparent PNG linear compositing', () => {
    const k1 = buildGaussianKernel(1.0);
    const k2 = buildGaussianKernel(3.2);
    expect(k1.radius).toBe(3);
    expect(k2.radius).toBe(10);
    const sum1 = k1.weights.reduce((acc, w) => acc + w, 0);
    const sum2 = k2.weights.reduce((acc, w) => acc + w, 0);
    expect(Math.abs(sum1 - 1)).toBeLessThan(1e-6);
    expect(Math.abs(sum2 - 1)).toBeLessThan(1e-6);

    // Transparent white rgba(255,255,255,0) over obsidian #07080B produces dark luminance, not white phantom luminance
    const transparentWhite = makeSolidRgba(16, 16, 255, 255, 255, 0);
    const { luminance, alphaMask } = computeLinearLuminanceAndAlpha(
      transparentWhite,
      16,
      16,
      '#07080B',
    );
    expect(alphaMask[0]).toBe(0);
    expect(luminance[0]!).toBeLessThan(0.01);

    const flatBlur = applySeparableGaussianBlur(new Float32Array(64).fill(0.42), 8, 8, 1.0);
    for (const v of flatBlur) {
      expect(Math.abs(v - 0.42)).toBeLessThan(1e-5);
    }
  });

  it('produces zero artificial edges on flat fields and crisp bounded edges on synthetic geometry', async () => {
    for (const val of [0, 128, 255]) {
      const flat = makeSolidRgba(48, 48, val, val, val, 255);
      const { grids } = await analyzeImagePixels(flat, 48, 48, {
        backgroundColor: '#07080B',
        subjectFocusBias: 0.25,
      });
      for (const e of grids.edgeMagnitude) {
        expect(e).toBe(0);
      }
      for (const d of grids.dog) {
        expect(d).toBe(0);
      }
    }

    // Synthetic vertical step, horizontal step, diagonal, checkerboard, circle, gradient, noise
    const patterns: Uint8ClampedArray[] = [];
    const size = 48;

    const vertical = makeSolidRgba(size, size, 10, 10, 10);
    const horizontal = makeSolidRgba(size, size, 10, 10, 10);
    const diagonal = makeSolidRgba(size, size, 10, 10, 10);
    const checker = makeSolidRgba(size, size, 10, 10, 10);
    const circle = makeSolidRgba(size, size, 10, 10, 10);
    const gradient = makeSolidRgba(size, size, 0, 0, 0);
    const noise = makeSolidRgba(size, size, 0, 0, 0);

    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const base = (y * size + x) * 4;
        if (x >= size / 2) vertical[base] = vertical[base + 1] = vertical[base + 2] = 240;
        if (y >= size / 2) horizontal[base] = horizontal[base + 1] = horizontal[base + 2] = 240;
        if (x > y) diagonal[base] = diagonal[base + 1] = diagonal[base + 2] = 240;
        if (((x >> 2) + (y >> 2)) % 2 === 0)
          checker[base] = checker[base + 1] = checker[base + 2] = 230;
        if (Math.hypot(x - 24, y - 24) < 12)
          circle[base] = circle[base + 1] = circle[base + 2] = 235;
        const gVal = Math.round((x / (size - 1)) * 255);
        gradient[base] = gradient[base + 1] = gradient[base + 2] = gVal;
        const nVal = ((x * 73856093) ^ (y * 19349663)) & 255;
        noise[base] = noise[base + 1] = noise[base + 2] = nVal;
      }
    }
    patterns.push(vertical, horizontal, diagonal, checker, circle, gradient, noise);

    for (const pat of patterns) {
      const a1 = await analyzeImagePixels(pat, size, size, {
        backgroundColor: '#07080B',
        subjectFocusBias: 0.2,
      });
      const a2 = await analyzeImagePixels(pat, size, size, {
        backgroundColor: '#07080B',
        subjectFocusBias: 0.2,
      });

      expect(a1.grids.edgeMagnitude).toEqual(a2.grids.edgeMagnitude);
      expect(a1.grids.saliency).toEqual(a2.grids.saliency);

      let maxEdge = 0;
      for (const e of a1.grids.edgeMagnitude) {
        expect(Number.isFinite(e)).toBe(true);
        expect(e).toBeGreaterThanOrEqual(0);
        expect(e).toBeLessThanOrEqual(1);
        if (e > maxEdge) maxEdge = e;
      }
      expect(maxEdge).toBeGreaterThan(0.15);
    }

    // Center boundary edge on vertical step is strongest at center seam x = 23..24
    const vertRes = await analyzeImagePixels(vertical, size, size, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0,
    });
    const seamEdge = vertRes.grids.edgeMagnitude[24 * size + 24] ?? 0;
    const cornerEdge = vertRes.grids.edgeMagnitude[2 * size + 2] ?? 0;
    expect(seamEdge).toBeGreaterThan(cornerEdge + 0.5);
  });

  it('F3-04 & F3-05: cooperative P99.5 matches reference exact sort across ULTRA dimensions & rejects invalid subjectFocusBias/crop', async () => {
    for (const length of [127, 4096, 4097, 768 * 768]) {
      const sample = new Float32Array(length);
      for (let i = 0; i < length; i += 1) {
        sample[i] = (((i * 2654435761) >>> 0) % 100000) / 100000;
      }
      let chunkYields = 0;
      const syncVal = computePercentileQuantile(sample, 0.995);
      const asyncVal = await computePercentileQuantileAsync(sample, 0.995, () => {
        chunkYields += 1;
      });
      expect(asyncVal).toBe(syncVal);
      expect(chunkYields).toBeGreaterThanOrEqual(1);
    }

    // Pathological narrow spike > 8192 elements forcing iterative bucket zoom depth >= 2
    const spike = new Float32Array(70000);
    for (let i = 0; i < spike.length; i += 1) {
      spike[i] = i < 65000 ? 0.5 + (i % 1000) * 1e-7 : 2.5 + (i % 500) * 0.001;
    }
    expect(await computePercentileQuantileAsync(spike, 0.5)).toBe(
      computePercentileQuantile(spike, 0.5),
    );
    expect(await computePercentileQuantileAsync(spike, 0.995)).toBe(
      computePercentileQuantile(spike, 0.995),
    );

    const tiny = makeSolidRgba(16, 16, 100, 120, 140, 255);
    await expect(
      analyzeImagePixels(tiny, 16, 16, {
        backgroundColor: '#07080B',
        subjectFocusBias: Number.NaN,
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      analyzeImagePixels(tiny, 16, 16, {
        backgroundColor: '#07080B',
        subjectFocusBias: Infinity,
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      analyzeImagePixels(tiny, 16, 16, {
        backgroundColor: '#07080B',
        subjectFocusBias: -0.05,
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      analyzeImagePixels(tiny, 16, 16, {
        backgroundColor: '#07080B',
        subjectFocusBias: 0.6,
      }),
    ).rejects.toThrow(RangeError);

    expect(() =>
      computeAnalysisDimensions(100, 100, { x: 0, y: 0, width: 0, height: 1 }, 384),
    ).toThrow(RangeError);
  });
});
