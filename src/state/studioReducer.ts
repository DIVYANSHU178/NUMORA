import {
  QUALITY_TIER_PROFILES,
  type AnimationTelemetry,
  type CropRect,
  type ExportFormat,
  type PortraitComposition,
  type QualityTier,
  type TypographyMetricsPreflight,
} from '../types/contracts';
import type { AnalysisWorkerPhase } from '../types/worker-messages';
import { clampCropRect, FULL_CROP_RECT, type CropAspectPreset } from '../utils/cropMath';
import type { DecodedLocalImageMeta } from '../utils/imageValidation';
import {
  CHARACTER_SOURCE_PRESETS,
  clampConfigValue,
  createDefaultGenerationConfig,
  createInitialAnimationTelemetry,
  createInitialStudioFaceDetectionState,
  createInitialStudioGenerationState,
  createInitialStudioRendererState,
  createInitialStudioState,
  DEFAULT_VIEWPORT_STATE,
  isValidHexColor,
  matchesTierRecommendedGlyphBounds,
  NUMERIC_LIMITS,
  stemFileName,
  TIER_RECOMMENDED_GLYPH_BOUNDS,
  validateCharacterSource,
  type CharacterSourceMode,
  type ExportDraftSettings,
  type MobileStudioTab,
  type StudioRendererState,
  type StudioState,
} from './studioConfig';
import {
  PHASE7_DEFAULTS,
  randomizeSeed,
  sanitizeSeed,
  type Phase7Config,
  type Phase7State,
} from './phase7Config';
import { isValidAnimationStyle, type AnimationStyle } from '../engine/animation/animationStyles';
import { getFontPreset, resolveFontPresetByFamily } from '../engine/typography/fontPresets';
import {
  MAX_FOCUS_REGIONS,
  normalizeFocusRegion,
  normalizeFocusRegions,
  type FocusRegion,
} from '../engine/portrait/focusRegions';
import type { FaceDetectionResult } from '../engine/portrait/faceDetection';

