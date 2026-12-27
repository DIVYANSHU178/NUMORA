import { describe, expect, it } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import {
  computeAnalysisDimensions,
  computeCanonicalPortraitDimensions,
  cropAndResizeRgbaBuffer,
} from '../../src/engine/image/imagePreprocess';
import {
  decodeContractBToComposition,
  packContractBBuffer,
  validateContractBBuffer,
} from '../../src/engine/portrait/contractB';
import { evaluatePlacementDiagnostics } from '../../src/engine/portrait/diagnostics';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import { QUALITY_TIER_PROFILES, WORKER_TRANSFER_BYTES_PER_TARGET } from '../../src/types/contracts';
import { aspectMapFromMetrics, countRotatedRectCollisions } from './rectCollisionAssertions';

function makeSyntheticPortraitRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ny = (y / (h - 1)) * 2 - 1;
    for (let x = 0; x < w; x += 1) {
      const nx = (x / (w - 1)) * 2 - 1;
      const base = (y * w + x) * 4;
      const inFace = Math.hypot(nx * 1.35, ny * 1.05) < 0.62;
      const inLeftEye = Math.hypot(nx + 0.18, ny + 0.16) < 0.08;
      const inRightEye = Math.hypot(nx - 0.18, ny + 0.16) < 0.08;

      if (inLeftEye || inRightEye) {
        rgba[base] = 28;
        rgba[base + 1] = 24;
        rgba[base + 2] = 22;
      } else if (inFace) {
        rgba[base] = 220;
        rgba[base + 1] = 172;
        rgba[base + 2] = 148;
      } else {
        rgba[base] = 12;
        rgba[base + 1] = 14;
        rgba[base + 2] = 20;
      }
      rgba[base + 3] = 255;
    }
  }
  return rgba;
}

