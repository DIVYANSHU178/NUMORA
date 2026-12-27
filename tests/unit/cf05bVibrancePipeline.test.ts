import { describe, expect, it } from 'vitest';
import {
  CHROMA_ALPHA_INTENSITY_HIGH,
  CHROMA_ALPHA_INTENSITY_LOW,
  CHROMA_ALPHA_SAT_HIGH,
  CHROMA_ALPHA_SAT_LOW,
  CHROMA_ALPHA_STRENGTH,
  GLSL_VIBRANCE_HELPER_SOURCE,
  RESIDUAL_VIBRANCE_DAMPING,
  VIBRANCE_DEFAULT,
  VIBRANCE_MAX,
  VIBRANCE_MIN,
  VIBRANCE_NEUTRAL,
  applyLuminancePreservingVibrance,
  applyVibranceToRgbaInPlace,
  computeResidualVibrance,
  linearRgbToLuminance,
  linearToSrgbNorm,
  normalizeVibrance,
  srgbByteToLinear,
  validateVibrance,
} from '../../src/engine/image/colorMath';
import { PORTRAIT_FRAGMENT_SHADER_SOURCE } from '../../src/engine/renderer/shaders';
import { RESIDUAL_FRAGMENT_SHADER_SOURCE } from '../../src/engine/renderer/backgroundResidual';
import { buildExportCompositionInput } from '../../src/hooks/useExportWorkflow';
import { createInitialStudioState } from '../../src/state/studioConfig';

