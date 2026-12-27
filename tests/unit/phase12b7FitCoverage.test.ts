import { describe, expect, it } from 'vitest';
import {
  FOOTPRINT_BOUNDS_FLOAT32_EPS,
  clampCenterForFootprint,
  computeGeometricCoverageSummary,
  computeRotatedFootprintExtents,
  isFootprintWithinBounds,
} from '../../src/engine/portrait/portraitFitCoverage';
import { computeGlyphFootprint, SpatialHashGrid } from '../../src/engine/portrait/spatialHash';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { GlyphPreflightMetric, TypographyMetricsPreflight } from '../../src/types/contracts';

function makePreflight(chars: string): TypographyMetricsPreflight {
  const unique = Array.from(new Set(chars.split('').filter((c) => c !== ' ')));
  const metricsByGlyph: GlyphPreflightMetric[] = unique.map((char, idx) => ({
    char,
    visualWidthPx: 32,
    visualHeightPx: 48,
    aspectRatio: 32 / 48,
    supported: true,
    inkMass: 0.25 + (idx / Math.max(1, unique.length - 1)) * 0.65,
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

describe('Phase 12B-7: rotated footprint bounds & coverage metrics', () => {
  it('computes exact rotated half-extents and rejects clipped boundary corners', () => {
    const upright = computeGlyphFootprint(0.1, 0.5, 0, 1);
    expect(computeRotatedFootprintExtents(upright)).toEqual({ extX: 0.025, extY: 0.05 });

    // Center inside [-0.5, 0.5], but upright corner sticks out past +0.5 -> rejected!
    expect(isFootprintWithinBounds(0.49, 0, upright, 0.5, 0.5)).toBe(false);
    // Clamped flush inside frame with Float32 safety epsilon -> accepted!
    const clamped = clampCenterForFootprint(0.49, 0.48, upright, 0.5, 0.5);
    expect(clamped).not.toBeNull();
    expect(isFootprintWithinBounds(clamped!.cx, clamped!.cy, upright, 0.5, 0.5)).toBe(true);
    expect(clamped!.cx + upright.halfWidth).toBeCloseTo(0.5 - FOOTPRINT_BOUNDS_FLOAT32_EPS, 10);

    // Rotated 45° footprint expands diagonal extent past upright width/height.
    const rotated = computeGlyphFootprint(0.1, 0.5, Math.PI * 0.25, 1);
    const rotExt = computeRotatedFootprintExtents(rotated);
    expect(rotExt.extX).toBeGreaterThan(upright.halfWidth);
    expect(isFootprintWithinBounds(0.47, 0, rotated, 0.5, 0.5)).toBe(false);
  });

  it('handles empty input, zero/invalid dimensions, oversized footprints, and non-finite coordinates safely', () => {
    const empty = computeGeometricCoverageSummary([], 0.75, 1);
    expect(empty.targetCount).toBe(0);
    expect(empty.analyticCoverageFraction).toBe(0);
    expect(empty.cornerOutOfBoundsCount).toBe(0);

    const huge = computeGlyphFootprint(2, 1, 0, 1);
    expect(isFootprintWithinBounds(0, 0, huge, 0.5, 0.5)).toBe(false);
    expect(clampCenterForFootprint(0, 0, huge, 0.5, 0.5)).toBeNull();
    expect(isFootprintWithinBounds(Number.NaN, 0, huge, 0.5, 0.5)).toBe(false);
    expect(isFootprintWithinBounds(0, 0, huge, 0, 0.5)).toBe(false);
    expect(() => computeGeometricCoverageSummary([], 0, 1)).toThrow(RangeError);
  });

  it('summarizes partial, rotated, and overlapping footprint coverage deterministically', () => {
    const fpA = computeGlyphFootprint(0.2, 1, 0, 1);
    const fpB = computeGlyphFootprint(0.2, 1, Math.PI * 0.25, 1);
    const summary = computeGeometricCoverageSummary(
      [
        { targetX: -0.25, targetY: 0, footprint: fpA },
        { targetX: 0.49, targetY: 0, footprint: fpB },
      ],
      1,
      1,
    );
    expect(summary.targetCount).toBe(2);
    expect(summary.sumFootprintArea).toBeCloseTo(0.08, 10);
    expect(summary.analyticCoverageFraction).toBeCloseTo(0.08, 10);
    expect(summary.centerOutOfBoundsCount).toBe(0);
    expect(summary.cornerOutOfBoundsCount).toBe(1);
    expect(Number.isFinite(summary.densityCv4x4)).toBe(true);
  });
});

describe('Phase 12B-7: portrait solver zero-clipping & contract preservation', () => {
  it('places zero center- or corner-clipped glyphs across 4:5 crop while preserving determinism, 0 SAT collisions, 100% custom sequence, and P6 focus compatibility', async () => {
    const w = 96;
    const h = 120; // exact 4:5 ratio (previously hit Float32 0.40000000596 overshoot!)
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        // Strong edge right near every border to provoke edge placement attempts.
        const isBorder = x < 4 || x >= w - 4 || y < 4 || y >= h - 4;
        const v = isBorder ? 225 : 95 + ((x + y) % 2) * 30;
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
    const pf = makePreflight('DIVYANSHU');
    const cfg = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW' as const,
      characterSource: 'DIVYANSHU',
      characterSourceMode: 'custom' as const,
      seed: 104729,
      minGlyphSize: 0.016,
      maxGlyphSize: 0.036,
    };

    const r1 = await solvePortraitTargets(grids, w / h, cfg, pf);
    const r2 = await solvePortraitTargets(grids, w / h, cfg, pf);
    expect(new Uint8Array(r1.packedTargetsBuffer)).toEqual(new Uint8Array(r2.packedTargetsBuffer));

    const comp = decodeContractBToComposition({
      generationId: 1,
      seed: cfg.seed,
      aspectRatio: w / h,
      widthNorm: r1.widthNorm,
      heightNorm: r1.heightNorm,
      uniqueGraphemes: r1.uniqueGraphemes,
      targetCount: r1.targetCount,
      packedTargetsBuffer: r1.packedTargetsBuffer,
    });

    const halfW = comp.widthNorm * 0.5;
    const halfH = comp.heightNorm * 0.5;
    const aMax = pf.maxGlyphAspectRatio;
    const aspectByChar = new Map(pf.metricsByGlyph.map((m) => [m.char, m.aspectRatio]));
    const sh = new SpatialHashGrid(comp.widthNorm, comp.heightNorm, 0.04, comp.targets.length + 1);
    const seq = 'DIVYANSHU';

    for (let i = 0; i < comp.targets.length; i += 1) {
      const t = comp.targets[i]!;
      expect(t.char).toBe(seq[i % seq.length]);
      const asp = Math.min(aMax, aspectByChar.get(t.char) ?? aMax);
      const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1);
      // Strict post-Float32-serialization center & rotated-corner containment!
      expect(Math.abs(t.targetX)).toBeLessThanOrEqual(halfW);
      expect(Math.abs(t.targetY)).toBeLessThanOrEqual(halfH);
      expect(isFootprintWithinBounds(t.targetX, t.targetY, fp, halfW, halfH, 0)).toBe(true);
      expect(sh.canPlaceFootprint(t.targetX, t.targetY, fp)).toBe(true);
      sh.insertFootprint(t.targetX, t.targetY, fp);
    }

    // P6 focus region remains active and collision-free.
    const rFocus = await solvePortraitTargets(
      grids,
      w / h,
      {
        ...cfg,
        focusRegions: [{ id: 'f1', x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, priority: 'high' }],
      },
      pf,
    );
    expect(rFocus.targetCount).toBeGreaterThan(0);
    expect(new Uint8Array(rFocus.packedTargetsBuffer)).not.toEqual(
      new Uint8Array(r1.packedTargetsBuffer),
    );
  });

  it('keeps zero corner-clipped glyphs when tone-aware assignment swaps narrow glyphs for wider glyphs on frame edges', async () => {
    const w = 96;
    const h = 120;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const isBorder = x < 6 || x >= w - 6 || y < 6 || y >= h - 6;
        const v = isBorder ? 240 : 120;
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
    // Narrow low-ink 'I' vs wide high-ink 'W' encourages border tone-swaps to expand footprint width.
    const metricsByGlyph: GlyphPreflightMetric[] = [
      {
        char: 'I',
        visualWidthPx: 14,
        visualHeightPx: 48,
        aspectRatio: 14 / 48,
        supported: true,
        inkMass: 0.22,
      },
      {
        char: 'M',
        visualWidthPx: 40,
        visualHeightPx: 48,
        aspectRatio: 40 / 48,
        supported: true,
        inkMass: 0.62,
      },
      {
        char: 'W',
        visualWidthPx: 50,
        visualHeightPx: 48,
        aspectRatio: 50 / 48,
        supported: true,
        inkMass: 0.78,
      },
    ];
    const pf: TypographyMetricsPreflight = {
      fontFamily: 'Inter',
      fontWeight: 600,
      measurementFontPx: 64,
      visibleSequence: ['I', 'M', 'W'],
      uniqueGraphemes: ['I', 'M', 'W'],
      unsupportedGraphemes: [],
      metricsByGlyph,
      maxGlyphAspectRatio: 50 / 48,
    };
    const cfg = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW' as const,
      characterSource: 'IMW',
      characterSourceMode: 'letters' as const,
      seed: 104729,
      minGlyphSize: 0.016,
      maxGlyphSize: 0.036,
    };
    const solved = await solvePortraitTargets(grids, w / h, cfg, pf);
    const comp = decodeContractBToComposition({
      generationId: 2,
      seed: cfg.seed,
      aspectRatio: w / h,
      widthNorm: solved.widthNorm,
      heightNorm: solved.heightNorm,
      uniqueGraphemes: solved.uniqueGraphemes,
      targetCount: solved.targetCount,
      packedTargetsBuffer: solved.packedTargetsBuffer,
    });
    const halfW = comp.widthNorm * 0.5;
    const halfH = comp.heightNorm * 0.5;
    const aMax = pf.maxGlyphAspectRatio;
    const aspectByChar = new Map(metricsByGlyph.map((m) => [m.char, m.aspectRatio]));
    const sh = new SpatialHashGrid(comp.widthNorm, comp.heightNorm, 0.04, comp.targets.length + 1);
    for (let i = 0; i < comp.targets.length; i += 1) {
      const t = comp.targets[i]!;
      const asp = Math.min(aMax, aspectByChar.get(t.char) ?? aMax);
      const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1);
      expect(isFootprintWithinBounds(t.targetX, t.targetY, fp, halfW, halfH, 0)).toBe(true);
      expect(sh.canPlaceFootprint(t.targetX, t.targetY, fp)).toBe(true);
      sh.insertFootprint(t.targetX, t.targetY, fp);
    }
  });
});
