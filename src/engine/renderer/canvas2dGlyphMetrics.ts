/**
 * CF-06B: Shared bounded-cache per-glyph draw metrics helper for Canvas2D parity
 * with WebGL2's ink-tight `GlyphAtlas` cell geometry (CF-06A Option B).
 *
 * WebGL2 stretches each glyph's tight ink bounding box (`bakedWidthPx x bakedHeightPx`)
 * to `glyphHeight = targetSize`, centered symmetrically on `targetPos`.
 * Canvas2D `fillText()` sizes against the CSS em-box and centers `textBaseline = 'middle'`
 * on the em-box midpoint, leaving uppercase glyphs ~24-27% shorter and shifted upward ~6%.
 *
 * Using measured per-glyph `TextMetrics`:
 * - `fontPx = targetHeightPx / emInkHRatio` (bounded safely to avoid extreme dot/punctuation inflation)
 * - `yShiftPx = fontPx * (actualBoundingBoxAscent - actualBoundingBoxDescent) * 0.5 / measurementFontPx`
 *
 * Does not allocate scratch canvases and never modifies WebGL2, Contracts B/C, or colour math.
 */
import { formatAtlasCssFontDescriptor } from '../typography/glyphAtlas';

export const GLYPH_METRICS_MEASUREMENT_FONT_PX = 100 as const;
export const GLYPH_METRICS_CACHE_MAX_ENTRIES = 512 as const;
export const GLYPH_METRICS_MIN_SCALE = 0.5 as const;
export const GLYPH_METRICS_MAX_SCALE = 2.5 as const;

export interface GlyphCanvasDrawMetricsRequest {
  readonly char: string;
  readonly fontFamily: string;
  readonly fontWeight: 400 | 600 | 700;
  readonly fontStyle?: string | undefined;
  readonly fontVariationSettings?: string | undefined;
}

export interface GlyphCanvasDrawMetrics {
  /** Exact measured `(actualBoundingBoxAscent + actualBoundingBoxDescent) / measurementFontPx`. */
  readonly emInkHRatio: number;
  /** Clamped multiplier converting `targetHeightPx` into CSS em-box `fontPx` (`1 / emInkHRatio`). */
  readonly scaleFactor: number;
  /** Vertical baseline adjustment fraction of drawn `fontPx` to center ink at `y = 0`. */
  readonly verticalShiftRatio: number;
  /** False when `measureText` returned missing, zero, negative, or non-finite ink bounds. */
  readonly valid: boolean;
}

export interface GlyphCanvasDrawGeometry {
  readonly fontPx: number;
  readonly yShiftPx: number;
}

const NEUTRAL_FALLBACK_METRICS: GlyphCanvasDrawMetrics = Object.freeze({
  emInkHRatio: 1,
  scaleFactor: 1,
  verticalShiftRatio: 0,
  valid: false,
});

const metricsCache = new Map<string, GlyphCanvasDrawMetrics>();

function buildCacheKey(request: GlyphCanvasDrawMetricsRequest): string {
  const style = request.fontStyle?.trim() || 'normal';
  const variation = request.fontVariationSettings?.trim() || 'normal';
  return `${request.char}\u0000${request.fontFamily.trim()}\u0000${request.fontWeight}\u0000${style}\u0000${variation}`;
}

function clampScaleFactor(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(GLYPH_METRICS_MAX_SCALE, Math.max(GLYPH_METRICS_MIN_SCALE, raw));
}

function writeBoundedCache(key: string, value: GlyphCanvasDrawMetrics): void {
  if (metricsCache.has(key)) {
    metricsCache.delete(key);
  } else if (metricsCache.size >= GLYPH_METRICS_CACHE_MAX_ENTRIES) {
    // FIFO/LRU eviction keeps cache strictly bounded across font switches and large pools.
    const oldestKey = metricsCache.keys().next().value;
    if (oldestKey !== undefined) {
      metricsCache.delete(oldestKey);
    }
  }
  metricsCache.set(key, value);
}

