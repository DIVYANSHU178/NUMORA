import { describe, expect, it } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import {
  computeGlyphFootprint,
  doRotatedRectsCollide,
} from '../../src/engine/portrait/spatialHash';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { GenerationConfig } from '../../src/types/contracts';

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

/** Per-character measured aspects/masses: narrow-light I through wide-heavy N. */
const ASPECT_BY_CHAR: Readonly<Record<string, number>> = {
  D: 0.85,
  I: 0.21,
  V: 0.96,
  Y: 0.94,
  A: 0.96,
  N: 0.87,
  S: 0.76,
  H: 0.85,
  U: 0.81,
  X: 0.7,
};
const INK_MASS_BY_CHAR: Readonly<Record<string, number>> = {
  D: 0.46,
  I: 0.18,
  V: 0.37,
  Y: 0.3,
  A: 0.41,
  N: 0.52,
  S: 0.38,
  H: 0.44,
  U: 0.39,
  X: 0.4,
};

function buildPreflight(config: GenerationConfig) {
  return buildTypographyMetricsPreflight(config, (g) => {
    const aspect = ASPECT_BY_CHAR[g] ?? 0.8;
    return {
      char: g,
      visualWidthPx: Math.round(50 * aspect),
      visualHeightPx: 50,
      aspectRatio: aspect,
      supported: true,
      inkMass: INK_MASS_BY_CHAR[g] ?? 0.4,
    };
  });
}

async function solveAndDecode(config: GenerationConfig, w = 120, h = 160) {
  const rgba = makeSyntheticPortraitRgba(w, h);
  const preflight = buildPreflight(config);
  const { grids } = await analyzeImagePixels(rgba, w, h, {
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
  return { preflight, solved, composition };
}

function countFinalGlyphRectCollisions(
  composition: ReturnType<typeof decodeContractBToComposition>,
  aspectByChar: Readonly<Record<string, number>>,
  spacingFactor: number,
): number {
  const footprints = composition.targets.map((t) =>
    computeGlyphFootprint(
      t.targetSize,
      aspectByChar[t.char] ?? 0.8,
      t.targetRotation,
      spacingFactor,
    ),
  );
  let collisions = 0;
  for (let i = 0; i < footprints.length; i += 1) {
    const a = composition.targets[i]!;
    const fa = footprints[i]!;
    for (let j = i + 1; j < footprints.length; j += 1) {
      const b = composition.targets[j]!;
      const dx = b.targetX - a.targetX;
      const dy = b.targetY - a.targetY;
      const broadSum = fa.broadRadius + footprints[j]!.broadRadius;
      if (Math.abs(dx) > broadSum || Math.abs(dy) > broadSum) continue;
      if (doRotatedRectsCollide(a.targetX, a.targetY, fa, b.targetX, b.targetY, footprints[j]!)) {
        collisions += 1;
      }
    }
  }
  return collisions;
}

describe('Phase 5A placement correctness remediation', () => {
  it('emits zero rotated-rectangle collisions when placement uses final tone-aware glyph aspects', async () => {
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      generationId: 1,
      seed: 104729,
      qualityTier: 'LOW',
      maxGlyphSize: 0.022,
      minGlyphSize: 0.008,
    };
    const { solved, composition } = await solveAndDecode(config);

    expect(solved.targetCount).toBeGreaterThan(200);
    // All three placement passes participate and account for every emitted target.
    expect(solved.stats.passCounts[0]).toBeGreaterThan(0);
    expect(solved.stats.passCounts[1]).toBeGreaterThan(0);
    expect(solved.stats.passCounts[2]).toBeGreaterThan(0);
    expect(
      solved.stats.passCounts[0]! + solved.stats.passCounts[1]! + solved.stats.passCounts[2]!,
    ).toBe(solved.targetCount);
    // Final emitted glyph geometry (per-char measured aspect) is collision-free.
    expect(countFinalGlyphRectCollisions(composition, ASPECT_BY_CHAR, config.spacingFactor)).toBe(
      0,
    );
    // Tone-aware pool actually uses more than one distinct glyph.
    expect(new Set(composition.targets.map((t) => t.char)).size).toBeGreaterThan(1);
  });

  it('square pool under impossible budget terminates bounded, reports exhaustion, and stays rect-collision-free', async () => {
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'HIGH',
      minGlyphSize: 0.04,
      maxGlyphSize: 0.06,
      spacingFactor: 2.0,
    };
    const aspectByChar: Record<string, number> = {};
    for (const ch of 'DIVYANSHU') aspectByChar[ch] = 1.0;
    const base = createDefaultGenerationConfig();
    void base;
    const rgba = makeSyntheticPortraitRgba(80, 80);
    const preflight = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 40,
      aspectRatio: 1.0,
      supported: true,
      inkMass: INK_MASS_BY_CHAR[g] ?? 0.4,
    }));
    const { grids } = await analyzeImagePixels(rgba, 80, 80, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });

    const solved = await solvePortraitTargets(grids, 1, config, preflight);
    expect(solved.stats.budgetLimitedByCollision).toBe(true);
    expect(solved.targetCount).toBeLessThan(30000);
    expect(solved.stats.rejectedCandidateCount).toBeGreaterThan(0);
    expect(solved.stats.candidateExhaustionCount).toBeGreaterThan(0);

    const composition = decodeContractBToComposition({
      generationId: 1,
      seed: config.seed,
      aspectRatio: 1,
      widthNorm: solved.widthNorm,
      heightNorm: solved.heightNorm,
      uniqueGraphemes: solved.uniqueGraphemes,
      targetCount: solved.targetCount,
      packedTargetsBuffer: solved.packedTargetsBuffer,
    });
    expect(countFinalGlyphRectCollisions(composition, aspectByChar, config.spacingFactor)).toBe(0);
  });

  it('single-character pool stays single-character with final-geometry collision freedom', async () => {
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      characterSource: 'XXX',
      generationId: 7,
      seed: 424242,
      qualityTier: 'LOW',
      maxGlyphSize: 0.022,
      minGlyphSize: 0.008,
    };
    const { solved, composition } = await solveAndDecode(config, 80, 80);
    expect(solved.targetCount).toBeGreaterThan(50);
    expect(new Set(composition.targets.map((t) => t.char))).toEqual(new Set(['X']));
    expect(countFinalGlyphRectCollisions(composition, ASPECT_BY_CHAR, config.spacingFactor)).toBe(
      0,
    );
  });

  it('identical inputs and seed reproduce byte-identical Contract B buffers under SAT placement', async () => {
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      generationId: 3,
      seed: 777001,
      qualityTier: 'LOW',
      maxGlyphSize: 0.022,
      minGlyphSize: 0.008,
    };
    const first = await solveAndDecode(config, 80, 80);
    const second = await solveAndDecode(config, 80, 80);
    expect(new Uint8Array(second.solved.packedTargetsBuffer)).toEqual(
      new Uint8Array(first.solved.packedTargetsBuffer),
    );

    const differentSeed = await solveAndDecode({ ...config, seed: 777002 }, 80, 80);
    expect(new Uint8Array(differentSeed.solved.packedTargetsBuffer)).not.toEqual(
      new Uint8Array(first.solved.packedTargetsBuffer),
    );
  });
});
