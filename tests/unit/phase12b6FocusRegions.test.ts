import { describe, expect, it } from 'vitest';
import {
  FOCUS_REGION_FEATHER,
  FOCUS_REGION_MAX_BOOST,
  FOCUS_REGION_MAX_RADIUS,
  FOCUS_REGION_MIN_RADIUS,
  FOCUS_REGION_NONFOCUS_MAX_REDUCTION,
  FOCUS_REGION_PRIORITY_BOOST,
  MAX_FOCUS_REGIONS,
  buildFocusRegionWeightField,
  computeFocusAcceptanceMultiplier,
  computeFocusSizeScale,
  evaluateFocusRegionFalloff,
  normalizeFocusRegion,
  normalizeFocusRegions,
  sampleFocusRegionBoost,
  type FocusRegion,
} from '../../src/engine/portrait/focusRegions';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { computeGlyphFootprint, SpatialHashGrid } from '../../src/engine/portrait/spatialHash';
import {
  createDefaultGenerationConfig,
  createInitialStudioState,
} from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import type { GlyphPreflightMetric, TypographyMetricsPreflight } from '../../src/types/contracts';

function makePreflight(chars: string): TypographyMetricsPreflight {
  const unique = Array.from(new Set(chars.split('').filter((c) => c !== ' ')));
  const metricsByGlyph: GlyphPreflightMetric[] = unique.map((char, idx) => ({
    char,
    visualWidthPx: 30,
    visualHeightPx: 48,
    aspectRatio: 30 / 48,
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
    maxGlyphAspectRatio: 30 / 48,
  };
}

function makeTestImage() {
  return {
    fileName: 'portrait.jpg',
    mimeType: 'image/jpeg',
    format: 'JPEG' as const,
    fileSizeBytes: 12345,
    naturalWidth: 1000,
    naturalHeight: 1200,
    objectUrl: 'blob:test-portrait',
  };
}

function countSatCollisions(
  comp: ReturnType<typeof decodeContractBToComposition>,
  pf: TypographyMetricsPreflight,
): number {
  const aspectByChar = new Map(pf.metricsByGlyph.map((m) => [m.char, m.aspectRatio]));
  const aMax = pf.maxGlyphAspectRatio;
  const maxS = Math.max(...comp.targets.map((t) => t.targetSize), 0.01);
  const sh = new SpatialHashGrid(
    comp.widthNorm,
    comp.heightNorm,
    maxS * Math.hypot(aMax, 1) * 0.55,
    comp.targets.length + 1,
  );
  let collisions = 0;
  for (const t of comp.targets) {
    const asp = Math.min(aMax, aspectByChar.get(t.char) ?? aMax);
    const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1.0);
    if (!sh.canPlaceFootprint(t.targetX, t.targetY, fp)) collisions += 1;
    sh.insertFootprint(t.targetX, t.targetY, fp);
  }
  return collisions;
}

describe('Phase 12B-6: focus-region weighting model', () => {
  it('returns null field for empty/absent focus regions and exact 1.0 multiplier', () => {
    expect(buildFocusRegionWeightField(32, 32, undefined)).toBeNull();
    expect(buildFocusRegionWeightField(32, 32, null)).toBeNull();
    expect(buildFocusRegionWeightField(32, 32, [])).toBeNull();
    expect(computeFocusAcceptanceMultiplier(0, 0)).toBe(1);
    expect(computeFocusSizeScale(0)).toBe(1);
  });

  it('gives full priority in core, smooth radial decay in feather band, and exact zero outside', () => {
    const region: FocusRegion = {
      id: 'f1',
      x: 0.5,
      y: 0.5,
      rx: 0.2,
      ry: 0.2,
      priority: 'high',
    };
    const innerEdge = 1 - FOCUS_REGION_FEATHER;
    expect(evaluateFocusRegionFalloff(0.5, 0.5, region)).toBe(1);
    expect(evaluateFocusRegionFalloff(0.5 + 0.2 * innerEdge * 0.9, 0.5, region)).toBe(1);
    const midFeather = evaluateFocusRegionFalloff(0.5 + 0.2 * (innerEdge + 0.175), 0.5, region);
    expect(midFeather).toBeGreaterThan(0);
    expect(midFeather).toBeLessThan(1);
    expect(evaluateFocusRegionFalloff(0.7, 0.5, region)).toBe(0);
    expect(evaluateFocusRegionFalloff(0.95, 0.95, region)).toBe(0);

    // Strictly non-increasing radially from center to boundary.
    let prev = 1;
    for (let i = 0; i <= 50; i += 1) {
      const f = evaluateFocusRegionFalloff(0.5 + (0.25 * i) / 50, 0.5, region);
      expect(f).toBeLessThanOrEqual(prev + 1e-12);
      prev = f;
    }
  });

  it('combines overlapping regions with bounded max (never multiplies) and behaves monotonically across priorities', () => {
    const rLow: FocusRegion = { id: 'a', x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, priority: 'low' };
    const rMed: FocusRegion = { id: 'b', x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, priority: 'medium' };
    const rHigh: FocusRegion = { id: 'c', x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, priority: 'high' };

    const bLow = sampleFocusRegionBoost(0.5, 0.5, [rLow]);
    const bMed = sampleFocusRegionBoost(0.5, 0.5, [rMed]);
    const bHigh = sampleFocusRegionBoost(0.5, 0.5, [rHigh]);
    expect(bLow).toBeLessThan(bMed);
    expect(bMed).toBeLessThan(bHigh);
    expect(bHigh).toBe(FOCUS_REGION_MAX_BOOST);

    // Overlapping low + medium + high stays capped at MAX_BOOST, order-independent.
    expect(sampleFocusRegionBoost(0.5, 0.5, [rLow, rMed, rHigh])).toBe(FOCUS_REGION_MAX_BOOST);
    expect(sampleFocusRegionBoost(0.5, 0.5, [rHigh, rHigh])).toBe(FOCUS_REGION_MAX_BOOST);
    expect(computeFocusAcceptanceMultiplier(0, FOCUS_REGION_MAX_BOOST)).toBeCloseTo(
      1 - FOCUS_REGION_NONFOCUS_MAX_REDUCTION,
      10,
    );
    expect(FOCUS_REGION_PRIORITY_BOOST.low).toBeLessThan(FOCUS_REGION_PRIORITY_BOOST.medium);
    expect(FOCUS_REGION_PRIORITY_BOOST.medium).toBeLessThan(FOCUS_REGION_PRIORITY_BOOST.high);
  });

  it('normalizes out-of-range coordinates, rejects degenerate/non-finite regions, and caps at MAX_FOCUS_REGIONS', () => {
    expect(
      normalizeFocusRegion({ id: '', x: 0.5, y: 0.5, rx: 0.1, ry: 0.1, priority: 'high' }),
    ).toBeNull();
    expect(
      normalizeFocusRegion({ id: 'd1', x: 0.5, y: 0.5, rx: 0, ry: 0.1, priority: 'high' }),
    ).toBeNull();
    expect(
      normalizeFocusRegion({ id: 'd2', x: Number.NaN, y: 0.5, rx: 0.1, ry: 0.1, priority: 'high' }),
    ).toBeNull();
    const clamped = normalizeFocusRegion({
      id: 'c1',
      x: -2,
      y: 3,
      rx: 0.001,
      ry: 5,
      priority: 'invalid' as 'medium',
    });
    expect(clamped).toEqual({
      id: 'c1',
      x: 0,
      y: 1,
      rx: FOCUS_REGION_MIN_RADIUS,
      ry: FOCUS_REGION_MAX_RADIUS,
      priority: 'medium',
    });

    const many = Array.from({ length: MAX_FOCUS_REGIONS + 5 }, (_, i) => ({
      id: `r${i}`,
      x: 0.5,
      y: 0.5,
      rx: 0.1,
      ry: 0.1,
      priority: 'medium' as const,
    }));
    expect(normalizeFocusRegions(many)).toHaveLength(MAX_FOCUS_REGIONS);
    expect(() => buildFocusRegionWeightField(0, 16, many)).toThrow(RangeError);
  });
});

describe('Phase 12B-6: portrait solver integration & P1-P5 contract preservation', () => {
  it('preserves bit-exact baseline when focusRegions is empty, boosts focused region deterministically, and keeps 0 SAT collisions + 100% custom/words sequence', async () => {
    const w = 128;
    const h = 128;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        // Symmetric mid-tone texture on both left and right halves so baseline is balanced.
        const checker = ((Math.floor(x / 6) + Math.floor(y / 6)) % 2) * 35;
        const v = 90 + checker;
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
    const baseCfg = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW' as const,
      characterSource: 'DIVYANSHU',
      characterSourceMode: 'custom' as const,
      seed: 104729,
      minGlyphSize: 0.014,
      maxGlyphSize: 0.036,
    };
    const pf = makePreflight('DIVYANSHU');

    const baseRun = await solvePortraitTargets(grids, 1, baseCfg, pf);
    const emptyRun = await solvePortraitTargets(grids, 1, { ...baseCfg, focusRegions: [] }, pf);
    expect(new Uint8Array(emptyRun.packedTargetsBuffer)).toEqual(
      new Uint8Array(baseRun.packedTargetsBuffer),
    );

    const focusLeft: readonly FocusRegion[] = [
      { id: 'left', x: 0.28, y: 0.5, rx: 0.18, ry: 0.22, priority: 'high' },
    ];
    const focusRun1 = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, focusRegions: focusLeft },
      pf,
    );
    const focusRun2 = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, focusRegions: focusLeft },
      pf,
    );
    // Strict determinism.
    expect(new Uint8Array(focusRun1.packedTargetsBuffer)).toEqual(
      new Uint8Array(focusRun2.packedTargetsBuffer),
    );

    const decode = (r: typeof baseRun) =>
      decodeContractBToComposition({
        generationId: 1,
        seed: baseCfg.seed,
        aspectRatio: 1,
        widthNorm: r.widthNorm,
        heightNorm: r.heightNorm,
        uniqueGraphemes: r.uniqueGraphemes,
        targetCount: r.targetCount,
        packedTargetsBuffer: r.packedTargetsBuffer,
      });

    const baseComp = decode(baseRun);
    const focusComp = decode(focusRun1);

    const countIn = (comp: typeof baseComp, x0: number, x1: number) =>
      comp.targets.filter((t) => {
        const u = t.targetX + 0.5;
        const v = t.targetY + 0.5;
        return u >= x0 && u < x1 && v >= 0.32 && v < 0.68;
      }).length;

    const baseLeft = countIn(baseComp, 0.12, 0.44);
    const focusLeftCount = countIn(focusComp, 0.12, 0.44);
    const focusRightCount = countIn(focusComp, 0.56, 0.88);

    expect(focusLeftCount).toBeGreaterThan(baseLeft);
    // Non-focus side remains populated (never vanishes).
    expect(focusRightCount).toBeGreaterThan(0);
    // Zero SAT collisions.
    expect(countSatCollisions(focusComp, pf)).toBe(0);
    // 100% exact sequence fidelity in custom mode.
    const seq = 'DIVYANSHU';
    for (let i = 0; i < focusComp.targets.length; i += 1) {
      expect(focusComp.targets[i]!.char).toBe(seq[i % seq.length]);
    }
  });
});

