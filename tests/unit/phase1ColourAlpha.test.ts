import { describe, expect, it } from 'vitest';
import {
  applyLuminancePreservingVibrance,
  computePortraitTargetAlpha,
  linearRgbToLuminance,
  srgbNormToLinear,
} from '../../src/engine/image/colorMath';

describe('Phase 1 luminance-preserving vibrance', () => {
  it('keeps 1.0, grayscale, and neutral luminance unchanged', () => {
    for (const value of [0, 0.04, 0.25, 0.5, 0.8, 1]) {
      expect(applyLuminancePreservingVibrance(value, value, value, 1)).toEqual({
        r: value,
        g: value,
        b: value,
      });
    }
  });

  it('preserves linear luminance for default, minimum, and maximum supported values', () => {
    const cases = [
      [0.02, 0.18, 0.08],
      [0.4, 0.2, 0.7],
      [0.95, 0.05, 0.2],
      [1, 0.05, 0.05],
    ] as const;
    for (const rgb of cases) {
      const sourceLuma = linearRgbToLuminance(rgb[0], rgb[1], rgb[2]);
      for (const vibrance of [0.8, 1, 1.1, 1.5]) {
        const out = applyLuminancePreservingVibrance(rgb[0], rgb[1], rgb[2], vibrance);
        expect(linearRgbToLuminance(out.r, out.g, out.b)).toBeCloseTo(sourceLuma, 12);
        expect(out.r).toBeGreaterThanOrEqual(0);
        expect(out.r).toBeLessThanOrEqual(1);
        expect(out.g).toBeGreaterThanOrEqual(0);
        expect(out.g).toBeLessThanOrEqual(1);
        expect(out.b).toBeGreaterThanOrEqual(0);
        expect(out.b).toBeLessThanOrEqual(1);
      }
    }
  });

  it('changes chroma in the controlled direction without clipping highly saturated pixels', () => {
    const lowSat = applyLuminancePreservingVibrance(0.5, 0.48, 0.46, 1.5);
    const highSat = applyLuminancePreservingVibrance(1, 0.05, 0.05, 1.5);
    expect(lowSat.r).toBeGreaterThanOrEqual(lowSat.g);
    expect(lowSat.g).toBeGreaterThanOrEqual(lowSat.b);
    expect(highSat.r).toBeGreaterThan(highSat.g);
    expect(highSat.r).toBeLessThanOrEqual(1);
    expect(highSat.g).toBeGreaterThanOrEqual(0);
    expect(highSat.b).toBeGreaterThanOrEqual(0);
  });

  it('handles dark, near-white, and invalid finite inputs safely', () => {
    expect(applyLuminancePreservingVibrance(0, 0, 0, 1.5)).toEqual({ r: 0, g: 0, b: 0 });
    expect(applyLuminancePreservingVibrance(0.99, 0.98, 1, 1.5)).toMatchObject({
      r: expect.any(Number),
      g: expect.any(Number),
      b: expect.any(Number),
    });
    expect(() => applyLuminancePreservingVibrance(Number.NaN, 0.2, 0.2, 1.1)).toThrow(RangeError);
    expect(() => applyLuminancePreservingVibrance(0.2, 0.2, 0.2, Infinity)).toThrow(RangeError);
  });
});

describe('Phase 1 target-alpha mapping', () => {
  it('maps black to zero, white to one, and midtones monotonically', () => {
    expect(computePortraitTargetAlpha(0, 1, 0)).toBe(0);
    expect(computePortraitTargetAlpha(1, 1, 0)).toBe(1);

    let previous = 0;
    for (let i = 0; i <= 100; i += 1) {
      const luma = i / 100;
      const alpha = computePortraitTargetAlpha(luma, 1, 0.08);
      expect(alpha).toBeGreaterThanOrEqual(previous);
      previous = alpha;
    }
  });

  it('provides an expanded default range and remains controlled at the supported floor', () => {
    const defaultBlack = computePortraitTargetAlpha(0, 1, 0.08);
    const defaultShadow = computePortraitTargetAlpha(0.04, 1, 0.08);
    const defaultMid = computePortraitTargetAlpha(0.18, 1, 0.08);
    const defaultHighlight = computePortraitTargetAlpha(0.8, 1, 0.08);

    expect(defaultBlack).toBeLessThan(0.05);
    expect(defaultShadow).toBeGreaterThan(defaultBlack);
    expect(defaultMid).toBeGreaterThan(defaultShadow);
    expect(defaultHighlight).toBeGreaterThan(defaultMid);
    expect(computePortraitTargetAlpha(1, 1, 0.25)).toBeCloseTo(1, 12);
  });

  it('applies source alpha multiplicatively and rejects invalid inputs safely', () => {
    expect(computePortraitTargetAlpha(0.5, 0.5, 0.08)).toBeCloseTo(
      computePortraitTargetAlpha(0.5, 1, 0.08) * 0.5,
      12,
    );
    expect(() => computePortraitTargetAlpha(NaN, 1, 0.08)).toThrow(RangeError);
    expect(() => computePortraitTargetAlpha(0.5, Infinity, 0.08)).toThrow(RangeError);
    expect(() => computePortraitTargetAlpha(0.5, 1, NaN)).toThrow(RangeError);
  });

  it('keeps sRGB-linear conversions finite around channel boundaries', () => {
    for (const srgb of [0, 0.04045, 0.5, 1]) {
      const linear = srgbNormToLinear(srgb);
      expect(Number.isFinite(linear)).toBe(true);
      const out = applyLuminancePreservingVibrance(linear, linear, linear, 1.1);
      expect(linearRgbToLuminance(out.r, out.g, out.b)).toBeCloseTo(linear, 12);
    }
  });
});
