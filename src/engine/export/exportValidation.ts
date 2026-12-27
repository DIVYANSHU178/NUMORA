import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import { parseHexBackgroundColor } from '../renderer/rendererTypes';
import {
  ALL_EXPORT_FORMATS,
  ANIMATED_EXPORT_FORMATS,
  ExportError,
  STATIC_EXPORT_FORMATS,
  type ExportBackgroundConfig,
  type ExportFormat,
  type ExportFormatOptions,
  type ExportRequest,
} from './exportTypes';

/**
 * Safety ceilings protecting browser tabs from Canvas/WebGL allocation OOM.
 * Export uses narrower bounds than the 64 MP upload decode limit because WebGL
 * readPixels + typed RGBA buffers allocate full uncompressed backing memory.
 */
export const EXPORT_LIMITS = {
  minEdgePx: 16,
  maxStaticEdgePx: 8192,
  maxStaticPixels: 16_777_216,
  maxAnimatedEdgePx: 3840,
  maxAnimatedPixels: 2_073_600,
  minQuality: 0.01,
  maxQuality: 1,
  maxFilenameLength: 120,
} as const;

const VALID_HEX_6_RE = /^#[0-9a-fA-F]{6}$/;
const UNSAFE_FILENAME_CHAR_SET = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*']);
const LEADING_OR_TRAILING_TRIM_RE = /^[\s.-]+|[\s.-]+$/g;
const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const TRAILING_FORMAT_EXTENSIONS_RE = /(?:\.(?:png|jpe?g|svg|webm|mp4|gif))+$/i;

function replaceUnsafeFilenameChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    const code = value.charCodeAt(i);
    out += code <= 31 || UNSAFE_FILENAME_CHAR_SET.has(ch) ? '-' : ch;
  }
  return out;
}

export interface CheckedPixelGeometry {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly pixelCount: number;
  readonly rgbaByteLength: number;
}

/**
 * Computes exact pixel count and RGBA byte length with integer and safe-integer checks
 * before any GPU or TypedArray allocation occurs.
 */
export function multiplyCheckedDimensions(
  widthPx: number,
  heightPx: number,
  maxEdgePx: number,
  maxPixels: number,
): CheckedPixelGeometry {
  if (!Number.isInteger(widthPx) || !Number.isInteger(heightPx)) {
    throw new ExportError(
      'INVALID_REQUEST',
      'Export dimensions must be finite positive integers.',
      {
        widthPx: Number.isFinite(widthPx) ? widthPx : -1,
        heightPx: Number.isFinite(heightPx) ? heightPx : -1,
      },
    );
  }
  if (widthPx < EXPORT_LIMITS.minEdgePx || heightPx < EXPORT_LIMITS.minEdgePx) {
    throw new ExportError(
      'INVALID_REQUEST',
      `Export dimensions must be at least ${EXPORT_LIMITS.minEdgePx}px on each edge.`,
      { widthPx, heightPx, minEdgePx: EXPORT_LIMITS.minEdgePx },
    );
  }
  if (widthPx > maxEdgePx || heightPx > maxEdgePx) {
    throw new ExportError(
      'DIMENSION_EXCEEDED',
      `Export edge ${Math.max(widthPx, heightPx)}px exceeds maximum ${maxEdgePx}px.`,
      { widthPx, heightPx, maxEdgePx },
    );
  }

  const pixelCount = widthPx * heightPx;
  if (!Number.isSafeInteger(pixelCount) || pixelCount <= 0 || pixelCount > maxPixels) {
    throw new ExportError(
      'DIMENSION_EXCEEDED',
      `Export resolution (${widthPx}x${heightPx} = ${pixelCount} px) exceeds maximum ${maxPixels} pixels.`,
      { widthPx, heightPx, pixelCount, maxPixels },
    );
  }

  const rgbaByteLength = pixelCount * 4;
  if (!Number.isSafeInteger(rgbaByteLength)) {
    throw new ExportError(
      'DIMENSION_EXCEEDED',
      'Export RGBA buffer byte length overflows safe integer limits.',
      { widthPx, heightPx },
    );
  }

  return { widthPx, heightPx, pixelCount, rgbaByteLength };
}

/** Validates an ExportFormat identifier strictly. */
export function isValidExportFormat(value: unknown): value is ExportFormat {
  return typeof value === 'string' && (ALL_EXPORT_FORMATS as readonly string[]).includes(value);
}

/** Returns true if a format accepts multi-frame timeline animation. */
export function isAnimatedExportFormat(format: ExportFormat): boolean {
  return (ANIMATED_EXPORT_FORMATS as readonly string[]).includes(format);
}

