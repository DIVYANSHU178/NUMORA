import {
  CANONICAL_ANIMATION_DURATION_MS,
  DEFAULT_BACKGROUND_COLOR,
  DEFAULT_SPACING_FACTOR,
  QUALITY_TIER_PROFILES,
  type AnimationTelemetry,
  type CropRect,
  type ExportFormat,
  type GenerationConfig,
  type PortraitComposition,
  type QualityTier,
  type StudioPipelineStatus,
  type TypographyMetricsPreflight,
} from '../types/contracts';
import type { AnalysisWorkerPhase } from '../types/worker-messages';
import { PHASE7_FONT_PRESETS } from '../engine/typography/fontPresets';
import { PHASE7_DEFAULTS, PHASE7_LIMITS, type Phase7State } from './phase7Config';
import { DEFAULT_ANIMATION_STYLE, type AnimationStyle } from '../engine/animation/animationStyles';
import type {
  DetectedFace,
  FaceDetectionStatus,
  FaceDetectorBackend,
} from '../engine/portrait/faceDetection';
import type { CropAspectPreset } from '../utils/cropMath';
import type { ValidatedImageFormat } from '../utils/imageValidation';

export type CharacterSourceMode = 'numbers' | 'letters' | 'words' | 'custom';

export interface CharacterSourcePreset {
  readonly mode: CharacterSourceMode;
  readonly label: string;
  readonly sampleValue: string;
  readonly description: string;
}

export const CHARACTER_SOURCE_PRESETS: readonly CharacterSourcePreset[] = [
  {
    mode: 'numbers',
    label: 'Numbers',
    sampleValue: '0123456789',
    description: 'Numeric sequence 0–9',
  },
  {
    mode: 'letters',
    label: 'Letters',
    sampleValue: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    description: 'Latin uppercase alphabet',
  },
  {
    mode: 'words',
    label: 'Words',
    sampleValue: 'NUMORA PORTRAIT LIGHT',
    description: 'Repeating multi-word sequence',
  },
  {
    mode: 'custom',
    label: 'Custom',
    sampleValue: 'DIVYANSHU',
    description: 'Custom name, phrase, or Unicode sequence',
  },
] as const;

export const MAX_CHARACTER_SOURCE_LENGTH = 500;

export interface SystemFontOption {
  readonly id: string;
  readonly label: string;
  readonly family: string;
  readonly styleNote: string;
}

/** Self-hosted curated font presets sourced canonically from `PHASE7_FONT_PRESETS`. */
export const SYSTEM_FONT_OPTIONS: readonly SystemFontOption[] = PHASE7_FONT_PRESETS.map(
  (preset) => ({
    id: preset.id,
    label: preset.label,
    family: preset.family,
    styleNote: preset.styleNote,
  }),
);

export const BACKGROUND_COLOR_PRESETS: readonly { readonly label: string; readonly hex: string }[] =
  [
    { label: 'Obsidian', hex: '#07080B' },
    { label: 'Slate', hex: '#0D0F14' },
    { label: 'Graphite', hex: '#131722' },
    { label: 'Pitch', hex: '#000000' },
  ] as const;

export const NUMERIC_LIMITS = PHASE7_LIMITS;

export const QUALITY_TIER_DESCRIPTIONS: Readonly<Record<QualityTier, string>> = {
  LOW: 'Fastest responsive density — ideal for quick drafts and lower-power devices.',
  MEDIUM: 'Balanced clarity and frame rate for smooth real-time animation.',
  HIGH: 'Crisp portrait structure and tonal nuance for desktop creative studio work.',
  ULTRA: 'Maximum particle budget; requires capable GPU hardware and longer analysis.',
};

export interface StudioImageSource {
  readonly fileName: string;
  readonly mimeType: string;
  readonly format: ValidatedImageFormat;
  readonly fileSizeBytes: number;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly objectUrl: string;
  readonly crop: CropRect;
  readonly cropAspectPreset: CropAspectPreset;
  readonly sampleId?: string | undefined;
}

