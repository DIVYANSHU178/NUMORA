import {
  CANONICAL_ANIMATION_DURATION_MS,
  CANONICAL_STAGE_BOUNDARIES_MS,
  type AnimationStage,
  type AnimationTelemetry,
  type ControllerState,
  type GlyphAtlas,
  type PortraitComposition,
  type QualityTier,
  type StudioPipelineStatus,
  type UserPlaybackIntent,
} from '../../types/contracts';

import type { AnimationStyle } from './animationStyles';

export {
  ANIMATION_STYLE_METADATA,
  ANIMATION_STYLES,
  DEFAULT_ANIMATION_STYLE,
  getAnimationStyleMetadata,
  isValidAnimationStyle,
  type AnimationStyle,
  type AnimationStyleMetadata,
} from './animationStyles';

export {
  CANONICAL_ANIMATION_DURATION_MS,
  CANONICAL_STAGE_BOUNDARIES_MS,
  type AnimationStage,
  type AnimationTelemetry,
  type ControllerState,
  type UserPlaybackIntent,
};

export interface CanonicalViewportBounds {
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly cssWidthPx: number;
  readonly cssHeightPx: number;
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly fitScalePx: number;
}

export interface ParticleTrajectoryParams {
  readonly targetId: number;
  readonly spawnX: number;
  readonly spawnY: number;
  readonly controlX: number;
  readonly controlY: number;
  readonly spawnRotation: number;
  readonly spawnScale: number;
  readonly spawnTintR: number;
  readonly spawnTintG: number;
  readonly spawnTintB: number;
  readonly startTimeMs: number;
  readonly durationMs: number;
}

export interface EvaluatedParticleState {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly rotation: number;
  readonly alpha: number;
  readonly colorR: number;
  readonly colorG: number;
  readonly colorB: number;
  readonly progressU: number;
  readonly finishingEnvelope: number;
}

export interface AnimationStageDescriptor {
  readonly stage: AnimationStage;
  readonly label: string;
  readonly shortLabel: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface ParticleAnimationInitializeOptions {
  readonly composition: PortraitComposition;
  readonly atlas?: GlyphAtlas | undefined;
  readonly qualityTier: QualityTier;
  readonly crispZoomLimit?: number | undefined;
  readonly viewport: {
    readonly cssWidthPx: number;
    readonly cssHeightPx: number;
  };
  readonly enableFinishingGlow?: boolean | undefined;
  readonly startAtEnd?: boolean | undefined;
  readonly speed?: number | undefined;
  readonly animationStyle?: AnimationStyle | undefined;
  readonly precomputedTrajectories?: readonly ParticleTrajectoryParams[] | undefined;
}

export interface AnimationControllerFramePayload {
  readonly elapsedMs: number;
  readonly finishingIntensity: number;
  readonly finishingSweepOffset: number;
  readonly frameDeltaMs?: number | undefined;
  readonly telemetry: AnimationTelemetry;
}

export interface AnimationRendererSink {
  setAnimationFrame: (frame: AnimationControllerFramePayload) => void;
  getPipelineStatus?: () => StudioPipelineStatus;
}
