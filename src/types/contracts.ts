/**
 * Canonical Phase 0 shared contracts for NUMORA.
 * Types and architectural constants only — no runtime algorithms are implemented in Phase 1.
 */

export type QualityTier = 'LOW' | 'MEDIUM' | 'HIGH' | 'ULTRA';

export interface QualityTierProfile {
  readonly tier: QualityTier;
  readonly maxParticles: number;
  readonly analysisMaxEdgePx: number;
  readonly atlasMaxSizePx: number;
  readonly glyphCellSizePx: number;
  readonly atlasGutterPx: number;
  readonly dprCap: number;
  readonly enableFinishingGlow: boolean;
}

export const QUALITY_TIER_PROFILES: Readonly<Record<QualityTier, QualityTierProfile>> = {
  LOW: {
    tier: 'LOW',
    maxParticles: 6_000,
    analysisMaxEdgePx: 384,
    atlasMaxSizePx: 1024,
    glyphCellSizePx: 64,
    atlasGutterPx: 16,
    dprCap: 1.0,
    enableFinishingGlow: false,
  },
  MEDIUM: {
    tier: 'MEDIUM',
    maxParticles: 15_000,
    analysisMaxEdgePx: 512,
    atlasMaxSizePx: 1024,
    glyphCellSizePx: 96,
    atlasGutterPx: 16,
    dprCap: 1.5,
    enableFinishingGlow: true,
  },
  HIGH: {
    tier: 'HIGH',
    maxParticles: 30_000,
    analysisMaxEdgePx: 640,
    atlasMaxSizePx: 2048,
    glyphCellSizePx: 128,
    atlasGutterPx: 16,
    dprCap: 2.0,
    enableFinishingGlow: true,
  },
  ULTRA: {
    tier: 'ULTRA',
    maxParticles: 55_000,
    analysisMaxEdgePx: 768,
    atlasMaxSizePx: 2048,
    glyphCellSizePx: 128,
    atlasGutterPx: 16,
    dprCap: 2.5,
    enableFinishingGlow: true,
  },
} as const;

export const QUALITY_TIERS: readonly QualityTier[] = ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'] as const;

/** Normalized [0..1] crop region relative to the natural decoded image. */
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const CANONICAL_ANIMATION_DURATION_MS = 6500 as const;

export const CANONICAL_STAGE_BOUNDARIES_MS = {
  EMPTY: 0,
  EMERGENCE_START: 0,
  INWARD_FLIGHT_START: 900,
  PORTRAIT_FORMATION_START: 2750,
  DETAIL_REFINEMENT_START: 4200,
  COLOR_STABILIZATION_START: 5100,
  FINISHING_EFFECT_START: 5750,
  COMPLETED: 6500,
} as const;

import type { FocusRegion } from '../engine/portrait/focusRegions';
import type { DetectedFace } from '../engine/portrait/faceDetection';
/** Strict geometric non-overlap spacing lower bound (>= 1.0). */
export const DEFAULT_SPACING_FACTOR = 1.0 as const;
export const MIN_SPACING_FACTOR = 1.0 as const;
export const DEFAULT_BACKGROUND_COLOR = '#07080B' as const;

export interface GenerationConfig {
  /** Monotonic request ID to discard stale worker responses. */
  generationId: number;
  /** Deterministic 32-bit PRNG seed. */
  seed: number;
  /** Raw character string entered by user (e.g. "DIVYANSHU"). */
  characterSource: string;
  /** Preserve whitespace as reading pauses between words vs strip spaces. */
  preserveWordSpaces: boolean;
  /** Font family CSS name verified via FontFaceSet. */
  fontFamily: string;
  fontWeight: 400 | 600 | 700;
  /** Quality tier governing particle cap and analysis grid resolution. */
  qualityTier: QualityTier;
  /** Canonical isotropic glyph height bounds where 1.0 = max(portraitWidth, portraitHeight). */
  minGlyphSize: number;
  maxGlyphSize: number;
  /** Strict geometric non-overlap spacing multiplier (>= 1.0, default 1.0). */
  spacingFactor: number;
  /** Whether glyphs rotate along local Sobel contour tangents. */
  alignToEdges: boolean;
  /** Mild center-weighted subject prior strength [0.0..0.5]. */
  subjectFocusBias: number;
  /** Dark-canvas luminance/vibrance boost [0.8..1.5]. */
  colorVibrance: number;
  /** Minimum shadow ink brightness/alpha floor [0.0..0.25]. */
  shadowInkFloor: number;
  /**
   * User-controlled exposure compensation in EV stops [-1.0..+2.0], default neutral 0.
   * Optional for backward compatibility: missing/invalid-in-storage values resolve to 0
   * at validation boundaries. Applied in linear light before analysis and source
   * texture preparation (Phase 6F-B); never stored on CharacterTarget.
   */
  exposureEV?: number | undefined;
  /** Background darkness floor sampling probability [0.0..0.25]. */
  backgroundFillBias: number;
  /** Background hex color (default "#07080B"). */
  backgroundColor: string;
  /**
   * CF-04B: Softly blurred, highlight-damped source residual blended beneath glyphs
   * [0.0..0.25], default 0.15. Optional for backward compatibility; 0 restores the
   * pure flat background color. Live rendering parameter (never stored on CharacterTarget).
   */
  backgroundResidualStrength?: number | undefined;
  /** Canonical base animation timeline duration in milliseconds (6500). */
  animationDurationMs: typeof CANONICAL_ANIMATION_DURATION_MS;
  /** UI character-source semantics; tone assignment is disabled for custom/words modes. */
  characterSourceMode?: 'numbers' | 'letters' | 'words' | 'custom' | undefined;
  /** Phase 12B-6: optional user-defined normalized focus regions (active-crop [0,1] space). */
  focusRegions?: readonly FocusRegion[] | undefined;
  /**
   * Phase 12B-8: optional automatically detected face bounding boxes (active-crop [0,1] space).
   * Kept strictly separate from manual `focusRegions` so user regions are never overwritten.
   */
  detectedFaces?: readonly DetectedFace[] | undefined;
  /** Phase 12B-8: toggles face-aware prioritization without discarding detections (default true). */
  faceAwareEnabled?: boolean | undefined;
}

