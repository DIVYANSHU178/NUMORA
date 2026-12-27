import { describe, expect, it } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import {
  PASS2_SALIENCY_BYPASS_THRESHOLD,
  PASS2_SHADOW_CUTOFF,
  computePass2BaseAcceptProb,
  solvePortraitTargets,
} from '../../src/engine/portrait/portraitGenerator';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { GenerationConfig } from '../../src/types/contracts';
import { aspectMapFromMetrics, countRotatedRectCollisions } from './rectCollisionAssertions';

function makeSolidRgba(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

function makeSubjectOnBrightSkyRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const b = (y * w + x) * 4;
      // Top half: flat bright sky; lower center: textured dark/mid subject block
      const inSubject = x >= w * 0.3 && x < w * 0.7 && y >= h * 0.4 && y < h * 0.9;
      if (inSubject) {
        const stripe = ((x + y) & 4) === 0 ? 45 : 115;
        rgba[b] = stripe;
        rgba[b + 1] = Math.round(stripe * 0.85);
        rgba[b + 2] = Math.round(stripe * 0.75);
      } else {
        rgba[b] = 220;
        rgba[b + 1] = 232;
        rgba[b + 2] = 248;
      }
      rgba[b + 3] = 255;
    }
  }
  return rgba;
}

describe('Phase 12B-2: Pass 2 luminance-aware acceptance calibration', () => {
  it('enforces shadow cutoff below threshold when saliency is low', () => {
    expect(computePass2BaseAcceptProb(0, 0, 0.06)).toBe(0.06);
    expect(computePass2BaseAcceptProb(PASS2_SHADOW_CUTOFF - 0.001, 0.05, 0.06)).toBe(0.06);
    expect(
      computePass2BaseAcceptProb(
        PASS2_SHADOW_CUTOFF - 0.001,
        PASS2_SALIENCY_BYPASS_THRESHOLD,
        0.06,
      ),
    ).toBeGreaterThan(0.3);
    expect(computePass2BaseAcceptProb(PASS2_SHADOW_CUTOFF, 0, 0.06)).toBeCloseTo(0.247, 6);
  });

  it('keeps acceptance monotonic in luminance and saliency while curbing flat bright skies', () => {
    const dark = computePass2BaseAcceptProb(0.05, 0.1, 0.06);
    const mid = computePass2BaseAcceptProb(0.25, 0.1, 0.06);
    const bright = computePass2BaseAcceptProb(0.8, 0.1, 0.06);
    expect(dark).toBeLessThan(mid);
    expect(mid).toBeLessThan(bright);

    // High-saliency midtone subject must outscore flat bright sky.
    const flatBrightSky = computePass2BaseAcceptProb(0.8, 0.0, 0.06);
    const texturedMidSubject = computePass2BaseAcceptProb(0.25, 0.5, 0.06);
    expect(flatBrightSky).toBeCloseTo(0.4, 6);
    expect(texturedMidSubject).toBeCloseTo(0.59, 6);
    expect(texturedMidSubject).toBeGreaterThan(flatBrightSky);
  });

  it('handles out-of-range and non-finite inputs safely within [0, 1]', () => {
    expect(computePass2BaseAcceptProb(Number.NaN, 0, 0.06)).toBe(0.06);
    expect(computePass2BaseAcceptProb(-1, -1, 0.06)).toBe(0.06);
    expect(computePass2BaseAcceptProb(5, 5, 0.06)).toBe(1);
  });
});