export interface CanvasViewportState {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
  readonly fitMode: 'fit' | 'custom';
}

export interface ExportDraftSettings {
  readonly format: ExportFormat;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly jpegQuality: number;
  readonly transparentBackground: boolean;
  readonly backgroundHexColor: string;
  readonly lockAspectRatio: boolean;
  readonly videoFps: 15 | 24 | 30 | 60;
  readonly gifFps: 10 | 12 | 15 | 24 | 30;
  readonly gifMaxColors: 64 | 128 | 256;
  readonly svgPrecision: number;
  readonly svgIncludeMetadata: boolean;
  readonly filenameStem: string;
}

export type MobileStudioTab = 'canvas' | 'source' | 'controls';

export interface StudioUiState {
  readonly projectName: string;
  readonly hasUnsavedChanges: boolean;
  readonly characterSourceMode: CharacterSourceMode;
  readonly isLeftPanelOpenDesktop: boolean;
  readonly isRightPanelOpenDesktop: boolean;
  readonly activeMobileTab: MobileStudioTab;
  readonly isCropEditorOpen: boolean;
  readonly isExportDialogOpen: boolean;
  readonly isValidatingUpload: boolean;
  readonly uploadError: string | null;
  readonly generationNotice: string | null;
  readonly exportNotice: string | null;
  readonly liveAutoUpdate: boolean;
}

export type PortraitGenerationStatus = 'IDLE' | 'ANALYZING' | 'COMPLETED' | 'CANCELLED' | 'ERROR';

export interface StudioGenerationState {
  readonly status: PortraitGenerationStatus;
  readonly activeGenerationId: number;
  readonly phase: AnalysisWorkerPhase | null;
  readonly progressPercent: number;
  readonly requestedTargetCount: number;
  readonly completedRequestedTargetCount?: number | undefined;
  readonly actualTargetCount: number;
  readonly passCounts: readonly [number, number, number] | null;
  readonly analysisTimeMs: number | null;
  readonly unsupportedGraphemes: readonly string[];
  readonly composition: PortraitComposition | null;
  readonly preflightMetrics: TypographyMetricsPreflight | null;
  readonly error: string | null;
  readonly staleSinceEdit: boolean;
}

export interface EngineAvailabilityState {
  readonly portraitEngineAvailable: true;
  readonly animationEngineAvailable: boolean;
  readonly exportEngineAvailable: boolean;
}

export interface StudioRendererState {
  readonly backend: 'webgl2' | 'canvas2d-fallback' | 'none';
  readonly pipelineStatus: StudioPipelineStatus | 'DISPOSED';
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly fallbackReason: string | null;
  readonly crispZoomLimit: number;
  readonly omittedAtlasGraphemes: readonly string[];
  readonly atlasCapacity: number;
  readonly isUploading?: boolean | undefined;
  readonly renderedGenerationId?: number | null | undefined;
}

export interface StudioFaceDetectionState {
  readonly status: FaceDetectionStatus;
  readonly faces: readonly DetectedFace[];
  readonly enabled: boolean;
  readonly backend: FaceDetectorBackend | 'none';
  readonly initTimeMs: number | null;
  readonly inferenceTimeMs: number | null;
  readonly error: string | null;
  readonly requestId: number;
}

export interface StudioState {
  readonly image: StudioImageSource | null;
  readonly config: GenerationConfig;
  readonly viewport: CanvasViewportState;
  readonly exportDraft: ExportDraftSettings;
  readonly ui: StudioUiState;
  readonly generation: StudioGenerationState;
  readonly renderer: StudioRendererState;
  readonly animation: AnimationTelemetry;
  readonly animationStyle: AnimationStyle;
  readonly engine: EngineAvailabilityState;
  readonly phase7: Phase7State;
  readonly faceDetection: StudioFaceDetectionState;
}

export const TIER_RECOMMENDED_GLYPH_BOUNDS: Readonly<
  Record<QualityTier, { readonly minGlyphSize: number; readonly maxGlyphSize: number }>
