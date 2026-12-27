import type { ParticleTrajectoryParams } from '../animationTypes';
import {
  DEFAULT_ANIMATION_STYLE,
  type AnimationStyle,
  type AnimationStyleStrategy,
  type StyleTrajectoryGenerationInput,
} from '../animationStyles';
import {
  generateParticleTrajectories,
  generateParticleTrajectoriesCooperative,
} from '../particleTrajectory';
import { digitalRainStrategy } from './digitalRainStrategy';
import { explosionConvergenceStrategy } from './explosionConvergenceStrategy';
import { sequentialDrawingStrategy } from './sequentialDrawingStrategy';
import { spiralFormationStrategy } from './spiralFormationStrategy';
import { prepareSharedStyleContext } from './strategyHelpers';
import { waveFormationStrategy } from './waveFormationStrategy';

const STYLE_STRATEGIES: Readonly<
  Record<Exclude<AnimationStyle, 'PARTICLE_ASSEMBLY'>, AnimationStyleStrategy<never>>
> = {
  DIGITAL_RAIN: digitalRainStrategy as AnimationStyleStrategy<never>,
  SPIRAL_FORMATION: spiralFormationStrategy as AnimationStyleStrategy<never>,
  EXPLOSION_CONVERGENCE: explosionConvergenceStrategy as AnimationStyleStrategy<never>,
  SEQUENTIAL_DRAWING: sequentialDrawingStrategy as AnimationStyleStrategy<never>,
  WAVE_FORMATION: waveFormationStrategy as AnimationStyleStrategy<never>,
};

const STYLE_SEED_SALTS: Readonly<Record<Exclude<AnimationStyle, 'PARTICLE_ASSEMBLY'>, number>> = {
  DIGITAL_RAIN: 0x2d41e813,
  SPIRAL_FORMATION: 0x5f9a3c27,
  EXPLOSION_CONVERGENCE: 0x7c3b910f,
  SEQUENTIAL_DRAWING: 0x3a64b28d,
  WAVE_FORMATION: 0x6e814a55,
};

/**
 * Generates trajectories deterministically for any supported AnimationStyle.
 * Particle Assembly delegates directly to the untouched baseline generator.
 */
export function generateTrajectoriesForStyle(
  style: AnimationStyle = DEFAULT_ANIMATION_STYLE,
  input: StyleTrajectoryGenerationInput,
): ParticleTrajectoryParams[] {
  if (style === 'PARTICLE_ASSEMBLY') {
    return generateParticleTrajectories(input);
  }

  const strategy = STYLE_STRATEGIES[style];
  const ctx = prepareSharedStyleContext(input, STYLE_SEED_SALTS[style]);
  const state = strategy.createState(ctx);
  const targets = input.composition.targets;
  const result = new Array<ParticleTrajectoryParams>(targets.length);

  for (let i = 0; i < targets.length; i += 1) {
    result[i] = strategy.computeTargetTrajectory(targets[i]!, i, ctx, state);
  }

  return result;
}

/**
 * Cooperatively yields across macrotasks on large compositions (`30k–55k`) so switching
 * styles never creates main-thread >50ms long tasks while preserving exact determinism and abortability.
 */
export async function generateTrajectoriesForStyleCooperative(
  style: AnimationStyle = DEFAULT_ANIMATION_STYLE,
  input: StyleTrajectoryGenerationInput,
  options?: { readonly chunkSize?: number | undefined; readonly signal?: AbortSignal | undefined },
): Promise<ParticleTrajectoryParams[] | null> {
  if (options?.signal?.aborted) {
    return null;
  }

  if (style === 'PARTICLE_ASSEMBLY') {
    return generateParticleTrajectoriesCooperative(input, options);
  }

  const strategy = STYLE_STRATEGIES[style];
  const ctx = prepareSharedStyleContext(input, STYLE_SEED_SALTS[style]);
  const state = strategy.createState(ctx);
  const targets = input.composition.targets;
  const chunkSize = Math.max(500, options?.chunkSize ?? 3000);
  const result = new Array<ParticleTrajectoryParams>(targets.length);

  for (let start = 0; start < targets.length; start += chunkSize) {
    const end = Math.min(targets.length, start + chunkSize);
    for (let i = start; i < end; i += 1) {
      result[i] = strategy.computeTargetTrajectory(targets[i]!, i, ctx, state);
    }
    if (end < targets.length) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      if (options?.signal?.aborted) {
        return null;
      }
    }
  }

  return result;
}
