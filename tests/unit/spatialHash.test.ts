import { describe, expect, it } from 'vitest';
import {
  COLLISION_EPSILON_TOL,
  computeEffectiveRadius,
  findFirstCollisionPair,
  computeGlyphFootprint,
  doRotatedRectsCollide,
  SpatialHashGrid,
} from '../../src/engine/portrait/spatialHash';
import { createMulberry32 } from '../../src/utils/prng';

describe('Phase 3 strict geometric SpatialHashGrid (PORTRAIT_GENERATION_ENGINE §4.4)', () => {
  it('enforces all 10 mandatory adversarial collision cases with 0 violations', () => {
    const aMax = 1.35;
    const spacing = 1.0;
    const widthNorm = 1.0;
    const heightNorm = 2 / 3;
    const sMin = 0.008;
    const sUpper = 0.026;
    const sMid = (sMin + sUpper) * 0.5;
    const rMax = computeEffectiveRadius(sUpper, aMax, spacing);

    // 1. Minimum size glyph & 2. Maximum size glyph & 3. Maximum aspect glyph
    const grid123 = new SpatialHashGrid(widthNorm, heightNorm, rMax);
    const rMin = computeEffectiveRadius(sMin, aMax, spacing);
    expect(grid123.canPlace(0, 0, rMin)).toBe(true);
    grid123.insert(0, 0, rMin);
    expect(grid123.canPlace(rMin + rMax, 0, rMax)).toBe(true);
    grid123.insert(rMin + rMax, 0, rMax);

    // 4. Two maximum-size glyphs (s_upper vs s_upper)
    expect(grid123.canPlace(rMin + rMax, 2 * rMax - 1e-4, rMax)).toBe(false);
    expect(grid123.canPlace(rMin + rMax, 2 * rMax, rMax)).toBe(true);
    grid123.insert(rMin + rMax, 2 * rMax, rMax);

    // 5. Exact threshold dist === r_i + r_j (must accept cleanly)
    const gridExact = new SpatialHashGrid(1.0, 1.0, rMax);
    gridExact.insert(-0.2, 0.1, rMin);
    expect(gridExact.canPlace(-0.2 + rMin + rMax, 0.1, rMax)).toBe(true);

    // 6. Just below threshold dist === r_i + r_j - 1e-4 (must reject)
    expect(gridExact.canPlace(-0.2 + rMin + rMax - 1e-4, 0.1, rMax)).toBe(false);

    // 7. Opposite sides of cell boundaries (k * cellSize ± 1e-6, including dist -> cellSize)
    const gridBoundary = new SpatialHashGrid(1.0, 1.0, rMax);
    const boundaryX = -0.5 + gridBoundary.cellSize;
    expect(gridBoundary.canPlace(boundaryX - 1e-6, 0, rMax)).toBe(true);
    gridBoundary.insert(boundaryX - 1e-6, 0, rMax);
    // Placing on opposite side of cell wall within 2*rMax - 1e-4 MUST collide & reject
    expect(gridBoundary.canPlace(boundaryX + rMax, 0, rMax)).toBe(false);
    // Placing right past 2*rMax boundary across cell wall MUST succeed
    expect(gridBoundary.canPlace(boundaryX - 1e-6 + 2 * rMax, 0, rMax)).toBe(true);

    // 8. Pass 3 maximum clamped size
    const p3Size = Math.min(sUpper, Math.max(sMin, sMid * (0.85 + 0.3 * 0.999)));
    const p3R = computeEffectiveRadius(p3Size, aMax, spacing);
    expect(p3R).toBeLessThanOrEqual(rMax + COLLISION_EPSILON_TOL);

    // 9. Multi-pass insertions into the same grid stay collision-free
    const entries = [grid123.getEntry(0), grid123.getEntry(1), grid123.getEntry(2)];
    expect(findFirstCollisionPair(entries)).toBeNull();
  });

  it('10. scales cleanly to 55,000 ULTRA probes across 2:3 and 21:9 bounds with 0 collisions', () => {
    const prng = createMulberry32(20261202);
    const aMax = 1.2;
    const spacing = 1.05;
    const sUpper = 0.014;
    const rMax = computeEffectiveRadius(sUpper, aMax, spacing);

    for (const [wNorm, hNorm] of [
      [2 / 3, 1.0],
      [1.0, 9 / 21],
    ] as const) {
      const grid = new SpatialHashGrid(wNorm, hNorm, rMax, 55000);
      const accepted: { x: number; y: number; radius: number }[] = [];

      for (let probe = 0; probe < 55000; probe += 1) {
        const x = (prng.next() - 0.5) * wNorm;
        const y = (prng.next() - 0.5) * hNorm;
        const size = 0.004 + prng.next() * (sUpper - 0.004);
        const rEff = computeEffectiveRadius(size, aMax, spacing);

        if (grid.canPlace(x, y, rEff)) {
          grid.insert(x, y, rEff);
          if (accepted.length < 3000) {
            accepted.push({ x, y, radius: rEff });
          }
        }
      }

      expect(grid.size).toBeGreaterThan(100);
      expect(findFirstCollisionPair(accepted)).toBeNull();
    }
  });

  it('rejects out-of-bounds, identical, near-identical, and sub-epsilon negative candidates', () => {
    const rMax = computeEffectiveRadius(0.02, 1.0, 1.0);
    const grid = new SpatialHashGrid(1.0, 0.8, rMax);

    expect(grid.canPlace(-0.51, 0, rMax)).toBe(false);
    expect(grid.canPlace(0, 0.41, rMax)).toBe(false);
    expect(grid.canPlace(-0.25, -0.25, rMax)).toBe(true);
    grid.insert(-0.25, -0.25, rMax);

    // Identical and near-identical coordinates rejected
    expect(grid.canPlace(-0.25, -0.25, rMax)).toBe(false);
    expect(grid.canPlace(-0.25 + 1e-9, -0.25 - 1e-9, rMax)).toBe(false);
  });

  it('supports glyph-specific rotated footprints and exact-touch acceptance', () => {
    const grid = new SpatialHashGrid(1, 1, computeEffectiveRadius(0.02, 1, 1));
    const narrow = computeGlyphFootprint(0.02, 0.2, 0, 1);
    const wide = computeGlyphFootprint(0.02, 1, Math.PI / 2, 1);
    expect(grid.canPlaceFootprint(-0.2, 0, narrow)).toBe(true);
    grid.insertFootprint(-0.2, 0, narrow);
    expect(grid.canPlaceFootprint(-0.2, 0, wide)).toBe(false);

    const exactA = computeGlyphFootprint(0.02, 1, 0, 1);
    const exactB = computeGlyphFootprint(0.02, 1, 0, 1);
    expect(
      doRotatedRectsCollide(-0.2, 0, exactA, -0.2 + exactA.halfWidth + exactB.halfWidth, 0, exactB),
    ).toBe(false);
  });

  it('Phase 5A: broad circles may overlap when rotated-rectangle footprints are disjoint', () => {
    const rMax = computeEffectiveRadius(0.04, 1, 1);
    const grid = new SpatialHashGrid(1, 1, rMax);
    const narrow = computeGlyphFootprint(0.04, 0.2, 0, 1);
    // halfWidth 0.004, halfHeight 0.02, broadRadius ~0.0204 (circle diameter sum ~0.0408)
    grid.insertFootprint(-0.2, 0, narrow);

    // Overlapping broad circles (dx 0.009 < 0.0408) but disjoint rectangles (dx > 0.008): must accept.
    expect(grid.canPlaceFootprint(-0.191, 0, narrow)).toBe(true);
    // Actually overlapping rotated rectangles (dx 0.004 < 0.008): must reject.
    expect(grid.canPlaceFootprint(-0.196, 0, narrow)).toBe(false);
    // Identical rectangle: must reject.
    expect(grid.canPlaceFootprint(-0.2, 0, narrow)).toBe(false);
    // Exact edge touching (dx = sum of halfWidths): must accept.
    expect(grid.canPlaceFootprint(-0.2 + 2 * narrow.halfWidth, 0, narrow)).toBe(true);
  });

  it('Phase 5A: rotation-aware narrow phase distinguishes rotated from unrotated footprints', () => {
    const rMax = computeEffectiveRadius(0.04, 1, 1);
    const grid = new SpatialHashGrid(1, 1, rMax);
    const rotatedWide = computeGlyphFootprint(0.02, 2, Math.PI / 2, 1);
    const unrotatedWide = computeGlyphFootprint(0.02, 2, 0, 1);
    grid.insertFootprint(0.2, -0.2, rotatedWide);

    // dx 0.025: broad circles overlap (sum ~0.0447), rotated rects are x-disjoint
    // (effective x half-extent 0.01 each), but the same footprint unrotated overlaps.
    expect(grid.canPlaceFootprint(0.225, -0.2, rotatedWide)).toBe(true);
    expect(grid.canPlaceFootprint(0.225, -0.2, unrotatedWide)).toBe(false);
    // Rotated rects genuinely overlapping at dx 0.015 must reject.
    expect(grid.canPlaceFootprint(0.215, -0.2, rotatedWide)).toBe(false);
  });

  it('Phase 5A: neighbor-cell lookup works across cell boundaries for footprint checks', () => {
    const rMax = computeEffectiveRadius(0.04, 1, 1);
    const grid = new SpatialHashGrid(1, 1, rMax);
    const narrow = computeGlyphFootprint(0.04, 0.2, 0, 1);
    const boundaryX = -0.5 + grid.cellSize;
    grid.insertFootprint(boundaryX - 0.0045, 0, narrow);

    // Across the cell wall: circles overlap, rectangles disjoint (dx 0.009 > 0.008) -> accept.
    expect(grid.canPlaceFootprint(boundaryX + 0.0045, 0, narrow)).toBe(true);
    // Across the cell wall with overlapping rectangles (dx 0.004) -> reject.
    expect(grid.canPlaceFootprint(boundaryX - 0.0005, 0, narrow)).toBe(false);
  });

  it('Phase 5A: footprint placement queries are deterministic across repeated probes and grids', () => {
    const makeGrid = () => {
      const g = new SpatialHashGrid(1, 1, computeEffectiveRadius(0.04, 1, 1));
      g.insertFootprint(-0.1, 0.1, computeGlyphFootprint(0.04, 0.5, 0.3, 1));
      return g;
    };
    const probes: readonly (readonly [number, number, number, number])[] = [
      [-0.08, 0.1, 0.03, 0.5],
      [-0.05, 0.12, 0.04, 1.2],
      [0.2, -0.2, 0.02, 0.2],
      [-0.1, 0.1, 0.04, 0.5],
    ];
    const runProbes = (g: SpatialHashGrid) =>
      probes.map(([x, y, size, aspect]) =>
        g.canPlaceFootprint(x, y, computeGlyphFootprint(size, aspect, 0.3, 1)),
      );

    const first = runProbes(makeGrid());
    for (let repeat = 0; repeat < 3; repeat += 1) {
      expect(runProbes(makeGrid())).toEqual(first);
    }
    const grid = makeGrid();
    expect(first).toEqual(runProbes(grid));
  });

  it('F3-05: rejects tiny-radius (4e-8) origin duplicates, enforces 0.2 min aspect parity, and throws on non-finite/invalid inputs', () => {
    const tinyR = 4e-8;
    const tinyGrid = new SpatialHashGrid(1.0, 1.0, tinyR);
    expect(tinyGrid.canPlace(0, 0, tinyR)).toBe(true);
    tinyGrid.insert(0, 0, tinyR);
    // Exact duplicate origin and sub-sum offsets must NOT bypass collision check
    expect(tinyGrid.canPlace(0, 0, tinyR)).toBe(false);
    expect(tinyGrid.canPlace(5e-8, 0, tinyR)).toBe(false);
    expect(tinyGrid.canPlace(8e-8, 0, tinyR)).toBe(true);

    // Canonical aspect ratio floor parity (0.15 clamps identically to 0.2)
    expect(computeEffectiveRadius(0.01, 0.15, 1.0)).toBe(computeEffectiveRadius(0.01, 0.2, 1.0));

    // Reject invalid direct arguments
    expect(() => computeEffectiveRadius(Number.NaN, 1.0, 1.0)).toThrow(RangeError);
    expect(() => computeEffectiveRadius(0.01, Infinity, 1.0)).toThrow(RangeError);
    expect(() => computeEffectiveRadius(0, 1.0, 1.0)).toThrow(RangeError);
    expect(() => computeEffectiveRadius(-0.01, 1.0, 1.0)).toThrow(RangeError);
    expect(() => computeEffectiveRadius(0.01, 1.0, 0.99)).toThrow(RangeError);
    expect(() => computeEffectiveRadius(0.01, 0, 1.0)).toThrow(RangeError);

    expect(() => new SpatialHashGrid(1.0, 1.0, Number.NaN)).toThrow(RangeError);
    expect(() => new SpatialHashGrid(0, 1.0, 0.01)).toThrow(RangeError);
    expect(() => tinyGrid.canPlace(Number.NaN, 0, tinyR)).toThrow(RangeError);
    expect(() => tinyGrid.insert(10, 0, tinyR)).toThrow(RangeError);
  });
});
