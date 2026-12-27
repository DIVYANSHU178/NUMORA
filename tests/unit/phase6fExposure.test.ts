import { beforeEach, describe, expect, it } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { applyExposureToRgbaInPlace, validateExposureEV } from '../../src/engine/image/colorMath';
import { cropAndResizeRgbaBuffer } from '../../src/engine/image/imagePreprocess';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { resetSharedSubjectAnalysisCache } from '../../src/engine/portrait/subjectAnalysisCache';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createInitialStudioState } from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import { validatePhase7Config } from '../../src/state/phase7Config';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import { FULL_CROP_RECT } from '../../src/utils/cropMath';
import type { GenerationConfig } from '../../src/types/contracts';

function rgbaOf(pixels: readonly (readonly [number, number, number, number])[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels.length * 4);
  pixels.forEach((p, i) => {
    out[i * 4] = p[0];
    out[i * 4 + 1] = p[1];
    out[i * 4 + 2] = p[2];
    out[i * 4 + 3] = p[3];
  });
  return out;
}

describe('Phase 6F-B exposure mathematics', () => {
  it('EV 0 is an exact byte identity', () => {
    const buf = rgbaOf([
      [0, 128, 255, 255],
      [10, 20, 30, 128],
      [250, 251, 252, 0],
    ]);
    const before = new Uint8ClampedArray(buf);
    applyExposureToRgbaInPlace(buf, 0);
    expect(buf).toEqual(before);
  });

  it('matches calibrated linear-light values at key EVs', () => {
    const cases: readonly (readonly [number, number, number])[] = [
      // [byte, EV, expected]
      [128, 1, 176],
      [128, 2, 239],
      [128, -1, 92],
      [64, 1.5, 106],
      [10, 2, 29],
      [26, 1.5, 48],
      [77, 1, 107],
      [0, 2, 0],
      [255, 2, 255],
    ];
    for (const [byte, ev, expected] of cases) {
      const buf = rgbaOf([[byte, byte, byte, 255]]);
      applyExposureToRgbaInPlace(buf, ev);
      expect(buf[0], `byte ${byte} @ ${ev}EV`).toBe(expected);
      expect(buf[1]).toBe(expected);
      expect(buf[2]).toBe(expected);
    }
  });

  it('preserves alpha exactly at every EV', () => {
    const buf = rgbaOf([
      [200, 100, 50, 0],
      [200, 100, 50, 128],
      [200, 100, 50, 255],
    ]);
    applyExposureToRgbaInPlace(buf, 1.5);
    expect([buf[3], buf[7], buf[11]]).toEqual([0, 128, 255]);
  });

  it('is monotonic in EV and brightens/darkens in the correct direction', () => {
    const sweep = [-1, -0.5, 0, 0.5, 1, 1.5, 2].map((ev) => {
      const buf = rgbaOf([[96, 96, 96, 255]]);
      applyExposureToRgbaInPlace(buf, ev);
      return buf[0] as number;
    });
    for (let i = 1; i < sweep.length; i += 1) {
      expect(sweep[i]).toBeGreaterThan(sweep[i - 1] as number);
    }
    expect(sweep[2]).toBe(96);
  });

  it('introduces no channel bias on neutral grey', () => {
    const buf = rgbaOf([[77, 77, 77, 255]]);
    applyExposureToRgbaInPlace(buf, 1.3);
    expect(buf[0]).toBe(buf[1]);
    expect(buf[1]).toBe(buf[2]);
  });

  it('clamps EV to [-1, +2] and rejects non-finite values', () => {
    expect(validateExposureEV(5)).toBe(2);
    expect(validateExposureEV(-5)).toBe(-1);
    expect(validateExposureEV(0.37)).toBe(0.37);
    expect(() => validateExposureEV(Number.NaN)).toThrow(RangeError);
    expect(() => validateExposureEV(Infinity)).toThrow(RangeError);
    const buf = rgbaOf([[128, 128, 128, 255]]);
    expect(() => applyExposureToRgbaInPlace(buf, Number.NaN)).toThrow(RangeError);
    // Out-of-range EV clamps to the +2 endpoint result.
    const clamped = rgbaOf([[128, 128, 128, 255]]);
    applyExposureToRgbaInPlace(clamped, 99);
    expect(clamped[0]).toBe(239);
  });

  it('highlight shoulder stays monotonic and bounded at +2 EV', () => {
    const outputs = [128, 160, 190, 220, 255].map((byte) => {
      const buf = rgbaOf([[byte, byte, byte, 255]]);
      applyExposureToRgbaInPlace(buf, 2);
      return buf[0] as number;
    });
    for (let i = 1; i < outputs.length; i += 1) {
      expect(outputs[i]).toBeGreaterThanOrEqual(outputs[i - 1] as number);
    }
    expect(outputs[outputs.length - 1]).toBe(255);
    expect(outputs[0]).toBeLessThan(255);
  });
});

