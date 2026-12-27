/**
 * Phase 0 browser-side harness entry (diagnostic/test only; not imported by production).
 *
 * Bundled programmatically by the Phase 0 Playwright baseline spec using Vite library
 * mode (`write: false`) and injected into a blank same-origin page. It executes the
 * existing production main-thread typography preflight + glyph cell rasterizer and
 * decodes the bundled WebP fixtures with Chromium's native decoder, returning data to
 * Node for pure deterministic analysis/solver execution.
 */
import {
  FALLBACK_NOTDEF_CHAR,
  formatTypographyCssFont,
  getInkSignatureWithContext,
  measureSinglePreflightGraphemeWithContext,
  rasterizeSingleGlyphCell,
  type RasterWorkSurface,
} from '../../src/engine/typography/glyphRasterRuntime';
import { ensureMainThreadFontsLoaded } from '../../src/engine/typography/fontLoader';
import {
  buildTypographyMetricsPreflight,
  DEFAULT_PREFLIGHT_FONT_PX,
  isWhitespaceGrapheme,
  segmentGraphemes,
} from '../../src/engine/typography/typographyPreflight';
import type { TypographyMetricsPreflight } from '../../src/types/contracts';

type HarnessFontWeight = 400 | 600 | 700;

export interface DecodedWebpResult {
  readonly width: number;
  readonly height: number;
  /** Base64 of raw unpremultiplied/decoded sRGB RGBA bytes (row-major, width*height*4). */
  readonly rgbaBase64: string;
}

export interface SerializedRasterizedGlyphCell {
  readonly char: string;
  readonly width: number;
  readonly height: number;
  readonly inkMinX: number;
  readonly inkMinY: number;
  readonly inkWidth: number;
  readonly inkHeight: number;
  /** Base64 of the full cellSizePx x cellSizePx alpha mask (`RasterizedGlyphCellData.maskAlpha`). */
  readonly maskAlphaBase64: string;
}

export interface PreparedTypographyHarnessResult {
  readonly preflight: TypographyMetricsPreflight;
  readonly fontCheck: boolean;
  readonly loadedFontFaces: readonly string[];
  readonly cellSizesPx: readonly number[];
  readonly glyphCellsBySize: Readonly<Record<string, readonly SerializedRasterizedGlyphCell[]>>;
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeBytesToBase64(bytes: Uint8Array | Uint8ClampedArray): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(bytes.length, offset + chunkSize);
    const chunk: number[] = [];
    for (let i = offset; i < end; i += 1) {
      chunk.push(bytes[i] as number);
    }
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/** Decodes WebP bytes through Chromium's native createImageBitmap + Canvas 2D path. */
export async function decodeWebpToRgbaBase64(webpBase64: string): Promise<DecodedWebpResult> {
  const bytes = decodeBase64ToBytes(webpBase64);
  const blob = new Blob([bytes.buffer], { type: 'image/webp' });
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Canvas 2D context is unavailable for WebP decoding.');
    }
    ctx.drawImage(bitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    canvas.width = 0;
    canvas.height = 0;
    return {
      width: bitmap.width,
      height: bitmap.height,
      rgbaBase64: encodeBytesToBase64(imageData.data),
    };
  } finally {
    bitmap.close();
  }
}

/**
 * Mirrors the main-thread branch of production `computeTypographyMetricsPreflight` and
 * rasterizes tight glyph cells using production `rasterizeSingleGlyphCell` on a real
 * HTML canvas-backed `RasterWorkSurface`.
 */
