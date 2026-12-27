import { describe, expect, it } from 'vitest';
import {
  linearRgbToLuminance,
  linearToSrgbNorm,
  srgbByteToLinear,
} from '../../src/engine/image/colorMath';
import {
  DARK_VISIBILITY_ALPHA_LIFT,
  DARK_VISIBILITY_RGB_LIFT,
  GLSL_DARK_VISIBILITY_HELPER_SOURCE,
  applyDarkVisibilityToRgbaInPlace,
  computeDarkGlyphAlphaLift,
  computeDarkGlyphRgbLift,
  computeDarkGlyphVisibility,
} from '../../src/engine/renderer/darkGlyphVisibility';
import { PORTRAIT_FRAGMENT_SHADER_SOURCE } from '../../src/engine/renderer/shaders';
import { RESIDUAL_FRAGMENT_SHADER_SOURCE } from '../../src/engine/renderer/backgroundResidual';

describe('Phase 12B-4 dark-neutral glyph visibility math', () => {
  it('keeps pure black and near-black noise below the rise threshold unchanged', () => {
    expect(computeDarkGlyphVisibility(0, 0, 0, 0.5)).toEqual({ r: 0, g: 0, b: 0, alpha: 0.5 });
    expect(computeDarkGlyphVisibility(0, 0, 0, 1.0)).toEqual({ r: 0, g: 0, b: 0, alpha: 1.0 });

    // sRGB 1..3/255 linear is <= 0.00091: minimal/zero RGB noise amplification
    for (const byte of [1, 2, 3]) {
      const lin = srgbByteToLinear(byte);
      const out = computeDarkGlyphVisibility(lin, lin, lin, 0.25);
      expect(out.r).toBeLessThanOrEqual(lin + 0.001);
      expect(out.alpha).toBeCloseTo(0.25, 4);
    }
  });

  it('lifts dark neutrals (DarkShirt charcoal) meaningfully without greying pure black or clipping', () => {
    for (const byte of [20, 28, 36, 48]) {
      const lin = srgbByteToLinear(byte);
      const out = computeDarkGlyphVisibility(lin, lin, lin, 0.2);
      expect(out.r).toBeGreaterThan(lin);
      expect(out.r).toBeLessThan(0.08); // still genuinely dark charcoal
      expect(out.r).toBeCloseTo(out.g, 12);
      expect(out.g).toBeCloseTo(out.b, 12);
      expect(out.alpha).toBeGreaterThan(0.2);
      expect(out.alpha).toBeLessThanOrEqual(0.5);
    }
  });

  it('preserves exact hue ratios across dark blue, green, brown, and saturated colours without clipping', () => {
    const swatches: readonly [number, number, number][] = [
      [12, 24, 58], // dark blue
      [14, 38, 16], // dark green
      [42, 28, 18], // dark brown
      [48, 12, 14], // dark red
      [0, 0, 95], // dark saturated blue
      [0, 80, 0], // dark saturated green
      [110, 0, 0], // dark saturated red
    ];
    for (const [rB, gB, bB] of swatches) {
      const rL = srgbByteToLinear(rB);
      const gL = srgbByteToLinear(gB);
      const bL = srgbByteToLinear(bB);
      const out = computeDarkGlyphVisibility(rL, gL, bL, 0.25);
      const maxIn = Math.max(rL, gL, bL);
      const maxOut = Math.max(out.r, out.g, out.b);
      expect(maxOut).toBeGreaterThan(maxIn);
      expect(maxOut).toBeLessThanOrEqual(1);
      expect(out.r / maxOut).toBeCloseTo(rL / maxIn, 10);
      expect(out.g / maxOut).toBeCloseTo(gL / maxIn, 10);
      expect(out.b / maxOut).toBeCloseTo(bL / maxIn, 10);
    }
  });

  it('leaves mid-grey, skin tones, bright grey, and pure white bit-exact', () => {
    const untouched: readonly [number, number, number][] = [
      [128, 128, 128],
      [192, 138, 108],
      [190, 190, 190],
      [255, 255, 255],
    ];
    for (const [rB, gB, bB] of untouched) {
      const rL = srgbByteToLinear(rB);
      const gL = srgbByteToLinear(gB);
      const bL = srgbByteToLinear(bB);
      const out = computeDarkGlyphVisibility(rL, gL, bL, 0.85);
      expect(out).toEqual({ r: rL, g: gL, b: bL, alpha: 0.85 });
    }
  });

  it('is strictly monotonically increasing across neutral luminance [0, 1]', () => {
    let prev = -1;
    let minStep = Number.POSITIVE_INFINITY;
    const steps = 2500;
    for (let i = 0; i <= steps; i += 1) {
      const l = i / steps;
      const out = computeDarkGlyphRgbLift(l, l, l);
      const outL = linearRgbToLuminance(out.r, out.g, out.b);
      expect(Number.isFinite(outL)).toBe(true);
      if (i > 0) {
        const diff = outL - prev;
        expect(diff).toBeGreaterThan(0);
        if (diff < minStep) minStep = diff;
      }
      prev = outL;
    }
    expect(minStep).toBeGreaterThan(0);
  });

  it('guards non-finite inputs, transparent glyphs, and keeps alpha bounds safe', () => {
    const nanOut = computeDarkGlyphVisibility(Number.NaN, 0.02, Number.POSITIVE_INFINITY, 0.3);
    expect(Number.isFinite(nanOut.r)).toBe(true);
    expect(Number.isFinite(nanOut.g)).toBe(true);
    expect(Number.isFinite(nanOut.b)).toBe(true);
    expect(Number.isFinite(nanOut.alpha)).toBe(true);

    expect(computeDarkGlyphVisibility(0.015, 0.015, 0.015, 0).alpha).toBe(0);
    expect(computeDarkGlyphVisibility(0.015, 0.015, 0.015, 0.0005).alpha).toBe(0.0005);
    expect(computeDarkGlyphAlphaLift(0.015, 1.0)).toBe(1.0);
    expect(computeDarkGlyphAlphaLift(0, 0.4)).toBe(0.4);
  });

  it('transforms straight-alpha RGBA buffers in place without touching alpha or bright pixels', () => {
    const buf = new Uint8ClampedArray([
      0,
      0,
      0,
      128, // pure black -> untouched
      30,
      32,
      36,
      77, // DarkShirt -> lifted RGB, alpha 77 untouched
      192,
      138,
      108,
      255, // skin tone -> untouched
    ]);
    applyDarkVisibilityToRgbaInPlace(buf);
    expect([buf[0], buf[1], buf[2], buf[3]]).toEqual([0, 0, 0, 128]);
    expect(buf[4]).toBeGreaterThan(30);
    expect(buf[5]).toBeGreaterThan(32);
    expect(buf[6]).toBeGreaterThan(36);
    expect(buf[7]).toBe(77);
    expect([buf[8], buf[9], buf[10], buf[11]]).toEqual([192, 138, 108, 255]);

    const lifted = computeDarkGlyphRgbLift(
      srgbByteToLinear(30),
      srgbByteToLinear(32),
      srgbByteToLinear(36),
    );
    expect(buf[4]).toBe(Math.round(linearToSrgbNorm(lifted.r) * 255));
    expect(buf[5]).toBe(Math.round(linearToSrgbNorm(lifted.g) * 255));
    expect(buf[6]).toBe(Math.round(linearToSrgbNorm(lifted.b) * 255));
    expect(() => applyDarkVisibilityToRgbaInPlace(new Uint8ClampedArray(3))).toThrow(RangeError);
  });

  it('embeds the single shared GLSL helper in PORTRAIT_FRAGMENT_SHADER_SOURCE only (never residual)', () => {
    expect(DARK_VISIBILITY_RGB_LIFT).toBe(0.035);
    expect(DARK_VISIBILITY_ALPHA_LIFT).toBe(0.3);
    expect(PORTRAIT_FRAGMENT_SHADER_SOURCE).toContain(GLSL_DARK_VISIBILITY_HELPER_SOURCE);
    expect(PORTRAIT_FRAGMENT_SHADER_SOURCE).toContain(
      'numoraApplyDarkGlyphVisibilitySrgb(rgb, baseGlyphAlpha)',
    );
    // Residual shader MUST stay untouched so dark background never turns grey.
    expect(RESIDUAL_FRAGMENT_SHADER_SOURCE).not.toContain('numoraApplyDarkGlyphVisibilitySrgb');
  });
});
