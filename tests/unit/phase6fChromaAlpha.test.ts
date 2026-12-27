import { beforeEach, describe, expect, it } from 'vitest';
import {
  CHROMA_ALPHA_INTENSITY_HIGH,
  CHROMA_ALPHA_INTENSITY_LOW,
  CHROMA_ALPHA_SAT_HIGH,
  CHROMA_ALPHA_SAT_LOW,
  CHROMA_ALPHA_STRENGTH,
  computeChromaAwarePortraitTargetAlpha,
  computePortraitTargetAlpha,
  linearRgbToLuminance,
  srgbByteToLinear,
} from '../../src/engine/image/colorMath';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { resetSharedSubjectAnalysisCache } from '../../src/engine/portrait/subjectAnalysisCache';
import { buildContractCBuffer } from '../../src/engine/renderer/contractC';
import { buildSinglePageGlyphAtlasWithRasterizer } from '../../src/engine/typography/glyphAtlas';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import {
  GPU_INSTANCE_BYTES_PER_INSTANCE,
  GPU_INSTANCE_FLOATS_PER_INSTANCE,
  WORKER_TRANSFER_FLOATS_PER_TARGET,
  type GenerationConfig,
} from '../../src/types/contracts';

function evalSrgb(r: number, g: number, b: number, sourceAlpha = 1, shadowInkFloor = 0.08): number {
  const rLin = srgbByteToLinear(r);
  const gLin = srgbByteToLinear(g);
  const bLin = srgbByteToLinear(b);
  const luma = linearRgbToLuminance(rLin, gLin, bLin);
  return computeChromaAwarePortraitTargetAlpha(luma, rLin, gLin, bLin, sourceAlpha, shadowInkFloor);
}

function makeChromaTestImage(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ny = y / (h - 1);
    for (let x = 0; x < w; x += 1) {
      const nx = x / (w - 1);
      const base = (y * w + x) * 4;
      let r: number;
      let g: number;
      let b: number;
      if (ny < 0.3) {
        // Bright neutral sky/clouds
        r = 215;
        g = 225;
        b = 232;
      } else if (ny > 0.65 && nx < 0.5) {
        // Dark saturated green/olive foliage
        r = 40;
        g = 80;
        b = 25;
      } else if (ny > 0.65 && nx >= 0.5) {
        // Dark saturated blue patch
        r = 20;
        g = 55;
        b = 140;
      } else if (nx < 0.5) {
        // Dark neutral shadow
        r = 45;
        g = 45;
        b = 45;
      } else {
        // Slightly tinted near-black neutral
        r = 55;
        g = 48;
        b = 44;
      }
      rgba[base] = r;
      rgba[base + 1] = g;
      rgba[base + 2] = b;
      rgba[base + 3] = 255;
    }
  }
  return rgba;
}

beforeEach(() => {
  resetSharedSubjectAnalysisCache();
});

describe('CF-03 Phase 6B baseline preservation', () => {
  it('preserves all 13 exact Phase 6B regression anchors on the 3-arg API', () => {
    const anchors: readonly (readonly [number, number])[] = [
      [0, 0],
      [0.001, 0.002616],
      [0.005, 0.01308],
      [0.01, 0.02616],
      [0.02, 0.053423],
      [0.04, 0.113764],
      [0.08, 0.25065],
      [0.1, 0.275976],
      [0.18, 0.418997],
      [0.25, 0.576732],
      [0.5, 0.991081],
      [0.8, 0.9968],
      [1, 1],
    ];
    for (const [luma, alpha] of anchors) {
      expect(computePortraitTargetAlpha(luma, 1, 0.08)).toBeCloseTo(alpha, 5);
    }
  });

  it('exposes calibrated CF-03 constants matching deadzone spec', () => {
    expect(CHROMA_ALPHA_STRENGTH).toBe(0.55);
    expect(CHROMA_ALPHA_SAT_LOW).toBe(0.2);
    expect(CHROMA_ALPHA_SAT_HIGH).toBe(0.45);
    expect(CHROMA_ALPHA_INTENSITY_LOW).toBe(0.08);
    expect(CHROMA_ALPHA_INTENSITY_HIGH).toBe(0.24);
  });

  it('matches Phase 6B exactly when shadowInkFloor === 0 (disables both shadow & chroma)', () => {
    const samples: readonly (readonly [number, number, number])[] = [
      [40, 80, 25],
      [20, 55, 140],
      [110, 20, 25],
      [56, 66, 30],
      [155, 119, 100],
      [215, 225, 232],
    ];
    for (const [r, g, b] of samples) {
      const rL = srgbByteToLinear(r);
      const gL = srgbByteToLinear(g);
      const bL = srgbByteToLinear(b);
      const luma = linearRgbToLuminance(rL, gL, bL);
      expect(computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, 1, 0)).toBe(
        computePortraitTargetAlpha(luma, 1, 0),
      );
      expect(computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, 0.6, 0)).toBe(
        computePortraitTargetAlpha(luma, 0.6, 0),
      );
    }
  });
});

