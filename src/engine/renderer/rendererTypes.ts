import type { QualityTier, StudioPipelineStatus } from '../../types/contracts';

export type RendererErrorCode =
  | 'WEBGL2_UNAVAILABLE'
  | 'SHADER_COMPILE_FAILED'
  | 'PROGRAM_LINK_FAILED'
  | 'CONTEXT_LOST'
  | 'CONTEXT_RESTORE_FAILED'
  | 'INVALID_CONTRACT_C_BUFFER'
  | 'INVALID_ATLAS'
  | 'CANVAS_2D_UNAVAILABLE'
  | 'DISPOSED'
  | 'RESOURCE_ALLOCATION_FAILED';

export class RendererError extends Error {
  readonly code: RendererErrorCode;
  readonly details: Readonly<Record<string, number | string | boolean>> | undefined;

  constructor(
    code: RendererErrorCode,
    message: string,
    details?: Readonly<Record<string, number | string | boolean>>,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'RendererError';
    this.code = code;
    this.details = details;
  }
}

export type ActiveRendererBackend = 'webgl2' | 'canvas2d-fallback' | 'none';
export type RendererPipelineLifecycleStatus = StudioPipelineStatus | 'DISPOSED';

export interface PortraitCameraState {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

export const DEFAULT_PORTRAIT_CAMERA: PortraitCameraState = {
  zoom: 1,
  panX: 0,
  panY: 0,
} as const;

export interface PortraitViewportTransform {
  readonly cssWidthPx: number;
  readonly cssHeightPx: number;
  readonly backingWidthPx: number;
  readonly backingHeightPx: number;
  readonly effectiveDpr: number;
  readonly pixelsPerCanonicalAtZoom1: number;
  readonly pixelsPerCanonical: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly crispZoomLimit: number;
  readonly zoomExceedsCrispLimit: boolean;
}

export interface PortraitRendererMetrics {
  readonly backend: ActiveRendererBackend;
  readonly pipelineStatus: RendererPipelineLifecycleStatus;
  readonly qualityTier: QualityTier;
  readonly instanceCount: number;
  readonly omittedTargetCount: number;
  readonly omittedAtlasGraphemes: readonly string[];
  readonly atlasCapacity: number;
  readonly backingWidthPx: number;
  readonly backingHeightPx: number;
  readonly cssWidthPx: number;
  readonly cssHeightPx: number;
  readonly effectiveDpr: number;
  readonly crispZoomLimit: number;
  readonly zoom: number;
  readonly zoomExceedsCrispLimit: boolean;
  readonly atlasWidthPx: number;
  readonly atlasHeightPx: number;
  readonly atlasCellSizePx: number;
  readonly atlasMaxMipLevel: 0 | 1 | 2 | 3;
  readonly lastRenderMs: number;
  readonly renderCount: number;
  readonly contextLossCount: number;
  readonly errorCode: RendererErrorCode | null;
  readonly errorMessage: string | null;
}

export interface RGBAColorFloat {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export const DEFAULT_STUDIO_CANVAS_BACKGROUND: RGBAColorFloat = {
  r: 7 / 255,
  g: 8 / 255,
  b: 11 / 255,
  a: 1,
} as const;

export function parseHexBackgroundColor(hex: string | undefined): RGBAColorFloat {
  if (!hex) {
    return DEFAULT_STUDIO_CANVAS_BACKGROUND;
  }
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return DEFAULT_STUDIO_CANVAS_BACKGROUND;
  }
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return { r, g, b, a: 1 };
}
