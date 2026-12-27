import { describe, expect, it } from 'vitest';
import {
  PASS1_COHERENCE_MIN,
  PASS1_STRONG_EDGE_BYPASS,
  computeCoherenceWindowRadius,
  computePass1AnchorScore,
  computeStructureTensorCoherence,
  isPass1AnchorEligible,
} from '../../src/engine/portrait/pass1AnchorAllocation';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import { computeTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import type { GlyphPreflightMetric, TypographyMetricsPreflight } from '../../src/types/contracts';

function makePreflight(chars: string): TypographyMetricsPreflight {
  const unique = Array.from(new Set(chars.split('').filter((c) => c !== ' ')));
  const metricsByGlyph: GlyphPreflightMetric[] = unique.map((char) => ({
    char,
    visualWidthPx: 32,
    visualHeightPx: 48,
    aspectRatio: 32 / 48,
    supported: true,
    inkMass: 0.45,
  }));
  return {
    fontFamily: 'Inter',
    fontWeight: 600,
    measurementFontPx: 64,
    visibleSequence: chars.split(''),
    uniqueGraphemes: unique,
    unsupportedGraphemes: [],
    metricsByGlyph,
    maxGlyphAspectRatio: 32 / 48,
  };
}

describe('Phase 12B-5 (P5): Pass 1 structure-tensor coherence allocation', () => {
  it('assigns high coherence to clean straight boundaries and low coherence to isotropic clutter', () => {
    const w = 64;
    const h = 64;
    const mag = new Float32Array(w * h);
    const ang = new Float32Array(w * h);

    // Left half: strong clean vertical edge along x=16 (theta = 0 everywhere).
    for (let y = 4; y < h - 4; y += 1) {
      for (let x = 14; x <= 18; x += 1) {
        mag[y * w + x] = 0.7;
        ang[y * w + x] = 0;
      }
    }

    // Right half: isotropic checkerboard/leaf-like alternating perpendicular gradients.
    for (let y = 8; y < h - 8; y += 1) {
      for (let x = 36; x < w - 8; x += 1) {
        mag[y * w + x] = 0.6;
        ang[y * w + x] = (x + y) % 2 === 0 ? 0 : Math.PI * 0.5;
      }
    }

    const coh = computeStructureTensorCoherence(mag, ang, w, h, 3);
    const edgeCoh = coh[32 * w + 16]!;
    const clutterCoh = coh[32 * w + 46]!;

    expect(edgeCoh).toBeGreaterThan(0.95);
    expect(clutterCoh).toBeLessThan(0.25);
    expect(isPass1AnchorEligible(edgeCoh, 0.7)).toBe(true);
    expect(isPass1AnchorEligible(clutterCoh, 0.6)).toBe(false);
    // Strong isolated corner/feature bypasses coherence gate safely.
    expect(isPass1AnchorEligible(clutterCoh, PASS1_STRONG_EDGE_BYPASS)).toBe(true);
  });

  it('handles empty, zero, small, and non-finite inputs safely', () => {
    expect(computeCoherenceWindowRadius(16, 16)).toBe(2);
    expect(computeCoherenceWindowRadius(384, 512)).toBe(3);
    expect(computeCoherenceWindowRadius(768, 768)).toBe(4);

    const cohZero = computeStructureTensorCoherence(
      new Float32Array(16),
      new Float32Array(16),
      4,
      4,
    );
    expect(Array.from(cohZero)).toEqual(new Array(16).fill(0));

    const badMag = new Float32Array([Number.NaN, 0.5, 0.5, Number.POSITIVE_INFINITY]);
    const badAng = new Float32Array([0, Number.NaN, 0, 0]);
    const cohBad = computeStructureTensorCoherence(badMag, badAng, 2, 2);
    for (const v of cohBad) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }

    expect(computePass1AnchorScore(0.8, 1.0)).toBeCloseTo(0.8, 10);
    expect(computePass1AnchorScore(0.8, 0.0)).toBeLessThan(computePass1AnchorScore(0.8, 1.0));
    expect(isPass1AnchorEligible(PASS1_COHERENCE_MIN, 0.1)).toBe(true);
    expect(isPass1AnchorEligible(PASS1_COHERENCE_MIN - 0.01, 0.1)).toBe(false);
  });

  it('suppresses repetitive checkerboard clutter in Pass 1 while preserving coherent silhouette anchors and determinism', async () => {
    const w = 128;
    const h = 128;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        let v = 24;
        // Left half: crisp bright vertical rectangle (coherent portrait/structural contour).
        if (x >= 16 && x <= 48 && y >= 24 && y <= 104) v = 220;
        // Right half: dense isotropic checkerboard texture (repetitive foliage-like clutter).
        if (x >= 72 && x < 120 && y >= 20 && y < 108) {
          v = (Math.floor(x / 2) + Math.floor(y / 2)) % 2 === 0 ? 195 : 40;
        }
        const i = (y * w + x) * 4;
        rgba[i] = v;
        rgba[i + 1] = v;
        rgba[i + 2] = v;
        rgba[i + 3] = 255;
      }
    }

    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.2,
    });
    const config = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW' as const,
      characterSource: 'DIVYANSHU',
      characterSourceMode: 'custom' as const,
      seed: 104729,
      minGlyphSize: 0.022,
      maxGlyphSize: 0.055,
    };
    const pf = makePreflight('DIVYANSHU');

    const run1 = await solvePortraitTargets(grids, 1, config, pf);
    const run2 = await solvePortraitTargets(grids, 1, config, pf);
    expect(new Uint8Array(run1.packedTargetsBuffer)).toEqual(
      new Uint8Array(run2.packedTargetsBuffer),
    );

    const comp = decodeContractBToComposition({
      generationId: 1,
      seed: config.seed,
      aspectRatio: 1,
      widthNorm: run1.widthNorm,
      heightNorm: run1.heightNorm,
      uniqueGraphemes: run1.uniqueGraphemes,
      targetCount: run1.targetCount,
      packedTargetsBuffer: run1.packedTargetsBuffer,
    });

    let leftBoundaryP0 = 0;
    let clutterInteriorP0 = 0;
    let clutterTotal = 0;
    for (const t of comp.targets) {
      const u = t.targetX + 0.5;
      const v = t.targetY + 0.5;
      if (u >= 0.1 && u <= 0.42 && v >= 0.16 && v <= 0.84 && t.priority === 0) {
        leftBoundaryP0 += 1;
      }
      // Strictly interior to checkerboard (excluding outer coherent border).
      if (u >= 0.62 && u <= 0.88 && v >= 0.22 && v <= 0.78) {
        clutterTotal += 1;
        if (t.priority === 0) clutterInteriorP0 += 1;
      }
    }

    expect(leftBoundaryP0).toBeGreaterThan(0);
    // Interior repetitive clutter receives fewer Pass 1 anchors than the coherent boundary,
    // while Pass 2 still populates the region cleanly (not left empty!).
    expect(clutterInteriorP0).toBeLessThan(leftBoundaryP0);
    expect(clutterTotal).toBeGreaterThan(0);

    // Exact custom reading order preserved 100%.
    const seq = 'DIVYANSHU';
    for (let i = 0; i < comp.targets.length; i += 1) {
      expect(comp.targets[i]!.char).toBe(seq[i % seq.length]);
    }
  });

  it('throws cleanly on invalid dimensions or mismatched edge arrays', () => {
    expect(() =>
      computeStructureTensorCoherence(new Float32Array(4), new Float32Array(4), 0, 4),
    ).toThrow(RangeError);
    expect(() =>
      computeStructureTensorCoherence(new Float32Array(4), new Float32Array(5), 2, 2),
    ).toThrow(RangeError);
  });

  it('remains compatible with typography preflight helper in non-custom words mode', async () => {
    const w = 96;
    const h = 96;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const v = x > 48 ? 200 : 30;
        const i = (y * w + x) * 4;
        rgba[i] = v;
        rgba[i + 1] = v;
        rgba[i + 2] = v;
        rgba[i + 3] = 255;
      }
    }
    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.2,
    });
    const pf = await computeTypographyMetricsPreflight(
      { characterSource: 'NUMORA PORTRAIT LIGHT', fontFamily: 'Inter', fontWeight: 600 },
      64,
    );
    const solved = await solvePortraitTargets(
      grids,
      1,
      {
        ...createDefaultGenerationConfig(),
        qualityTier: 'LOW',
        characterSource: 'NUMORA PORTRAIT LIGHT',
        characterSourceMode: 'words',
        seed: 104729,
      },
      pf,
    );
    expect(solved.targetCount).toBeGreaterThan(0);
    expect(solved.stats.passCounts[0]).toBeGreaterThan(0);
  });
});