describe('Phase 3 typography preflight, determinism, Contract B & recognizability diagnostics', () => {
  it('segments Unicode graphemes properly and omits .notdef glyphs without silent substitution', () => {
    const config = {
      ...createDefaultGenerationConfig(),
      characterSource: 'DIVYANSHU 🎨 cafe\u0301 दिव्यांशु \uE001',
    };

    const preflight = buildTypographyMetricsPreflight(config, (g) => {
      if (g === '\uE001') {
        return { char: g, visualWidthPx: 0, visualHeightPx: 0, aspectRatio: 0, supported: false };
      }
      return {
        char: g,
        visualWidthPx: g === '🎨' ? 58 : 38,
        visualHeightPx: 54,
        aspectRatio: (g === '🎨' ? 58 : 38) / 54,
        supported: true,
      };
    });

    expect(preflight.unsupportedGraphemes).toEqual(['\uE001']);
    expect(preflight.visibleSequence).not.toContain('\uE001');
    expect(preflight.visibleSequence).not.toContain(' ');
    expect(preflight.visibleSequence).toContain('e\u0301');
    expect(preflight.visibleSequence).toContain('🎨');
    expect(preflight.maxGlyphAspectRatio).toBeCloseTo(58 / 54, 6);
  });

  it('produces byte-identical Contract B buffers for identical inputs & seed, and distinct placements for different seeds', async () => {
    const w = 120;
    const h = 160;
    const rgba = makeSyntheticPortraitRgba(w, h);
    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 1,
      seed: 104729,
      qualityTier: 'LOW' as const,
      maxGlyphSize: 0.022,
      minGlyphSize: 0.008,
    };

    const preflight = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 52,
      aspectRatio: 40 / 52,
      supported: true,
    }));

    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: config.backgroundColor,
      subjectFocusBias: config.subjectFocusBias,
    });

    const run1 = await solvePortraitTargets(grids, w / h, config, preflight);
    const run2 = await solvePortraitTargets(grids, w / h, config, preflight);

    expect(run1.targetCount).toBe(run2.targetCount);
    expect(run1.targetCount).toBeGreaterThan(200);
    expect(run1.packedTargetsBuffer.byteLength).toBe(
      run1.targetCount * WORKER_TRANSFER_BYTES_PER_TARGET,
    );
    expect(new Uint8Array(run1.packedTargetsBuffer)).toEqual(
      new Uint8Array(run2.packedTargetsBuffer),
    );

    const diffSeedRun = await solvePortraitTargets(
      grids,
      w / h,
      { ...config, seed: 99991 },
      preflight,
    );
    expect(new Uint8Array(diffSeedRun.packedTargetsBuffer)).not.toEqual(
      new Uint8Array(run1.packedTargetsBuffer),
    );

    // Decode Contract B -> Contract A and validate zero collisions + structural diagnostics
    const composition = decodeContractBToComposition({
      generationId: config.generationId,
      seed: config.seed,
      aspectRatio: run1.aspectRatio,
      widthNorm: run1.widthNorm,
      heightNorm: run1.heightNorm,
      uniqueGraphemes: run1.uniqueGraphemes,
      targetCount: run1.targetCount,
      packedTargetsBuffer: run1.packedTargetsBuffer,
    });

    expect(Math.max(composition.widthNorm, composition.heightNorm)).toBe(1);
    expect(composition.widthNorm).toBeCloseTo(120 / 160, 6);
    expect(composition.heightNorm).toBe(1);

    const diagnostics = evaluatePlacementDiagnostics(
      composition,
      grids,
      preflight.maxGlyphAspectRatio,
      config.spacingFactor,
      QUALITY_TIER_PROFILES.LOW.maxParticles,
      run1.stats.rejectedCandidateCount,
    );

    // Phase 5A: placement guarantee is rotated-rectangle (SAT) non-overlap of final glyph
    // footprints. The legacy circle-based diagnostics.collisionCount now legitimately counts
    // broad-phase circle overlaps whose rectangles are disjoint, so it is not asserted here.
    expect(
      countRotatedRectCollisions(
        composition.targets,
        aspectMapFromMetrics(preflight.metricsByGlyph),
        preflight.maxGlyphAspectRatio,
        config.spacingFactor,
      ),
    ).toBe(0);
    expect(diagnostics.outOfBoundsCount).toBe(0);
    expect(diagnostics.coarseLuminanceCosineSimilarity).toBeGreaterThan(0.75);
    expect(diagnostics.edgeAnchorShare).toBeGreaterThan(0.02);
    expect(diagnostics.highSaliencyDensityRatio).toBeGreaterThan(1.0);
  });

  it('rejects malformed Contract B buffers (length, non-finite values, invalid glyphIndex, bad bounds) safely', () => {
    const validBuf = packContractBBuffer(
      [
        {
          targetX: 0.1,
          targetY: -0.1,
          colorR: 0.8,
          colorG: 0.6,
          colorB: 0.5,
          targetAlpha: 0.9,
          targetSize: 0.015,
          targetRotation: 0.25,
          glyphIndex: 0,
          priority: 0,
        },
      ],
      2,
    );
    expect(validBuf.byteLength).toBe(40);
    expect(() => validateContractBBuffer(validBuf, 1, 2, 1, 1)).not.toThrow();

    // Bad byte length
    expect(() => validateContractBBuffer(validBuf, 2, 2, 1, 1)).toThrow(/byteLength mismatch/);

    // Non-finite Float32 slot
    const nanView = new Float32Array(validBuf.slice(0));
    nanView[0] = Number.NaN;
    expect(() => validateContractBBuffer(nanView.buffer, 1, 2, 1, 1)).toThrow(/Non-finite/);

    // Out-of-range glyphIndex
    const badGlyphView = new Float32Array(validBuf.slice(0));
    badGlyphView[8] = 5;
    expect(() => validateContractBBuffer(badGlyphView.buffer, 1, 2, 1, 1)).toThrow(/glyphIndex/);

    // Negative size
    const badSizeView = new Float32Array(validBuf.slice(0));
    badSizeView[6] = -0.01;
    expect(() => validateContractBBuffer(badSizeView.buffer, 1, 2, 1, 1)).toThrow(/targetSize/);
  });

  it('reports collision-limited budget honestly rather than forcing overlapping glyphs', async () => {
    const rgba = makeSyntheticPortraitRgba(80, 80);
    const config = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'HIGH' as const, // requests 30,000
      minGlyphSize: 0.04,
      maxGlyphSize: 0.06,
      spacingFactor: 2.0,
    };
    const preflight = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 40,
      aspectRatio: 1.0,
      supported: true,
    }));
    const { grids } = await analyzeImagePixels(rgba, 80, 80, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });

    const solved = await solvePortraitTargets(grids, 1, config, preflight);
    expect(solved.stats.budgetLimitedByCollision).toBe(true);
    expect(solved.targetCount).toBeLessThan(30000);
    expect(solved.stats.rejectedCandidateCount).toBeGreaterThan(0);

    const decoded = decodeContractBToComposition({
      generationId: 1,
      seed: config.seed,
      aspectRatio: 1,
      widthNorm: solved.widthNorm,
      heightNorm: solved.heightNorm,
      uniqueGraphemes: solved.uniqueGraphemes,
      targetCount: solved.targetCount,
      packedTargetsBuffer: solved.packedTargetsBuffer,
    });

    // Phase 5A: assert SAT rectangle non-overlap (broad circles may legitimately overlap).
    expect(
      countRotatedRectCollisions(
        decoded.targets,
        aspectMapFromMetrics(preflight.metricsByGlyph),
        preflight.maxGlyphAspectRatio,
        config.spacingFactor,
      ),
    ).toBe(0);
  });

  it('F3-02: preserves exact canonical aspectRatio across standard, cropped, and extreme (1:32768, 32768:1) portraits', async () => {
    const aspectCases: readonly [string, number, number][] = [
      ['1:1', 1000, 1000],
      ['16:9', 1920, 1080],
      ['9:16', 1080, 1920],
      ['2:3', 1200, 1800],
      ['21:9', 2520, 1080],
      ['3060:273', 3060, 273],
      ['106:2426', 106, 2426],
      ['32768:1', 32768, 1],
      ['1:32768', 1, 32768],
      ['1x1', 1, 1],
    ];

    const config = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW' as const,
    };
    const preflight = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 50,
      aspectRatio: 0.8,
      supported: true,
    }));

    for (const [, natW, natH] of aspectCases) {
      const dims512 = computeAnalysisDimensions(
        natW,
        natH,
        { x: 0, y: 0, width: 1, height: 1 },
        512,
      );
      const canonical = computeCanonicalPortraitDimensions(dims512.aspectRatio);
      expect(Math.max(canonical.widthNorm, canonical.heightNorm)).toBeCloseTo(1, 12);
      const ratioRelErr =
        Math.abs(canonical.widthNorm / canonical.heightNorm - dims512.aspectRatio) /
        dims512.aspectRatio;
      expect(ratioRelErr).toBeLessThan(1e-12);

      // Run full end-to-end solver at 512px for extreme 1D strips (only 512 px!) and 192px for 2D shapes
      const targetEdge = natW === 1 || natH === 1 ? 512 : 192;
      const dims = computeAnalysisDimensions(
        natW,
        natH,
        { x: 0, y: 0, width: 1, height: 1 },
        targetEdge,
      );
      const rgba = makeSyntheticPortraitRgba(dims.analysisWidth, dims.analysisHeight);
      const { grids } = await analyzeImagePixels(rgba, dims.analysisWidth, dims.analysisHeight, {
        backgroundColor: config.backgroundColor,
        subjectFocusBias: config.subjectFocusBias,
      });
      const solved = await solvePortraitTargets(grids, dims.aspectRatio, config, preflight);
      const comp = decodeContractBToComposition({
        generationId: 1,
        seed: config.seed,
        aspectRatio: solved.aspectRatio,
        widthNorm: solved.widthNorm,
        heightNorm: solved.heightNorm,
        uniqueGraphemes: solved.uniqueGraphemes,
        targetCount: solved.targetCount,
        packedTargetsBuffer: solved.packedTargetsBuffer,
      });

      expect(Number.isFinite(comp.widthNorm)).toBe(true);
      expect(Number.isFinite(comp.heightNorm)).toBe(true);
      expect(comp.widthNorm).toBeGreaterThan(0);
      expect(comp.heightNorm).toBeGreaterThan(0);
      expect(Math.max(comp.widthNorm, comp.heightNorm)).toBeCloseTo(1, 12);
      const solvedRelErr =
        Math.abs(comp.widthNorm / comp.heightNorm - dims.aspectRatio) / dims.aspectRatio;
      expect(solvedRelErr).toBeLessThan(1e-12);
      expect(comp.aspectRatio).toBe(dims.aspectRatio);

      const halfW = comp.widthNorm * 0.5 + 1e-6;
      const halfH = comp.heightNorm * 0.5 + 1e-6;
      for (const t of comp.targets) {
        expect(Number.isFinite(t.targetX)).toBe(true);
        expect(Number.isFinite(t.targetY)).toBe(true);
        expect(Math.abs(t.targetX)).toBeLessThanOrEqual(halfW);
        expect(Math.abs(t.targetY)).toBeLessThanOrEqual(halfH);
      }
    }

    // Deterministic crop + multi-aspect sweep across narrow, square, and wide ratios
    const smallSrc = makeSyntheticPortraitRgba(120, 90);
    const cropped = cropAndResizeRgbaBuffer(
      smallSrc,
      120,
      90,
      { x: 0.13, y: 0.19, width: 0.41, height: 0.57 },
      256,
    );
    const { grids: cropGrids } = await analyzeImagePixels(
      cropped.rgbaPixels,
      cropped.width,
      cropped.height,
      {
        backgroundColor: config.backgroundColor,
        subjectFocusBias: config.subjectFocusBias,
      },
    );
    const cropSolved = await solvePortraitTargets(
      cropGrids,
      cropped.aspectRatio,
      config,
      preflight,
    );
    expect(
      Math.abs(cropSolved.widthNorm / cropSolved.heightNorm - cropped.aspectRatio) /
        cropped.aspectRatio,
    ).toBeLessThan(1e-12);

    for (let k = 0; k < 25; k += 1) {
      const ratio = Math.pow(10, -4 + (k / 24) * 8);
      const c = computeCanonicalPortraitDimensions(ratio);
      expect(Math.max(c.widthNorm, c.heightNorm)).toBeCloseTo(1, 12);
      expect(Math.abs(c.widthNorm / c.heightNorm - ratio) / ratio).toBeLessThan(1e-12);
    }
  });

  it('F3-05: rejects invalid direct solvePortraitTargets inputs (NaN, Inf, <=0, min>max, bad spacing/vibrance)', async () => {
    const rgba = makeSyntheticPortraitRgba(32, 32);
    const baseConfig = { ...createDefaultGenerationConfig(), qualityTier: 'LOW' as const };
    const preflight = buildTypographyMetricsPreflight(baseConfig, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 40,
      aspectRatio: 1.0,
      supported: true,
    }));
    const { grids } = await analyzeImagePixels(rgba, 32, 32, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });

    await expect(
      solvePortraitTargets(grids, 1, { ...baseConfig, minGlyphSize: Number.NaN }, preflight),
    ).rejects.toThrow(RangeError);
    await expect(
      solvePortraitTargets(grids, 1, { ...baseConfig, maxGlyphSize: Infinity }, preflight),
    ).rejects.toThrow(RangeError);
    await expect(
      solvePortraitTargets(grids, 1, { ...baseConfig, minGlyphSize: 0 }, preflight),
    ).rejects.toThrow(RangeError);
    await expect(
      solvePortraitTargets(
        grids,
        1,
        { ...baseConfig, minGlyphSize: 0.03, maxGlyphSize: 0.01 },
        preflight,
      ),
    ).rejects.toThrow(RangeError);
    await expect(
      solvePortraitTargets(grids, 1, { ...baseConfig, spacingFactor: 0.9 }, preflight),
    ).rejects.toThrow(RangeError);
    await expect(solvePortraitTargets(grids, 0, baseConfig, preflight)).rejects.toThrow(RangeError);
    await expect(solvePortraitTargets(grids, Number.NaN, baseConfig, preflight)).rejects.toThrow(
      RangeError,
    );
  });
});