export type StudioAction =
  | { readonly type: 'SET_VALIDATING_UPLOAD'; readonly isValidating: boolean }
  | { readonly type: 'SET_UPLOAD_ERROR'; readonly error: string | null }
  | {
      readonly type: 'SET_IMAGE_SOURCE';
      readonly image: DecodedLocalImageMeta;
      readonly sampleId?: string | undefined;
    }
  | { readonly type: 'REMOVE_IMAGE_SOURCE' }
  | {
      readonly type: 'APPLY_IMAGE_CROP';
      readonly crop: CropRect;
      readonly aspectPreset: CropAspectPreset;
    }
  | { readonly type: 'OPEN_CROP_EDITOR'; readonly open: boolean }
  | { readonly type: 'SET_PROJECT_NAME'; readonly projectName: string }
  | { readonly type: 'SET_CHARACTER_SOURCE_MODE'; readonly mode: CharacterSourceMode }
  | { readonly type: 'SET_CHARACTER_SOURCE_TEXT'; readonly text: string }
  | { readonly type: 'SET_PRESERVE_WORD_SPACES'; readonly preserve: boolean }
  | { readonly type: 'SET_FONT_FAMILY'; readonly fontFamily: string }
  | { readonly type: 'SET_FONT_WEIGHT'; readonly fontWeight: 400 | 600 | 700 }
  | { readonly type: 'SET_FONT_PRESET'; readonly presetId: string }
  | { readonly type: 'SET_MIN_GLYPH_SIZE'; readonly value: number }
  | { readonly type: 'SET_MAX_GLYPH_SIZE'; readonly value: number }
  | { readonly type: 'SET_SPACING_FACTOR'; readonly value: number }
  | { readonly type: 'SET_ALIGN_TO_EDGES'; readonly alignToEdges: boolean }
  | { readonly type: 'SET_EDGE_ALIGNMENT_STRENGTH'; readonly value: number }
  | { readonly type: 'SET_SUBJECT_FOCUS_BIAS'; readonly value: number }
  | { readonly type: 'ADD_FOCUS_REGION'; readonly region: FocusRegion }
  | {
      readonly type: 'UPDATE_FOCUS_REGION';
      readonly id: string;
      readonly patch: Partial<Omit<FocusRegion, 'id'>>;
    }
  | { readonly type: 'REMOVE_FOCUS_REGION'; readonly id: string }
  | { readonly type: 'CLEAR_FOCUS_REGIONS' }
  | { readonly type: 'FACE_DETECTION_STARTED'; readonly requestId: number }
  | {
      readonly type: 'FACE_DETECTION_COMPLETED';
      readonly requestId: number;
      readonly result: FaceDetectionResult;
    }
  | { readonly type: 'FACE_DETECTION_CANCELLED'; readonly requestId: number }
  | { readonly type: 'SET_FACE_AWARE_ENABLED'; readonly enabled: boolean }
  | { readonly type: 'CLEAR_FACE_DETECTIONS' }
  | { readonly type: 'SET_COLOR_VIBRANCE'; readonly value: number }
  | { readonly type: 'SET_SHADOW_INK_FLOOR'; readonly value: number }
  | { readonly type: 'SET_EXPOSURE_EV'; readonly value: number }
  | { readonly type: 'SET_BACKGROUND_FILL_BIAS'; readonly value: number }
  | { readonly type: 'SET_SEED'; readonly value: number }
  | { readonly type: 'SET_SEED_LOCKED'; readonly locked: boolean }
  | { readonly type: 'RANDOMIZE_SEED' }
  | { readonly type: 'SET_LIVE_AUTO_UPDATE'; readonly enabled: boolean }
  | { readonly type: 'IMPORT_PHASE7_CONFIG'; readonly config: Phase7Config }
  | { readonly type: 'SET_BACKGROUND_COLOR'; readonly hex: string }
  | { readonly type: 'SET_BACKGROUND_RESIDUAL_STRENGTH'; readonly value: number }
  | { readonly type: 'SET_QUALITY_TIER'; readonly tier: QualityTier }
  | { readonly type: 'SET_VIEWPORT_ZOOM'; readonly zoom: number }
  | { readonly type: 'PAN_VIEWPORT'; readonly dx: number; readonly dy: number }
  | { readonly type: 'RESET_VIEWPORT_FIT' }
  | { readonly type: 'TOGGLE_DESKTOP_LEFT_PANEL' }
  | { readonly type: 'TOGGLE_DESKTOP_RIGHT_PANEL' }
  | { readonly type: 'SET_MOBILE_TAB'; readonly tab: MobileStudioTab }
  | { readonly type: 'OPEN_EXPORT_DIALOG'; readonly open: boolean }
  | { readonly type: 'UPDATE_EXPORT_DRAFT'; readonly patch: Partial<ExportDraftSettings> }
  | { readonly type: 'SET_EXPORT_FORMAT'; readonly format: ExportFormat }
  | { readonly type: 'SUBMIT_EXPORT_REQUEST' }
  | { readonly type: 'REQUEST_GENERATION' }
  | { readonly type: 'SET_ANIMATION_STYLE'; readonly style: AnimationStyle }
  | {
      readonly type: 'GENERATION_STARTED';
      readonly generationId: number;
      readonly requestedTargetCount: number;
      readonly unsupportedGraphemes: readonly string[];
    }
  | {
      readonly type: 'GENERATION_PROGRESS';
      readonly generationId: number;
      readonly phase: AnalysisWorkerPhase;
      readonly percent: number;
    }
  | {
      readonly type: 'GENERATION_COMPLETED';
      readonly generationId: number;
      readonly composition: PortraitComposition;
      readonly requestedTargetCount: number;
      readonly analysisTimeMs: number;
      readonly passCounts: readonly [number, number, number];
      readonly unsupportedGraphemes: readonly string[];
      readonly preflightMetrics?: TypographyMetricsPreflight | null;
    }
  | { readonly type: 'GENERATION_CANCELLED'; readonly generationId: number }
  | { readonly type: 'GENERATION_FAILED'; readonly generationId: number; readonly error: string }
  | { readonly type: 'SET_RENDERER_STATE'; readonly renderer: StudioRendererState }
  | { readonly type: 'SYNC_ANIMATION_TELEMETRY'; readonly telemetry: AnimationTelemetry }
  | { readonly type: 'DISMISS_GENERATION_NOTICE' }
  | { readonly type: 'RESET_STUDIO_DEFAULTS' };

function isSameRendererState(a: StudioRendererState, b: StudioRendererState): boolean {
  if (
    a.backend !== b.backend ||
    a.pipelineStatus !== b.pipelineStatus ||
    a.errorCode !== b.errorCode ||
    a.errorMessage !== b.errorMessage ||
    a.fallbackReason !== b.fallbackReason ||
    a.crispZoomLimit !== b.crispZoomLimit ||
    a.atlasCapacity !== b.atlasCapacity ||
    Boolean(a.isUploading) !== Boolean(b.isUploading) ||
    (a.renderedGenerationId ?? null) !== (b.renderedGenerationId ?? null) ||
    a.omittedAtlasGraphemes.length !== b.omittedAtlasGraphemes.length
  ) {
    return false;
  }
  for (let i = 0; i < a.omittedAtlasGraphemes.length; i += 1) {
    if (a.omittedAtlasGraphemes[i] !== b.omittedAtlasGraphemes[i]) {
      return false;
    }
  }
  return true;
}

function isSameAnimationTelemetry(a: AnimationTelemetry, b: AnimationTelemetry): boolean {
  return (
    a.controllerState === b.controllerState &&
    a.userPlaybackIntent === b.userPlaybackIntent &&
    a.visibilitySuspended === b.visibilitySuspended &&
    a.pipelineStatus === b.pipelineStatus &&
    a.stage === b.stage &&
    a.elapsedMs === b.elapsedMs &&
    a.speed === b.speed &&
    a.fps === b.fps &&
    a.particleCount === b.particleCount &&
    a.activeTier === b.activeTier &&
    a.crispZoomLimit === b.crispZoomLimit
  );
}

