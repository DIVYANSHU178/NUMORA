import type { ExportFormat } from '../../types/contracts';
import { EXPORT_LIMITS, isAnimatedExportFormat } from './exportValidation';

export type ExportResolutionPresetId = 'preview' | 'standard' | 'high' | 'ultra' | 'custom';

export interface ExportResolutionPreset {
  readonly id: ExportResolutionPresetId;
  readonly label: string;
  readonly longestEdgePx: number | null;
  readonly description: string;
}

export const STATIC_RESOLUTION_PRESETS: readonly ExportResolutionPreset[] = [
  { id: 'preview', label: 'Preview', longestEdgePx: 1024, description: 'Fast web share (1024px)' },
  {
    id: 'standard',
    label: 'Standard',
    longestEdgePx: 2048,
    description: 'Balanced desktop print (2048px)',
  },
  { id: 'high', label: 'High', longestEdgePx: 3072, description: 'High-detail artwork (3072px)' },
  {
    id: 'ultra',
    label: 'Ultra (Max Safe)',
    longestEdgePx: 4096,
    description: 'Studio master up to 16.78 MP ceiling',
  },
  { id: 'custom', label: 'Custom', longestEdgePx: null, description: 'Manual pixel dimensions' },
] as const;

export const ANIMATED_RESOLUTION_PRESETS: readonly ExportResolutionPreset[] = [
  { id: 'preview', label: 'Preview', longestEdgePx: 480, description: 'Quick motion preview' },
  { id: 'standard', label: 'Standard', longestEdgePx: 720, description: 'Balanced motion (720p)' },
  { id: 'high', label: 'High', longestEdgePx: 1080, description: 'HD playback (1080p edge)' },
  {
    id: 'ultra',
    label: 'Ultra (Max Safe)',
    longestEdgePx: 1440,
    description: 'Maximum animated pixel ceiling (2.07 MP)',
  },
  { id: 'custom', label: 'Custom', longestEdgePx: null, description: 'Manual pixel dimensions' },
] as const;

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function roundToNearestEven(value: number, min: number, max: number): number {
  const clamped = clampInt(value, min, max);
  const evenDown = clamped % 2 === 0 ? clamped : clamped - 1;
  if (evenDown >= min) {
    return evenDown;
  }
  const evenUp = clamped + 1;
  return evenUp <= max ? evenUp : clamped;
}

/**
 * Fits width & height cleanly into both target longest-edge and format pixel-budget caps
 * while preserving the portrait aspect ratio (and optional even alignment for MP4 AVC).
 */
export function computeAspectFittedDimensions(options: {
  readonly longestEdgePx: number;
  readonly aspectRatio: number;
  readonly format: ExportFormat;
  readonly animated: boolean;
}): { readonly widthPx: number; readonly heightPx: number } {
  const safeRatio =
    Number.isFinite(options.aspectRatio) && options.aspectRatio > 0 ? options.aspectRatio : 1;
  const animated = isAnimatedExportFormat(options.format) && options.animated;
  const maxEdgePx = animated ? EXPORT_LIMITS.maxAnimatedEdgePx : EXPORT_LIMITS.maxStaticEdgePx;
  const maxPixels = animated ? EXPORT_LIMITS.maxAnimatedPixels : EXPORT_LIMITS.maxStaticPixels;
  const targetEdge = clampInt(options.longestEdgePx, EXPORT_LIMITS.minEdgePx, maxEdgePx);

  let widthPx = safeRatio >= 1 ? targetEdge : Math.round(targetEdge * safeRatio);
  let heightPx = safeRatio >= 1 ? Math.round(targetEdge / safeRatio) : targetEdge;

  widthPx = Math.max(EXPORT_LIMITS.minEdgePx, widthPx);
  heightPx = Math.max(EXPORT_LIMITS.minEdgePx, heightPx);

  if (widthPx * heightPx > maxPixels) {
    const scale = Math.sqrt(maxPixels / (widthPx * heightPx));
    widthPx = Math.max(EXPORT_LIMITS.minEdgePx, Math.floor(widthPx * scale));
    heightPx = Math.max(EXPORT_LIMITS.minEdgePx, Math.floor(heightPx * scale));
  }

  if (options.format === 'MP4') {
    widthPx = roundToNearestEven(widthPx, EXPORT_LIMITS.minEdgePx, maxEdgePx);
    heightPx = roundToNearestEven(heightPx, EXPORT_LIMITS.minEdgePx, maxEdgePx);
    while (widthPx * heightPx > maxPixels && widthPx > EXPORT_LIMITS.minEdgePx) {
      widthPx = Math.max(EXPORT_LIMITS.minEdgePx, widthPx - 2);
    }
    while (widthPx * heightPx > maxPixels && heightPx > EXPORT_LIMITS.minEdgePx) {
      heightPx = Math.max(EXPORT_LIMITS.minEdgePx, heightPx - 2);
    }
  }

  return { widthPx, heightPx };
}