describe('CF-03 safety and colour-category behaviour', () => {
  it('keeps pure black, transparent white, and transparent saturated colours exactly zero', () => {
    expect(evalSrgb(0, 0, 0, 1, 0.08)).toBe(0);
    expect(evalSrgb(255, 255, 255, 0, 0.08)).toBe(0);
    expect(evalSrgb(20, 55, 140, 0, 0.08)).toBe(0);
    expect(evalSrgb(110, 20, 25, 0, 0.25)).toBe(0);
    expect(computeChromaAwarePortraitTargetAlpha(0, 0.2, 0.8, 0.1, 1, 0.08)).toBe(0);
  });

  it('suppresses near-black sensor noise and dark neutral pixels (zero leak at sat <= 0.20)', () => {
    const checkExactBase = (r: number, g: number, b: number) => {
      const rL = srgbByteToLinear(r);
      const gL = srgbByteToLinear(g);
      const bL = srgbByteToLinear(b);
      const luma = linearRgbToLuminance(rL, gL, bL);
      const base = computePortraitTargetAlpha(luma, 1, 0.08);
      expect(computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, 1, 0.08)).toBeCloseTo(
        base,
        12,
      );
    };
    checkExactBase(10, 6, 4); // max = 0.039 < 0.08
    checkExactBase(45, 45, 45); // sat = 0
    checkExactBase(55, 48, 44); // sat = 0.20 (at lower deadzone edge)
    checkExactBase(120, 120, 120); // mid neutral grey
  });

  it('keeps slightly tinted near-black shadow leakage minimal', () => {
    const rL = srgbByteToLinear(28);
    const gL = srgbByteToLinear(24);
    const bL = srgbByteToLinear(20);
    const luma = linearRgbToLuminance(rL, gL, bL);
    const base = computePortraitTargetAlpha(luma, 1, 0.08);
    const refined = computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, 1, 0.08);
    expect(refined - base).toBeLessThan(0.02);
  });

  it('lifts dark saturated colours materially while staying bounded in [0, 1]', () => {
    const darkSaturated: readonly (readonly [string, number, number, number])[] = [
      ['dark green', 40, 80, 25],
      ['dark blue', 20, 55, 140],
      ['dark red', 110, 20, 25],
      ['dark olive', 56, 66, 30],
      ['dark yellow-green', 72, 86, 28],
      ['dark terracotta', 118, 62, 30],
    ];
    for (const [label, r, g, b] of darkSaturated) {
      const rL = srgbByteToLinear(r);
      const gL = srgbByteToLinear(g);
      const bL = srgbByteToLinear(b);
      const luma = linearRgbToLuminance(rL, gL, bL);
      const base = computePortraitTargetAlpha(luma, 1, 0.08);
      const boosted = computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, 1, 0.08);
      expect(boosted, label).toBeGreaterThan(base + 0.2);
      expect(boosted, label).toBeLessThanOrEqual(1);
    }
  });

  it('has negligible impact on bright highlights and pure white', () => {
    const highlights: readonly (readonly [number, number, number])[] = [
      [215, 225, 232], // bright cloud
      [245, 246, 248], // near-white
      [255, 255, 255], // pure white
      [255, 220, 120], // bright saturated
    ];
    for (const [r, g, b] of highlights) {
      const rL = srgbByteToLinear(r);
      const gL = srgbByteToLinear(g);
      const bL = srgbByteToLinear(b);
      const luma = linearRgbToLuminance(rL, gL, bL);
      const base = computePortraitTargetAlpha(luma, 1, 0.08);
      const refined = computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, 1, 0.08);
      expect(refined - base).toBeLessThan(0.005);
      expect(refined).toBeLessThanOrEqual(1);
    }
    expect(evalSrgb(255, 255, 255, 1, 0.08)).toBe(1);
  });
});

