import type {
  CharacterTarget,
  GlyphAtlas,
  PortraitComposition,
  QualityTier,
} from '../../types/contracts';
import type { CanonicalViewportBounds, ParticleTrajectoryParams } from './animationTypes';

export type AnimationStyle =
  | 'PARTICLE_ASSEMBLY'
  | 'DIGITAL_RAIN'
  | 'SPIRAL_FORMATION'
  | 'EXPLOSION_CONVERGENCE'
  | 'SEQUENTIAL_DRAWING'
  | 'WAVE_FORMATION';

export const DEFAULT_ANIMATION_STYLE: AnimationStyle = 'PARTICLE_ASSEMBLY';

export const ANIMATION_STYLES: readonly AnimationStyle[] = [
  'PARTICLE_ASSEMBLY',
  'DIGITAL_RAIN',
  'SPIRAL_FORMATION',
  'EXPLOSION_CONVERGENCE',
  'SEQUENTIAL_DRAWING',
  'WAVE_FORMATION',
] as const;

export interface AnimationStyleMetadata {
  readonly id: AnimationStyle;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly isDefault?: boolean | undefined;
}

export const ANIMATION_STYLE_METADATA: readonly AnimationStyleMetadata[] = [
  {
    id: 'PARTICLE_ASSEMBLY',
    label: 'Particle Assembly',
    shortLabel: 'Assembly',
    description: 'Signature curved orbital streams converging from beyond all viewport edges.',
    isDefault: true,
  },
  {
    id: 'DIGITAL_RAIN',
    label: 'Digital Rain',
    shortLabel: 'Rain',
    description: 'Seeded vertical rain columns descending from above into portrait features.',
  },
  {
    id: 'SPIRAL_FORMATION',
    label: 'Spiral Formation',
    shortLabel: 'Spiral',
    description: 'Multi-arm tangential spiral arcs sweeping smoothly without central pinching.',
  },
  {
    id: 'EXPLOSION_CONVERGENCE',
    label: 'Explosion Convergence',
    shortLabel: 'Convergence',
    description: 'High-energy radial slingshot bursts decelerating cleanly onto targets.',
  },
  {
    id: 'SEQUENTIAL_DRAWING',
    label: 'Sequential Drawing',
    shortLabel: 'Sequential',
    description: 'Structured contour-first serpentine sketch progression by facial priority.',
  },
  {
    id: 'WAVE_FORMATION',
    label: 'Wave Formation',
    shortLabel: 'Wave',
    description: 'Coordinated harmonic wave crests sweeping progressively across the portrait.',
  },
] as const;

export function isValidAnimationStyle(value: unknown): value is AnimationStyle {
  return typeof value === 'string' && (ANIMATION_STYLES as readonly string[]).includes(value);
}

export function getAnimationStyleMetadata(style: AnimationStyle): AnimationStyleMetadata {
  return (
    ANIMATION_STYLE_METADATA.find((entry) => entry.id === style) ?? ANIMATION_STYLE_METADATA[0]!
  );
}

export interface StyleTrajectoryGenerationInput {
  readonly composition: PortraitComposition;
  readonly atlas?: GlyphAtlas | undefined;
  readonly qualityTier: QualityTier;
  readonly viewportBounds: CanonicalViewportBounds;
}

export interface PreparedStyleContext {
  readonly seed: number;
  readonly composition: PortraitComposition;
  readonly qualityTier: QualityTier;
  readonly viewportBounds: CanonicalViewportBounds;
  readonly baseClearance: number;
  readonly maxAspectRatio: number;
  readonly halfDiagonal: number;
  readonly finSafetyMaxArrivalMs: number;
}

export interface AnimationStyleStrategy<TState = void> {
  readonly id: AnimationStyle;
  createState(ctx: PreparedStyleContext): TState;
  computeTargetTrajectory(
    target: CharacterTarget,
    index: number,
    ctx: PreparedStyleContext,
    state: TState,
  ): ParticleTrajectoryParams;
}