/** Returns true if a format accepts single-frame still output. */
export function isStaticExportFormat(format: ExportFormat): boolean {
  return (STATIC_EXPORT_FORMATS as readonly string[]).includes(format);
}

/** Canonical lowercase extension per ExportFormat (`.jpg` for JPEG). */
export function getCanonicalExportExtension(format: ExportFormat): string {
  return format === 'JPEG' ? 'jpg' : format.toLowerCase();
}

/** Normalizes and validates a user-supplied filename stem without trailing extension duplication. */
export function sanitizeExportFilename(
  rawFilename: string | undefined,
  format: ExportFormat,
): string {
  const ext = getCanonicalExportExtension(format);
  if (rawFilename === undefined) {
    return `numora-portrait.${ext}`;
  }

  const trimmedInput = rawFilename.replace(LEADING_OR_TRAILING_TRIM_RE, '');
  const withoutTrailingExtensions = trimmedInput.replace(TRAILING_FORMAT_EXTENSIONS_RE, '');
  const stripped = replaceUnsafeFilenameChars(withoutTrailingExtensions)
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(LEADING_OR_TRAILING_TRIM_RE, '');

  const stem =
    stripped.length === 0 || stripped === '..' || WINDOWS_RESERVED_NAME_RE.test(stripped)
      ? 'numora-portrait'
      : stripped.slice(0, Math.max(1, EXPORT_LIMITS.maxFilenameLength - ext.length - 1));

  return `${stem}.${ext}`;
}

function validateBackground(
  background: ExportBackgroundConfig,
  format: ExportFormat,
): ExportBackgroundConfig {
  if (typeof background !== 'object' || background === null) {
    throw new ExportError('INVALID_REQUEST', 'Export background configuration is required.');
  }

  if (background.mode === 'transparent') {
    if (format === 'JPEG') {
      throw new ExportError(
        'INVALID_REQUEST',
        'JPEG format does not support transparent background output.',
        { format },
      );
    }
    return { mode: 'transparent' };
  }

  if (background.mode === 'solid') {
    if (
      typeof background.hexColor !== 'string' ||
      !VALID_HEX_6_RE.test(background.hexColor.trim())
    ) {
      throw new ExportError(
        'INVALID_REQUEST',
        'Solid export background requires a valid #RRGGBB hex color.',
      );
    }
    // Verify channel parsing succeeds consistently with rendererTypes
    parseHexBackgroundColor(background.hexColor);
    return {
      mode: 'solid',
      hexColor: background.hexColor.trim().toUpperCase(),
    };
  }

  throw new ExportError('INVALID_REQUEST', 'Unknown export background mode.');
}

function validateFormatOptions(
  options: ExportFormatOptions | undefined,
): ExportFormatOptions | undefined {
  if (options === undefined) {
    return undefined;
  }
  if (typeof options !== 'object' || options === null) {
    throw new ExportError('INVALID_REQUEST', 'Invalid formatOptions payload.');
  }
  if (options.png?.compressionLevel !== undefined) {
    const level = options.png.compressionLevel;
    if (!Number.isInteger(level) || level < 0 || level > 9) {
      throw new ExportError('INVALID_REQUEST', 'PNG compressionLevel must be an integer 0..9.');
    }
  }
  if (
    options.jpeg?.chromaSubsampling !== undefined &&
    options.jpeg.chromaSubsampling !== '4:2:0' &&
    options.jpeg.chromaSubsampling !== '4:4:4'
  ) {
    throw new ExportError('INVALID_REQUEST', 'Invalid JPEG chromaSubsampling mode.');
  }
  if (options.svg?.precision !== undefined) {
    const prec = options.svg.precision;
    if (!Number.isInteger(prec) || prec < 0 || prec > 6) {
      throw new ExportError('INVALID_REQUEST', 'SVG precision must be an integer 0..6.');
    }
  }
  if (options.video?.fps !== undefined) {
    const fps = options.video.fps;
    if (fps !== 15 && fps !== 24 && fps !== 30 && fps !== 60) {
      throw new ExportError('INVALID_REQUEST', 'Video fps must be 15, 24, 30, or 60.');
    }
  }
  if (options.video?.bitrateBps !== undefined) {
    const bps = options.video.bitrateBps;
    if (!Number.isFinite(bps) || bps <= 0 || bps > 100_000_000) {
      throw new ExportError(
        'INVALID_REQUEST',
        'Video bitrateBps must be between 1 and 100,000,000.',
      );
    }
  }
  if (options.gif?.fps !== undefined) {
    const fps = options.gif.fps;
    if (!Number.isInteger(fps) || fps < 1 || fps > 30) {
      throw new ExportError('INVALID_REQUEST', 'GIF fps must be an integer between 1 and 30.');
    }
  }
  if (options.gif?.maxColors !== undefined) {
    const colors = options.gif.maxColors;
    if (!Number.isInteger(colors) || colors < 2 || colors > 256) {
      throw new ExportError(
        'INVALID_REQUEST',
        'GIF maxColors must be an integer between 2 and 256.',
      );
    }
  }
  return options;
}