describe('CF-03 mathematical properties', () => {
  it('rejects non-finite inputs and clamps out-of-range inputs safely', () => {
    expect(() => computeChromaAwarePortraitTargetAlpha(NaN, 0.1, 0.1, 0.1, 1, 0.08)).toThrow(
      RangeError,
    );
    expect(() => computeChromaAwarePortraitTargetAlpha(0.1, Infinity, 0.1, 0.1, 1, 0.08)).toThrow(
      RangeError,
    );
    expect(() => computeChromaAwarePortraitTargetAlpha(0.1, 0.1, 0.1, 0.1, NaN, 0.08)).toThrow(
      RangeError,
    );
    expect(() => computeChromaAwarePortraitTargetAlpha(0.1, 0.1, 0.1, 0.1, 1, -Infinity)).toThrow(
      RangeError,
    );
    expect(computeChromaAwarePortraitTargetAlpha(-0.5, 0.1, 0.2, 0.3, 1, 0.08)).toBe(0);
    expect(computeChromaAwarePortraitTargetAlpha(2, 1, 1, 1, 1, 0.08)).toBe(1);
  });

  it('applies source alpha linearly once (no double multiplication) and monotonically', () => {
    const rL = srgbByteToLinear(40);
    const gL = srgbByteToLinear(80);
    const bL = srgbByteToLinear(25);
    const luma = linearRgbToLuminance(rL, gL, bL);
    const full = computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, 1, 0.08);
    expect(computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, 0.5, 0.08)).toBeCloseTo(
      full * 0.5,
      10,
    );
    expect(computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, 0.25, 0.08)).toBeCloseTo(
      full * 0.25,
      10,
    );
    let prev = 0;
    for (let i = 0; i <= 20; i += 1) {
      const a = computeChromaAwarePortraitTargetAlpha(luma, rL, gL, bL, i / 20, 0.08);
      expect(a).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = a;
    }
  });

  it('is smooth across deadzone boundaries and monotonic in saturation for fixed luminance/max', () => {
    // Fix sRGB maxChannel = 0.45 and fixed luma = 0.05; sweep saturation 0..0.9 smoothly.
    const fixedLuma = 0.05;
    const maxS = 0.45;
    const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    let prev = -1;
    let maxStep = 0;
    for (let i = 0; i <= 90; i += 1) {
      const sat = i / 100;
      const minS = maxS * (1 - sat);
      const val = computeChromaAwarePortraitTargetAlpha(
        fixedLuma,
        toLin(minS),
        toLin(maxS),
        toLin(minS),
        1,
        0.08,
      );
      expect(Number.isFinite(val)).toBe(true);
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(1);
      if (prev >= 0) {
        expect(val).toBeGreaterThanOrEqual(prev - 1e-12);
        maxStep = Math.max(maxStep, val - prev);
      }
      prev = val;
    }
    // Smoothstep transition across [0.20, 0.45] has bounded step size (no jump discontinuity).
    expect(maxStep).toBeLessThan(0.04);
  });

  it('is strictly deterministic across repeated invocations', () => {
    const a = evalSrgb(40, 80, 25, 0.85, 0.08);
    const b = evalSrgb(40, 80, 25, 0.85, 0.08);
    expect(a).toBe(b);
  });
});