describe('Phase 12B-2: structural saliency without luminance bias', () => {
  it('assigns exact zero saliency to uniform bright and dark flat fields', async () => {
    const bright = await analyzeImagePixels(makeSolidRgba(64, 64, 240, 240, 240), 64, 64, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });
    const dark = await analyzeImagePixels(makeSolidRgba(64, 64, 15, 15, 15), 64, 64, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });
    let maxBright = 0;
    let maxDark = 0;
    for (let i = 0; i < bright.grids.saliency.length; i += 1) {
      if (bright.grids.saliency[i]! > maxBright) maxBright = bright.grids.saliency[i]!;
      if (dark.grids.saliency[i]! > maxDark) maxDark = dark.grids.saliency[i]!;
    }
    // Float32 Gaussian kernel rounding produces ~4e-5 residual on solid fields
    // (down from ~0.087 when +0.10 * luminanceSmooth was included).
    expect(maxBright).toBeLessThan(1e-4);
    expect(maxDark).toBeLessThan(1e-4);
  });

  it('gives textured mid/dark subject higher mean saliency than flat bright sky', async () => {
    const w = 96;
    const h = 96;
    const { grids } = await analyzeImagePixels(makeSubjectOnBrightSkyRgba(w, h), w, h, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.0,
    });
    let skySum = 0;
    let skyN = 0;
    let subjSum = 0;
    let subjN = 0;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const s = grids.saliency[y * w + x]!;
        if (y < h * 0.25) {
          skySum += s;
          skyN += 1;
        } else if (x >= w * 0.35 && x < w * 0.65 && y >= h * 0.45 && y < h * 0.85) {
          subjSum += s;
          subjN += 1;
        }
      }
    }
    const skyMean = skySum / skyN;
    const subjMean = subjSum / subjN;
    expect(skyMean).toBeLessThan(0.005);
    expect(subjMean).toBeGreaterThan(0.05);
    expect(subjMean).toBeGreaterThan(skyMean * 20);
  });

  it('stays deterministic and keeps Phase 12B-1 sequence & zero-collision guarantees intact', async () => {
    const w = 96;
    const h = 96;
    const { grids } = await analyzeImagePixels(makeSubjectOnBrightSkyRgba(w, h), w, h, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });
    const baseCfg: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW',
      minGlyphSize: 0.01,
      maxGlyphSize: 0.024,
      seed: 104729,
      generationId: 1,
    };
    const cases: Array<{ source: string; mode: GenerationConfig['characterSourceMode'] }> = [
      { source: 'DIVYANSHU', mode: 'custom' },
      { source: 'NUMORA PORTRAIT LIGHT', mode: 'words' },
      { source: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', mode: 'letters' },
      { source: '0123456789', mode: 'numbers' },
    ];
    for (const c of cases) {
      const cfg = { ...baseCfg, characterSource: c.source, characterSourceMode: c.mode };
      const pf = buildTypographyMetricsPreflight(cfg, (g) => ({
        char: g,
        visualWidthPx: 36,
        visualHeightPx: 45,
        aspectRatio: 0.8,
        supported: true,
        inkMass: Math.min(1, 0.35 + (g.charCodeAt(0) % 9) * 0.07),
      }));
      const r1 = await solvePortraitTargets(grids, 1, cfg, pf);
      const r2 = await solvePortraitTargets(grids, 1, cfg, pf);
      expect(new Uint8Array(r2.packedTargetsBuffer)).toEqual(
        new Uint8Array(r1.packedTargetsBuffer),
      );
      const comp = decodeContractBToComposition({
        generationId: 1,
        seed: cfg.seed,
        aspectRatio: r1.aspectRatio,
        widthNorm: r1.widthNorm,
        heightNorm: r1.heightNorm,
        uniqueGraphemes: r1.uniqueGraphemes,
        targetCount: r1.targetCount,
        packedTargetsBuffer: r1.packedTargetsBuffer,
      });
      if (c.mode === 'custom' || c.mode === 'words') {
        const expected = Array.from(c.source.replace(/\s+/g, ''));
        for (let i = 0; i < comp.targets.length; i += 1) {
          expect(comp.targets[i]!.char).toBe(expected[i % expected.length]);
        }
      }
      expect(
        countRotatedRectCollisions(
          comp.targets,
          aspectMapFromMetrics(pf.metricsByGlyph),
          pf.maxGlyphAspectRatio,
          cfg.spacingFactor,
        ),
      ).toBe(0);
    }
  });
});
