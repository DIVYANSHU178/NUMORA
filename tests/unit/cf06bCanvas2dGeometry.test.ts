import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GLYPH_METRICS_CACHE_MAX_ENTRIES,
  GLYPH_METRICS_MAX_SCALE,
  GLYPH_METRICS_MEASUREMENT_FONT_PX,
  GLYPH_METRICS_MIN_SCALE,
  clearGlyphCanvasDrawMetricsCache,
  computeGlyphCanvasDrawGeometry,
  getGlyphCanvasDrawMetricsCacheSize,
  measureGlyphCanvasDrawMetrics,
} from '../../src/engine/renderer/canvas2dGlyphMetrics';

interface MockBounds {
  readonly ascent: number;
  readonly descent: number;
}

function createMockCtx(boundsMap: Readonly<Record<string, MockBounds | null>>) {
  const measureText = vi.fn((text: string) => {
    const b = boundsMap[text];
    if (!b) {
      return {} as TextMetrics;
    }
    return {
      actualBoundingBoxAscent: b.ascent,
      actualBoundingBoxDescent: b.descent,
    } as TextMetrics;
  });

  return {
    font: '400 12px monospace',
    textAlign: 'left' as CanvasTextAlign,
    textBaseline: 'alphabetic' as CanvasTextBaseline,
    measureText,
  };
}