/**
 * Updates companion edge when locked aspect ratio is active.
 */
export function computeLockedAspectDimensionPair(options: {
  readonly changedEdge: 'width' | 'height';
  readonly rawValue: number;
  readonly aspectRatio: number;
  readonly ensureEven?: boolean | undefined;
}): { readonly widthPx: number; readonly heightPx: number } {
  const safeRatio =
    Number.isFinite(options.aspectRatio) && options.aspectRatio > 0 ? options.aspectRatio : 1;
  const primary = clampInt(options.rawValue, EXPORT_LIMITS.minEdgePx, 16384);

  let widthPx = options.changedEdge === 'width' ? primary : Math.round(primary * safeRatio);
  let heightPx = options.changedEdge === 'height' ? primary : Math.round(primary / safeRatio);

  widthPx = clampInt(widthPx, EXPORT_LIMITS.minEdgePx, 16384);
  heightPx = clampInt(heightPx, EXPORT_LIMITS.minEdgePx, 16384);

  if (options.ensureEven) {
    widthPx = roundToNearestEven(widthPx, EXPORT_LIMITS.minEdgePx, 16384);
    heightPx = roundToNearestEven(heightPx, EXPORT_LIMITS.minEdgePx, 16384);
  }

  return { widthPx, heightPx };
}

/**
 * Computes conservative lower-resolution safe dimensions fitting within format limits
 * while preserving original aspect ratio and optional MP4 even parity.
 */
export function computeRecommendedSafeDimensions(options: {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly format: ExportFormat;
  readonly animated: boolean;
  readonly aspectRatio: number;
}): { readonly widthPx: number; readonly heightPx: number } {
  const safeRatio =
    Number.isFinite(options.aspectRatio) && options.aspectRatio > 0
      ? options.aspectRatio
      : options.widthPx / Math.max(1, options.heightPx);
  const animated = isAnimatedExportFormat(options.format) && options.animated;
  const maxEdgePx = animated ? EXPORT_LIMITS.maxAnimatedEdgePx : EXPORT_LIMITS.maxStaticEdgePx;
  const currentMaxEdge = Math.max(options.widthPx, options.heightPx, EXPORT_LIMITS.minEdgePx);
  return computeAspectFittedDimensions({
    longestEdgePx: Math.min(currentMaxEdge, maxEdgePx),
    aspectRatio: safeRatio,
    format: options.format,
    animated,
  });
}

export function detectMatchingResolutionPreset(
  widthPx: number,
  heightPx: number,
  format: ExportFormat,
  animated: boolean,
  aspectRatio: number,
): ExportResolutionPresetId {
  const presets =
    isAnimatedExportFormat(format) && animated
      ? ANIMATED_RESOLUTION_PRESETS
      : STATIC_RESOLUTION_PRESETS;
  for (const preset of presets) {
    if (preset.longestEdgePx === null) {
      continue;
    }
    const fitted = computeAspectFittedDimensions({
      longestEdgePx: preset.longestEdgePx,
      aspectRatio,
      format,
      animated,
    });
    if (fitted.widthPx === widthPx && fitted.heightPx === heightPx) {
      return preset.id;
    }
  }
  return 'custom';
}
