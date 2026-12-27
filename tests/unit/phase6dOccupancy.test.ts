import { beforeEach, describe, expect, it } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { computeGlyphFootprint } from '../../src/engine/portrait/spatialHash';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import {
  OccupancyGrid,
  StratifiedProposalSampler,
  defaultOccupancyCellSize,
} from '../../src/engine/portrait/occupancyGrid';
import { resetSharedSubjectAnalysisCache } from '../../src/engine/portrait/subjectAnalysisCache';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createMulberry32 } from '../../src/utils/prng';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { GenerationConfig } from '../../src/types/contracts';
import { aspectMapFromMetrics, countRotatedRectCollisions } from './rectCollisionAssertions';

describe('OccupancyGrid', () => {
  it('initializes with bounded memory and validates dimensions', () => {
    const grid = new OccupancyGrid(0.75, 1, defaultOccupancyCellSize(0.75, 1));
    expect(grid.cols * grid.rows).toBeGreaterThan(1000);
    expect(grid.data.byteLength).toBeLessThanOrEqual(16384 * 4);
    expect([...new Set(grid.data)]).toEqual([0]);
    expect(() => new OccupancyGrid(0, 1, 0.01)).toThrow(RangeError);
    expect(() => new OccupancyGrid(0.75, 1, 0)).toThrow(RangeError);
    expect(() => new OccupancyGrid(0.75, Number.NaN, 0.01)).toThrow(RangeError);
    expect(() => defaultOccupancyCellSize(-1, 1)).toThrow(RangeError);
  });

  it('registers axis-aligned and rotated footprints with partial coverage', () => {
    const grid = new OccupancyGrid(1, 1, 0.1);
    expect(grid.occupancyAt(0, 0)).toBe(0);
    const square = computeGlyphFootprint(0.2, 1, 0, 1);
    grid.registerFootprint(0, 0, square);
    expect(grid.occupancyAt(0, 0)).toBeGreaterThan(0.8);
    expect(grid.occupancyAt(-0.45, -0.45)).toBe(0);

    const rotated = new OccupancyGrid(1, 1, 0.1);
    const diamond = computeGlyphFootprint(0.3, 1, Math.PI / 4, 1);
    rotated.registerFootprint(0, 0, diamond);
    expect(rotated.occupancyAt(0, 0)).toBeGreaterThan(0.5);
    expect(rotated.occupancyAt(0.45, 0)).toBeLessThan(rotated.occupancyAt(0, 0));
  });

  it('accumulates multiple footprints clamped to 1 and rejects invalid input', () => {
    const grid = new OccupancyGrid(1, 1, 0.1);
    const fp = computeGlyphFootprint(0.2, 1, 0, 1);
    grid.registerFootprint(0, 0, fp);
    grid.registerFootprint(0, 0, fp);
    expect(grid.occupancyAt(0, 0)).toBeLessThanOrEqual(1);
    expect(() => grid.registerFootprint(Number.NaN, 0, fp)).toThrow(RangeError);
    expect(() => grid.occupancyAt(0, Infinity)).toThrow(RangeError);
    expect(() => grid.localOccupancy(0, 0, -1)).toThrow(RangeError);
  });

  it('clamps cell lookups at canvas corners and edges', () => {
    const grid = new OccupancyGrid(0.75, 1, 0.1);
    expect(grid.cellIndexAt(-0.375, -0.5)).toBe(0);
    expect(grid.cellIndexAt(0.375, 0.5)).toBe(grid.cols * grid.rows - 1);
    expect(grid.cellIndexAt(99, 99)).toBe(grid.cols * grid.rows - 1);
    expect(grid.cellIndexAt(-99, -99)).toBe(0);
  });

  it('findGaps returns deterministic least-occupied-first gaps and respects maxGaps', () => {
    const grid = new OccupancyGrid(1, 1, 0.1);
    const fp = computeGlyphFootprint(0.5, 1, 0, 1);
    grid.registerFootprint(-0.25, 0, fp); // occupy left half
    const gaps = grid.findGaps(5);
    expect(gaps.length).toBe(5);
    for (const gap of gaps) {
      expect(gap.occupancy).toBeLessThan(0.3);
      expect(gap.freeRadius).toBeGreaterThan(0);
    }
    // Untouched right-half corners are legitimate gaps; gaps inside the footprint are not.
    expect(gaps.filter((g) => g.cx > 0).length).toBeGreaterThanOrEqual(2);
    const again = grid.findGaps(5);
    expect(again).toEqual(gaps);
    expect(grid.findGaps(0)).toEqual([]);
    expect(() => grid.findGaps(-1)).toThrow(RangeError);
  });

  it('findGaps on an empty grid returns spaced centres covering the canvas', () => {
    const grid = new OccupancyGrid(1, 1, 0.1);
    const gaps = grid.findGaps(20);
    expect(gaps.length).toBe(20);
    const centers = new Set(gaps.map((g) => g.cellIndex));
    expect(centers.size).toBe(20);
  });
});