describe('CF-06B shared Canvas2D per-glyph draw metrics', () => {
  beforeEach(() => {
    clearGlyphCanvasDrawMetricsCache();
  });

  it('scales uppercase, lowercase, descenders, digits, and Unicode accurately with vertical centering', () => {
    const ctx = createMockCtx({
      A: { ascent: 42.94, descent: 30.06 }, // inkH=73, diff=+12.88
      g: { ascent: 28, descent: 45 }, // descender, inkH=73, diff=-17
      a: { ascent: 30, descent: 23 }, // lowercase x-height, inkH=53, diff=+7
      '7': { ascent: 42, descent: 30 }, // digit, inkH=72, diff=+12
      é: { ascent: 58, descent: 24 }, // accented Unicode, inkH=82, diff=+34
      '.': { ascent: 5, descent: 9 }, // tiny punctuation, inkH=14 -> capped at MAX_SCALE
    });

    const upper = measureGlyphCanvasDrawMetrics(ctx, {
      char: 'A',
      fontFamily: 'Numora Inter',
      fontWeight: 600,
    });
    expect(upper.valid).toBe(true);
    expect(upper.emInkHRatio).toBeCloseTo(0.73, 6);
    expect(upper.scaleFactor).toBeCloseTo(1 / 0.73, 6);
    expect(upper.verticalShiftRatio).toBeCloseTo(
      ((42.94 - 30.06) * 0.5) / GLYPH_METRICS_MEASUREMENT_FONT_PX,
      6,
    );
    const upperGeom = computeGlyphCanvasDrawGeometry(upper, 20);
    expect(upperGeom.fontPx).toBeCloseTo(20 / 0.73, 5);
    expect(upperGeom.yShiftPx).toBeGreaterThan(0);

    // Descender shifts opposite direction (negative yShiftPx).
    const desc = measureGlyphCanvasDrawMetrics(ctx, {
      char: 'g',
      fontFamily: 'Numora Inter',
      fontWeight: 600,
    });
    const descGeom = computeGlyphCanvasDrawGeometry(desc, 20);
    expect(desc.valid).toBe(true);
    expect(descGeom.yShiftPx).toBeLessThan(0);

    // Lowercase x-height scales larger than uppercase to fill targetHeightPx.
    const lower = measureGlyphCanvasDrawMetrics(ctx, {
      char: 'a',
      fontFamily: 'Numora Inter',
      fontWeight: 600,
    });
    expect(lower.scaleFactor).toBeGreaterThan(upper.scaleFactor);

    // Digit and Unicode accented glyph work normally.
    const digit = measureGlyphCanvasDrawMetrics(ctx, {
      char: '7',
      fontFamily: 'Numora Inter',
      fontWeight: 600,
    });
    expect(digit.valid).toBe(true);
    const uni = measureGlyphCanvasDrawMetrics(ctx, {
      char: 'é',
      fontFamily: 'Numora Inter',
      fontWeight: 600,
    });
    expect(uni.valid).toBe(true);

    // Tiny punctuation is safely clamped to GLYPH_METRICS_MAX_SCALE.
    const dot = measureGlyphCanvasDrawMetrics(ctx, {
      char: '.',
      fontFamily: 'Numora Inter',
      fontWeight: 600,
    });
    expect(dot.valid).toBe(true);
    expect(dot.scaleFactor).toBe(GLYPH_METRICS_MAX_SCALE);

    // Context state restored cleanly.
    expect(ctx.font).toBe('400 12px monospace');
    expect(ctx.textAlign).toBe('left');
    expect(ctx.textBaseline).toBe('alphabetic');
  });

  it('guards zero, negative, missing, and non-finite metrics safely', () => {
    const ctx = createMockCtx({
      Z: { ascent: 0, descent: 0 },
      N: { ascent: -10, descent: 2 },
      I: { ascent: Number.NaN, descent: 20 },
      F: { ascent: Number.POSITIVE_INFINITY, descent: 20 },
      O: { ascent: 200, descent: 200 }, // huge inkH=400 -> clamped to MIN_SCALE
    });

    for (const ch of ['Z', 'N', 'I', 'F', 'M', '']) {
      const m = measureGlyphCanvasDrawMetrics(ctx, {
        char: ch,
        fontFamily: 'Numora Inter',
        fontWeight: 600,
      });
      expect(m.valid).toBe(false);
      expect(m.scaleFactor).toBe(1);
      expect(m.verticalShiftRatio).toBe(0);
      expect(computeGlyphCanvasDrawGeometry(m, 24)).toEqual({ fontPx: 24, yShiftPx: 0 });
    }

    const huge = measureGlyphCanvasDrawMetrics(ctx, {
      char: 'O',
      fontFamily: 'Numora Inter',
      fontWeight: 600,
    });
    expect(huge.scaleFactor).toBe(GLYPH_METRICS_MIN_SCALE);
    expect(computeGlyphCanvasDrawGeometry(huge, Number.NaN)).toEqual({ fontPx: 1, yShiftPx: 0 });
    expect(computeGlyphCanvasDrawGeometry(huge, -5)).toEqual({ fontPx: 1, yShiftPx: 0 });
  });

  it('separates cache keys by char, family, weight, style, and variation settings and hits cache cleanly', () => {
    const ctx = createMockCtx({ A: { ascent: 43, descent: 30 } });

    measureGlyphCanvasDrawMetrics(ctx, { char: 'A', fontFamily: 'Inter', fontWeight: 600 });
    measureGlyphCanvasDrawMetrics(ctx, { char: 'A', fontFamily: 'Inter', fontWeight: 600 });
    expect(ctx.measureText).toHaveBeenCalledTimes(1);

    measureGlyphCanvasDrawMetrics(ctx, { char: 'A', fontFamily: 'Inter', fontWeight: 700 });
    measureGlyphCanvasDrawMetrics(ctx, { char: 'A', fontFamily: 'Georgia', fontWeight: 600 });
    measureGlyphCanvasDrawMetrics(ctx, {
      char: 'A',
      fontFamily: 'Inter',
      fontWeight: 600,
      fontStyle: 'italic',
    });
    measureGlyphCanvasDrawMetrics(ctx, {
      char: 'A',
      fontFamily: 'Inter',
      fontWeight: 600,
      fontVariationSettings: '"wght" 550',
    });
    expect(ctx.measureText).toHaveBeenCalledTimes(5);
    expect(getGlyphCanvasDrawMetricsCacheSize()).toBe(5);
  });

  it('evicts oldest entries strictly at GLYPH_METRICS_CACHE_MAX_ENTRIES', () => {
    const bounds: Record<string, MockBounds> = {};
    for (let i = 0; i < GLYPH_METRICS_CACHE_MAX_ENTRIES + 40; i += 1) {
      bounds[String.fromCodePoint(0x0100 + i)] = { ascent: 40, descent: 30 };
    }
    const ctx = createMockCtx(bounds);

    for (let i = 0; i < GLYPH_METRICS_CACHE_MAX_ENTRIES + 40; i += 1) {
      measureGlyphCanvasDrawMetrics(ctx, {
        char: String.fromCodePoint(0x0100 + i),
        fontFamily: 'Inter',
        fontWeight: 600,
      });
    }
    expect(getGlyphCanvasDrawMetricsCacheSize()).toBe(GLYPH_METRICS_CACHE_MAX_ENTRIES);
  });
});
