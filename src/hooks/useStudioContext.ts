import { createContext, useContext, type Dispatch } from 'react';
import type { ParticleAnimationController } from '../engine/animation/particleAnimationController';
import type { GenerationCoordinator } from '../engine/portrait/generationCoordinator';
import type { StudioState } from '../state/studioConfig';
import type { StudioAction } from '../state/studioReducer';
import type { UploadCoordinator } from '../state/uploadCoordinator';

export interface StudioContextValue {
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
  readonly uploadCoordinator?: UploadCoordinator | undefined;
  readonly generationCoordinator?: GenerationCoordinator | undefined;
  readonly animationController?: ParticleAnimationController | undefined;
}

export const StudioContext = createContext<StudioContextValue | null>(null);

export function useStudioContext(): StudioContextValue {
  const ctx = useContext(StudioContext);
  if (!ctx) {
    throw new Error('useStudioContext must be used inside a <StudioProvider>.');
  }
  return ctx;
}
