import { beforeEach, describe, expect, it } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { buildSubjectAnalysis } from '../../src/engine/portrait/subjectAnalysis';
import { resetSharedSubjectAnalysisCache } from '../../src/engine/portrait/subjectAnalysisCache';
import { sampleSubjectWeight } from '../../src/engine/portrait/subjectWeightMap';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { GenerationConfig } from '../../src/types/contracts';
import { aspectMapFromMetrics, countRotatedRectCollisions } from './rectCollisionAssertions';

function makePortraitRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ny = (y / (h - 1)) * 2 - 1;
    for (let x = 0; x < w; x += 1) {
      const nx = (x / (w - 1)) * 2 - 1;
      const base = (y * w + x) * 4;
      const inWindow = nx > -0.85 && nx < -0.3 && ny > -0.9 && ny < -0.45;
      const inFace = Math.hypot(nx * 1.35, ny * 1.05) < 0.62;
      const inHair = Math.hypot(nx * 1.3, (ny + 0.25) * 1.0) < 0.72 && ny < -0.1 && !inFace;
      const eye = Math.hypot(Math.abs(nx) - 0.18, ny + 0.16) < 0.09;
      let r = 16;
      let g = 17;
      let b = 22;
      if (inWindow) {
        r = 238;
        g = 240;
        b = 244;
      } else if (eye) {
        r = 24;
        g = 20;
        b = 18;
      } else if (inFace) {
        r = 218;
        g = 170;
        b = 144;
      } else if (inHair) {
        r = 38;
        g = 30;
        b = 26;
      }
      rgba[base] = r;
      rgba[base + 1] = g;
      rgba[base + 2] = b;
      rgba[base + 3] = 255;
    }
  }
  return rgba;
}

async function setup(configOverrides: Partial<GenerationConfig> = {}, w = 96, h = 128) {
  const config: GenerationConfig = {
    ...createDefaultGenerationConfig(),
    generationId: 11,
    seed: 104729,
    qualityTier: 'LOW',
    maxGlyphSize: 0.022,
    minGlyphSize: 0.008,
    characterSourceMode: 'letters',
    ...configOverrides,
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
  return { config, preflight, grids, w, h };
}

function pearson(xs: number[], ys: number[]): number {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i += 1) {
    cov += (xs[i]! - mx) * (ys[i]! - my);
    vx += (xs[i]! - mx) ** 2;
    vy += (ys[i]! - my) ** 2;
  }
  return vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : 0;
}

beforeEach(() => {
  resetSharedSubjectAnalysisCache();
});

describe('Phase 5B subject-aware allocation integration', () => {
  it('biases allocation toward high-weight regions while keeping SAT + tone assignment intact', async () => {
    const { config, preflight, grids } = await setup();
    const analysis = buildSubjectAnalysis(grids);
    expect(analysis.reliable).toBe(true);

    const solved = await solvePortraitTargets(grids, grids.width / grids.height, config, preflight);
    expect(solved.stats.subjectConfidence).toBeCloseTo(analysis.confidence, 6);
    expect(solved.stats.subjectCacheHit).toBe(false);
    expect(solved.targetCount).toBeGreaterThan(100);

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

    // Mean subject weight at emitted targets exceeds the whole-map mean (allocation bias).
    let weightSum = 0;
    for (const t of composition.targets) {
      weightSum += sampleSubjectWeight(
        analysis.map,
        t.targetX,
        t.targetY,
        composition.widthNorm,
        composition.heightNorm,
      );
    }
    const meanTargetWeight = weightSum / composition.targets.length;
    expect(meanTargetWeight).toBeGreaterThan(analysis.stats.mean);

    // Collision checks remain mandatory: zero rotated-rectangle collisions at final aspects.
    expect(
      countRotatedRectCollisions(
        composition.targets,
        aspectMapFromMetrics(preflight.metricsByGlyph),
        preflight.maxGlyphAspectRatio,
        config.spacingFactor,
      ),
    ).toBe(0);

    // Tone-aware assignment preserved (Phase 12B-1 dark-background polarity: ink mass rises with local luminance).
    const inkMassByChar = new Map(preflight.metricsByGlyph.map((m) => [m.char, m.inkMass ?? 0.4]));
    const masses: number[] = [];
    const lumas: number[] = [];
    for (const t of composition.targets) {
      const px = Math.min(
        grids.width - 1,
        Math.max(
          0,
          Math.floor(
            ((t.targetX + composition.widthNorm / 2) / composition.widthNorm) * grids.width,
          ),
        ),
      );
      const py = Math.min(
        grids.height - 1,
        Math.max(
          0,
          Math.floor(
            ((t.targetY + composition.heightNorm / 2) / composition.heightNorm) * grids.height,
          ),
        ),
      );
      masses.push(inkMassByChar.get(t.char) ?? 0.4);
      lumas.push(grids.luminanceSmooth[py * grids.width + px] ?? 0);
    }
    expect(pearson(masses, lumas)).toBeGreaterThan(0.3);
  });

  it('reuses the cached analysis across quality-tier configs with identical grids, deterministically', async () => {
    const { config, preflight, grids } = await setup();
    const first = await solvePortraitTargets(grids, grids.width / grids.height, config, preflight);
    expect(first.stats.subjectCacheHit).toBe(false);

    const tierConfig: GenerationConfig = { ...config, qualityTier: 'HIGH', generationId: 12 };
    const second = await solvePortraitTargets(
      grids,
      grids.width / grids.height,
      tierConfig,
      preflight,
    );
    expect(second.stats.subjectCacheHit).toBe(true);

    const repeated = await solvePortraitTargets(
      grids,
      grids.width / grids.height,
      config,
      preflight,
    );
    expect(new Uint8Array(repeated.packedTargetsBuffer)).toEqual(
      new Uint8Array(first.packedTargetsBuffer),
    );
  });

  it('works across all four quality tiers on the same analysis input', async () => {
    const { preflight, grids } = await setup();
    for (const tier of ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'] as const) {
      const config: GenerationConfig = {
        ...createDefaultGenerationConfig(),
        generationId: 20,
        seed: 777,
        qualityTier: tier,
        maxGlyphSize: 0.022,
        minGlyphSize: 0.008,
      };
      const solved = await solvePortraitTargets(
        grids,
        grids.width / grids.height,
        config,
        preflight,
      );
      expect(solved.targetCount).toBeGreaterThan(0);
      expect(solved.stats.subjectConfidence).toBeGreaterThan(0);
      expect(
        solved.stats.passCounts[0]! + solved.stats.passCounts[1]! + solved.stats.passCounts[2]!,
      ).toBeGreaterThanOrEqual(solved.targetCount);
    }
  });

  it('neutral fallback: flat image yields low confidence yet still generates validly', async () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4).fill(160);
    for (let i = 0; i < w * h; i += 1) rgba[i * 4 + 3] = 255;
    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 31,
      seed: 31337,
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
    const solved = await solvePortraitTargets(grids, 1, config, preflight);
    expect(solved.stats.subjectConfidence ?? 1).toBeLessThan(0.25);
    expect(solved.targetCount).toBeGreaterThan(0);
    expect(solved.packedTargetsBuffer.byteLength).toBe(solved.targetCount * 40);
  });

  it('single-character pool remains single-character under subject weighting', async () => {
    const { config, preflight, grids } = await setup({ characterSource: 'XXX' }, 80, 80);
    const solved = await solvePortraitTargets(grids, 1, config, preflight);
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
    expect(solved.targetCount).toBeGreaterThan(20);
    expect(new Set(composition.targets.map((t) => t.char))).toEqual(new Set(['X']));
  });
});
