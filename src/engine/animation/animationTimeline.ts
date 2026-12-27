import {
  CANONICAL_ANIMATION_DURATION_MS,
  CANONICAL_STAGE_BOUNDARIES_MS,
  type AnimationStage,
} from '../../types/contracts';
import type { AnimationStageDescriptor } from './animationTypes';

export { CANONICAL_ANIMATION_DURATION_MS, CANONICAL_STAGE_BOUNDARIES_MS };

export const MIN_PLAYBACK_SPEED = 0.25 as const;
export const MAX_PLAYBACK_SPEED = 4.0 as const;

export const FINISHING_STAGE_DURATION_MS =
  CANONICAL_STAGE_BOUNDARIES_MS.COMPLETED - CANONICAL_STAGE_BOUNDARIES_MS.FINISHING_EFFECT_START;

export const FINISHING_SWEEP_MIN_DIAG = -0.85 as const;
export const FINISHING_SWEEP_MAX_DIAG = 0.85 as const;
export const FINISHING_SWEEP_SIGMA = 0.16 as const;
export const FINISHING_SWEEP_AMPLITUDE = 0.28 as const;

export const CANONICAL_TIMELINE_STAGES: readonly AnimationStageDescriptor[] = [
  {
    stage: 'EMERGENCE',
    label: 'Emergence',
    shortLabel: 'Emerge',
    startMs: CANONICAL_STAGE_BOUNDARIES_MS.EMERGENCE_START,
    endMs: CANONICAL_STAGE_BOUNDARIES_MS.INWARD_FLIGHT_START,
  },
  {
    stage: 'INWARD_FLIGHT',
    label: 'Inward Flight',
    shortLabel: 'Flight',
    startMs: CANONICAL_STAGE_BOUNDARIES_MS.INWARD_FLIGHT_START,
    endMs: CANONICAL_STAGE_BOUNDARIES_MS.PORTRAIT_FORMATION_START,
  },
  {
    stage: 'PORTRAIT_FORMATION',
    label: 'Formation',
    shortLabel: 'Form',
    startMs: CANONICAL_STAGE_BOUNDARIES_MS.PORTRAIT_FORMATION_START,
    endMs: CANONICAL_STAGE_BOUNDARIES_MS.DETAIL_REFINEMENT_START,
  },
  {
    stage: 'DETAIL_REFINEMENT',
    label: 'Refinement',
    shortLabel: 'Refine',
    startMs: CANONICAL_STAGE_BOUNDARIES_MS.DETAIL_REFINEMENT_START,
    endMs: CANONICAL_STAGE_BOUNDARIES_MS.COLOR_STABILIZATION_START,
  },
  {
    stage: 'COLOR_STABILIZATION',
    label: 'Color Sync',
    shortLabel: 'Color',
    startMs: CANONICAL_STAGE_BOUNDARIES_MS.COLOR_STABILIZATION_START,
    endMs: CANONICAL_STAGE_BOUNDARIES_MS.FINISHING_EFFECT_START,
  },
  {
    stage: 'FINISHING_EFFECT',
    label: 'Finishing',
    shortLabel: 'Finish',
    startMs: CANONICAL_STAGE_BOUNDARIES_MS.FINISHING_EFFECT_START,
    endMs: CANONICAL_STAGE_BOUNDARIES_MS.COMPLETED,
  },
] as const;

export function clampAnimationTimeMs(timeMs: number): number {
  if (!Number.isFinite(timeMs) || timeMs <= 0) {
    return 0;
  }
  if (timeMs >= CANONICAL_ANIMATION_DURATION_MS) {
    return CANONICAL_ANIMATION_DURATION_MS;
  }
  return timeMs;
}

export function clampNormalizedProgress(progress: number): number {
  if (!Number.isFinite(progress) || progress <= 0) {
    return 0;
  }
  if (progress >= 1) {
    return 1;
  }
  return progress;
}

export function clampPlaybackSpeed(speed: number): number {
  if (!Number.isFinite(speed)) {
    return 1.0;
  }
  return Math.min(MAX_PLAYBACK_SPEED, Math.max(MIN_PLAYBACK_SPEED, speed));
}