function staleGenerationIfReady(
  prevState: StudioState,
  nextState: StudioState,
  actionType: StudioAction['type'],
): StudioState {
  const phase7Edited =
    nextState.phase7.edgeAlignmentStrength !== prevState.phase7.edgeAlignmentStrength;
  if (
    prevState.generation.composition &&
    nextState.generation.composition &&
    (nextState.config !== prevState.config || phase7Edited) &&
    actionType !== 'GENERATION_STARTED' &&
    actionType !== 'GENERATION_COMPLETED' &&
    actionType !== 'REQUEST_GENERATION' &&
    actionType !== 'RESET_STUDIO_DEFAULTS' &&
    actionType !== 'SET_BACKGROUND_COLOR' &&
    actionType !== 'SET_BACKGROUND_RESIDUAL_STRENGTH' &&
    actionType !== 'SET_SEED_LOCKED' &&
    actionType !== 'SET_LIVE_AUTO_UPDATE'
  ) {
    return {
      ...nextState,
      generation: {
        ...nextState.generation,
        staleSinceEdit: true,
      },
    };
  }
  return nextState;
}

function applyPhase7Config(state: StudioState, cfg: Phase7Config): StudioState {
  const preset = getFontPreset(cfg.fontPresetId);
  const phase7: Phase7State = {
    fontPresetId: cfg.fontPresetId,
    fontWeight: cfg.fontWeight,
    minGlyphSize: cfg.minGlyphSize,
    maxGlyphSize: cfg.maxGlyphSize,
    spacingFactor: cfg.spacingFactor,
    edgeAlignmentStrength: cfg.edgeAlignmentStrength,
    subjectFocusBias: cfg.subjectFocusBias,
    colorVibrance: cfg.colorVibrance,
    shadowInkFloor: cfg.shadowInkFloor,
    exposureEV: cfg.exposureEV ?? 0,
    backgroundResidualStrength:
      cfg.backgroundResidualStrength ?? PHASE7_DEFAULTS.backgroundResidualStrength,
    preserveWordSpaces: cfg.preserveWordSpaces,
    seed: cfg.seed >>> 0,
    seedLocked: cfg.seedLocked,
  };
  return {
    ...state,
    config: {
      ...state.config,
      fontFamily: preset.family,
      fontWeight: cfg.fontWeight,
      minGlyphSize: cfg.minGlyphSize,
      maxGlyphSize: cfg.maxGlyphSize,
      spacingFactor: cfg.spacingFactor,
      alignToEdges: cfg.edgeAlignmentStrength > 0,
      subjectFocusBias: cfg.subjectFocusBias,
      colorVibrance: cfg.colorVibrance,
      shadowInkFloor: cfg.shadowInkFloor,
      exposureEV: cfg.exposureEV ?? 0,
      backgroundResidualStrength:
        cfg.backgroundResidualStrength ?? PHASE7_DEFAULTS.backgroundResidualStrength,
      preserveWordSpaces: cfg.preserveWordSpaces,
      seed: cfg.seed >>> 0,
    },
    phase7,
    ui: { ...state.ui, hasUnsavedChanges: true, generationNotice: null },
  };
}

export function studioReducer(state: StudioState, action: StudioAction): StudioState {
  const next = reduceStudioAction(state, action);
  return staleGenerationIfReady(state, next, action.type);
}

