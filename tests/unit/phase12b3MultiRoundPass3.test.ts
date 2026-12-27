import { describe, expect, it } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import {
  PASS3_MAX_ROUNDS,
  PASS3_ROUND_ATTEMPT_CAPS,
  solvePortraitTargets,
} from '../../src/engine/portrait/portraitGenerator';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { GenerationConfig } from '../../src/types/contracts';
import { aspectMapFromMetrics, countRotatedRectCollisions } from './rectCollisionAssertions';

function makeMixedPortraitRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ny = (y / Math.max(1, h - 1)) * 2 - 1;
    for (let x = 0; x < w; x += 1) {
      const nx = (x / Math.max(1, w - 1)) * 2 - 1;
      const b = (y * w + x) * 4;
      const inFace = Math.hypot(nx * 1.4, ny * 1.1) < 0.55;
      const inEdge = Math.abs(Math.hypot(nx * 1.4, ny * 1.1) - 0.55) < 0.05;
      if (inEdge) {
        rgba[b] = 35;
        rgba[b + 1] = 28;
        rgba[b + 2] = 24;
      } else if (inFace) {
        const lum = Math.round(160 + 60 * Math.cos(nx * 3));
        rgba[b] = lum;
        rgba[b + 1] = Math.round(lum * 0.82);
        rgba[b + 2] = Math.round(lum * 0.7);
      } else {
        const bg = Math.round(130 + 90 * (1 - y / Math.max(1, h)));
        rgba[b] = Math.round(bg * 0.78);
        rgba[b + 1] = Math.round(bg * 0.88);
        rgba[b + 2] = bg;
      }
      rgba[b + 3] = 255;
    }
  }
  return rgba;
}

function pearson(xs: readonly number[], ys: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i += 1) {
    mx += xs[i]!;
    my += ys[i]!;
  }
  mx /= n;
  my /= n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i]! - mx;
    const dy = ys[i]! - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  return vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : 0;
}

async function solveCase(
  overrides: Partial<GenerationConfig> & { edgeAlignmentStrength?: number },
  w = 96,
  h = 128,
) {
  const config: GenerationConfig & { edgeAlignmentStrength?: number } = {
    ...createDefaultGenerationConfig(),
    qualityTier: 'MEDIUM',
    minGlyphSize: 0.008,
    maxGlyphSize: 0.022,
    seed: 104729,
    generationId: 1,
    ...overrides,
  };
  const aspMap: Record<string, number> = { I: 0.22, M: 1.05, W: 1.05, S: 0.64, ' ': 0.5 };
  const preflight = buildTypographyMetricsPreflight(config, (g) => {
    const asp = aspMap[g] ?? 0.55 + (g.charCodeAt(0) % 7) * 0.06;
    return {
      char: g,
      visualWidthPx: Math.round(45 * asp),
      visualHeightPx: 45,
      aspectRatio: asp,
      supported: true,
      inkMass: Math.min(1, 0.35 + (g.charCodeAt(0) % 10) * 0.065),
    };
  });
  const { grids } = await analyzeImagePixels(makeMixedPortraitRgba(w, h), w, h, {
    backgroundColor: config.backgroundColor,
    subjectFocusBias: config.subjectFocusBias,
  });
  const solved = await solvePortraitTargets(grids, w / h, config, preflight);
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
  return { config, preflight, grids, solved, comp };
}