> = {
  LOW: { minGlyphSize: 0.008, maxGlyphSize: 0.024 },
  MEDIUM: { minGlyphSize: 0.006, maxGlyphSize: 0.02 },
  HIGH: { minGlyphSize: 0.005, maxGlyphSize: 0.017 },
  ULTRA: { minGlyphSize: 0.004, maxGlyphSize: 0.015 },
} as const;

export function matchesTierRecommendedGlyphBounds(
  minGlyphSize: number,
  maxGlyphSize: number,
): boolean {
  for (const profile of Object.values(TIER_RECOMMENDED_GLYPH_BOUNDS)) {
    if (
      Math.abs(minGlyphSize - profile.minGlyphSize) < 1e-6 &&
      Math.abs(maxGlyphSize - profile.maxGlyphSize) < 1e-6
    ) {
      return true;
    }
  }
  return false;
}

export function createDefaultGenerationConfig(): GenerationConfig {
  const highBounds = TIER_RECOMMENDED_GLYPH_BOUNDS.HIGH;
  return {
    generationId: 0,
    seed: 104729,
    characterSource: 'DIVYANSHU',
    preserveWordSpaces: false,
    fontFamily: SYSTEM_FONT_OPTIONS[0]!.family,
    fontWeight: 600,
    qualityTier: 'HIGH',
    minGlyphSize: highBounds.minGlyphSize,
    maxGlyphSize: highBounds.maxGlyphSize,
    spacingFactor: DEFAULT_SPACING_FACTOR,
    alignToEdges: true,
    subjectFocusBias: 0.25,
    colorVibrance: 1.1,
    shadowInkFloor: 0.08,
    exposureEV: 0,
    backgroundFillBias: 0.06,
    backgroundColor: DEFAULT_BACKGROUND_COLOR,
    backgroundResidualStrength: PHASE7_DEFAULTS.backgroundResidualStrength ?? 0.15,
    animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
    characterSourceMode: 'custom',
  };
}

export const DEFAULT_VIEWPORT_STATE: CanvasViewportState = {
  zoom: 1,
  panX: 0,
  panY: 0,
  fitMode: 'fit',
};

export const DEFAULT_EXPORT_DRAFT: ExportDraftSettings = {
  format: 'PNG',
  widthPx: 2048,
  heightPx: 2560,
  jpegQuality: 0.92,
  transparentBackground: false,
  backgroundHexColor: DEFAULT_BACKGROUND_COLOR,
  lockAspectRatio: true,
  videoFps: 30,
  gifFps: 15,
  gifMaxColors: 256,
  svgPrecision: 2,
  svgIncludeMetadata: true,
  filenameStem: 'numora-portrait',
};

export function createInitialStudioGenerationState(): StudioGenerationState {
  return {
    status: 'IDLE',
    activeGenerationId: 0,
    phase: null,
    progressPercent: 0,
    requestedTargetCount: 0,
    completedRequestedTargetCount: 0,
    actualTargetCount: 0,
    passCounts: null,
    analysisTimeMs: null,
    unsupportedGraphemes: [],
    composition: null,
    preflightMetrics: null,
    error: null,
    staleSinceEdit: false,
  };
}

export function createInitialStudioFaceDetectionState(): StudioFaceDetectionState {
  return {
    status: 'idle',
    faces: [],
    enabled: true,
    backend: 'none',
    initTimeMs: null,
    inferenceTimeMs: null,
    error: null,
    requestId: 0,
  };
}

export function createInitialStudioRendererState(): StudioRendererState {
  return {
    backend: 'none',
    pipelineStatus: 'IDLE',
    errorCode: null,
    errorMessage: null,
    fallbackReason: null,
    crispZoomLimit: 1,
    omittedAtlasGraphemes: [],
    atlasCapacity: 0,
    isUploading: false,
    renderedGenerationId: null,
  };
}

export function createInitialAnimationTelemetry(): AnimationTelemetry {
  return {
    controllerState: 'READY',
    userPlaybackIntent: 'STOP',
    visibilitySuspended: false,
    pipelineStatus: 'IDLE',
    stage: 'EMPTY',
    progress: 0,
    elapsedMs: 0,
    totalDurationMs: CANONICAL_ANIMATION_DURATION_MS,
    speed: 1,
    fps: 0,
    particleCount: 0,
    activeTier: 'HIGH',
    crispZoomLimit: 1,
  };
}

