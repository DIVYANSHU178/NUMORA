import { useCallback } from 'react';
import type { CropRect, ExportFormat, QualityTier } from '../types/contracts';
import type { AnimationStyle } from '../engine/animation/animationStyles';
import type { FocusRegion } from '../engine/portrait/focusRegions';
import type { CropAspectPreset } from '../utils/cropMath';
import {
  isStudioPlaybackEnabled,
  validateCharacterSource,
  type CharacterSourceMode,
  type ExportDraftSettings,
  type StudioRendererState,
} from '../state/studioConfig';
import { useStudioContext } from './useStudioContext';
import {
  parsePhase7ConfigJson,
  phase7StateToConfig,
  randomizeSeed as randomizeSeedFn,
  type Phase7Config,
} from '../state/phase7Config';

export function useStudioSettings() {
  const { state, dispatch, generationCoordinator, animationController } = useStudioContext();
  const playbackEnabled = isStudioPlaybackEnabled(state);

  const setCharacterSourceMode = useCallback(
    (mode: CharacterSourceMode) => dispatch({ type: 'SET_CHARACTER_SOURCE_MODE', mode }),
    [dispatch],
  );
  const setCharacterSourceText = useCallback(
    (text: string) => dispatch({ type: 'SET_CHARACTER_SOURCE_TEXT', text }),
    [dispatch],
  );
  const setPreserveWordSpaces = useCallback(
    (preserve: boolean) => dispatch({ type: 'SET_PRESERVE_WORD_SPACES', preserve }),
    [dispatch],
  );
  const setFontFamily = useCallback(
    (fontFamily: string) => dispatch({ type: 'SET_FONT_FAMILY', fontFamily }),
    [dispatch],
  );
  const setFontWeight = useCallback(
    (fontWeight: 400 | 600 | 700) => dispatch({ type: 'SET_FONT_WEIGHT', fontWeight }),
    [dispatch],
  );
  const setFontPreset = useCallback(
    (presetId: string) => dispatch({ type: 'SET_FONT_PRESET', presetId }),
    [dispatch],
  );
  const setMinGlyphSize = useCallback(
    (value: number) => dispatch({ type: 'SET_MIN_GLYPH_SIZE', value }),
    [dispatch],
  );
  const setMaxGlyphSize = useCallback(
    (value: number) => dispatch({ type: 'SET_MAX_GLYPH_SIZE', value }),
    [dispatch],
  );
  const setSpacingFactor = useCallback(
    (value: number) => dispatch({ type: 'SET_SPACING_FACTOR', value }),
    [dispatch],
  );
  const setAlignToEdges = useCallback(
    (alignToEdges: boolean) => dispatch({ type: 'SET_ALIGN_TO_EDGES', alignToEdges }),
    [dispatch],
  );
  const setEdgeAlignmentStrength = useCallback(
    (value: number) => dispatch({ type: 'SET_EDGE_ALIGNMENT_STRENGTH', value }),
    [dispatch],
  );
  const setSubjectFocusBias = useCallback(
    (value: number) => dispatch({ type: 'SET_SUBJECT_FOCUS_BIAS', value }),
    [dispatch],
  );
  const addFocusRegion = useCallback(
    (region: FocusRegion) => dispatch({ type: 'ADD_FOCUS_REGION', region }),
    [dispatch],
  );
  const updateFocusRegion = useCallback(
    (id: string, patch: Partial<Omit<FocusRegion, 'id'>>) =>
      dispatch({ type: 'UPDATE_FOCUS_REGION', id, patch }),
    [dispatch],
  );
  const removeFocusRegion = useCallback(
    (id: string) => dispatch({ type: 'REMOVE_FOCUS_REGION', id }),
    [dispatch],
  );
  const clearFocusRegions = useCallback(
    () => dispatch({ type: 'CLEAR_FOCUS_REGIONS' }),
    [dispatch],
  );
  const runFaceDetection = useCallback(() => {
    const { image } = state;
    if (!image || !generationCoordinator) {
      return;
    }
    void generationCoordinator.startFaceDetection({ image, dispatch });
  }, [generationCoordinator, state, dispatch]);
  const cancelFaceDetection = useCallback(() => {
    generationCoordinator?.cancelFaceDetection(dispatch);
  }, [generationCoordinator, dispatch]);
  const setFaceAwareEnabled = useCallback(
    (enabled: boolean) => dispatch({ type: 'SET_FACE_AWARE_ENABLED', enabled }),
    [dispatch],
  );
  const clearFaceDetections = useCallback(
    () => dispatch({ type: 'CLEAR_FACE_DETECTIONS' }),
    [dispatch],
  );
  const setColorVibrance = useCallback(
    (value: number) => dispatch({ type: 'SET_COLOR_VIBRANCE', value }),
    [dispatch],
  );
  const setShadowInkFloor = useCallback(
    (value: number) => dispatch({ type: 'SET_SHADOW_INK_FLOOR', value }),
    [dispatch],
  );
  const setExposureEV = useCallback(
    (value: number) => dispatch({ type: 'SET_EXPOSURE_EV', value }),
    [dispatch],
  );
  const setBackgroundFillBias = useCallback(
    (value: number) => dispatch({ type: 'SET_BACKGROUND_FILL_BIAS', value }),
    [dispatch],
  );
  const setBackgroundColor = useCallback(
    (hex: string) => dispatch({ type: 'SET_BACKGROUND_COLOR', hex }),
    [dispatch],
  );
  const setBackgroundResidualStrength = useCallback(
    (value: number) => dispatch({ type: 'SET_BACKGROUND_RESIDUAL_STRENGTH', value }),
    [dispatch],
  );
  const setSeed = useCallback((value: number) => dispatch({ type: 'SET_SEED', value }), [dispatch]);
  const setSeedLocked = useCallback(
    (locked: boolean) => dispatch({ type: 'SET_SEED_LOCKED', locked }),
    [dispatch],
  );
  const randomizeSeed = useCallback(() => dispatch({ type: 'RANDOMIZE_SEED' }), [dispatch]);
  const setLiveAutoUpdate = useCallback(
    (enabled: boolean) => dispatch({ type: 'SET_LIVE_AUTO_UPDATE', enabled }),
    [dispatch],
  );
  const setQualityTier = useCallback(
    (tier: QualityTier) => dispatch({ type: 'SET_QUALITY_TIER', tier }),
    [dispatch],
  );
  const openCropEditor = useCallback(
    (open: boolean) => dispatch({ type: 'OPEN_CROP_EDITOR', open }),
    [dispatch],
  );
  const applyCrop = useCallback(
    (crop: CropRect, aspectPreset: CropAspectPreset) => {
      generationCoordinator?.invalidatePending(dispatch);
      dispatch({ type: 'APPLY_IMAGE_CROP', crop, aspectPreset });
    },
    [generationCoordinator, dispatch],
  );
  const setZoom = useCallback(
    (zoom: number) => dispatch({ type: 'SET_VIEWPORT_ZOOM', zoom }),
    [dispatch],
  );
  const panViewport = useCallback(
    (dx: number, dy: number) => dispatch({ type: 'PAN_VIEWPORT', dx, dy }),
    [dispatch],
  );
  const resetViewportFit = useCallback(() => dispatch({ type: 'RESET_VIEWPORT_FIT' }), [dispatch]);
  const openExportDialog = useCallback(
    (open: boolean) => dispatch({ type: 'OPEN_EXPORT_DIALOG', open }),
    [dispatch],
  );
  const setExportFormat = useCallback(
    (format: ExportFormat) => dispatch({ type: 'SET_EXPORT_FORMAT', format }),
    [dispatch],
  );
  const updateExportDraft = useCallback(
    (patch: Partial<ExportDraftSettings>) => dispatch({ type: 'UPDATE_EXPORT_DRAFT', patch }),
    [dispatch],
  );
  const submitExportRequest = useCallback(
    () => dispatch({ type: 'SUBMIT_EXPORT_REQUEST' }),
    [dispatch],
  );

  const exportPhase7Config = useCallback((): Phase7Config => {
    return phase7StateToConfig(state.phase7);
  }, [state.phase7]);

  const importPhase7Config = useCallback(
    (text: string): { readonly ok: boolean; readonly error?: string } => {
      const parsed = parsePhase7ConfigJson(text);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      // atomic: validate fully before dispatch; existing config preserved on failure
      dispatch({ type: 'IMPORT_PHASE7_CONFIG', config: parsed.value });
      return { ok: true };
    },
    [dispatch],
  );
  const requestGeneration = useCallback(() => {
    const { image, config, phase7 } = state;
    if (image && validateCharacterSource(config.characterSource, config.preserveWordSpaces).valid) {
      animationController?.pause();
    }
    if (generationCoordinator && image) {
      let effectiveSeed = config.seed;
      if (!phase7.seedLocked) {
        effectiveSeed = randomizeSeedFn();
        dispatch({ type: 'SET_SEED', value: effectiveSeed });
      }
      void generationCoordinator.startGeneration({
        image,
        config: {
          ...config,
          seed: effectiveSeed,
          edgeAlignmentStrength: phase7.edgeAlignmentStrength,
        } as typeof config & { readonly edgeAlignmentStrength: number },
        dispatch,
      });
      return;
    }
    dispatch({ type: 'REQUEST_GENERATION' });
  }, [generationCoordinator, animationController, state, dispatch]);

  const cancelGeneration = useCallback(() => {
    void generationCoordinator?.cancelActiveGeneration(dispatch);
  }, [generationCoordinator, dispatch]);

  const dismissGenerationNotice = useCallback(
    () => dispatch({ type: 'DISMISS_GENERATION_NOTICE' }),
    [dispatch],
  );
  const setRendererState = useCallback(
    (renderer: StudioRendererState) => dispatch({ type: 'SET_RENDERER_STATE', renderer }),
    [dispatch],
  );
  const playAnimation = useCallback(() => {
    if (!playbackEnabled) {
      return;
    }
    animationController?.play();
  }, [animationController, playbackEnabled]);
  const pauseAnimation = useCallback(() => {
    if (!playbackEnabled) {
      return;
    }
    animationController?.pause();
  }, [animationController, playbackEnabled]);
  const restartAnimation = useCallback(() => {
    if (!playbackEnabled) {
      return;
    }
    animationController?.replay();
  }, [animationController, playbackEnabled]);
  const seekAnimation = useCallback(
    (timeMs: number) => {
      if (!playbackEnabled) {
        return;
      }
      animationController?.seek(timeMs);
    },
    [animationController, playbackEnabled],
  );
  const setAnimationSpeed = useCallback(
    (speed: number) => {
      if (!playbackEnabled) {
        return;
      }
      animationController?.setSpeed(speed);
    },
    [animationController, playbackEnabled],
  );
  const setAnimationStyle = useCallback(
    (style: AnimationStyle) => {
      dispatch({ type: 'SET_ANIMATION_STYLE', style });
    },
    [dispatch],
  );
  const resetDefaults = useCallback(() => {
    generationCoordinator?.invalidatePending(dispatch);
    animationController?.reset();
    dispatch({ type: 'RESET_STUDIO_DEFAULTS' });
  }, [generationCoordinator, animationController, dispatch]);

  return {
    state,
    dispatch,
    setCharacterSourceMode,
    setCharacterSourceText,
    setPreserveWordSpaces,
    setFontFamily,
    setFontWeight,
    setFontPreset,
    setMinGlyphSize,
    setMaxGlyphSize,
    setSpacingFactor,
    setAlignToEdges,
    setEdgeAlignmentStrength,
    setSubjectFocusBias,
    addFocusRegion,
    updateFocusRegion,
    removeFocusRegion,
    clearFocusRegions,
    runFaceDetection,
    cancelFaceDetection,
    setFaceAwareEnabled,
    clearFaceDetections,
    setColorVibrance,
    setShadowInkFloor,
    setExposureEV,
    setBackgroundFillBias,
    setBackgroundColor,
    setBackgroundResidualStrength,
    setSeed,
    setSeedLocked,
    randomizeSeed,
    setLiveAutoUpdate,
    exportPhase7Config,
    importPhase7Config,
    setQualityTier,
    openCropEditor,
    applyCrop,
    setZoom,
    panViewport,
    resetViewportFit,
    openExportDialog,
    setExportFormat,
    updateExportDraft,
    submitExportRequest,
    requestGeneration,
    cancelGeneration,
    dismissGenerationNotice,
    setRendererState,
    playAnimation,
    pauseAnimation,
    restartAnimation,
    seekAnimation,
    setAnimationSpeed,
    setAnimationStyle,
    resetDefaults,
  };
}
