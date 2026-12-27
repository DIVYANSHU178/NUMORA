import {
  QUALITY_TIER_PROFILES,
  type CharacterTarget,
  type GlyphAtlas,
  type QualityTier,
} from '../../types/contracts';
import type { PortraitCameraState, PortraitViewportTransform } from './rendererTypes';
import { MIN_ADAPTIVE_DPR_SCALE } from '../performance/adaptiveQuality';

export const DEFAULT_PORTRAIT_FIT_COVERAGE = 0.94 as const;
export const MIN_CAMERA_ZOOM = 0.25 as const;
export const MAX_CAMERA_ZOOM = 16 as const;
const MIN_CANONICAL_EXTENT = 1e-5 as const;

export interface CrispGlyphSample {
  readonly bakedWidthPx: number;
  readonly bakedHeightPx: number;
  readonly aspectRatio: number;
  readonly targetSize: number;
  readonly targetRotation: number;
}

export interface ViewportComputeInput {
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly cssWidthPx: number;
  readonly cssHeightPx: number;
  readonly rawDevicePixelRatio: number;
  readonly qualityTier: QualityTier;
  readonly camera: PortraitCameraState;
  readonly atlasCellSizePx: number;
  readonly maxGlyphSizeNorm: number;
  readonly crispGlyphSamples?: readonly CrispGlyphSample[] | undefined;
  readonly maxViewportDims?: readonly [number, number] | undefined;
  readonly fitCoverage?: number | undefined;
  readonly adaptiveDprScale?: number | undefined;
}

export function clampCameraZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return 1;
  }
  return Math.min(MAX_CAMERA_ZOOM, Math.max(MIN_CAMERA_ZOOM, zoom));
}

export function computeEffectiveDevicePixelRatio(
  rawDevicePixelRatio: number,
  qualityTier: QualityTier,
): number {
  const tierMaxDpr = QUALITY_TIER_PROFILES[qualityTier].dprCap;
  const safeRawDpr =
    Number.isFinite(rawDevicePixelRatio) && rawDevicePixelRatio > 0 ? rawDevicePixelRatio : 1;
  return Math.max(MIN_ADAPTIVE_DPR_SCALE, Math.min(safeRawDpr, tierMaxDpr));
}

/**
 * Extracts per-glyph worst-case (largest active targetSize) crisp samples for an active composition.
 */
export function buildCrispGlyphSamples(
  targets: readonly CharacterTarget[],
  atlas: GlyphAtlas,
): CrispGlyphSample[] {
  const maxByGlyph = new Map<string, CrispGlyphSample>();

  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i]!;
    if (!Number.isFinite(t.targetSize) || t.targetSize <= 0) {
      continue;
    }
    const entry = atlas.entries.get(t.char) ?? atlas.indexedEntries[t.glyphIndex];
    if (
      !entry ||
      !Number.isFinite(entry.bakedWidthPx) ||
      entry.bakedWidthPx <= 0 ||
      !Number.isFinite(entry.bakedHeightPx) ||
      entry.bakedHeightPx <= 0 ||
      !Number.isFinite(entry.aspectRatio) ||
      entry.aspectRatio <= 0
    ) {
      continue;
    }

    const prev = maxByGlyph.get(entry.char);
    if (!prev || t.targetSize > prev.targetSize) {
      maxByGlyph.set(entry.char, {
        bakedWidthPx: entry.bakedWidthPx,
        bakedHeightPx: entry.bakedHeightPx,
        aspectRatio: entry.aspectRatio,
        targetSize: t.targetSize,
        targetRotation: Number.isFinite(t.targetRotation) ? t.targetRotation : 0,
      });
    }
  }

  return Array.from(maxByGlyph.values());
}

/**
 * Computes exact per-glyph crisp zoom limit per RENDERING_AND_PERFORMANCE.md §2.3:
 * `z_{x,i} = bakedWidth_i / (targetSize_i * a_i * S_fit * DPR)`,
 * `z_{y,i} = bakedHeight_i / (targetSize_i * S_fit * DPR)`,
 * `z_crisp = min_i(z_{x,i}, z_{y,i})`.
 * Note: Under isotropic viewport scaling (`scaleX_px === scaleY_px`), orthogonal rotation preserves
 * local glyph texel-to-pixel density; axis-aligned screen bounds are checked for non-finite guards.
 */