describe('Phase 12B-6: studioReducer focus-region lifecycle', () => {
  it('supports add, update, remove, clear, and auto-clears on crop/replace/remove/reset', () => {
    let state = studioReducer(createInitialStudioState(), {
      type: 'SET_IMAGE_SOURCE',
      image: makeTestImage(),
    });
    expect(state.config.focusRegions).toBeUndefined();

    state = studioReducer(state, {
      type: 'ADD_FOCUS_REGION',
      region: { id: 'f1', x: 0.3, y: 0.4, rx: 0.15, ry: 0.15, priority: 'medium' },
    });
    expect(state.config.focusRegions).toHaveLength(1);

    state = studioReducer(state, {
      type: 'UPDATE_FOCUS_REGION',
      id: 'f1',
      patch: { priority: 'high', x: 0.35 },
    });
    expect(state.config.focusRegions?.[0]?.priority).toBe('high');
    expect(state.config.focusRegions?.[0]?.x).toBe(0.35);

    // Quality tier & mode changes preserve focus regions.
    state = studioReducer(state, { type: 'SET_QUALITY_TIER', tier: 'MEDIUM' });
    state = studioReducer(state, { type: 'SET_CHARACTER_SOURCE_MODE', mode: 'words' });
    expect(state.config.focusRegions).toHaveLength(1);

    // Crop change clears stale coordinates.
    state = studioReducer(state, {
      type: 'APPLY_IMAGE_CROP',
      crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      aspectPreset: 'free',
    });
    expect(state.config.focusRegions).toBeUndefined();

    // Add again, then image replacement clears.
    state = studioReducer(state, {
      type: 'ADD_FOCUS_REGION',
      region: { id: 'f2', x: 0.5, y: 0.5, rx: 0.12, ry: 0.12, priority: 'low' },
    });
    expect(state.config.focusRegions).toHaveLength(1);
    state = studioReducer(state, { type: 'SET_IMAGE_SOURCE', image: makeTestImage() });
    expect(state.config.focusRegions).toBeUndefined();

    // Remove & clear work cleanly.
    state = studioReducer(state, {
      type: 'ADD_FOCUS_REGION',
      region: { id: 'f3', x: 0.2, y: 0.2, rx: 0.1, ry: 0.1, priority: 'low' },
    });
    state = studioReducer(state, {
      type: 'ADD_FOCUS_REGION',
      region: { id: 'f4', x: 0.7, y: 0.7, rx: 0.1, ry: 0.1, priority: 'high' },
    });
    state = studioReducer(state, { type: 'REMOVE_FOCUS_REGION', id: 'f3' });
    expect(state.config.focusRegions?.map((r) => r.id)).toEqual(['f4']);
    state = studioReducer(state, { type: 'CLEAR_FOCUS_REGIONS' });
    expect(state.config.focusRegions).toBeUndefined();

    // Reset clears focus regions.
    state = studioReducer(state, {
      type: 'ADD_FOCUS_REGION',
      region: { id: 'f5', x: 0.5, y: 0.5, rx: 0.15, ry: 0.15, priority: 'high' },
    });
    state = studioReducer(state, { type: 'RESET_STUDIO_DEFAULTS' });
    expect(state.config.focusRegions).toBeUndefined();
  });
});
