import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { ParticleAnimationController } from '../engine/animation/particleAnimationController';
import { createGenerationCoordinator } from '../engine/portrait/generationCoordinator';
import { StudioContext } from '../hooks/useStudioContext';
import { createInitialStudioState, validateCharacterSource } from '../state/studioConfig';
import { studioReducer } from '../state/studioReducer';
import { createUploadCoordinator } from '../state/uploadCoordinator';

const LIVE_UPDATE_DEBOUNCE_MS = 450;

export interface StudioProviderProps {
  readonly children: ReactNode;
}

export function StudioProvider({ children }: StudioProviderProps) {
  const [state, dispatch] = useReducer(studioReducer, undefined, createInitialStudioState);
  const [uploadCoordinator] = useState(() => createUploadCoordinator());
  const [generationCoordinator] = useState(() => createGenerationCoordinator());
  const [animationController, setAnimationController] = useState(
    () => new ParticleAnimationController(),
  );
  const committedObjectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (animationController.getState() === 'DISPOSED') {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) {
          setAnimationController(new ParticleAnimationController());
        }
      });
      return () => {
        cancelled = true;
      };
    }

    uploadCoordinator.activate();
    generationCoordinator.activate();

    let lastTelemetryDispatchMs = 0;
    let lastTelemetrySnapshot: import('../types/contracts').AnimationTelemetry | null = null;
    const UI_TELEMETRY_MIN_INTERVAL_MS = 66;

    const unsubscribeAnimation = animationController.subscribeTelemetry((telemetry) => {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const stateOrStageChanged =
        !lastTelemetrySnapshot ||
        lastTelemetrySnapshot.controllerState !== telemetry.controllerState ||
        lastTelemetrySnapshot.userPlaybackIntent !== telemetry.userPlaybackIntent ||
        lastTelemetrySnapshot.visibilitySuspended !== telemetry.visibilitySuspended ||
        lastTelemetrySnapshot.pipelineStatus !== telemetry.pipelineStatus ||
        lastTelemetrySnapshot.stage !== telemetry.stage ||
        lastTelemetrySnapshot.speed !== telemetry.speed ||
        lastTelemetrySnapshot.particleCount !== telemetry.particleCount ||
        lastTelemetrySnapshot.activeTier !== telemetry.activeTier ||
        telemetry.controllerState !== 'PLAYING';

      if (!stateOrStageChanged && nowMs - lastTelemetryDispatchMs < UI_TELEMETRY_MIN_INTERVAL_MS) {
        return;
      }

      lastTelemetryDispatchMs = nowMs;
      lastTelemetrySnapshot = telemetry;
      dispatch({ type: 'SYNC_ANIMATION_TELEMETRY', telemetry });
    });

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined') {
        animationController.setVisibility(document.visibilityState !== 'hidden');
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      unsubscribeAnimation();
      animationController.dispose();
      uploadCoordinator.dispose();
      void generationCoordinator.dispose();
    };
  }, [uploadCoordinator, generationCoordinator, animationController]);

  useEffect(() => {
    const prevUrl = committedObjectUrlRef.current;
    const nextUrl = state.image?.objectUrl ?? null;

    if (prevUrl && prevUrl !== nextUrl) {
      URL.revokeObjectURL(prevUrl);
    }
    committedObjectUrlRef.current = nextUrl;
  }, [state.image?.objectUrl]);

  // Debounced auto-regeneration when Phase 7 typography/color/layout parameters change on an active portrait.
  // Clears automatically if the user triggers manual regeneration, cancels, uploads a new image, or edits again.
  const {
    image: activeImage,
    generation: activeGeneration,
    ui: activeUi,
    renderer: activeRenderer,
    config: activeConfig,
    phase7: activePhase7,
  } = state;

  useEffect(() => {
    const composition = activeGeneration.composition;
    if (
      !activeImage ||
      !composition ||
      !activeUi.liveAutoUpdate ||
      !activeGeneration.staleSinceEdit ||
      activeRenderer.pipelineStatus === 'DISPOSED' ||
      activeRenderer.pipelineStatus === 'ERROR'
    ) {
      return;
    }

    const sourceCheck = validateCharacterSource(
      activeConfig.characterSource,
      activeConfig.preserveWordSpaces,
    );
    if (!sourceCheck.valid) {
      return;
    }

    const timerId = setTimeout(() => {
      animationController.pause();
      void generationCoordinator.startGeneration({
        image: activeImage,
        config: {
          ...activeConfig,
          edgeAlignmentStrength: activePhase7.edgeAlignmentStrength,
        } as typeof activeConfig & { readonly edgeAlignmentStrength: number },
        dispatch,
      });
    }, LIVE_UPDATE_DEBOUNCE_MS);

    return () => {
      clearTimeout(timerId);
    };
  }, [
    activeImage,
    activeGeneration.composition,
    activeGeneration.staleSinceEdit,
    activeUi.liveAutoUpdate,
    activeRenderer.pipelineStatus,
    activeConfig,
    activePhase7.edgeAlignmentStrength,
    animationController,
    generationCoordinator,
  ]);

  useEffect(() => {
    return () => {
      if (committedObjectUrlRef.current) {
        URL.revokeObjectURL(committedObjectUrlRef.current);
        committedObjectUrlRef.current = null;
      }
    };
  }, []);

  return (
    <StudioContext.Provider
      value={{ state, dispatch, uploadCoordinator, generationCoordinator, animationController }}
    >
      {children}
    </StudioContext.Provider>
  );
}