export function isStudioPlaybackEnabled(state: StudioState): boolean {
  return (
    state.engine.animationEngineAvailable &&
    state.image !== null &&
    state.generation.status === 'COMPLETED' &&
    state.generation.composition !== null &&
    state.renderer.pipelineStatus === 'ACTIVE' &&
    state.renderer.isUploading !== true &&
    state.renderer.renderedGenerationId === state.generation.composition.generationId &&
    state.animation.controllerState !== 'DISPOSED'
  );
}

export function isStudioPlaybackPreparing(state: StudioState): boolean {
  if (
    !state.engine.animationEngineAvailable ||
    state.image === null ||
    state.animation.controllerState === 'DISPOSED' ||
    isStudioPlaybackEnabled(state)
  ) {
    return false;
  }

  if (state.generation.status === 'ANALYZING' || state.renderer.isUploading === true) {
    return true;
  }

  return (
    state.generation.status === 'COMPLETED' &&
    state.generation.composition !== null &&
    state.renderer.pipelineStatus !== 'ERROR' &&
    state.renderer.pipelineStatus !== 'DISPOSED' &&
    state.renderer.pipelineStatus !== 'CONTEXT_LOST' &&
    state.renderer.renderedGenerationId !== state.generation.composition.generationId
  );
}

export function formatGenerationRendererStatus(
  renderer: StudioRendererState,
  hasComposition: boolean,
  staleSinceEdit: boolean,
  isAnalyzing = false,
): string {
  if (renderer.pipelineStatus === 'DISPOSED') {
    return 'Renderer disposed or unavailable.';
  }
  if (renderer.pipelineStatus === 'ERROR') {
    const codeLabel = renderer.errorCode ? ` (${renderer.errorCode})` : '';
    const detail = renderer.errorMessage ?? 'Unable to initialize graphics context.';
    return `Renderer initialization or rendering failed${codeLabel}: ${detail}`;
  }
  if (renderer.backend === 'webgl2' && renderer.pipelineStatus === 'CONTEXT_LOST') {
    return 'WebGL2 context lost; rendering temporarily unavailable.';
  }
  if (isAnalyzing) {
    return 'Regenerating portrait layout in worker…';
  }
  if (renderer.isUploading) {
    return 'Uploading replacement GlyphAtlas to GPU…';
  }
  if (hasComposition && staleSinceEdit) {
    return 'Parameters changed — click Regenerate Portrait to recompute placement targets.';
  }
  if (renderer.backend === 'canvas2d-fallback' && renderer.pipelineStatus === 'ACTIVE') {
    return 'Canvas2D fallback renderer active; GPU rendering unavailable.';
  }
  if (renderer.backend === 'webgl2' && renderer.pipelineStatus === 'ACTIVE') {
    return 'WebGL2 GPU glyph renderer active via Contract C instancing.';
  }
  if (!hasComposition) {
    return 'No active portrait render.';
  }
  return 'No active portrait render — preparing graphics pipeline…';
}