export function computePerGlyphCrispZoomLimit(params: {
  readonly samples: readonly CrispGlyphSample[];
  readonly portraitPixelScaleAtZoom1: number;
  readonly fallbackCellSizePx?: number | undefined;
  readonly fallbackMaxGlyphSizeNorm?: number | undefined;
}): number {
  const safeScale =
    Number.isFinite(params.portraitPixelScaleAtZoom1) && params.portraitPixelScaleAtZoom1 > 0
      ? Math.max(1, params.portraitPixelScaleAtZoom1)
      : 1;

  let minZoom = Number.POSITIVE_INFINITY;

  for (let i = 0; i < params.samples.length; i += 1) {
    const s = params.samples[i]!;
    if (
      !Number.isFinite(s.bakedWidthPx) ||
      s.bakedWidthPx <= 0 ||
      !Number.isFinite(s.bakedHeightPx) ||
      s.bakedHeightPx <= 0 ||
      !Number.isFinite(s.aspectRatio) ||
      s.aspectRatio <= 0 ||
      !Number.isFinite(s.targetSize) ||
      s.targetSize <= 0
    ) {
      continue;
    }

    const baseScreenHeightPx = s.targetSize * safeScale;
    const baseScreenWidthPx = baseScreenHeightPx * s.aspectRatio;
    const zx = s.bakedWidthPx / baseScreenWidthPx;
    const zy = s.bakedHeightPx / baseScreenHeightPx;
    const glyphLimit = Math.min(zx, zy);
    if (Number.isFinite(glyphLimit) && glyphLimit > 0 && glyphLimit < minZoom) {
      minZoom = glyphLimit;
    }
  }

  if (Number.isFinite(minZoom)) {
    return minZoom;
  }

  const fallbackCell =
    params.fallbackCellSizePx !== undefined &&
    Number.isFinite(params.fallbackCellSizePx) &&
    params.fallbackCellSizePx > 0
      ? params.fallbackCellSizePx
      : 96;
  const fallbackSize =
    params.fallbackMaxGlyphSizeNorm !== undefined &&
    Number.isFinite(params.fallbackMaxGlyphSizeNorm) &&
    params.fallbackMaxGlyphSizeNorm > 0
      ? params.fallbackMaxGlyphSizeNorm
      : 0.026;
  return fallbackCell / (fallbackSize * safeScale);
}

/**
 * Legacy-compatible single-glyph helper computing z_crisp from explicit baked pixel dimension.
 */
export function computeCrispZoomLimit(params: {
  readonly atlasCellSizePx: number;
  readonly maxGlyphSizeNorm: number;
  readonly portraitPixelScaleAtZoom1: number;
}): number {
  const safeCell =
    Number.isFinite(params.atlasCellSizePx) && params.atlasCellSizePx > 0
      ? params.atlasCellSizePx
      : 1;
  const safeGlyphSize =
    Number.isFinite(params.maxGlyphSizeNorm) && params.maxGlyphSizeNorm > 0
      ? params.maxGlyphSizeNorm
      : 0.026;
  const safeScale =
    Number.isFinite(params.portraitPixelScaleAtZoom1) && params.portraitPixelScaleAtZoom1 > 0
      ? Math.max(1, params.portraitPixelScaleAtZoom1)
      : 1;
  return safeCell / (safeGlyphSize * safeScale);
}

/**
 * Computes DPR-capped backing store dimensions and isotropic canonical-portrait <-> GL clip space transforms.
 * Canonical space is +Y down; GL clip space is +Y up (negation is handled cleanly in vertex transform).
 */