describe('exposure configuration compatibility', () => {
  it('defaults to neutral 0 EV in the default generation config', () => {
    expect(createDefaultGenerationConfig().exposureEV).toBe(0);
  });

  it('missing exposureEV in stored Phase 7 JSON resolves to 0; present values validate', () => {
    const base = {
      schemaVersion: 1,
      fontPresetId: 'system-ui',
      fontWeight: 600,
      minGlyphSize: 0.005,
      maxGlyphSize: 0.017,
      spacingFactor: 1,
      edgeAlignmentStrength: 1,
      subjectFocusBias: 0.25,
      colorVibrance: 1.1,
      shadowInkFloor: 0.08,
      preserveWordSpaces: false,
      seed: 104729,
      seedLocked: true,
    };
    const missing = validatePhase7Config(base);
    expect(missing.ok).toBe(true);
    if (missing.ok) expect(missing.value.exposureEV).toBe(0);

    const present = validatePhase7Config({ ...base, exposureEV: 1.2 });
    expect(present.ok).toBe(true);
    if (present.ok) expect(present.value.exposureEV).toBe(1.2);

    const outOfRange = validatePhase7Config({ ...base, exposureEV: 3 });
    expect(outOfRange.ok).toBe(false);
    const invalid = validatePhase7Config({ ...base, exposureEV: 'bright' });
    expect(invalid.ok).toBe(false);
  });

  it('reducer clamps SET_EXPOSURE_EV into range in config and phase7 state', () => {
    const initial = createInitialStudioState();
    const raised = studioReducer(initial, { type: 'SET_EXPOSURE_EV', value: 5 });
    expect(raised.config.exposureEV).toBe(2);
    expect(raised.phase7.exposureEV).toBe(2);
    const lowered = studioReducer(raised, { type: 'SET_EXPOSURE_EV', value: -4 });
    expect(lowered.config.exposureEV).toBe(-1);
    const reset = studioReducer(lowered, { type: 'SET_EXPOSURE_EV', value: 0 });
    expect(reset.config.exposureEV).toBe(0);
  });
});

function makeUnderexposedRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ny = (y / (h - 1)) * 2 - 1;
    for (let x = 0; x < w; x += 1) {
      const nx = (x / (w - 1)) * 2 - 1;
      const base = (y * w + x) * 4;
      const inFace = Math.hypot(nx * 1.35, ny * 1.05) < 0.62;
      const eye = Math.hypot(Math.abs(nx) - 0.18, ny + 0.16) < 0.09;
      let v = 14;
      if (inFace) v = 52;
      if (eye) v = 8;
      rgba[base] = v;
      rgba[base + 1] = Math.round(v * 0.85);
      rgba[base + 2] = Math.round(v * 0.7);
      rgba[base + 3] = 255;
    }
  }
  return rgba;
}

beforeEach(() => {
  resetSharedSubjectAnalysisCache();
});

describe('exposure pipeline integration', () => {
  it('cropAndResize with EV 0 is byte-identical to the no-exposure call', () => {
    const src = makeUnderexposedRgba(96, 128);
    const a = cropAndResizeRgbaBuffer(src, 96, 128, FULL_CROP_RECT, 128);
    const b = cropAndResizeRgbaBuffer(src, 96, 128, FULL_CROP_RECT, 128, 0);
    expect(b.rgbaPixels).toEqual(a.rgbaPixels);
    // Original buffer untouched by the exposure call.
    const cSrc = makeUnderexposedRgba(96, 128);
    const before = new Uint8ClampedArray(cSrc);
    cropAndResizeRgbaBuffer(cSrc, 96, 128, FULL_CROP_RECT, 128, 1.5);
    expect(cSrc).toEqual(before);
  });

  it('rescues the underexposed fixture: lower discard and higher mean alpha at +1.5 EV', async () => {
    const w = 96;
    const h = 128;
    const src = makeUnderexposedRgba(w, h);
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      generationId: 61,
      seed: 104729,
      qualityTier: 'HIGH',
      minGlyphSize: 0.005,
      maxGlyphSize: 0.017,
    };
    const preflight = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 52,
      aspectRatio: 40 / 52,
      supported: true,
    }));
    async function solveAt(ev: number) {
      const pre = cropAndResizeRgbaBuffer(src, w, h, FULL_CROP_RECT, 640, ev);
      const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, {
        backgroundColor: config.backgroundColor,
        subjectFocusBias: config.subjectFocusBias,
      });
      const solved = await solvePortraitTargets(grids, pre.aspectRatio, config, preflight);
      const { decodeContractBToComposition } = await import('../../src/engine/portrait/contractB');
      const comp = decodeContractBToComposition({
        generationId: config.generationId,
        seed: config.seed,
        aspectRatio: solved.aspectRatio,
        widthNorm: solved.widthNorm,
        heightNorm: solved.heightNorm,
        uniqueGraphemes: solved.uniqueGraphemes,
        targetCount: solved.targetCount,
        packedTargetsBuffer: solved.packedTargetsBuffer,
      });
      const alphas = comp.targets.map((t) => t.targetAlpha);
      return {
        count: comp.targets.length,
        discardShare: alphas.filter((a) => a <= 0.001).length / Math.max(1, alphas.length),
        meanAlpha: alphas.reduce((a, b) => a + b, 0) / Math.max(1, alphas.length),
        meanLuma: grids.luminance.reduce((a, b) => a + b, 0) / grids.luminance.length,
      };
    }
    const atZero = await solveAt(0);
    const atPlus = await solveAt(1.5);
    expect(atPlus.meanLuma).toBeGreaterThan(atZero.meanLuma * 2);
    expect(atPlus.meanAlpha).toBeGreaterThan(atZero.meanAlpha);
    expect(atPlus.discardShare).toBeLessThanOrEqual(atZero.discardShare);
    expect(atPlus.count).toBeGreaterThan(50);
  });
});
