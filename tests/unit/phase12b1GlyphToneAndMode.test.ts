import { describe, expect, it, vi } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import {
  isToneAwareAssignmentEnabled,
  solvePortraitTargets,
} from '../../src/engine/portrait/portraitGenerator';
import {
  buildToneAssignmentPool,
  selectToneAwareGlyph,
} from '../../src/engine/portrait/toneAwareAssignment';
import {
  measureSinglePreflightGraphemeWithContext,
  type Canvas2DRasterContextLike,
} from '../../src/engine/typography/glyphRasterRuntime';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { GenerationConfig, GlyphPreflightMetric } from '../../src/types/contracts';
import { aspectMapFromMetrics, countRotatedRectCollisions } from './rectCollisionAssertions';

function makeMockCtx(spec: {
  width: number;
  left: number;
  right: number;
  ascent: number;
  descent: number;
  inkPixels: number;
}): Canvas2DRasterContextLike {
  return {
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
    fillStyle: '#ffffff',
    clearRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({
      width: spec.width,
      actualBoundingBoxLeft: spec.left,
      actualBoundingBoxRight: spec.right,
      actualBoundingBoxAscent: spec.ascent,
      actualBoundingBoxDescent: spec.descent,
    })),
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4);
      const count = Math.min(w * h, Math.max(0, Math.floor(spec.inkPixels)));
      for (let i = 0; i < count; i += 1) {
        data[i * 4] = 255;
        data[i * 4 + 1] = 255;
        data[i * 4 + 2] = 255;
        data[i * 4 + 3] = 255;
      }
      return { data };
    }),
  } as unknown as Canvas2DRasterContextLike;
}

function makeGradientRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const v = Math.round((y / Math.max(1, h - 1)) * 255);
    for (let x = 0; x < w; x += 1) {
      const b = (y * w + x) * 4;
      rgba[b] = v;
      rgba[b + 1] = v;
      rgba[b + 2] = v;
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

function synthMetric(char: string, inkMass: number, aspect = 0.8): GlyphPreflightMetric {
  return {
    char,
    visualWidthPx: Math.round(50 * aspect),
    visualHeightPx: 50,
    aspectRatio: aspect,
    supported: true,
    inkMass,
  };
}

describe('Phase 12B-1: tight-box inkMass semantics', () => {
  it('normalizes inkPixelCount by tight visualWidthPx * visualHeightPx, not boxSize * boxSize', () => {
    const boxSize = 128;
    const cases = [
      { char: 'I', w: 9, h: 45, ink: 405 },
      { char: 'M', w: 52, h: 45, ink: 1400 },
      { char: 'D', w: 39, h: 45, ink: 1013 },
      { char: 'N', w: 39, h: 45, ink: 1141 },
      { char: 'S', w: 30, h: 47, ink: 772 },
      { char: 'Y', w: 38, h: 45, ink: 652 },
      { char: 'A', w: 43, h: 45, ink: 874 },
      { char: 'U', w: 37, h: 46, ink: 900 },
      { char: 'H', w: 37, h: 45, ink: 950 },
      { char: 'V', w: 41, h: 45, ink: 788 },
    ];
    for (const c of cases) {
      const ctx = makeMockCtx({
        width: c.w,
        left: c.w * 0.5,
        right: c.w * 0.5,
        ascent: c.h,
        descent: 0,
        inkPixels: c.ink,
      });
      const m = measureSinglePreflightGraphemeWithContext({
        ctx,
        grapheme: c.char,
        boxSize,
        fontDescriptor: '600 64px "Inter"',
        measurementFontPx: 64,
        notdefSignature: 'notdef',
      });
      const expected = Math.min(1, c.ink / (c.w * c.h));
      const legacy = c.ink / (boxSize * boxSize);
      expect(m.supported).toBe(true);
      expect(m.inkMass).toBeCloseTo(expected, 12);
      expect(m.inkMass).not.toBeCloseTo(legacy, 3);
      expect(Number.isFinite(m.inkMass!)).toBe(true);
      expect(m.inkMass!).toBeGreaterThanOrEqual(0);
      expect(m.inkMass!).toBeLessThanOrEqual(1);
    }
  });

  it('clamps overflow inkPixelCount to 1 and stays deterministic', () => {
    const ctx = makeMockCtx({
      width: 9,
      left: 4.5,
      right: 4.5,
      ascent: 45,
      descent: 0,
      inkPixels: 500, // > 9 * 45 = 405
    });
    const m1 = measureSinglePreflightGraphemeWithContext({
      ctx,
      grapheme: 'I',
      boxSize: 128,
      fontDescriptor: '600 64px "Inter"',
      measurementFontPx: 64,
      notdefSignature: 'notdef',
    });
    const m2 = measureSinglePreflightGraphemeWithContext({
      ctx,
      grapheme: 'I',
      boxSize: 128,
      fontDescriptor: '600 64px "Inter"',
      measurementFontPx: 64,
      notdefSignature: 'notdef',
    });
    expect(m1.inkMass).toBe(1);
    expect(m2).toEqual(m1);
  });

  it('handles zero, negative, and non-finite measured dimensions safely', () => {
    const zeroCtx = makeMockCtx({
      width: 0,
      left: 0,
      right: 0,
      ascent: 0,
      descent: 0,
      inkPixels: 200,
    });
    const zeroM = measureSinglePreflightGraphemeWithContext({
      ctx: zeroCtx,
      grapheme: 'A',
      boxSize: 128,
      fontDescriptor: '600 64px "Inter"',
      measurementFontPx: 64,
      notdefSignature: 'notdef',
    });
    // Fallback positive advance/height keeps inkMass finite and in [0, 1].
    expect(Number.isFinite(zeroM.inkMass!)).toBe(true);
    expect(zeroM.inkMass!).toBeGreaterThan(0);
    expect(zeroM.inkMass!).toBeLessThanOrEqual(1);

    const nanCtx = makeMockCtx({
      width: Number.NaN,
      left: Number.NaN,
      right: Number.NaN,
      ascent: 40,
      descent: 0,
      inkPixels: 200,
    });
    const nanM = measureSinglePreflightGraphemeWithContext({
      ctx: nanCtx,
      grapheme: 'A',
      boxSize: 128,
      fontDescriptor: '600 64px "Inter"',
      measurementFontPx: 64,
      notdefSignature: 'notdef',
    });
    // NaN bbox metrics fall back safely to positive advance/font box -> finite inkMass in (0, 1].
    expect(Number.isFinite(nanM.inkMass!)).toBe(true);
    expect(nanM.inkMass!).toBeGreaterThan(0);
    expect(nanM.inkMass!).toBeLessThanOrEqual(1);

    // Non-finite fallback measurementFontPx produces undefined inkMass rather than NaN.
    const badFontM = measureSinglePreflightGraphemeWithContext({
      ctx: nanCtx,
      grapheme: 'A',
      boxSize: 128,
      fontDescriptor: '600 64px "Inter"',
      measurementFontPx: Number.NaN,
      notdefSignature: 'notdef',
    });
    expect(badFontM.inkMass).toBeUndefined();

    const negCtx = makeMockCtx({
      width: -10,
      left: -5,
      right: -5,
      ascent: 40,
      descent: 0,
      inkPixels: 100,
    });
    const negM = measureSinglePreflightGraphemeWithContext({
      ctx: negCtx,
      grapheme: 'A',
      boxSize: 128,
      fontDescriptor: '600 64px "Inter"',
      measurementFontPx: 64,
      notdefSignature: 'notdef',
    });
    expect(Number.isFinite(negM.inkMass!)).toBe(true);
    expect(negM.inkMass!).toBeGreaterThanOrEqual(0);
    expect(negM.inkMass!).toBeLessThanOrEqual(1);
  });
});

describe('Phase 12B-1: dark-background tone polarity', () => {
  const chars = ['Y', 'V', 'A', 'U', 'H', 'D', 'N', 'I'];
  const masses = [0.38, 0.43, 0.45, 0.53, 0.57, 0.58, 0.65, 1.0];
  const pool = buildToneAssignmentPool(
    chars,
    chars,
    chars.map((c, i) => synthMetric(c, masses[i]!)),
    new Map(chars.map((c, i) => [c, i])),
  );

  it('selects monotonically higher inkMass as luminance increases from 0 to 1', () => {
    const steps = [0, 0.25, 0.5, 0.75, 1];
    const selected = steps.map((l) => selectToneAwareGlyph(pool, l, 0)!);
    for (let i = 1; i < selected.length; i += 1) {
      expect(selected[i]!.inkMass).toBeGreaterThanOrEqual(selected[i - 1]!.inkMass);
    }
    expect(selected[0]!.inkMass).toBeLessThan(selected[2]!.inkMass);
    expect(selected[2]!.inkMass).toBeLessThan(selected[4]!.inkMass);
    expect(selected[0]!.char).toBe('Y');
    expect(selected[4]!.char).toBe('I');
  });

  it('clamps non-finite/out-of-range luminance and returns null for empty pool', () => {
    expect(selectToneAwareGlyph(pool, Number.NaN, 0)?.char).toBe('Y');
    expect(selectToneAwareGlyph(pool, -5, 0)?.char).toBe('Y');
    expect(selectToneAwareGlyph(pool, 5, 0)?.char).toBe('I');

    const empty = buildToneAssignmentPool([], [], [], new Map());
    expect(selectToneAwareGlyph(empty, 0.5, 0)).toBeNull();
  });

  it('is deterministic across repeated calls and spreads distinct glyphs across luminance', () => {
    const first = [0, 0.2, 0.5, 0.8, 1].map((l, i) => selectToneAwareGlyph(pool, l, i)?.char);
    const second = [0, 0.2, 0.5, 0.8, 1].map((l, i) => selectToneAwareGlyph(pool, l, i)?.char);
    expect(second).toEqual(first);
    expect(new Set(first).size).toBeGreaterThanOrEqual(3);
  });
});

describe('Phase 12B-1: characterSourceMode enforcement', () => {
  it('enables tone assignment only for numbers, letters, and legacy undefined', () => {
    expect(isToneAwareAssignmentEnabled('numbers')).toBe(true);
    expect(isToneAwareAssignmentEnabled('letters')).toBe(true);
    expect(isToneAwareAssignmentEnabled(undefined)).toBe(true);
    expect(isToneAwareAssignmentEnabled('custom')).toBe(false);
    expect(isToneAwareAssignmentEnabled('words')).toBe(false);
  });

  async function runModeCase(overrides: Partial<GenerationConfig>, w = 84, h = 84) {
    const config: GenerationConfig = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW',
      minGlyphSize: 0.012,
      maxGlyphSize: 0.026,
      seed: 104729,
      generationId: 1,
      ...overrides,
    };
    const aspectMap: Record<string, number> = { I: 0.22, A: 0.96, M: 1.0, ' ': 0.5 };
    const massMap: Record<string, number> = { I: 1.0, N: 0.65, D: 0.58, A: 0.45, Y: 0.38 };
    const preflight = buildTypographyMetricsPreflight(config, (g) => {
      const asp = aspectMap[g] ?? 0.55 + (g.charCodeAt(0) % 7) * 0.06;
      const mass = massMap[g] ?? 0.35 + (g.charCodeAt(0) % 10) * 0.06;
      return {
        char: g,
        visualWidthPx: Math.round(45 * asp),
        visualHeightPx: 45,
        aspectRatio: asp,
        supported: true,
        inkMass: Math.min(1, mass),
      };
    });
    const { grids } = await analyzeImagePixels(makeGradientRgba(w, h), w, h, {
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

  it.each([
    { label: 'DIVYANSHU', text: 'DIVYANSHU' },
    { label: 'short word', text: 'HI' },
    { label: 'repeated chars', text: 'AABBAA' },
    { label: 'mixed case', text: 'AbCdEf' },
    { label: 'digits and punctuation', text: '42!?' },
  ])(
    'preserves exact reading sequence and zero SAT collisions in custom mode: $label',
    async ({ text }) => {
      const first = await runModeCase({ characterSource: text, characterSourceMode: 'custom' });
      const second = await runModeCase({ characterSource: text, characterSourceMode: 'custom' });
      expect(new Uint8Array(second.solved.packedTargetsBuffer)).toEqual(
        new Uint8Array(first.solved.packedTargetsBuffer),
      );
      expect(first.comp.targets.length).toBeGreaterThan(text.length * 4);
      const chars = Array.from(text);
      for (let i = 0; i < first.comp.targets.length; i += 1) {
        expect(first.comp.targets[i]!.char).toBe(chars[i % chars.length]);
      }
      expect(
        countRotatedRectCollisions(
          first.comp.targets,
          aspectMapFromMetrics(first.preflight.metricsByGlyph),
          first.preflight.maxGlyphAspectRatio,
          first.config.spacingFactor,
        ),
      ).toBe(0);
    },
  );

  it('preserves word sequence in words mode without luminance reassignment', async () => {
    const { comp, preflight, config } = await runModeCase({
      characterSource: 'NUMORA LIGHT',
      characterSourceMode: 'words',
      preserveWordSpaces: true,
    });
    const nonSpace = Array.from('NUMORALIGHT');
    expect(comp.targets.length).toBeGreaterThan(40);
    // Allow word-space skip markers while verifying non-space glyphs strictly follow order.
    let expectedIdx = 0;
    for (let i = 0; i < comp.targets.length; i += 1) {
      const ch = comp.targets[i]!.char;
      expect(ch).toBe(nonSpace[expectedIdx % nonSpace.length]);
      expectedIdx += 1;
    }
    expect(
      countRotatedRectCollisions(
        comp.targets,
        aspectMapFromMetrics(preflight.metricsByGlyph),
        preflight.maxGlyphAspectRatio,
        config.spacingFactor,
      ),
    ).toBe(0);
  });

  it.each([
    { mode: 'letters' as const, source: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
    { mode: 'numbers' as const, source: '0123456789' },
  ])('keeps positive tone-luminance correlation in $mode mode', async ({ mode, source }) => {
    const { comp, preflight, grids } = await runModeCase({
      characterSource: source,
      characterSourceMode: mode,
    });
    const massByChar = new Map(preflight.metricsByGlyph.map((m) => [m.char, m.inkMass ?? 0]));
    const masses: number[] = [];
    const lumas: number[] = [];
    const hw = comp.widthNorm * 0.5;
    const hh = comp.heightNorm * 0.5;
    for (const t of comp.targets) {
      const px = Math.min(
        grids.width - 1,
        Math.max(0, Math.floor(((t.targetX + hw) / comp.widthNorm) * grids.width)),
      );
      const py = Math.min(
        grids.height - 1,
        Math.max(0, Math.floor(((t.targetY + hh) / comp.heightNorm) * grids.height)),
      );
      masses.push(massByChar.get(t.char) ?? 0);
      lumas.push(grids.luminanceSmooth[py * grids.width + px] ?? 0);
    }
    expect(pearson(masses, lumas)).toBeGreaterThan(0.5);
  });
});