export function computePortraitViewportTransform(
  input: ViewportComputeInput,
): PortraitViewportTransform {
  const cssWidthPx = Math.max(1, Number.isFinite(input.cssWidthPx) ? input.cssWidthPx : 1);
  const cssHeightPx = Math.max(1, Number.isFinite(input.cssHeightPx) ? input.cssHeightPx : 1);
  const widthNorm = Math.max(
    MIN_CANONICAL_EXTENT,
    Number.isFinite(input.widthNorm) && input.widthNorm > 0 ? input.widthNorm : 1,
  );
  const heightNorm = Math.max(
    MIN_CANONICAL_EXTENT,
    Number.isFinite(input.heightNorm) && input.heightNorm > 0 ? input.heightNorm : 1,
  );
  const zoom = clampCameraZoom(input.camera.zoom);
  const panX = Number.isFinite(input.camera.panX) ? input.camera.panX : 0;
  const panY = Number.isFinite(input.camera.panY) ? input.camera.panY : 0;

  const dprScale =
    input.adaptiveDprScale !== undefined && Number.isFinite(input.adaptiveDprScale)
      ? Math.max(MIN_ADAPTIVE_DPR_SCALE, Math.min(1.0, input.adaptiveDprScale))
      : 1.0;
  let effectiveDpr = Math.max(
    MIN_ADAPTIVE_DPR_SCALE,
    computeEffectiveDevicePixelRatio(input.rawDevicePixelRatio, input.qualityTier) * dprScale,
  );
  let backingWidthPx = Math.max(1, Math.round(cssWidthPx * effectiveDpr));
  let backingHeightPx = Math.max(1, Math.round(cssHeightPx * effectiveDpr));

  if (input.maxViewportDims) {
    const maxW = Math.max(1, Math.floor(input.maxViewportDims[0]));
    const maxH = Math.max(1, Math.floor(input.maxViewportDims[1]));
    if (backingWidthPx > maxW || backingHeightPx > maxH) {
      const capRatio = Math.min(maxW / backingWidthPx, maxH / backingHeightPx);
      effectiveDpr = Math.max(MIN_ADAPTIVE_DPR_SCALE, effectiveDpr * capRatio);
      backingWidthPx = Math.max(1, Math.min(maxW, Math.round(cssWidthPx * effectiveDpr)));
      backingHeightPx = Math.max(1, Math.min(maxH, Math.round(cssHeightPx * effectiveDpr)));
    }
  }

  const coverage =
    input.fitCoverage !== undefined &&
    Number.isFinite(input.fitCoverage) &&
    input.fitCoverage > 0 &&
    input.fitCoverage <= 1
      ? input.fitCoverage
      : DEFAULT_PORTRAIT_FIT_COVERAGE;

  const pixelsPerCanonicalAtZoom1 =
    Math.min(cssWidthPx / widthNorm, cssHeightPx / heightNorm) * coverage;
  const pixelsPerCanonical = pixelsPerCanonicalAtZoom1 * zoom;

  const scaleX = (2 * pixelsPerCanonical) / cssWidthPx;
  const scaleY = (2 * pixelsPerCanonical) / cssHeightPx;
  const offsetX = -panX * scaleX;
  const offsetY = panY * scaleY;

  const crispZoomLimit =
    input.crispGlyphSamples && input.crispGlyphSamples.length > 0
      ? computePerGlyphCrispZoomLimit({
          samples: input.crispGlyphSamples,
          portraitPixelScaleAtZoom1: pixelsPerCanonicalAtZoom1 * effectiveDpr,
          fallbackCellSizePx: input.atlasCellSizePx,
          fallbackMaxGlyphSizeNorm: input.maxGlyphSizeNorm,
        })
      : computeCrispZoomLimit({
          atlasCellSizePx: input.atlasCellSizePx,
          maxGlyphSizeNorm: input.maxGlyphSizeNorm,
          portraitPixelScaleAtZoom1: pixelsPerCanonicalAtZoom1 * effectiveDpr,
        });

  return {
    cssWidthPx,
    cssHeightPx,
    backingWidthPx,
    backingHeightPx,
    effectiveDpr,
    pixelsPerCanonicalAtZoom1,
    pixelsPerCanonical,
    scaleX,
    scaleY,
    offsetX,
    offsetY,
    crispZoomLimit,
    zoomExceedsCrispLimit: zoom > crispZoomLimit,
  };
}

export function canonicalToClip(
  portraitX: number,
  portraitY: number,
  transform: Pick<PortraitViewportTransform, 'scaleX' | 'scaleY' | 'offsetX' | 'offsetY'>,
): { readonly clipX: number; readonly clipY: number } {
  return {
    clipX: portraitX * transform.scaleX + transform.offsetX,
    clipY: -portraitY * transform.scaleY + transform.offsetY,
  };
}

export function canonicalToCssPx(
  portraitX: number,
  portraitY: number,
  transform: Pick<
    PortraitViewportTransform,
    'scaleX' | 'scaleY' | 'offsetX' | 'offsetY' | 'cssWidthPx' | 'cssHeightPx'
  >,
): { readonly cssX: number; readonly cssY: number } {
  const { clipX, clipY } = canonicalToClip(portraitX, portraitY, transform);
  return {
    cssX: (clipX * 0.5 + 0.5) * transform.cssWidthPx,
    cssY: (0.5 - clipY * 0.5) * transform.cssHeightPx,
  };
}

export function cssPxToCanonical(
  cssX: number,
  cssY: number,
  transform: Pick<
    PortraitViewportTransform,
    'scaleX' | 'scaleY' | 'offsetX' | 'offsetY' | 'cssWidthPx' | 'cssHeightPx'
  >,
): { readonly portraitX: number; readonly portraitY: number } {
  const clipX = (cssX / transform.cssWidthPx) * 2 - 1;
  const clipY = 1 - (cssY / transform.cssHeightPx) * 2;
  return {
    portraitX: (clipX - transform.offsetX) / transform.scaleX,
    portraitY: -(clipY - transform.offsetY) / transform.scaleY,
  };
}