/**
 * Computes and caches per-glyph ink-height scale and vertical ink-center shift
 * using `CanvasRenderingContext2D.measureText()` at a fixed reference em size.
 */
export function measureGlyphCanvasDrawMetrics(
  ctx: Pick<
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    'font' | 'textAlign' | 'textBaseline' | 'measureText'
  >,
  request: GlyphCanvasDrawMetricsRequest,
): GlyphCanvasDrawMetrics {
  const key = buildCacheKey(request);
  const cached = metricsCache.get(key);
  if (cached) {
    // Refresh insertion order for LRU behavior.
    metricsCache.delete(key);
    metricsCache.set(key, cached);
    return cached;
  }

  if (!request.char || typeof ctx.measureText !== 'function') {
    return NEUTRAL_FALLBACK_METRICS;
  }

  const prevFont = ctx.font;
  const prevAlign = ctx.textAlign;
  const prevBaseline = ctx.textBaseline;
  let metrics: GlyphCanvasDrawMetrics = NEUTRAL_FALLBACK_METRICS;
  try {
    const baseDescriptor = formatAtlasCssFontDescriptor(
      request.fontFamily,
      request.fontWeight,
      GLYPH_METRICS_MEASUREMENT_FONT_PX,
    );
    const style = request.fontStyle?.trim();
    ctx.font = style && style !== 'normal' ? `${style} ${baseDescriptor}` : baseDescriptor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const measured = ctx.measureText(request.char);
    const ascent = measured?.actualBoundingBoxAscent;
    const descent = measured?.actualBoundingBoxDescent;
    if (
      typeof ascent === 'number' &&
      typeof descent === 'number' &&
      Number.isFinite(ascent) &&
      Number.isFinite(descent)
    ) {
      const inkHeight = ascent + descent;
      if (inkHeight > 0.5) {
        const emInkHRatio = inkHeight / GLYPH_METRICS_MEASUREMENT_FONT_PX;
        const verticalShiftRatio = ((ascent - descent) * 0.5) / GLYPH_METRICS_MEASUREMENT_FONT_PX;
        if (
          Number.isFinite(emInkHRatio) &&
          emInkHRatio > 0 &&
          Number.isFinite(verticalShiftRatio)
        ) {
          metrics = Object.freeze({
            emInkHRatio,
            scaleFactor: clampScaleFactor(1 / emInkHRatio),
            verticalShiftRatio,
            valid: true,
          });
        }
      }
    }
  } catch {
    metrics = NEUTRAL_FALLBACK_METRICS;
  } finally {
    ctx.font = prevFont;
    ctx.textAlign = prevAlign;
    ctx.textBaseline = prevBaseline;
  }

  writeBoundedCache(key, metrics);
  return metrics;
}

/** Converts cached per-glyph metrics and target canonical pixel height into exact `fillText` inputs. */
export function computeGlyphCanvasDrawGeometry(
  metrics: GlyphCanvasDrawMetrics,
  targetHeightPx: number,
): GlyphCanvasDrawGeometry {
  if (!Number.isFinite(targetHeightPx) || targetHeightPx <= 0) {
    return { fontPx: 1, yShiftPx: 0 };
  }
  const safeScale = metrics.valid ? clampScaleFactor(metrics.scaleFactor) : 1;
  const fontPx = Math.max(1, targetHeightPx * safeScale);
  const safeShiftRatio =
    metrics.valid && Number.isFinite(metrics.verticalShiftRatio) ? metrics.verticalShiftRatio : 0;
  return {
    fontPx,
    yShiftPx: fontPx * safeShiftRatio,
  };
}

/** Clears the shared bounded glyph metrics cache (for testing / memory release checks). */
export function clearGlyphCanvasDrawMetricsCache(): void {
  metricsCache.clear();
}

/** Returns current entry count in the shared bounded glyph metrics cache. */
export function getGlyphCanvasDrawMetricsCacheSize(): number {
  return metricsCache.size;
}
