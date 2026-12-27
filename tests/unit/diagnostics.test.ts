import { describe, expect, it } from 'vitest';
import { analyzeImagePixels, type ImageAnalysisGrids } from '../../src/engine/image/imageAnalysis';
import { evaluatePlacementDiagnostics } from '../../src/engine/portrait/diagnostics';
import type { CharacterTarget, PortraitComposition } from '../../src/types/contracts';

/**
 * Independent test-only O(N^2) brute-force verifier.
 * Intentionally shares ZERO code with diagnostics.ts or spatialHash.ts.
 */
function independentBruteForceCollisions(
  targets: readonly CharacterTarget[],
  maxGlyphAspectRatio: number,
  spacingFactor: number,
): number {
  const safeAspect = Math.max(0.2, maxGlyphAspectRatio);
  const safeSpacing = Math.max(1.0, spacingFactor);
  const factor = safeSpacing * 0.5 * Math.sqrt(1 + safeAspect * safeAspect);

  let collisions = 0;
  for (let i = 0; i < targets.length; i += 1) {
    const a = targets[i]!;
    const ra = a.targetSize * factor;
    for (let j = i + 1; j < targets.length; j += 1) {
      const b = targets[j]!;
      const rb = b.targetSize * factor;
      const dx = a.targetX - b.targetX;
      const dy = a.targetY - b.targetY;
      if (dx === 0 && dy === 0) {
        collisions += 1;
        continue;
      }
      const tol = Math.min(1e-7, (ra + rb) * 1e-3);
      const minDist = ra + rb - tol;
      if (dx * dx + dy * dy < minDist * minDist) {
        collisions += 1;
      }
    }
  }
  return collisions;
}

function makeSimpleGrids(w: number, h: number, saliencyFill = 0): ImageAnalysisGrids {
  const n = w * h;
  return {
    width: w,
    height: h,
    luminance: new Float32Array(n).fill(0.5),
    luminanceSmooth: new Float32Array(n).fill(0.5),
    dog: new Float32Array(n).fill(0),
    edgeMagnitude: new Float32Array(n).fill(0),
    edgeAngle: new Float32Array(n).fill(0),
    localContrast: new Float32Array(n).fill(0),
    saliency: new Float32Array(n).fill(saliencyFill),
    alphaMask: new Float32Array(n).fill(1),
    rgbaPixels: new Uint8ClampedArray(n * 4).fill(128),
  };
}

function makeTarget(
  id: number,
  x: number,
  y: number,
  size = 0.004,
  priority: 0 | 1 | 2 = 1,
): CharacterTarget {
  return {
    id,
    char: 'N',
    glyphIndex: 0,
    targetX: x,
    targetY: y,
    colorR: 0.5,
    colorG: 0.5,
    colorB: 0.5,
    targetAlpha: 1,
    targetSize: size,
    targetRotation: 0,
    priority,
  };
}

function makeNonOverlappingGridTargets(count: number, size = 0.003): CharacterTarget[] {
  const cols = Math.ceil(Math.sqrt(count));
  const step = 0.96 / Math.max(1, cols);
  return Array.from({ length: count }, (_, idx) => {
    const gx = idx % cols;
    const gy = Math.floor(idx / cols);
    return makeTarget(idx, -0.48 + (gx + 0.5) * step, -0.48 + (gy + 0.5) * step, size, 1);
  });
}

function makeComposition(
  targets: readonly CharacterTarget[],
  widthNorm = 1,
  heightNorm = 1,
): PortraitComposition {
  return {
    generationId: 1,
    seed: 104729,
    aspectRatio: widthNorm / heightNorm,
    widthNorm,
    heightNorm,
    uniqueGraphemes: ['N'],
    targets,
  };
}