describe('StratifiedProposalSampler', () => {
  it('is deterministic for identical seeds and covers distinct cells before repeats', () => {
    const gridA = new OccupancyGrid(0.75, 1, 0.05);
    const gridB = new OccupancyGrid(0.75, 1, 0.05);
    const a = new StratifiedProposalSampler(gridA, createMulberry32(4242));
    const b = new StratifiedProposalSampler(gridB, createMulberry32(4242));
    const seqA = Array.from({ length: 50 }, () => a.nextCenter());
    const seqB = Array.from({ length: 50 }, () => b.nextCenter());
    expect(seqA).toEqual(seqB);

    const sampler = new StratifiedProposalSampler(
      new OccupancyGrid(0.75, 1, 0.05),
      createMulberry32(7),
    );
    const cells = new Set(Array.from({ length: 300 }, () => sampler.nextCenter().cellIndex));
    // Grid has 15*20=300 cells: first cycle visits every cell exactly once.
    expect(cells.size).toBe(300);
  });

  it('different seeds produce different proposal sequences', () => {
    const a = new StratifiedProposalSampler(new OccupancyGrid(1, 1, 0.1), createMulberry32(1));
    const b = new StratifiedProposalSampler(new OccupancyGrid(1, 1, 0.1), createMulberry32(2));
    const seqA = Array.from({ length: 10 }, () => a.nextCenter());
    const seqB = Array.from({ length: 10 }, () => b.nextCenter());
    expect(seqA).not.toEqual(seqB);
  });

  it('biases proposals away from saturated regions while alternatives remain', () => {
    const grid = new OccupancyGrid(1, 1, 0.05);
    const big = computeGlyphFootprint(0.9, 1, 0, 1);
    grid.registerFootprint(0, -0.3, big); // saturate top ~half
    const sampler = new StratifiedProposalSampler(grid, createMulberry32(99));
    const proposals = Array.from({ length: 200 }, () => sampler.nextCenter());
    const inBottom = proposals.filter((p) => p.cy > 0.1).length;
    expect(inBottom / proposals.length).toBeGreaterThan(0.65);
  });
});

function makePortraitRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ny = (y / (h - 1)) * 2 - 1;
    for (let x = 0; x < w; x += 1) {
      const nx = (x / (w - 1)) * 2 - 1;
      const base = (y * w + x) * 4;
      const inFace = Math.hypot(nx * 1.35, ny * 1.05) < 0.62;
      const eye = Math.hypot(Math.abs(nx) - 0.18, ny + 0.16) < 0.09;
      let v = 52;
      if (inFace) v = 205;
      if (eye) v = 20;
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

describe('Phase 6D solver integration', () => {
  async function solveFixture(seed: number) {
    const w = 96;
    const h = 128;
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      generationId: 51,
      seed,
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
      inkMass: g === 'I' ? 0.18 : g === 'N' ? 0.52 : 0.4,
    }));
    const { grids } = await analyzeImagePixels(makePortraitRgba(w, h), w, h, {
      backgroundColor: config.backgroundColor,
      subjectFocusBias: config.subjectFocusBias,
    });
    const solved = await solvePortraitTargets(grids, w / h, config, preflight);
    const composition = decodeContractBToComposition({
      generationId: config.generationId,
      seed: config.seed,
      aspectRatio: solved.aspectRatio,
      widthNorm: solved.widthNorm,
      heightNorm: solved.heightNorm,
      uniqueGraphemes: solved.uniqueGraphemes,
      targetCount: solved.targetCount,
      packedTargetsBuffer: solved.packedTargetsBuffer,
    });
    return { config, preflight, solved, composition };
  }

  it('keeps zero SAT collisions, low alpha discard, and Pass 3 contributions', async () => {
    const { config, preflight, solved, composition } = await solveFixture(104729);
    expect(solved.stats.passCounts[2]).toBeGreaterThan(0);
    expect(
      countRotatedRectCollisions(
        composition.targets,
        aspectMapFromMetrics(preflight.metricsByGlyph),
        preflight.maxGlyphAspectRatio,
        config.spacingFactor,
      ),
    ).toBe(0);
    const discarded = composition.targets.filter((t) => t.targetAlpha <= 0.001).length;
    expect(discarded / Math.max(1, composition.targets.length)).toBeLessThan(0.05);
  });

  it('is deterministic for identical seed and varies legitimately with a different seed', async () => {
    const first = await solveFixture(777);
    const second = await solveFixture(777);
    expect(new Uint8Array(second.solved.packedTargetsBuffer)).toEqual(
      new Uint8Array(first.solved.packedTargetsBuffer),
    );
    const different = await solveFixture(778);
    expect(new Uint8Array(different.solved.packedTargetsBuffer)).not.toEqual(
      new Uint8Array(first.solved.packedTargetsBuffer),
    );
    expect(
      countRotatedRectCollisions(
        different.composition.targets,
        aspectMapFromMetrics(different.preflight.metricsByGlyph),
        different.preflight.maxGlyphAspectRatio,
        different.config.spacingFactor,
      ),
    ).toBe(0);
  });

  it('honours cooperative cancellation during occupancy-guided placement', async () => {
    const w = 96;
    const h = 128;
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      generationId: 52,
      seed: 5,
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
    const { grids } = await analyzeImagePixels(makePortraitRgba(w, h), w, h, {
      backgroundColor: config.backgroundColor,
      subjectFocusBias: config.subjectFocusBias,
    });
    await expect(
      solvePortraitTargets(grids, w / h, config, preflight, { shouldCancel: () => true }),
    ).rejects.toThrow('CANCELLED');
  });
});