function reduceStudioAction(state: StudioState, action: StudioAction): StudioState {
  switch (action.type) {
    case 'SET_VALIDATING_UPLOAD':
      return {
        ...state,
        ui: {
          ...state.ui,
          isValidatingUpload: action.isValidating,
          uploadError: action.isValidating ? null : state.ui.uploadError,
        },
      };

    case 'SET_UPLOAD_ERROR':
      return {
        ...state,
        ui: {
          ...state.ui,
          isValidatingUpload: false,
          uploadError: action.error,
        },
      };

    case 'SET_IMAGE_SOURCE':
      return {
        ...state,
        image: {
          ...action.image,
          crop: FULL_CROP_RECT,
          cropAspectPreset: 'free',
          ...(action.sampleId ? { sampleId: action.sampleId } : {}),
        },
        config: {
          ...state.config,
          focusRegions: undefined,
          detectedFaces: undefined,
          faceAwareEnabled: undefined,
        },
        viewport: DEFAULT_VIEWPORT_STATE,
        exportDraft: {
          ...state.exportDraft,
          widthPx: Math.min(4096, Math.max(512, action.image.naturalWidth)),
          heightPx: Math.min(4096, Math.max(512, action.image.naturalHeight)),
          filenameStem: stemFileName(action.image.fileName),
        },
        ui: {
          ...state.ui,
          projectName: stemFileName(action.image.fileName),
          hasUnsavedChanges: true,
          isValidatingUpload: false,
          uploadError: null,
          generationNotice: null,
          isCropEditorOpen: false,
          activeMobileTab: 'canvas',
        },
        generation: createInitialStudioGenerationState(),
        renderer: createInitialStudioRendererState(),
        animation: createInitialAnimationTelemetry(),
        faceDetection: createInitialStudioFaceDetectionState(),
      };

    case 'REMOVE_IMAGE_SOURCE':
      return {
        ...state,
        image: null,
        config: {
          ...state.config,
          focusRegions: undefined,
          detectedFaces: undefined,
          faceAwareEnabled: undefined,
        },
        viewport: DEFAULT_VIEWPORT_STATE,
        ui: {
          ...state.ui,
          projectName: 'Untitled Portrait',
          isCropEditorOpen: false,
          isValidatingUpload: false,
          uploadError: null,
          generationNotice: null,
        },
        generation: createInitialStudioGenerationState(),
        renderer: createInitialStudioRendererState(),
        animation: createInitialAnimationTelemetry(),
        faceDetection: createInitialStudioFaceDetectionState(),
      };

    case 'APPLY_IMAGE_CROP': {
      if (!state.image) {
        return state;
      }
      const nextCrop = clampCropRect(action.crop);
      return {
        ...state,
        image: {
          ...state.image,
          crop: nextCrop,
          cropAspectPreset: action.aspectPreset,
        },
        // Clear focus regions and detected faces on crop change so stale coordinates never carry over.
        config: {
          ...state.config,
          focusRegions: undefined,
          detectedFaces: undefined,
          faceAwareEnabled: undefined,
        },
        viewport: DEFAULT_VIEWPORT_STATE,
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          isCropEditorOpen: false,
          generationNotice: null,
        },
        generation: createInitialStudioGenerationState(),
        renderer: createInitialStudioRendererState(),
        faceDetection: createInitialStudioFaceDetectionState(),
      };
    }

    case 'OPEN_CROP_EDITOR':
      return {
        ...state,
        ui: {
          ...state.ui,
          isCropEditorOpen: state.image !== null ? action.open : false,
        },
      };

    case 'SET_PROJECT_NAME':
      return {
        ...state,
        ui: {
          ...state.ui,
          projectName: action.projectName.slice(0, 80) || 'Untitled Portrait',
          hasUnsavedChanges: true,
        },
      };

    case 'SET_CHARACTER_SOURCE_MODE': {
      const preset = CHARACTER_SOURCE_PRESETS.find((item) => item.mode === action.mode);
      const nextText =
        action.mode === 'custom' && state.ui.characterSourceMode === 'custom'
          ? state.config.characterSource
          : (preset?.sampleValue ?? state.config.characterSource);
      return {
        ...state,
        config: {
          ...state.config,
          characterSource: nextText,
          characterSourceMode: action.mode,
        },
        ui: {
          ...state.ui,
          characterSourceMode: action.mode,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'SET_CHARACTER_SOURCE_TEXT':
      return {
        ...state,
        config: {
          ...state.config,
          characterSource: action.text,
          characterSourceMode: 'custom',
        },
        ui: {
          ...state.ui,
          characterSourceMode: 'custom',
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_PRESERVE_WORD_SPACES':
      return {
        ...state,
        config: {
          ...state.config,
          preserveWordSpaces: action.preserve,
        },
        phase7: { ...state.phase7, preserveWordSpaces: action.preserve },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_FONT_FAMILY': {
      const matched = resolveFontPresetByFamily(action.fontFamily);
      return {
        ...state,
        config: {
          ...state.config,
          fontFamily: action.fontFamily,
        },
        phase7: {
          ...state.phase7,
          fontPresetId: matched.id,
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'SET_FONT_WEIGHT':
      return {
        ...state,
        config: {
          ...state.config,
          fontWeight: action.fontWeight,
        },
        phase7: { ...state.phase7, fontWeight: action.fontWeight },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_FONT_PRESET': {
      const preset = getFontPreset(action.presetId);
      return {
        ...state,
        config: {
          ...state.config,
          fontFamily: preset.family,
          fontWeight: preset.weight,
        },
        phase7: { ...state.phase7, fontPresetId: preset.id, fontWeight: preset.weight },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'SET_MIN_GLYPH_SIZE': {
      const clampedMin = clampConfigValue(
        action.value,
        NUMERIC_LIMITS.minGlyphSize.min,
        NUMERIC_LIMITS.minGlyphSize.max,
      );
      const nextMax = Math.max(state.config.maxGlyphSize, clampedMin);
      return {
        ...state,
        config: {
          ...state.config,
          minGlyphSize: clampedMin,
          maxGlyphSize: clampConfigValue(
            nextMax,
            NUMERIC_LIMITS.maxGlyphSize.min,
            NUMERIC_LIMITS.maxGlyphSize.max,
          ),
        },
        phase7: {
          ...state.phase7,
          minGlyphSize: clampedMin,
          maxGlyphSize: clampConfigValue(
            nextMax,
            NUMERIC_LIMITS.maxGlyphSize.min,
            NUMERIC_LIMITS.maxGlyphSize.max,
          ),
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'SET_MAX_GLYPH_SIZE': {
      const clampedMax = clampConfigValue(
        action.value,
        NUMERIC_LIMITS.maxGlyphSize.min,
        NUMERIC_LIMITS.maxGlyphSize.max,
      );
      const nextMin = Math.min(state.config.minGlyphSize, clampedMax);
      return {
        ...state,
        config: {
          ...state.config,
          minGlyphSize: clampConfigValue(
            nextMin,
            NUMERIC_LIMITS.minGlyphSize.min,
            NUMERIC_LIMITS.minGlyphSize.max,
          ),
          maxGlyphSize: clampedMax,
        },
        phase7: {
          ...state.phase7,
          minGlyphSize: clampConfigValue(
            nextMin,
            NUMERIC_LIMITS.minGlyphSize.min,
            NUMERIC_LIMITS.minGlyphSize.max,
          ),
          maxGlyphSize: clampedMax,
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'SET_SPACING_FACTOR':
      return {
        ...state,
        config: {
          ...state.config,
          spacingFactor: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.spacingFactor.min,
            NUMERIC_LIMITS.spacingFactor.max,
          ),
        },
        phase7: {
          ...state.phase7,
          spacingFactor: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.spacingFactor.min,
            NUMERIC_LIMITS.spacingFactor.max,
          ),
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_ALIGN_TO_EDGES':
      return {
        ...state,
        config: {
          ...state.config,
          alignToEdges: action.alignToEdges,
        },
        phase7: {
          ...state.phase7,
          edgeAlignmentStrength: action.alignToEdges
            ? state.phase7.edgeAlignmentStrength > 0
              ? state.phase7.edgeAlignmentStrength
              : 1
            : 0,
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_EDGE_ALIGNMENT_STRENGTH': {
      const strength = clampConfigValue(
        action.value,
        NUMERIC_LIMITS.edgeAlignmentStrength.min,
        NUMERIC_LIMITS.edgeAlignmentStrength.max,
      );
      return {
        ...state,
        config: { ...state.config, alignToEdges: strength > 0 },
        phase7: { ...state.phase7, edgeAlignmentStrength: strength },
        ui: { ...state.ui, hasUnsavedChanges: true, generationNotice: null },
      };
    }

    case 'SET_SUBJECT_FOCUS_BIAS':
      return {
        ...state,
        config: {
          ...state.config,
          subjectFocusBias: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.subjectFocusBias.min,
            NUMERIC_LIMITS.subjectFocusBias.max,
          ),
        },
        phase7: {
          ...state.phase7,
          subjectFocusBias: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.subjectFocusBias.min,
            NUMERIC_LIMITS.subjectFocusBias.max,
          ),
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'ADD_FOCUS_REGION': {
      const existing = normalizeFocusRegions(state.config.focusRegions);
      if (existing.length >= MAX_FOCUS_REGIONS) {
        return state;
      }
      const normalized = normalizeFocusRegion(action.region);
      if (!normalized || existing.some((item) => item.id === normalized.id)) {
        return state;
      }
      return {
        ...state,
        config: {
          ...state.config,
          focusRegions: [...existing, normalized],
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'UPDATE_FOCUS_REGION': {
      const existing = normalizeFocusRegions(state.config.focusRegions);
      const targetIdx = existing.findIndex((item) => item.id === action.id);
      if (targetIdx < 0) {
        return state;
      }
      const updated = normalizeFocusRegion({
        ...existing[targetIdx]!,
        ...action.patch,
        id: action.id,
      });
      if (!updated) {
        return state;
      }
      const next = existing.slice();
      next[targetIdx] = updated;
      return {
        ...state,
        config: {
          ...state.config,
          focusRegions: next,
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'REMOVE_FOCUS_REGION': {
      const existing = normalizeFocusRegions(state.config.focusRegions);
      const next = existing.filter((item) => item.id !== action.id);
      if (next.length === existing.length) {
        return state;
      }
      return {
        ...state,
        config: {
          ...state.config,
          focusRegions: next.length > 0 ? next : undefined,
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'CLEAR_FOCUS_REGIONS': {
      const existing = normalizeFocusRegions(state.config.focusRegions);
      if (existing.length === 0) {
        return state;
      }
      return {
        ...state,
        config: {
          ...state.config,
          focusRegions: undefined,
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'FACE_DETECTION_STARTED':
      if (action.requestId < state.faceDetection.requestId) {
        return state;
      }
      return {
        ...state,
        faceDetection: {
          ...state.faceDetection,
          status: 'running',
          error: null,
          requestId: action.requestId,
        },
      };

    case 'FACE_DETECTION_COMPLETED': {
      if (action.requestId !== state.faceDetection.requestId) {
        return state;
      }
      const { result } = action;
      const faces = result.status === 'detected' ? result.faces : [];
      return {
        ...state,
        faceDetection: {
          ...state.faceDetection,
          status: result.status,
          faces,
          backend: result.backend,
          initTimeMs: result.initTimeMs,
          inferenceTimeMs: result.inferenceTimeMs,
          error: result.error ?? null,
        },
        config: {
          ...state.config,
          detectedFaces: faces.length > 0 ? faces : undefined,
          faceAwareEnabled: faces.length > 0 ? state.faceDetection.enabled : undefined,
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'FACE_DETECTION_CANCELLED':
      if (action.requestId !== state.faceDetection.requestId) {
        return state;
      }
      return {
        ...state,
        faceDetection: {
          ...state.faceDetection,
          status: state.faceDetection.faces.length > 0 ? 'detected' : 'cancelled',
          error: null,
        },
      };

    case 'SET_FACE_AWARE_ENABLED': {
      if (state.faceDetection.enabled === action.enabled) {
        return state;
      }
      const hasFaces = state.faceDetection.faces.length > 0;
      return {
        ...state,
        faceDetection: {
          ...state.faceDetection,
          enabled: action.enabled,
        },
        config: hasFaces
          ? {
              ...state.config,
              faceAwareEnabled: action.enabled,
            }
          : state.config,
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'CLEAR_FACE_DETECTIONS': {
      if (state.faceDetection.faces.length === 0 && state.faceDetection.status === 'idle') {
        return state;
      }
      return {
        ...state,
        faceDetection: createInitialStudioFaceDetectionState(),
        config: {
          ...state.config,
          detectedFaces: undefined,
          faceAwareEnabled: undefined,
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'SET_COLOR_VIBRANCE':
      return {
        ...state,
        config: {
          ...state.config,
          colorVibrance: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.colorVibrance.min,
            NUMERIC_LIMITS.colorVibrance.max,
          ),
        },
        phase7: {
          ...state.phase7,
          colorVibrance: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.colorVibrance.min,
            NUMERIC_LIMITS.colorVibrance.max,
          ),
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_SHADOW_INK_FLOOR':
      return {
        ...state,
        config: {
          ...state.config,
          shadowInkFloor: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.shadowInkFloor.min,
            NUMERIC_LIMITS.shadowInkFloor.max,
          ),
        },
        phase7: {
          ...state.phase7,
          shadowInkFloor: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.shadowInkFloor.min,
            NUMERIC_LIMITS.shadowInkFloor.max,
          ),
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_EXPOSURE_EV':
      return {
        ...state,
        config: {
          ...state.config,
          exposureEV: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.exposureEV.min,
            NUMERIC_LIMITS.exposureEV.max,
          ),
        },
        phase7: {
          ...state.phase7,
          exposureEV: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.exposureEV.min,
            NUMERIC_LIMITS.exposureEV.max,
          ),
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_SEED': {
      const seed = sanitizeSeed(action.value, state.config.seed);
      return {
        ...state,
        config: { ...state.config, seed },
        phase7: { ...state.phase7, seed },
        ui: { ...state.ui, hasUnsavedChanges: true, generationNotice: null },
      };
    }

    case 'SET_SEED_LOCKED':
      return {
        ...state,
        phase7: { ...state.phase7, seedLocked: action.locked },
        ui: { ...state.ui, hasUnsavedChanges: true, generationNotice: null },
      };

    case 'RANDOMIZE_SEED': {
      const seed = randomizeSeed();
      return {
        ...state,
        config: { ...state.config, seed },
        phase7: { ...state.phase7, seed },
        ui: { ...state.ui, hasUnsavedChanges: true, generationNotice: null },
      };
    }

    case 'SET_LIVE_AUTO_UPDATE':
      return {
        ...state,
        ui: {
          ...state.ui,
          liveAutoUpdate: action.enabled,
        },
      };

    case 'IMPORT_PHASE7_CONFIG':
      return applyPhase7Config(state, action.config);

    case 'SET_BACKGROUND_FILL_BIAS':
      return {
        ...state,
        config: {
          ...state.config,
          backgroundFillBias: clampConfigValue(
            action.value,
            NUMERIC_LIMITS.backgroundFillBias.min,
            NUMERIC_LIMITS.backgroundFillBias.max,
          ),
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_BACKGROUND_COLOR':
      if (!isValidHexColor(action.hex)) {
        return state;
      }
      return {
        ...state,
        config: {
          ...state.config,
          backgroundColor: action.hex.toUpperCase(),
        },
        exportDraft: {
          ...state.exportDraft,
          backgroundHexColor: action.hex.toUpperCase(),
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };

    case 'SET_BACKGROUND_RESIDUAL_STRENGTH': {
      const clamped = Number.isFinite(action.value)
        ? clampConfigValue(
            action.value,
            NUMERIC_LIMITS.backgroundResidualStrength.min,
            NUMERIC_LIMITS.backgroundResidualStrength.max,
          )
        : (state.config.backgroundResidualStrength ??
          PHASE7_DEFAULTS.backgroundResidualStrength ??
          0.15);
      return {
        ...state,
        config: {
          ...state.config,
          backgroundResidualStrength: clamped,
        },
        phase7: {
          ...state.phase7,
          backgroundResidualStrength: clamped,
        },
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'SET_QUALITY_TIER': {
      const nextBounds = TIER_RECOMMENDED_GLYPH_BOUNDS[action.tier];
      const shouldSyncBounds = matchesTierRecommendedGlyphBounds(
        state.config.minGlyphSize,
        state.config.maxGlyphSize,
      );
      return {
        ...state,
        config: {
          ...state.config,
          qualityTier: action.tier,
          ...(shouldSyncBounds ? nextBounds : {}),
        },
        phase7: shouldSyncBounds
          ? {
              ...state.phase7,
              ...nextBounds,
            }
          : state.phase7,
        ui: {
          ...state.ui,
          hasUnsavedChanges: true,
          generationNotice: null,
        },
      };
    }

    case 'SET_VIEWPORT_ZOOM': {
      const clampedZoom = clampConfigValue(action.zoom, 0.25, 4);
      return {
        ...state,
        viewport: {
          ...state.viewport,
          zoom: clampedZoom,
          fitMode: 'custom',
        },
      };
    }

    case 'PAN_VIEWPORT':
      return {
        ...state,
        viewport: {
          ...state.viewport,
          panX: clampConfigValue(state.viewport.panX + action.dx, -480, 480),
          panY: clampConfigValue(state.viewport.panY + action.dy, -480, 480),
          fitMode: 'custom',
        },
      };

    case 'RESET_VIEWPORT_FIT':
      return {
        ...state,
        viewport: DEFAULT_VIEWPORT_STATE,
      };

    case 'TOGGLE_DESKTOP_LEFT_PANEL':
      return {
        ...state,
        ui: {
          ...state.ui,
          isLeftPanelOpenDesktop: !state.ui.isLeftPanelOpenDesktop,
        },
      };

    case 'TOGGLE_DESKTOP_RIGHT_PANEL':
      return {
        ...state,
        ui: {
          ...state.ui,
          isRightPanelOpenDesktop: !state.ui.isRightPanelOpenDesktop,
        },
      };

    case 'SET_MOBILE_TAB':
      return {
        ...state,
        ui: {
          ...state.ui,
          activeMobileTab: action.tab,
        },
      };

    case 'OPEN_EXPORT_DIALOG':
      return {
        ...state,
        ui: {
          ...state.ui,
          isExportDialogOpen: action.open,
          exportNotice: action.open ? state.ui.exportNotice : null,
        },
      };

    case 'SET_EXPORT_FORMAT': {
      const prev = state.exportDraft;
      let nextW = prev.widthPx;
      let nextH = prev.heightPx;
      const isAnimatedTarget =
        action.format === 'GIF' || action.format === 'WEBM' || action.format === 'MP4';
      const maxEdge = isAnimatedTarget ? 3840 : 8192;
      const maxPixels = isAnimatedTarget ? 2_073_600 : 16_777_216;
      if (nextW * nextH > maxPixels || nextW > maxEdge || nextH > maxEdge) {
        const ratio = nextW / Math.max(1, nextH);
        const capEdge = isAnimatedTarget ? 1080 : 3072;
        nextW = ratio >= 1 ? capEdge : Math.max(16, Math.round(capEdge * ratio));
        nextH = ratio >= 1 ? Math.max(16, Math.round(capEdge / ratio)) : capEdge;
        if (nextW * nextH > maxPixels) {
          const scale = Math.sqrt(maxPixels / (nextW * nextH));
          nextW = Math.max(16, Math.floor(nextW * scale));
          nextH = Math.max(16, Math.floor(nextH * scale));
        }
      }
      if (action.format === 'MP4') {
        nextW = nextW % 2 === 0 ? nextW : Math.max(16, nextW - 1);
        nextH = nextH % 2 === 0 ? nextH : Math.max(16, nextH - 1);
      }
      return {
        ...state,
        exportDraft: {
          ...prev,
          format: action.format,
          widthPx: nextW,
          heightPx: nextH,
        },
        ui: {
          ...state.ui,
          exportNotice: null,
        },
      };
    }

    case 'UPDATE_EXPORT_DRAFT':
      return {
        ...state,
        exportDraft: {
          ...state.exportDraft,
          ...action.patch,
          widthPx:
            action.patch.widthPx !== undefined
              ? Math.round(clampConfigValue(action.patch.widthPx, 16, 16384))
              : state.exportDraft.widthPx,
          heightPx:
            action.patch.heightPx !== undefined
              ? Math.round(clampConfigValue(action.patch.heightPx, 16, 16384))
              : state.exportDraft.heightPx,
          jpegQuality:
            action.patch.jpegQuality !== undefined
              ? clampConfigValue(action.patch.jpegQuality, 0.5, 1)
              : state.exportDraft.jpegQuality,
          svgPrecision:
            action.patch.svgPrecision !== undefined
              ? Math.round(clampConfigValue(action.patch.svgPrecision, 0, 6))
              : state.exportDraft.svgPrecision,
        },
        ui: {
          ...state.ui,
          exportNotice: null,
        },
      };

    case 'SUBMIT_EXPORT_REQUEST':
      return {
        ...state,
        ui: {
          ...state.ui,
          exportNotice: `Export configuration (${state.exportDraft.format}, ${state.exportDraft.widthPx}×${state.exportDraft.heightPx}px) validated locally. Export encoders (PNG, JPEG, SVG, MP4, WebM, GIF) connect in Phase 8 once the WebGL portrait renderer is active.`,
        },
      };

    case 'REQUEST_GENERATION': {
      if (!state.image) {
        return {
          ...state,
          ui: {
            ...state.ui,
            generationNotice:
              'Upload a portrait photograph in the Source panel before requesting generation.',
          },
        };
      }

      const sourceCheck = validateCharacterSource(
        state.config.characterSource,
        state.config.preserveWordSpaces,
      );
      if (!sourceCheck.valid) {
        return {
          ...state,
          ui: {
            ...state.ui,
            generationNotice:
              sourceCheck.error ??
              'Provide a valid character source before requesting portrait generation.',
          },
        };
      }

      const tierProfile = QUALITY_TIER_PROFILES[state.config.qualityTier];
      return {
        ...state,
        config: {
          ...state.config,
          generationId: state.config.generationId + 1,
        },
        ui: {
          ...state.ui,
          generationNotice: `Phase 3 Generation Staged — source "${state.image.fileName}" and ${state.config.qualityTier} tier (${tierProfile.maxParticles.toLocaleString('en-US')} max glyphs) queued for worker target generation. Live WebGL2 portrait rendering connects in Phase 4.`,
        },
      };
    }

    case 'GENERATION_STARTED':
      return {
        ...state,
        config: {
          ...state.config,
          generationId: Math.max(state.config.generationId, action.generationId),
        },
        ui: {
          ...state.ui,
          generationNotice: null,
        },
        generation: {
          ...state.generation,
          status: 'ANALYZING',
          activeGenerationId: action.generationId,
          phase: 'DECODING',
          progressPercent: 0,
          requestedTargetCount: action.requestedTargetCount,
          unsupportedGraphemes: action.unsupportedGraphemes,
          error: null,
          staleSinceEdit: false,
        },
      };

    case 'GENERATION_PROGRESS':
      if (
        action.generationId !== state.generation.activeGenerationId ||
        state.generation.status !== 'ANALYZING'
      ) {
        return state;
      }
      return {
        ...state,
        generation: {
          ...state.generation,
          phase: action.phase,
          progressPercent: action.percent,
        },
      };

    case 'GENERATION_COMPLETED':
      if (action.generationId !== state.generation.activeGenerationId) {
        return state;
      }
      return {
        ...state,
        generation: {
          status: 'COMPLETED',
          activeGenerationId: action.generationId,
          phase: 'PACKING',
          progressPercent: 100,
          requestedTargetCount: action.requestedTargetCount,
          completedRequestedTargetCount: action.requestedTargetCount,
          actualTargetCount: action.composition.targets.length,
          passCounts: action.passCounts,
          analysisTimeMs: action.analysisTimeMs,
          unsupportedGraphemes: action.unsupportedGraphemes,
          composition: action.composition,
          preflightMetrics: action.preflightMetrics ?? null,
          error: null,
          staleSinceEdit: false,
        },
      };

    case 'GENERATION_CANCELLED':
      if (action.generationId !== state.generation.activeGenerationId) {
        return state;
      }
      return {
        ...state,
        generation: {
          ...state.generation,
          status: state.generation.composition ? 'COMPLETED' : 'CANCELLED',
          phase: null,
          progressPercent: 0,
          error: null,
        },
      };

    case 'GENERATION_FAILED':
      if (action.generationId !== state.generation.activeGenerationId) {
        return state;
      }
      return {
        ...state,
        generation: {
          ...state.generation,
          status: 'ERROR',
          phase: null,
          progressPercent: 0,
          error: action.error,
        },
      };

    case 'SET_RENDERER_STATE':
      if (isSameRendererState(state.renderer, action.renderer)) {
        return state;
      }
      return {
        ...state,
        renderer: action.renderer,
      };

    case 'SYNC_ANIMATION_TELEMETRY':
      if (isSameAnimationTelemetry(state.animation, action.telemetry)) {
        return state;
      }
      return {
        ...state,
        animation: action.telemetry,
      };

    case 'SET_ANIMATION_STYLE':
      if (!isValidAnimationStyle(action.style) || state.animationStyle === action.style) {
        return state;
      }
      return {
        ...state,
        animationStyle: action.style,
      };

    case 'DISMISS_GENERATION_NOTICE':
      return {
        ...state,
        ui: {
          ...state.ui,
          generationNotice: null,
        },
      };

    case 'RESET_STUDIO_DEFAULTS': {
      const base = createInitialStudioState();
      return {
        ...base,
        image: state.image,
        config: {
          ...createDefaultGenerationConfig(),
          generationId: state.config.generationId,
        },
        ui: {
          ...base.ui,
          projectName: state.image ? stemFileName(state.image.fileName) : 'Untitled Portrait',
          hasUnsavedChanges: false,
          isLeftPanelOpenDesktop: state.ui.isLeftPanelOpenDesktop,
          isRightPanelOpenDesktop: state.ui.isRightPanelOpenDesktop,
          activeMobileTab: state.ui.activeMobileTab,
        },
        generation: createInitialStudioGenerationState(),
        faceDetection: createInitialStudioFaceDetectionState(),
      };
    }
  }
}