describe('CF-03 portrait-generator integration & contract preservation', () => {
  it('lifts dark saturated targets in solvePortraitTargets while preserving determinism and Contracts B & C', async () => {
    const w = 64;
    const h = 64;
    const rgba = makeChromaTestImage(w, h);
    const baseCfg: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      generationId: 301,
      seed: 104729,
      qualityTier: 'MEDIUM',
      minGlyphSize: 0.01,
      maxGlyphSize: 0.025,
    };
    const preflight = buildTypographyMetricsPreflight(baseCfg, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 52,
      aspectRatio: 40 / 52,
      supported: true,
      inkMass: 0.4,
    }));
    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: baseCfg.backgroundColor,
      subjectFocusBias: baseCfg.subjectFocusBias,
    });

    const solved1 = await solvePortraitTargets(grids, 1, baseCfg, preflight);
    const solved2 = await solvePortraitTargets(grids, 1, baseCfg, preflight);
    expect(solved1.targetCount).toBeGreaterThan(50);
    expect(solved1.targetCount).toBe(solved2.targetCount);
    expect(solved1.packedTargetsBuffer.byteLength).toBe(
      solved1.targetCount * WORKER_TRANSFER_FLOATS_PER_TARGET * 4,
    );
    expect(new Uint8Array(solved1.packedTargetsBuffer)).toEqual(
      new Uint8Array(solved2.packedTargetsBuffer),
    );

    const comp = decodeContractBToComposition({
      generationId: baseCfg.generationId,
      seed: baseCfg.seed,
      aspectRatio: solved1.aspectRatio,
      widthNorm: solved1.widthNorm,
      heightNorm: solved1.heightNorm,
      uniqueGraphemes: solved1.uniqueGraphemes,
      targetCount: solved1.targetCount,
      packedTargetsBuffer: solved1.packedTargetsBuffer,
    });

    // Verify floor=0 produces identical targetCount, positions, chars, and strictly disables chroma lift.
    const solvedFloor0 = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, shadowInkFloor: 0 },
      preflight,
    );
    const compFloor0 = decodeContractBToComposition({
      generationId: baseCfg.generationId,
      seed: baseCfg.seed,
      aspectRatio: solvedFloor0.aspectRatio,
      widthNorm: solvedFloor0.widthNorm,
      heightNorm: solvedFloor0.heightNorm,
      uniqueGraphemes: solvedFloor0.uniqueGraphemes,
      targetCount: solvedFloor0.targetCount,
      packedTargetsBuffer: solvedFloor0.packedTargetsBuffer,
    });
    expect(compFloor0.targets.length).toBe(comp.targets.length);
    for (let i = 0; i < comp.targets.length; i += 1) {
      expect(comp.targets[i]!.targetX).toBe(compFloor0.targets[i]!.targetX);
      expect(comp.targets[i]!.targetY).toBe(compFloor0.targets[i]!.targetY);
      expect(comp.targets[i]!.char).toBe(compFloor0.targets[i]!.char);
    }

    // Dark saturated bottom-left quadrant interior must exceed Phase 6B alpha computed on exact same luma.
    const darkGreenTargets = comp.targets.filter((t) => t.targetY > 0.25 && t.targetX < -0.15);
    expect(darkGreenTargets.length).toBeGreaterThan(0);
    for (const t of darkGreenTargets) {
      const rL = srgbByteToLinear(40);
      const gL = srgbByteToLinear(80);
      const bL = srgbByteToLinear(25);
      const luma = linearRgbToLuminance(rL, gL, bL);
      expect(t.targetAlpha).toBeGreaterThan(computePortraitTargetAlpha(luma, 1, 0.08) + 0.15);
    }

    // Verify Contract C (24 float32 / 96 bytes) packs cleanly with new targetAlpha.
    const atlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: baseCfg.fontFamily,
        fontWeight: baseCfg.fontWeight,
        uniqueGraphemes: comp.uniqueGraphemes,
        qualityTier: 'MEDIUM',
      },
      (_g, cellSizePx) => ({
        maskAlpha: new Uint8Array(cellSizePx * cellSizePx).fill(255),
        width: cellSizePx,
        height: cellSizePx,
        inkMinX: 0,
        inkMinY: 0,
        inkWidth: cellSizePx,
        inkHeight: cellSizePx,
      }),
    );
    const cBuf = buildContractCBuffer(comp, atlas.atlas);
    expect(GPU_INSTANCE_FLOATS_PER_INSTANCE).toBe(24);
    expect(GPU_INSTANCE_BYTES_PER_INSTANCE).toBe(96);
    expect(cBuf.data.byteLength).toBe(cBuf.metadata.instanceCount * 96);
    expect(cBuf.metadata.instanceCount).toBe(comp.targets.length);
  });
});
