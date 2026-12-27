import { beforeEach, describe, expect, it } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { computePortraitTargetAlpha } from '../../src/engine/image/colorMath';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { resetSharedSubjectAnalysisCache } from '../../src/engine/portrait/subjectAnalysisCache';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { GenerationConfig } from '../../src/types/contracts';

describe('Phase 6B alpha curve mathematics', () => {
  it('matches the final calibrated values at key luminances (default floor 0.08)', () => {
    const expected: readonly (readonly [number, number])[] = [
      [0, 0],
      [0.001, 0.002616],
      [0.005, 0.01308],
      [0.01, 0.02616],
      [0.02, 0.053423],
      [0.04, 0.113764],
      [0.08, 0.25065],
      [0.1, 0.275976],
      [0.18, 0.418997],
      [0.25, 0.576732],
      [0.5, 0.991081],
      [0.8, 0.9968],
      [1, 1],
    ];
    for (const [luma, alpha] of expected) {
      expect(computePortraitTargetAlpha(luma, 1, 0.08)).toBeCloseTo(alpha, 5);
    }
  });

  it('is monotonic and bounded in [0,1] across the full range for every supported floor', () => {
    for (const floor of [0, 0.08, 0.25]) {
      let previous = 0;
      for (let i = 0; i <= 1000; i += 1) {
        const alpha = computePortraitTargetAlpha(i / 1000, 1, floor);
        expect(Number.isFinite(alpha)).toBe(true);
        expect(alpha).toBeGreaterThanOrEqual(0);
        expect(alpha).toBeLessThanOrEqual(1);
        expect(alpha).toBeGreaterThanOrEqual(previous - 1e-12);
        previous = alpha;
      }
      expect(previous).toBe(1);
    }
  });

  it('never makes transparent or pure-black pixels visible', () => {
    for (const floor of [0, 0.08, 0.25]) {
      expect(computePortraitTargetAlpha(0, 1, floor)).toBe(0);
      expect(computePortraitTargetAlpha(0.5, 0, floor)).toBe(0);
      expect(computePortraitTargetAlpha(1, 0, floor)).toBe(0);
    }
  });

  it('shadowInkFloor semantics: 0 disables the boost, higher floors raise shadow alpha', () => {
    // Floor 0: gentler smoothstep only.
    expect(computePortraitTargetAlpha(0.08, 1, 0)).toBeCloseTo(0.053312, 5);
    expect(computePortraitTargetAlpha(0.04, 1, 0)).toBeCloseTo(0.010368, 5);
    // Default floor lifts shadows over the floor-0 curve.
    expect(computePortraitTargetAlpha(0.08, 1, 0.08)).toBeGreaterThan(
      computePortraitTargetAlpha(0.08, 1, 0),
    );
    expect(computePortraitTargetAlpha(0.08, 1, 0.25)).toBeCloseTo(0.669994, 4);
    // Regression anchor vs the pre-6B curve (0.0372 at luma 0.1, floor 0.08).
    expect(computePortraitTargetAlpha(0.1, 1, 0.08)).toBeGreaterThan(0.25);
  });

  it('keeps near-black opaque pixels above the renderer discard threshold at default floor', () => {
    expect(computePortraitTargetAlpha(0.02, 1, 0.08)).toBeGreaterThan(0.001);
    expect(computePortraitTargetAlpha(0.005, 1, 0.08)).toBeGreaterThan(0.001);
    expect(computePortraitTargetAlpha(0.001, 1, 0.08)).toBeGreaterThan(0.001);
  });

  it('applies source alpha multiplicatively including partial transparency', () => {
    expect(computePortraitTargetAlpha(0.18, 1, 0.08)).toBeCloseTo(0.418997, 5);
    expect(computePortraitTargetAlpha(0.18, 0.5, 0.08)).toBeCloseTo(0.418997 * 0.5, 5);
    expect(computePortraitTargetAlpha(0.18, 0.25, 0.08)).toBeCloseTo(0.418997 * 0.25, 5);
  });

  it('rejects non-finite inputs and clamps out-of-range inputs safely', () => {
    expect(() => computePortraitTargetAlpha(Number.NaN, 1, 0.08)).toThrow(RangeError);
    expect(() => computePortraitTargetAlpha(0.5, Infinity, 0.08)).toThrow(RangeError);
    expect(() => computePortraitTargetAlpha(0.5, 1, Number.NaN)).toThrow(RangeError);
    expect(computePortraitTargetAlpha(-1, 1, 0.08)).toBe(0);
    expect(computePortraitTargetAlpha(2, 1, 0.08)).toBe(1);
    expect(computePortraitTargetAlpha(0.5, 1, 99)).toBeGreaterThanOrEqual(0);
    expect(computePortraitTargetAlpha(0.5, 1, 99)).toBeLessThanOrEqual(1);
  });
});

function makeDarkPortraitRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ny = (y / (h - 1)) * 2 - 1;
    for (let x = 0; x < w; x += 1) {
      const nx = (x / (w - 1)) * 2 - 1;
      const base = (y * w + x) * 4;
      const inFace = Math.hypot(nx * 1.35, ny * 1.05) < 0.62;
      const eye = Math.hypot(Math.abs(nx) - 0.18, ny + 0.16) < 0.09;
      // Low-key image with usable tonal span: dim background/hair, lit face, dark eyes.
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

describe('Phase 6B solver integration', () => {
  it('dark opaque portrait: alpha-discard share below 5% with tone assignment intact', async () => {
    const w = 96;
    const h = 128;
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      generationId: 41,
      seed: 104729,
      qualityTier: 'HIGH',
      minGlyphSize: 0.005,
      maxGlyphSize: 0.017,
      characterSourceMode: 'letters',
    };
    const preflight = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 52,
      aspectRatio: 40 / 52,
      supported: true,
      inkMass:
        g === 'I'
          ? 0.18
          : g === 'Y'
            ? 0.3
            : g === 'V'
              ? 0.37
              : g === 'S'
                ? 0.38
                : g === 'U'
                  ? 0.39
                  : g === 'A'
                    ? 0.41
                    : g === 'H'
                      ? 0.44
                      : g === 'D'
                        ? 0.46
                        : g === 'N'
                          ? 0.52
                          : 0.4,
    }));
    const { grids } = await analyzeImagePixels(makeDarkPortraitRgba(w, h), w, h, {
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
    expect(composition.targets.length).toBeGreaterThan(100);
    const discarded = composition.targets.filter((t) => t.targetAlpha <= 0.001).length;
    expect(discarded / composition.targets.length).toBeLessThan(0.05);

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
    const n = masses.length;
    const mx = masses.reduce((a, b) => a + b, 0) / n;
    const my = lumas.reduce((a, b) => a + b, 0) / n;
    let cov = 0,
      vx = 0,
      vy = 0;
    for (let i = 0; i < n; i += 1) {
      cov += (masses[i]! - mx) * (lumas[i]! - my);
      vx += (masses[i]! - mx) ** 2;
      vy += (lumas[i]! - my) ** 2;
    }
    const r = vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : 0;
    expect(r).toBeGreaterThan(0.3);
  });

  it('fully transparent source produces no visible targets', async () => {
    const w = 48;
    const h = 48;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = 200;
      rgba[i * 4 + 1] = 160;
      rgba[i * 4 + 2] = 120;
      rgba[i * 4 + 3] = 0;
    }
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      generationId: 42,
      seed: 99,
      qualityTier: 'LOW',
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
    expect(solved.targetCount).toBe(0);
  });
});