export interface GlyphPreflightMetric {
  char: string;
  visualWidthPx: number;
  visualHeightPx: number;
  aspectRatio: number;
  supported: boolean;
  /** Actual rasterized ink-area estimate normalized by the tight glyph box. */
  inkMass?: number | undefined;
}

export interface TypographyMetricsPreflight {
  fontFamily: string;
  fontWeight: 400 | 600 | 700;
  measurementFontPx: number;
  visibleSequence: string[];
  uniqueGraphemes: string[];
  unsupportedGraphemes: string[];
  metricsByGlyph: GlyphPreflightMetric[];
  maxGlyphAspectRatio: number;
}

export interface ImageAnalysisGridsMetadata {
  width: number;
  height: number;
  pixelCount: number;
}

export type GlyphPriority = 0 | 1 | 2;

/**
 * Canonical isotropic portrait coordinates:
 * - Origin (0, 0) at portrait center
 * - +X right, +Y downward in portrait/worker space (WebGL projection converts Y)
 * - 1.0 unit equals max(portraitWidth, portraitHeight), so max(widthNorm, heightNorm) === 1.0
 */
export interface CharacterTarget {
  readonly id: number;
  readonly char: string;
  readonly glyphIndex: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly colorR: number;
  readonly colorG: number;
  readonly colorB: number;
  readonly targetAlpha: number;
  readonly targetSize: number;
  readonly targetRotation: number;
  readonly priority: GlyphPriority;
}

/** Contract A: immutable domain representation of the solved typography portrait. */
export interface PortraitComposition {
  readonly generationId: number;
  readonly seed: number;
  readonly aspectRatio: number;
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly uniqueGraphemes: readonly string[];
  readonly targets: readonly CharacterTarget[];
}

/** Contract B: WorkerTransferBuffer layout (10 float32 values = 40 bytes per target). */
export const WORKER_TRANSFER_FLOATS_PER_TARGET = 10 as const;
export const WORKER_TRANSFER_BYTES_PER_TARGET = 40 as const;

export const WORKER_TRANSFER_OFFSETS = {
  targetX: 0,
  targetY: 1,
  colorR: 2,
  colorG: 3,
  colorB: 4,
  alpha: 5,
  size: 6,
  rotation: 7,
  glyphIndex: 8,
  priority: 9,
} as const;

export interface WorkerTransferBufferMetadata {
  targetCount: number;
  floatsPerTarget: typeof WORKER_TRANSFER_FLOATS_PER_TARGET;
  bytesPerTarget: typeof WORKER_TRANSFER_BYTES_PER_TARGET;
  byteLength: number;
}

/**
 * Contract C: GPUInstanceBuffer layout (24 float32 values = 96 bytes per instance).
 * Total WebGL 2 vertex attributes = 9:
 * - 1 base quad vertex attribute at location 0 (aQuadCorner)
 * - 8 instanced attributes at locations 1 through 8
 */
export const GPU_INSTANCE_FLOATS_PER_INSTANCE = 24 as const;
export const GPU_INSTANCE_BYTES_PER_INSTANCE = 96 as const;
export const GPU_BASE_VERTEX_ATTRIBUTE_COUNT = 1 as const;
export const GPU_INSTANCED_ATTRIBUTE_COUNT = 8 as const;
export const GPU_INSTANCE_ATTRIBUTE_COUNT = 9 as const;