function chromaSpread(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

describe('CF-05B authoritative vibrance math', () => {
  it('fixes the clamp01 defect so 0.8 reduces chroma, 1.0 is neutral, and 1.1/1.3/1.5 amplify monotonically', () => {
    const samples: readonly { name: string; rgb: readonly [number, number, number] }[] = [
      { name: 'dark foliage', rgb: [18, 42, 14] },
      { name: 'mid terracotta', rgb: [175, 118, 62] },
      { name: 'skin tone', rgb: [192, 138, 108] },
      { name: 'yellow-green field', rgb: [132, 152, 54] },
      { name: 'blue sky', rgb: [78, 146, 224] },
      { name: 'bright saturated', rgb: [240, 120, 60] },
      { name: 'dark saturated', rgb: [28, 12, 64] },
    ];

    for (const sample of samples) {
      const rL = srgbByteToLinear(sample.rgb[0]);
      const gL = srgbByteToLinear(sample.rgb[1]);
      const bL = srgbByteToLinear(sample.rgb[2]);
      const srcLuma = linearRgbToLuminance(rL, gL, bL);
      const srcSpread = chromaSpread(rL, gL, bL);

      const outs = [0.8, 1.0, 1.1, 1.3, 1.5].map((v) =>
        applyLuminancePreservingVibrance(rL, gL, bL, v),
      );
      const spreads = outs.map((o) => chromaSpread(o.r, o.g, o.b));

      expect(spreads[0]!).toBeLessThan(srcSpread);
      expect(outs[1]).toEqual({ r: rL, g: gL, b: bL });
      expect(spreads[2]!).toBeGreaterThan(srcSpread);
      // Interior colours increase strictly; gamut-boundary colours clamp cleanly without clipping.
      expect(spreads[3]!).toBeGreaterThanOrEqual(spreads[2]!);
      expect(spreads[4]!).toBeGreaterThanOrEqual(spreads[3]!);

      for (const o of outs) {
        expect(linearRgbToLuminance(o.r, o.g, o.b)).toBeCloseTo(srcLuma, 10);
        expect(o.r).toBeGreaterThanOrEqual(0);
        expect(o.r).toBeLessThanOrEqual(1);
        expect(o.g).toBeGreaterThanOrEqual(0);
        expect(o.g).toBeLessThanOrEqual(1);
        expect(o.b).toBeGreaterThanOrEqual(0);
        expect(o.b).toBeLessThanOrEqual(1);
      }
    }
  });

  it('keeps neutral greys, near-black, pure black, and white unchanged', () => {
    for (const byte of [0, 4, 12, 64, 128, 192, 255]) {
      const lin = srgbByteToLinear(byte);
      for (const v of [0.8, 1.0, 1.1, 1.3, 1.5]) {
        const out = applyLuminancePreservingVibrance(lin, lin, lin, v);
        expect(out.r).toBeCloseTo(lin, 12);
        expect(out.g).toBeCloseTo(lin, 12);
        expect(out.b).toBeCloseTo(lin, 12);
      }
    }
  });

  it('preserves exact linear-light hue ratios within floating-point precision (no per-channel clipping)', () => {
    const rL = srgbByteToLinear(175);
    const gL = srgbByteToLinear(118);
    const bL = srgbByteToLinear(62);
    const luma = linearRgbToLuminance(rL, gL, bL);
    const baseRatio = (rL - luma) / (gL - luma);
    for (const v of [0.8, 1.1, 1.3, 1.5]) {
      const out = applyLuminancePreservingVibrance(rL, gL, bL, v);
      const outRatio = (out.r - luma) / (out.g - luma);
      expect(outRatio).toBeCloseTo(baseRatio, 10);
    }
  });

  it('validates finite inputs, clamps to supported bounds, and stays deterministic', () => {
    expect(VIBRANCE_MIN).toBe(0.8);
    expect(VIBRANCE_MAX).toBe(1.5);
    expect(VIBRANCE_NEUTRAL).toBe(1.0);
    expect(VIBRANCE_DEFAULT).toBe(1.1);
    expect(RESIDUAL_VIBRANCE_DAMPING).toBe(0.5);

    expect(validateVibrance(-0.2)).toBe(0);
    expect(validateVibrance(2.4)).toBe(1.5);
    expect(() => validateVibrance(Number.NaN)).toThrow(RangeError);
    expect(() => validateVibrance(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(normalizeVibrance(Number.NaN, 1.1)).toBe(1.1);
    expect(normalizeVibrance(0.3)).toBe(0.8);
    expect(normalizeVibrance(9)).toBe(1.5);

    const a = applyLuminancePreservingVibrance(0.15, 0.35, 0.08, 1.3);
    const b = applyLuminancePreservingVibrance(0.15, 0.35, 0.08, 1.3);
    expect(a).toEqual(b);
  });

  it('applies exact identity and preserves alpha bytes in applyVibranceToRgbaInPlace', () => {
    const src = new Uint8ClampedArray([175, 118, 62, 128, 78, 146, 224, 0, 10, 10, 10, 255]);
    const neutralCopy = new Uint8ClampedArray(src);
    applyVibranceToRgbaInPlace(neutralCopy, 1.0);
    expect(Array.from(neutralCopy)).toEqual(Array.from(src));

    const ampCopy = new Uint8ClampedArray(src);
    applyVibranceToRgbaInPlace(ampCopy, 1.35);
    expect(ampCopy[3]).toBe(128);
    expect(ampCopy[7]).toBe(0);
    expect(ampCopy[11]).toBe(255);
    expect(ampCopy[0]).toBeGreaterThan(src[0]!);
    expect(ampCopy[2]).toBeLessThan(src[2]!);
    // Neutral pixel untouched.
    expect(ampCopy[8]).toBe(10);
    expect(ampCopy[9]).toBe(10);
    expect(ampCopy[10]).toBe(10);

    // Matches direct scalar formula exactly.
    const rL = srgbByteToLinear(78);
    const gL = srgbByteToLinear(146);
    const bL = srgbByteToLinear(224);
    const scalar = applyLuminancePreservingVibrance(rL, gL, bL, 1.35);
    expect(ampCopy[4]).toBe(Math.round(linearToSrgbNorm(scalar.r) * 255));
    expect(ampCopy[5]).toBe(Math.round(linearToSrgbNorm(scalar.g) * 255));
    expect(ampCopy[6]).toBe(Math.round(linearToSrgbNorm(scalar.b) * 255));

    expect(() => applyVibranceToRgbaInPlace(new Uint8ClampedArray(3), 1.2)).toThrow(RangeError);
    expect(() => applyVibranceToRgbaInPlace(ampCopy, Number.NaN)).toThrow(RangeError);
  });
});

describe('CF-05B 50%-damped residual vibrance and shared GLSL/export contracts', () => {
  it('computes exact approved residual vibrance values', () => {
    expect(computeResidualVibrance(0.8)).toBeCloseTo(0.9, 12);
    expect(computeResidualVibrance(1.0)).toBeCloseTo(1.0, 12);
    expect(computeResidualVibrance(1.1)).toBeCloseTo(1.05, 12);
    expect(computeResidualVibrance(1.3)).toBeCloseTo(1.15, 12);
    expect(computeResidualVibrance(1.5)).toBeCloseTo(1.25, 12);
  });

  it('embeds the single authoritative GLSL vibrance helper in both portrait and residual shaders', () => {
    expect(PORTRAIT_FRAGMENT_SHADER_SOURCE).toContain(GLSL_VIBRANCE_HELPER_SOURCE);
    expect(PORTRAIT_FRAGMENT_SHADER_SOURCE).toContain('uniform float uVibrance;');
    expect(PORTRAIT_FRAGMENT_SHADER_SOURCE).toContain(
      'numoraApplyVibranceSrgb(source.rgb, uVibrance)',
    );

    expect(RESIDUAL_FRAGMENT_SHADER_SOURCE).toContain(GLSL_VIBRANCE_HELPER_SOURCE);
    expect(RESIDUAL_FRAGMENT_SHADER_SOURCE).toContain('uniform float uResidualVibrance;');
    expect(RESIDUAL_FRAGMENT_SHADER_SOURCE).toContain(
      'numoraApplyVibranceSrgb(source.rgb, uResidualVibrance)',
    );
    // CF-04B highlight damping formula unchanged.
    expect(RESIDUAL_FRAGMENT_SHADER_SOURCE).toContain('1.0 - 0.42 * smoothstep(0.30, 0.90, luma)');
  });

  it('preserves CF-03 chroma-aware alpha constants unchanged', () => {
    expect(CHROMA_ALPHA_STRENGTH).toBe(0.55);
    expect(CHROMA_ALPHA_SAT_LOW).toBe(0.2);
    expect(CHROMA_ALPHA_SAT_HIGH).toBe(0.45);
    expect(CHROMA_ALPHA_INTENSITY_LOW).toBe(0.08);
    expect(CHROMA_ALPHA_INTENSITY_HIGH).toBe(0.24);
  });

  it('propagates colorVibrance and exposureEV into buildExportCompositionInput', () => {
    const base = createInitialStudioState();
    const state = {
      ...base,
      image: {
        fileName: 'test.jpg',
        mimeType: 'image/jpeg',
        format: 'JPEG' as const,
        fileSizeBytes: 123,
        objectUrl: 'blob:test',
        naturalWidth: 100,
        naturalHeight: 100,
        crop: { x: 0, y: 0, width: 1, height: 1 },
        cropAspectPreset: 'free' as const,
      },
      config: {
        ...base.config,
        colorVibrance: 1.35,
        exposureEV: 0.7,
        backgroundResidualStrength: 0.15,
      },
      generation: {
        ...base.generation,
        status: 'COMPLETED' as const,
        composition: {
          generationId: 1,
          seed: 104729,
          aspectRatio: 1,
          widthNorm: 1,
          heightNorm: 1,
          uniqueGraphemes: ['A'],
          targets: [
            {
              id: 0,
              char: 'A',
              glyphIndex: 0,
              targetX: 0,
              targetY: 0,
              targetSize: 0.05,
              targetRotation: 0,
              colorR: 0.5,
              colorG: 0.5,
              colorB: 0.5,
              targetAlpha: 1,
              priority: 0 as const,
            },
          ],
        },
      },
    };
    const input = buildExportCompositionInput(state);
    expect(input).not.toBeNull();
    expect(input?.colorVibrance).toBe(1.35);
    expect(input?.exposureEV).toBe(0.7);
    expect(input?.backgroundResidualStrength).toBe(0.15);
  });
});