export async function prepareTypographyAndGlyphCells(params: {
  readonly text: string;
  readonly fontFamily: string;
  readonly fontWeight: HarnessFontWeight;
  readonly cellSizesPx: readonly number[];
}): Promise<PreparedTypographyHarnessResult> {
  const { text, fontFamily, fontWeight, cellSizesPx } = params;

  const uniqueVisible: string[] = [];
  const seenVisible = new Set<string>();
  for (const grapheme of segmentGraphemes(text)) {
    if (isWhitespaceGrapheme(grapheme) || seenVisible.has(grapheme)) {
      continue;
    }
    seenVisible.add(grapheme);
    uniqueVisible.push(grapheme);
  }
  const textSample = uniqueVisible.join('');
  await ensureMainThreadFontsLoaded(fontFamily, fontWeight, textSample);

  const fontCheck =
    typeof document !== 'undefined' && typeof document.fonts?.check === 'function'
      ? document.fonts.check(
          formatTypographyCssFont(fontFamily, fontWeight, DEFAULT_PREFLIGHT_FONT_PX),
          textSample,
        )
      : false;
  const loadedFontFaces: string[] = [];
  if (typeof document !== 'undefined' && document.fonts) {
    for (const face of document.fonts) {
      if (face.status === 'loaded' && /numora inter/i.test(face.family)) {
        loadedFontFaces.push(`${face.family}|${face.weight}|${face.style}|${face.status}`);
      }
    }
  }

  const fontPx = DEFAULT_PREFLIGHT_FONT_PX;
  const boxSize = Math.ceil(fontPx * 2);
  const canvas = document.createElement('canvas');
  canvas.width = boxSize;
  canvas.height = boxSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error('Canvas 2D context is unavailable for typography preflight.');
  }

  let preflight: TypographyMetricsPreflight;
  try {
    const fontDescriptor = formatTypographyCssFont(fontFamily, fontWeight, fontPx);
    const notdefSignature = getInkSignatureWithContext(
      ctx,
      FALLBACK_NOTDEF_CHAR,
      boxSize,
      fontDescriptor,
    ).signature;
    preflight = buildTypographyMetricsPreflight(
      { characterSource: text, fontFamily, fontWeight },
      (grapheme) =>
        measureSinglePreflightGraphemeWithContext({
          ctx,
          grapheme,
          boxSize,
          fontDescriptor,
          measurementFontPx: fontPx,
          notdefSignature,
        }),
      fontPx,
    );
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }

  const glyphCellsBySize: Record<string, SerializedRasterizedGlyphCell[]> = {};
  const surfaceCanvas = document.createElement('canvas');
  const surfaceCtx = surfaceCanvas.getContext('2d', { willReadFrequently: true });
  if (!surfaceCtx) {
    throw new Error('Canvas 2D context is unavailable for glyph rasterization.');
  }
  const surface: RasterWorkSurface = {
    get width(): number {
      return surfaceCanvas.width;
    },
    get height(): number {
      return surfaceCanvas.height;
    },
    resize(width: number, height: number): void {
      surfaceCanvas.width = width;
      surfaceCanvas.height = height;
    },
    get ctx(): CanvasRenderingContext2D {
      return surfaceCtx;
    },
    release(): void {
      surfaceCanvas.width = 0;
      surfaceCanvas.height = 0;
    },
  };

  try {
    for (const cellSizePx of cellSizesPx) {
      if (!Number.isInteger(cellSizePx) || cellSizePx <= 0) {
        throw new RangeError(`Invalid glyph cellSizePx: ${String(cellSizePx)}.`);
      }
      const cells: SerializedRasterizedGlyphCell[] = [];
      for (const char of preflight.uniqueGraphemes) {
        const cell = rasterizeSingleGlyphCell({
          surface,
          char,
          cellSizePx,
          fontFamily,
          fontWeight,
        });
        cells.push({
          char,
          width: cell.width,
          height: cell.height,
          inkMinX: cell.inkMinX,
          inkMinY: cell.inkMinY,
          inkWidth: cell.inkWidth,
          inkHeight: cell.inkHeight,
          maskAlphaBase64: encodeBytesToBase64(cell.maskAlpha),
        });
      }
      glyphCellsBySize[String(cellSizePx)] = cells;
    }
  } finally {
    surface.release();
  }

  return {
    preflight,
    fontCheck,
    loadedFontFaces: loadedFontFaces.sort(),
    cellSizesPx: [...cellSizesPx],
    glyphCellsBySize,
  };
}

export interface Phase0BrowserHarnessApi {
  readonly version: 'phase0-fidelity-harness-v1';
  readonly decodeWebpToRgbaBase64: typeof decodeWebpToRgbaBase64;
  readonly prepareTypographyAndGlyphCells: typeof prepareTypographyAndGlyphCells;
}

export const phase0BrowserHarnessApi: Phase0BrowserHarnessApi = {
  version: 'phase0-fidelity-harness-v1',
  decodeWebpToRgbaBase64,
  prepareTypographyAndGlyphCells,
};

declare global {
  var NumoraPhase0FidelityHarness: Phase0BrowserHarnessApi | undefined;
}

globalThis.NumoraPhase0FidelityHarness = phase0BrowserHarnessApi;