describe('Phase 3 Remediation F3-01 & F3-06: Complete collision diagnostics & adaptive saliency', () => {
  const grids = makeSimpleGrids(32, 32, 0);

  it('F3-01 Test A: detects overlapping targets at indices 8,000 and 8,001 in an 8,002-target composition', () => {
    const targets = makeNonOverlappingGridTargets(8002, 0.003);
    targets[8000] = makeTarget(8000, 0.0, 0.0, 0.003);
    targets[8001] = makeTarget(8001, 0.0, 0.0, 0.003);

    const comp = makeComposition(targets);
    const diag = evaluatePlacementDiagnostics(comp, grids, 1.0, 1.0, 15000, 0);
    const brute = independentBruteForceCollisions(targets, 1.0, 1.0);

    expect(diag.diagnosticsValid).toBe(true);
    expect(diag.collisionCount).toBe(brute);
    expect(diag.collisionCount).toBeGreaterThanOrEqual(1);
  });

  it('F3-01 Test B: detects collision placed at the very last two indices of an 8,500-target composition', () => {
    const targets = makeNonOverlappingGridTargets(8500, 0.003);
    const last = targets[8498]!;
    targets[8499] = makeTarget(8499, last.targetX + 0.0005, last.targetY, 0.003);

    const diag = evaluatePlacementDiagnostics(makeComposition(targets), grids, 1.0, 1.0, 15000, 0);
    expect(diag.collisionCount).toBe(1);
    expect(diag.diagnosticsValid).toBe(true);
  });

  it('F3-01 Test C & D: detects bucket-boundary collisions and respects maximum glyph aspect ratio factor', () => {
    // Two glyphs separated by 0.015: do NOT collide at aspect=1.0 (2*R = 0.01414),
    // DO collide at aspect=3.0 (2*R = 0.03162) across spatial bucket walls
    const t0 = makeTarget(0, -0.0075, 0.0, 0.01);
    const t1 = makeTarget(1, 0.0075, 0.0, 0.01);
    const comp = makeComposition([t0, t1]);

    const dUnitAspect = evaluatePlacementDiagnostics(comp, grids, 1.0, 1.0, 6000, 0);
    expect(dUnitAspect.collisionCount).toBe(0);

    const dWideAspect = evaluatePlacementDiagnostics(comp, grids, 3.0, 1.0, 6000, 0);
    expect(dWideAspect.collisionCount).toBe(1);
    expect(dWideAspect.collisionCount).toBe(independentBruteForceCollisions([t0, t1], 3.0, 1.0));
  });

  it('F3-01 Test E, F, G: agrees exactly with brute force on 14,051 valid targets and multiple overlaps without double counting', () => {
    const valid14051 = makeNonOverlappingGridTargets(14051, 0.0022);
    const dClean = evaluatePlacementDiagnostics(
      makeComposition(valid14051),
      grids,
      1.0,
      1.0,
      55000,
      0,
    );
    expect(dClean.diagnosticsValid).toBe(true);
    expect(dClean.collisionCount).toBe(0);
    expect(dClean.collisionCount).toBe(independentBruteForceCollisions(valid14051, 1.0, 1.0));

    // Inject 4 distinct colliding pairs (including > 8000 and duplicate coords) -> exact count === 4 (not 8)
    const multi = [...valid14051];
    for (const baseIdx of [10, 4050, 9000, 13500]) {
      const base = multi[baseIdx]!;
      multi.push(makeTarget(multi.length, base.targetX + 0.0001, base.targetY, 0.0022));
    }
    const dMulti = evaluatePlacementDiagnostics(makeComposition(multi), grids, 1.0, 1.0, 55000, 0);
    const bruteMulti = independentBruteForceCollisions(multi, 1.0, 1.0);
    expect(dMulti.collisionCount).toBe(4);
    expect(dMulti.collisionCount).toBe(bruteMulti);
  }, 20000);

  it('F3-01 Test H & I: handles empty/singleton inputs cleanly and flags invalid geometry explicitly without reporting zero collisions', () => {
    const emptyDiag = evaluatePlacementDiagnostics(makeComposition([]), grids, 1.0, 1.0, 6000, 0);
    expect(emptyDiag.diagnosticsValid).toBe(true);
    expect(emptyDiag.collisionCount).toBe(0);

    const singleDiag = evaluatePlacementDiagnostics(
      makeComposition([makeTarget(0, 0, 0, 0.01)]),
      grids,
      1.0,
      1.0,
      6000,
      0,
    );
    expect(singleDiag.diagnosticsValid).toBe(true);
    expect(singleDiag.collisionCount).toBe(0);

    const badTargetComp = makeComposition([
      makeTarget(0, Number.NaN, 0, 0.01),
      makeTarget(1, 0.1, 0.1, -0.01),
    ]);
    const badDiag = evaluatePlacementDiagnostics(badTargetComp, grids, 1.0, 1.0, 6000, 0);
    expect(badDiag.diagnosticsValid).toBe(false);
    expect(badDiag.invalidGeometryCount).toBe(2);
    expect(badDiag.collisionCount).not.toBe(0);

    const badAspectDiag = evaluatePlacementDiagnostics(
      makeComposition([makeTarget(0, 0, 0, 0.01)]),
      grids,
      Number.NaN,
      1.0,
      6000,
      0,
    );
    expect(badAspectDiag.diagnosticsValid).toBe(false);
    expect(badAspectDiag.collisionCount).not.toBe(0);
  });

  it('F3-06: classifies flat, zero-saliency, dark (0.033 max), medium, high-contrast, sparse, and non-finite saliency scenes cleanly', async () => {
    const tCenter = makeTarget(0, 0, 0, 0.01);
    const tCorner = makeTarget(1, -0.45, -0.45, 0.01);

    // 1. Real flat gray image -> 0 high-saliency density
    const flatRgba = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < 32 * 32; i += 1) {
      flatRgba[i * 4] = 128;
      flatRgba[i * 4 + 1] = 128;
      flatRgba[i * 4 + 2] = 128;
      flatRgba[i * 4 + 3] = 255;
    }
    const { grids: flatGrids } = await analyzeImagePixels(flatRgba, 32, 32, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });
    const dFlat = evaluatePlacementDiagnostics(
      makeComposition([tCenter, tCorner]),
      flatGrids,
      1.0,
      1.0,
      6000,
      0,
    );
    expect(dFlat.highSaliencyDensityRatio).toBe(0);
    expect(dFlat.highSaliencyShare).toBe(0);
    expect(dFlat.saliencyThresholdUsed).toBe(0);

    // 2. All-zero saliency -> 0
    const dZero = evaluatePlacementDiagnostics(
      makeComposition([tCenter]),
      makeSimpleGrids(32, 32, 0),
      1.0,
      1.0,
      6000,
      0,
    );
    expect(dZero.highSaliencyDensityRatio).toBe(0);
    expect(dZero.highSaliencyShare).toBe(0);

    // 3. Dark low-light scene with max saliency ~0.033
    const darkGrids = makeSimpleGrids(32, 32, 0);
    for (let y = 12; y < 20; y += 1) {
      for (let x = 12; x < 20; x += 1) {
        (darkGrids.saliency as Float32Array)[y * 32 + x] = 0.033;
      }
    }
    const dDark1 = evaluatePlacementDiagnostics(
      makeComposition([tCenter, tCorner]),
      darkGrids,
      1.0,
      1.0,
      6000,
      0,
    );
    const dDark2 = evaluatePlacementDiagnostics(
      makeComposition([tCenter, tCorner]),
      darkGrids,
      1.0,
      1.0,
      6000,
      0,
    );
    expect(dDark1).toEqual(dDark2);
    expect(dDark1.saliencyThresholdUsed).toBeCloseTo(0.033 * 0.55, 5);
    expect(dDark1.highSaliencyDensityRatio).toBeGreaterThan(1.0);
    expect(dDark1.highSaliencyShare).toBeGreaterThan(0);
    expect(dDark1.highSaliencyShare).toBeLessThanOrEqual(1);

    // 4. Medium contrast (max 0.40) and high contrast / sparse (max 0.90)
    const medGrids = makeSimpleGrids(32, 32, 0);
    const highGrids = makeSimpleGrids(32, 32, 0);
    for (let y = 14; y < 18; y += 1) {
      for (let x = 14; x < 18; x += 1) {
        (medGrids.saliency as Float32Array)[y * 32 + x] = 0.4;
        (highGrids.saliency as Float32Array)[y * 32 + x] = 0.9;
      }
    }
    const dMed = evaluatePlacementDiagnostics(
      makeComposition([tCenter, tCorner]),
      medGrids,
      1.0,
      1.0,
      6000,
      0,
    );
    const dHigh = evaluatePlacementDiagnostics(
      makeComposition([tCenter, tCorner]),
      highGrids,
      1.0,
      1.0,
      6000,
      0,
    );
    expect(dMed.saliencyThresholdUsed).toBeCloseTo(0.22, 5);
    expect(dMed.highSaliencyDensityRatio).toBeGreaterThan(1.0);
    expect(dHigh.saliencyThresholdUsed).toBeCloseTo(0.3, 5);
    expect(dHigh.highSaliencyDensityRatio).toBeGreaterThan(1.0);

    // 5. Non-finite saliency flagged cleanly without NaN output
    const nanGrids = makeSimpleGrids(32, 32, 0);
    (nanGrids.saliency as Float32Array)[5] = Number.NaN;
    const dNan = evaluatePlacementDiagnostics(
      makeComposition([tCenter]),
      nanGrids,
      1.0,
      1.0,
      6000,
      0,
    );
    expect(dNan.diagnosticsValid).toBe(false);
    expect(Number.isFinite(dNan.highSaliencyDensityRatio)).toBe(true);
    expect(dNan.highSaliencyShare).toBeGreaterThanOrEqual(0);
    expect(dNan.highSaliencyShare).toBeLessThanOrEqual(1);
  });
});