describe('Phase 12B-3: multi-round rotation-aware Pass 3 gap refinement', () => {
  it('runs multiple bounded rounds, places additional glyphs after round 0, skips exhausted cells, and stays deterministic', async () => {
    const first = await solveCase({
      characterSource: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      characterSourceMode: 'letters',
      qualityTier: 'HIGH',
      minGlyphSize: 0.008,
      maxGlyphSize: 0.022,
    });
    const second = await solveCase({
      characterSource: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      characterSourceMode: 'letters',
      qualityTier: 'HIGH',
      minGlyphSize: 0.008,
      maxGlyphSize: 0.022,
    });

    const stats = first.solved.stats;
    expect(stats.pass3RoundsRun).toBeGreaterThanOrEqual(2);
    expect(stats.pass3RoundsRun).toBeLessThanOrEqual(PASS3_MAX_ROUNDS);
    expect(stats.pass3PlacedByRound?.[0]).toBeGreaterThan(0);
    const afterRound0 = (stats.pass3PlacedByRound ?? []).slice(1).reduce((a, b) => a + b, 0);
    expect(afterRound0).toBeGreaterThan(0);
    expect(stats.pass3SkippedExhaustedCount ?? 0).toBeGreaterThan(0);

    for (let r = 0; r < (stats.pass3AttemptsByRound?.length ?? 0); r += 1) {
      expect(stats.pass3AttemptsByRound![r]!).toBeLessThanOrEqual(PASS3_ROUND_ATTEMPT_CAPS[r]!);
    }

    // Strict byte-identical determinism across repeated runs
    expect(new Uint8Array(second.solved.packedTargetsBuffer)).toEqual(
      new Uint8Array(first.solved.packedTargetsBuffer),
    );
    expect(second.solved.stats.pass3PlacedByRound).toEqual(stats.pass3PlacedByRound);
    expect(second.solved.stats.pass3AttemptsByRound).toEqual(stats.pass3AttemptsByRound);

    // Zero SAT collisions across all passes and rotated placements
    expect(
      countRotatedRectCollisions(
        first.comp.targets,
        aspectMapFromMetrics(first.preflight.metricsByGlyph),
        first.preflight.maxGlyphAspectRatio,
        first.config.spacingFactor,
      ),
    ).toBe(0);
    // Rotation-aware Pass 3 produces rotated priority-2 placements when edge alignment is enabled
    const rotatedP3 = first.comp.targets.filter(
      (t) => t.priority === 2 && Math.abs(t.targetRotation) > 0.01,
    );
    expect(rotatedP3.length).toBeGreaterThan(0);
  });

  it('keeps all Pass 3 placements strictly upright when edgeAlignmentStrength is 0', async () => {
    const res = await solveCase({
      characterSource: 'DIVYANSHU',
      characterSourceMode: 'custom',
      edgeAlignmentStrength: 0,
      qualityTier: 'MEDIUM',
    });
    expect(res.comp.targets.every((t) => t.targetRotation === 0)).toBe(true);
    expect(
      countRotatedRectCollisions(
        res.comp.targets,
        aspectMapFromMetrics(res.preflight.metricsByGlyph),
        res.preflight.maxGlyphAspectRatio,
        res.config.spacingFactor,
      ),
    ).toBe(0);
  });

  it.each([
    { label: 'DIVYANSHU', source: 'DIVYANSHU', mode: 'custom' as const, spaces: false },
    { label: 'HI', source: 'HI', mode: 'custom' as const, spaces: false },
    { label: 'AABBAA', source: 'AABBAA', mode: 'custom' as const, spaces: false },
    { label: 'AbCdEf', source: 'AbCdEf', mode: 'custom' as const, spaces: false },
    { label: '42!?', source: '42!?', mode: 'custom' as const, spaces: false },
    {
      label: 'long custom string',
      source: 'NUMORA-TYPOGRAPHY-STUDIO-2026',
      mode: 'custom' as const,
      spaces: false,
    },
    {
      label: 'words with spaces',
      source: 'NUMORA PORTRAIT LIGHT STUDIO',
      mode: 'words' as const,
      spaces: true,
    },
  ])(
    'preserves exact sequence and zero SAT collisions after multi-round Pass 3: $label',
    async ({ source, mode, spaces }) => {
      const res = await solveCase({
        characterSource: source,
        characterSourceMode: mode,
        preserveWordSpaces: spaces,
        qualityTier: 'LOW',
        minGlyphSize: 0.012,
        maxGlyphSize: 0.028,
      });
      const expected = Array.from(source.replace(/\s+/g, ''));
      expect(res.comp.targets.length).toBeGreaterThan(expected.length * 2);
      for (let i = 0; i < res.comp.targets.length; i += 1) {
        expect(res.comp.targets[i]!.char).toBe(expected[i % expected.length]);
      }
      expect(
        countRotatedRectCollisions(
          res.comp.targets,
          aspectMapFromMetrics(res.preflight.metricsByGlyph),
          res.preflight.maxGlyphAspectRatio,
          res.config.spacingFactor,
        ),
      ).toBe(0);
    },
  );

  it.each([
    { mode: 'letters' as const, source: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
    { mode: 'numbers' as const, source: '0123456789' },
  ])('preserves positive tone-luminance correlation in $mode mode', async ({ mode, source }) => {
    const res = await solveCase({
      characterSource: source,
      characterSourceMode: mode,
      qualityTier: 'LOW',
      minGlyphSize: 0.012,
      maxGlyphSize: 0.028,
    });
    const massByChar = new Map(res.preflight.metricsByGlyph.map((m) => [m.char, m.inkMass ?? 0]));
    const masses: number[] = [];
    const lumas: number[] = [];
    const hw = res.comp.widthNorm * 0.5;
    const hh = res.comp.heightNorm * 0.5;
    for (const t of res.comp.targets) {
      const px = Math.min(
        res.grids.width - 1,
        Math.max(0, Math.floor(((t.targetX + hw) / res.comp.widthNorm) * res.grids.width)),
      );
      const py = Math.min(
        res.grids.height - 1,
        Math.max(0, Math.floor(((t.targetY + hh) / res.comp.heightNorm) * res.grids.height)),
      );
      masses.push(massByChar.get(t.char) ?? 0);
      lumas.push(res.grids.luminanceSmooth[py * res.grids.width + px] ?? 0);
    }
    expect(pearson(masses, lumas)).toBeGreaterThan(0.5);
    expect(
      countRotatedRectCollisions(
        res.comp.targets,
        aspectMapFromMetrics(res.preflight.metricsByGlyph),
        res.preflight.maxGlyphAspectRatio,
        res.config.spacingFactor,
      ),
    ).toBe(0);
  });
});