export function createInitialStudioState(): StudioState {
  return {
    image: null,
    config: createDefaultGenerationConfig(),
    viewport: DEFAULT_VIEWPORT_STATE,
    exportDraft: DEFAULT_EXPORT_DRAFT,
    ui: {
      projectName: 'Untitled Portrait',
      hasUnsavedChanges: false,
      characterSourceMode: 'custom',
      isLeftPanelOpenDesktop: true,
      isRightPanelOpenDesktop: true,
      activeMobileTab: 'canvas',
      isCropEditorOpen: false,
      isExportDialogOpen: false,
      isValidatingUpload: false,
      uploadError: null,
      generationNotice: null,
      exportNotice: null,
      liveAutoUpdate: false,
    },
    generation: createInitialStudioGenerationState(),
    renderer: createInitialStudioRendererState(),
    animation: createInitialAnimationTelemetry(),
    animationStyle: DEFAULT_ANIMATION_STYLE,
    engine: {
      portraitEngineAvailable: true,
      animationEngineAvailable: true,
      exportEngineAvailable: true,
    },
    phase7: {
      fontPresetId: PHASE7_DEFAULTS.fontPresetId,
      fontWeight: PHASE7_DEFAULTS.fontWeight,
      minGlyphSize: PHASE7_DEFAULTS.minGlyphSize,
      maxGlyphSize: PHASE7_DEFAULTS.maxGlyphSize,
      spacingFactor: PHASE7_DEFAULTS.spacingFactor,
      edgeAlignmentStrength: PHASE7_DEFAULTS.edgeAlignmentStrength,
      subjectFocusBias: PHASE7_DEFAULTS.subjectFocusBias,
      colorVibrance: PHASE7_DEFAULTS.colorVibrance,
      shadowInkFloor: PHASE7_DEFAULTS.shadowInkFloor,
      exposureEV: PHASE7_DEFAULTS.exposureEV,
      backgroundResidualStrength: PHASE7_DEFAULTS.backgroundResidualStrength,
      preserveWordSpaces: PHASE7_DEFAULTS.preserveWordSpaces,
      seed: PHASE7_DEFAULTS.seed,
      seedLocked: PHASE7_DEFAULTS.seedLocked,
    },
    faceDetection: createInitialStudioFaceDetectionState(),
  };
}

const CACHED_GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;
const GRAPHEME_COUNT_CACHE = new Map<string, number>();

export function countUnicodeGraphemes(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  const cached = GRAPHEME_COUNT_CACHE.get(text);
  if (cached !== undefined) {
    return cached;
  }
  let count = 0;
  if (CACHED_GRAPHEME_SEGMENTER) {
    for (const segment of CACHED_GRAPHEME_SEGMENTER.segment(text)) {
      if (segment.segment.length >= 0) {
        count += 1;
      }
    }
  } else {
    count = Array.from(text).length;
  }
  if (GRAPHEME_COUNT_CACHE.size >= 256) {
    GRAPHEME_COUNT_CACHE.clear();
  }
  GRAPHEME_COUNT_CACHE.set(text, count);
  return count;
}

export interface CharacterSourceValidation {
  readonly valid: boolean;
  readonly graphemeCount: number;
  readonly visibleGraphemeCount: number;
  readonly error: string | null;
}

export function validateCharacterSource(
  text: string,
  preserveWordSpaces: boolean,
): CharacterSourceValidation {
  const graphemeCount = countUnicodeGraphemes(text);
  const stripped = text.replace(/\s+/g, '');
  const visibleGraphemeCount = countUnicodeGraphemes(stripped);

  if (visibleGraphemeCount === 0) {
    return {
      valid: false,
      graphemeCount,
      visibleGraphemeCount,
      error: 'Enter at least one visible character, number, name, or word.',
    };
  }

  if (graphemeCount > MAX_CHARACTER_SOURCE_LENGTH) {
    return {
      valid: false,
      graphemeCount,
      visibleGraphemeCount,
      error: `Character source exceeds ${MAX_CHARACTER_SOURCE_LENGTH} graphemes (${graphemeCount}).`,
    };
  }

  if (preserveWordSpaces && visibleGraphemeCount === 0) {
    return {
      valid: false,
      graphemeCount,
      visibleGraphemeCount,
      error: 'Cannot build a portrait from spaces alone.',
    };
  }

  return {
    valid: true,
    graphemeCount,
    visibleGraphemeCount,
    error: null,
  };
}

export function clampConfigValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, Number(value.toFixed(4))));
}

export function isValidHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

export function getQualityTierProfileSummary(tier: QualityTier) {
  return QUALITY_TIER_PROFILES[tier];
}

export function stemFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) {
    return 'Untitled Portrait';
  }
  const dotIndex = trimmed.lastIndexOf('.');
  return dotIndex > 0 ? trimmed.slice(0, dotIndex) : trimmed;
}
