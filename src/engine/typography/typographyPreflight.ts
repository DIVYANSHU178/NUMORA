import type {
  GenerationConfig,
  GlyphPreflightMetric,
  TypographyMetricsPreflight,
} from '../../types/contracts';
import { ensureMainThreadFontsLoaded } from './fontLoader';
import { getFontAssetFacesForSelection } from './fontPresets';
import {
  GlyphRasterWorkerAbortedError,
  GlyphRasterWorkerUnavailableError,
  canUseOffscreenGlyphRasterWorker,
  measurePreflightOffscreen,
} from './glyphRasterClient';
import {
  FALLBACK_NOTDEF_CHAR,
  formatTypographyCssFont,
  getInkSignatureWithContext,
  measureSinglePreflightGraphemeWithContext,
} from './glyphRasterRuntime';

export const DEFAULT_PREFLIGHT_FONT_PX = 64;

/**
 * Segments string cleanly into UAX #29 grapheme clusters without altering character order.
 */
export function segmentGraphemes(text: string): string[] {
  if (!text) {
    return [];
  }
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(segmenter.segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

export function isWhitespaceGrapheme(grapheme: string): boolean {
  return /^\s+$/.test(grapheme);
}

/**
 * Builds the deterministic reading sequence for Pass 4 using UAX #29 grapheme clusters.
 * When `preserveWordSpaces` is true, runs of whitespace (spaces, tabs, newlines) between supported
 * visible glyphs collapse consistently into single `' '` word-pause markers without splitting
 * combining marks or multi-codepoint emoji clusters.
 */
export function buildReadingTokenSequence(
  characterSource: string,
  preserveWordSpaces: boolean,
  supportedSet: ReadonlySet<string>,
): string[] {
  const graphemes = segmentGraphemes(characterSource);
  const tokens: string[] = [];
  let pendingSpace = false;

  for (const grapheme of graphemes) {
    if (isWhitespaceGrapheme(grapheme)) {
      if (preserveWordSpaces && tokens.length > 0) {
        pendingSpace = true;
      }
      continue;
    }
    if (!supportedSet.has(grapheme)) {
      continue;
    }
    if (pendingSpace) {
      tokens.push(' ');
      pendingSpace = false;
    }
    tokens.push(grapheme);
  }

  return tokens;
}

export type PureGraphemeMeasurer = (grapheme: string) => GlyphPreflightMetric;

/**
 * Deterministic, DOM-free TypographyMetricsPreflight constructor used both by headless tests
 * and main-thread Canvas 2D measurement. Omits unsupported graphemes without silent substitution.
 */
export function buildTypographyMetricsPreflight(
  config: Pick<GenerationConfig, 'characterSource' | 'fontFamily' | 'fontWeight'>,
  measurer: PureGraphemeMeasurer,
  measurementFontPx = DEFAULT_PREFLIGHT_FONT_PX,
): TypographyMetricsPreflight {
  const allGraphemes = segmentGraphemes(config.characterSource);
  const metricCache = new Map<string, GlyphPreflightMetric>();

  const unsupportedSet = new Set<string>();
  const unsupportedGraphemes: string[] = [];
  const visibleSequence: string[] = [];
  const uniqueSet = new Set<string>();
  const uniqueGraphemes: string[] = [];
  const metricsByGlyph: GlyphPreflightMetric[] = [];

  for (const grapheme of allGraphemes) {
    if (isWhitespaceGrapheme(grapheme)) {
      continue;
    }

    let metric = metricCache.get(grapheme);
    if (!metric) {
      metric = measurer(grapheme);
      metricCache.set(grapheme, metric);
    }

    if (!metric.supported || !Number.isFinite(metric.aspectRatio) || metric.aspectRatio <= 0) {
      if (!unsupportedSet.has(grapheme)) {
        unsupportedSet.add(grapheme);
        unsupportedGraphemes.push(grapheme);
      }
      continue;
    }

    visibleSequence.push(grapheme);
    if (!uniqueSet.has(grapheme)) {
      uniqueSet.add(grapheme);
      uniqueGraphemes.push(grapheme);
      metricsByGlyph.push(metric);
    }
  }

  let maxGlyphAspectRatio = 0;
  for (const m of metricsByGlyph) {
    if (m.aspectRatio > maxGlyphAspectRatio) {
      maxGlyphAspectRatio = m.aspectRatio;
    }
  }
  if (maxGlyphAspectRatio <= 0 || !Number.isFinite(maxGlyphAspectRatio)) {
    maxGlyphAspectRatio = 1.0;
  }

  return {
    fontFamily: config.fontFamily,
    fontWeight: config.fontWeight,
    measurementFontPx,
    visibleSequence,
    uniqueGraphemes,
    unsupportedGraphemes,
    metricsByGlyph,
    maxGlyphAspectRatio,
  };
}

/**
 * Main-thread / worker-offloaded Typography Metrics Preflight awaiting document fonts ready,
 * measuring tight Canvas 2D glyph bounds, and detecting .notdef/zero-ink unsupported glyphs cleanly.
 */
export async function computeTypographyMetricsPreflight(
  config: Pick<GenerationConfig, 'characterSource' | 'fontFamily' | 'fontWeight'>,
  measurementFontPx = DEFAULT_PREFLIGHT_FONT_PX,
): Promise<TypographyMetricsPreflight> {
  const uniqueVisible: string[] = [];
  const seenVisible = new Set<string>();
  for (const grapheme of segmentGraphemes(config.characterSource)) {
    if (isWhitespaceGrapheme(grapheme) || seenVisible.has(grapheme)) {
      continue;
    }
    seenVisible.add(grapheme);
    uniqueVisible.push(grapheme);
  }

  const textSample = uniqueVisible.join('');
  await ensureMainThreadFontsLoaded(config.fontFamily, config.fontWeight, textSample);
  const fontFaces = getFontAssetFacesForSelection(config.fontFamily, config.fontWeight, textSample);

  if (canUseOffscreenGlyphRasterWorker() && uniqueVisible.length > 0) {
    try {
      const workerResult = await measurePreflightOffscreen({
        graphemes: uniqueVisible,
        fontFamily: config.fontFamily,
        fontWeight: config.fontWeight,
        measurementFontPx,
        fontFaces,
      });
      const byChar = new Map<string, GlyphPreflightMetric>();
      for (const m of workerResult.metricsByGlyph) {
        byChar.set(m.char, m);
      }
      return buildTypographyMetricsPreflight(
        config,
        (grapheme) =>
          byChar.get(grapheme) ?? {
            char: grapheme,
            visualWidthPx: 0,
            visualHeightPx: 0,
            aspectRatio: 0,
            supported: false,
          },
        measurementFontPx,
      );
    } catch (error) {
      if (
        !(error instanceof GlyphRasterWorkerUnavailableError) &&
        !(error instanceof GlyphRasterWorkerAbortedError)
      ) {
        throw error;
      }
      // Fall through cleanly to main-thread Canvas 2D fallback if worker OffscreenCanvas is unavailable
    }
  }

  if (typeof document === 'undefined') {
    return buildTypographyMetricsPreflight(
      config,
      (grapheme) => ({
        char: grapheme,
        visualWidthPx: measurementFontPx * 0.62,
        visualHeightPx: measurementFontPx * 0.78,
        aspectRatio: 0.62 / 0.78,
        supported: true,
      }),
      measurementFontPx,
    );
  }

  const canvas = document.createElement('canvas');
  const boxSize = Math.ceil(measurementFontPx * 2);
  canvas.width = boxSize;
  canvas.height = boxSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return buildTypographyMetricsPreflight(
      config,
      (grapheme) => ({
        char: grapheme,
        visualWidthPx: measurementFontPx * 0.62,
        visualHeightPx: measurementFontPx * 0.78,
        aspectRatio: 0.62 / 0.78,
        supported: true,
      }),
      measurementFontPx,
    );
  }

  const fontDescriptor = formatTypographyCssFont(
    config.fontFamily,
    config.fontWeight,
    measurementFontPx,
  );
  const notdefSig = getInkSignatureWithContext(
    ctx,
    FALLBACK_NOTDEF_CHAR,
    boxSize,
    fontDescriptor,
  ).signature;

  try {
    return buildTypographyMetricsPreflight(
      config,
      (grapheme) =>
        measureSinglePreflightGraphemeWithContext({
          ctx,
          grapheme,
          boxSize,
          fontDescriptor,
          measurementFontPx,
          notdefSignature: notdefSig,
        }),
      measurementFontPx,
    );
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