export function getAnimationStageAtTime(timeMs: number): AnimationStage {
  const t = clampAnimationTimeMs(timeMs);
  if (t <= CANONICAL_STAGE_BOUNDARIES_MS.EMPTY) {
    return 'EMPTY';
  }
  if (t < CANONICAL_STAGE_BOUNDARIES_MS.INWARD_FLIGHT_START) {
    return 'EMERGENCE';
  }
  if (t < CANONICAL_STAGE_BOUNDARIES_MS.PORTRAIT_FORMATION_START) {
    return 'INWARD_FLIGHT';
  }
  if (t < CANONICAL_STAGE_BOUNDARIES_MS.DETAIL_REFINEMENT_START) {
    return 'PORTRAIT_FORMATION';
  }
  if (t < CANONICAL_STAGE_BOUNDARIES_MS.COLOR_STABILIZATION_START) {
    return 'DETAIL_REFINEMENT';
  }
  if (t < CANONICAL_STAGE_BOUNDARIES_MS.FINISHING_EFFECT_START) {
    return 'COLOR_STABILIZATION';
  }
  if (t < CANONICAL_STAGE_BOUNDARIES_MS.COMPLETED) {
    return 'FINISHING_EFFECT';
  }
  return 'COMPLETED';
}

export function formatAnimationStageLabel(stage: AnimationStage): string {
  switch (stage) {
    case 'EMPTY':
      return 'Ready';
    case 'EMERGENCE':
      return 'Emergence';
    case 'INWARD_FLIGHT':
      return 'Inward Flight';
    case 'PORTRAIT_FORMATION':
      return 'Portrait Formation';
    case 'DETAIL_REFINEMENT':
      return 'Detail Refinement';
    case 'COLOR_STABILIZATION':
      return 'Color Stabilization';
    case 'FINISHING_EFFECT':
      return 'Finishing Sweep';
    case 'COMPLETED':
      return 'Completed';
  }
}

/**
 * Frozen Stage 7 finishing sweep progress:
 * f = clamp((time - 5750) / 750, 0, 1)
 */
export function computeFinishingProgress(timeMs: number): number {
  const safeTime = clampAnimationTimeMs(timeMs);
  return clampNormalizedProgress(
    (safeTime - CANONICAL_STAGE_BOUNDARIES_MS.FINISHING_EFFECT_START) / FINISHING_STAGE_DURATION_MS,
  );
}

/**
 * Frozen Stage 7 intensity function:
 * I(f) = sin(pi * f), strictly 0 at f=0 and f=1 (zero residual at 6500ms).
 */
export function computeFinishingIntensity(timeMs: number): number {
  const f = computeFinishingProgress(timeMs);
  if (f <= 0 || f >= 1) {
    return 0;
  }
  return Math.sin(Math.PI * f);
}

export function computeFinishingSweepOffset(finishingProgress: number): number {
  const f = clampNormalizedProgress(finishingProgress);
  return FINISHING_SWEEP_MIN_DIAG + f * (FINISHING_SWEEP_MAX_DIAG - FINISHING_SWEEP_MIN_DIAG);
}

export const TIMELINE_KEYBOARD_STEP_MS = 100;
export const TIMELINE_KEYBOARD_FINE_STEP_MS = 25;
export const TIMELINE_KEYBOARD_PAGE_STEP_MS = 500;

export function computeTimelineKeyboardSeekMs(
  currentMs: number,
  key: string,
  shiftKey = false,
): number | null {
  const step = shiftKey ? TIMELINE_KEYBOARD_FINE_STEP_MS : TIMELINE_KEYBOARD_STEP_MS;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return clampAnimationTimeMs(currentMs + step);
    case 'ArrowLeft':
    case 'ArrowDown':
      return clampAnimationTimeMs(currentMs - step);
    case 'PageUp':
      return clampAnimationTimeMs(currentMs + TIMELINE_KEYBOARD_PAGE_STEP_MS);
    case 'PageDown':
      return clampAnimationTimeMs(currentMs - TIMELINE_KEYBOARD_PAGE_STEP_MS);
    case 'Home':
      return 0;
    case 'End':
      return CANONICAL_ANIMATION_DURATION_MS;
    default:
      return null;
  }
}