export interface ValidatedExportRequest {
  readonly request: ExportRequest;
  readonly geometry: CheckedPixelGeometry;
  readonly normalizedFilename: string;
}

/**
 * Performs comprehensive upfront validation of an ExportRequest BEFORE any GPU or memory
 * allocation occurs, preventing partial leaks and integer/OOM edge failures.
 */
export function validateExportRequest(raw: ExportRequest): ValidatedExportRequest {
  if (typeof raw !== 'object' || raw === null) {
    throw new ExportError('INVALID_REQUEST', 'Export request object is required.');
  }

  if (!isValidExportFormat(raw.format)) {
    throw new ExportError(
      'UNSUPPORTED_FORMAT',
      `Export format "${String(raw.format)}" is not a supported NUMORA format.`,
    );
  }

  if (typeof raw.animated !== 'boolean') {
    throw new ExportError('INVALID_REQUEST', 'Export request requires a boolean animated flag.');
  }

  if (raw.animated && !isAnimatedExportFormat(raw.format)) {
    throw new ExportError(
      'INVALID_REQUEST',
      `Format ${raw.format} cannot be exported as an animated timeline.`,
      { format: raw.format },
    );
  }
  if (!raw.animated && raw.format === 'WEBM') {
    throw new ExportError('INVALID_REQUEST', 'WEBM export requires animated: true.', {
      format: raw.format,
    });
  }
  if (!raw.animated && raw.format === 'MP4') {
    throw new ExportError('INVALID_REQUEST', 'MP4 export requires animated: true.', {
      format: raw.format,
    });
  }

  const maxEdgePx = raw.animated ? EXPORT_LIMITS.maxAnimatedEdgePx : EXPORT_LIMITS.maxStaticEdgePx;
  const maxPixels = raw.animated ? EXPORT_LIMITS.maxAnimatedPixels : EXPORT_LIMITS.maxStaticPixels;
  const geometry = multiplyCheckedDimensions(raw.widthPx, raw.heightPx, maxEdgePx, maxPixels);

  if (raw.quality !== undefined) {
    if (
      !Number.isFinite(raw.quality) ||
      raw.quality < EXPORT_LIMITS.minQuality ||
      raw.quality > EXPORT_LIMITS.maxQuality
    ) {
      throw new ExportError(
        'INVALID_REQUEST',
        `Export quality must be finite between ${EXPORT_LIMITS.minQuality} and ${EXPORT_LIMITS.maxQuality}.`,
        { quality: Number.isFinite(raw.quality) ? raw.quality : -1 },
      );
    }
  }

  if (raw.elapsedMs !== undefined) {
    if (
      !Number.isFinite(raw.elapsedMs) ||
      raw.elapsedMs < 0 ||
      raw.elapsedMs > CANONICAL_ANIMATION_DURATION_MS
    ) {
      throw new ExportError(
        'INVALID_REQUEST',
        `Export elapsedMs must be finite between 0 and ${CANONICAL_ANIMATION_DURATION_MS}ms.`,
      );
    }
  }

  if (raw.filename !== undefined) {
    if (typeof raw.filename !== 'string') {
      throw new ExportError('INVALID_REQUEST', 'Export filename must be a string.');
    }
    if (raw.filename.length > EXPORT_LIMITS.maxFilenameLength * 2) {
      throw new ExportError('INVALID_REQUEST', 'Export filename exceeds maximum allowed length.');
    }
    if (raw.filename.includes('..') || raw.filename.includes('/') || raw.filename.includes('\\')) {
      throw new ExportError(
        'INVALID_REQUEST',
        'Export filename must not contain path separators or traversal sequences.',
      );
    }
  }

  const background = validateBackground(raw.background, raw.format);
  const formatOptions = validateFormatOptions(raw.formatOptions);
  const normalizedFilename = sanitizeExportFilename(raw.filename, raw.format);

  return {
    request: {
      format: raw.format,
      widthPx: geometry.widthPx,
      heightPx: geometry.heightPx,
      background,
      quality: raw.quality,
      animated: raw.animated,
      elapsedMs: raw.elapsedMs,
      filename: normalizedFilename,
      formatOptions,
    },
    geometry,
    normalizedFilename,
  };
}