export interface GPUInstanceAttributeSpec {
  readonly name: string;
  readonly location: number;
  readonly glslType: 'vec2' | 'vec4';
  readonly floatOffset: number;
  readonly floatCount: number;
  readonly byteOffset: number;
  readonly byteSize: number;
}

export const GPU_INSTANCE_ATTRIBUTES: readonly GPUInstanceAttributeSpec[] = [
  {
    name: 'aSpawnPos',
    location: 1,
    glslType: 'vec2',
    floatOffset: 0,
    floatCount: 2,
    byteOffset: 0,
    byteSize: 8,
  },
  {
    name: 'aControlPos',
    location: 2,
    glslType: 'vec2',
    floatOffset: 2,
    floatCount: 2,
    byteOffset: 8,
    byteSize: 8,
  },
  {
    name: 'aTargetPos',
    location: 3,
    glslType: 'vec2',
    floatOffset: 4,
    floatCount: 2,
    byteOffset: 16,
    byteSize: 8,
  },
  {
    name: 'aGlyphUV',
    location: 4,
    glslType: 'vec4',
    floatOffset: 6,
    floatCount: 4,
    byteOffset: 24,
    byteSize: 16,
  },
  {
    name: 'aTransformParams',
    location: 5,
    glslType: 'vec4',
    floatOffset: 10,
    floatCount: 4,
    byteOffset: 40,
    byteSize: 16,
  },
  {
    name: 'aTargetColor',
    location: 6,
    glslType: 'vec4',
    floatOffset: 14,
    floatCount: 4,
    byteOffset: 56,
    byteSize: 16,
  },
  {
    name: 'aSpawnTintAndAspect',
    location: 7,
    glslType: 'vec4',
    floatOffset: 18,
    floatCount: 4,
    byteOffset: 72,
    byteSize: 16,
  },
  {
    name: 'aTiming',
    location: 8,
    glslType: 'vec2',
    floatOffset: 22,
    floatCount: 2,
    byteOffset: 88,
    byteSize: 8,
  },
] as const;

export interface GPUInstanceBufferMetadata {
  instanceCount: number;
  floatsPerInstance: typeof GPU_INSTANCE_FLOATS_PER_INSTANCE;
  bytesPerInstance: typeof GPU_INSTANCE_BYTES_PER_INSTANCE;
  attributeCount: typeof GPU_INSTANCE_ATTRIBUTE_COUNT;
  byteLength: number;
}

export interface GlyphUVEntry {
  char: string;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  aspectRatio: number;
  bakedWidthPx: number;
  bakedHeightPx: number;
  offsetX: number;
  offsetY: number;
}

export interface GlyphAtlas {
  fontFamily: string;
  fontWeight: number;
  textureWidth: number;
  textureHeight: number;
  cellSizePx: number;
  gutterPx: number;
  maxMipLevel: 0 | 1 | 2 | 3;
  maxGlyphAspectRatio: number;
  entries: Map<string, GlyphUVEntry>;
  indexedEntries: GlyphUVEntry[];
}

export type ControllerState = 'READY' | 'PLAYING' | 'PAUSED' | 'COMPLETED' | 'DISPOSED';

export type UserPlaybackIntent = 'PLAY' | 'PAUSE' | 'STOP';

export type StudioPipelineStatus = 'IDLE' | 'ANALYZING' | 'ACTIVE' | 'CONTEXT_LOST' | 'ERROR';

export type AnimationStage =
  | 'EMPTY'
  | 'EMERGENCE'
  | 'INWARD_FLIGHT'
  | 'PORTRAIT_FORMATION'
  | 'DETAIL_REFINEMENT'
  | 'COLOR_STABILIZATION'
  | 'FINISHING_EFFECT'
  | 'COMPLETED';

export interface AnimationTelemetry {
  controllerState: ControllerState;
  userPlaybackIntent: UserPlaybackIntent;
  visibilitySuspended: boolean;
  pipelineStatus: StudioPipelineStatus;
  stage: AnimationStage;
  progress: number;
  elapsedMs: number;
  totalDurationMs: typeof CANONICAL_ANIMATION_DURATION_MS;
  speed: number;
  fps: number;
  particleCount: number;
  activeTier: QualityTier;
  crispZoomLimit: number;
}

export type ExportFormat = 'PNG' | 'JPEG' | 'SVG' | 'MP4' | 'WEBM' | 'GIF';

export const DEFAULT_EXPORT_MAX_EDGE_PX = 4096 as const;
export const MAX_PRINT_EXPORT_PIXELS = 64_000_000 as const;

export interface ExportRequest {
  format: ExportFormat;
  widthPx: number;
  heightPx: number;
  quality?: number;
  fps?: number;
  transparentBackground?: boolean;
}

export interface ExportProgress {
  exportId: string;
  stage: 'PREPARING' | 'RENDERING_FRAMES' | 'ENCODING' | 'FINALIZING';
  progress: number;
}
