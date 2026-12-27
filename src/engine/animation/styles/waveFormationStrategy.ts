import type { CharacterTarget } from '../../../types/contracts';
import type { ParticleTrajectoryParams } from '../animationTypes';
import type { AnimationStyleStrategy, PreparedStyleContext } from '../animationStyles';
import {
  clampFinite,
  clampTimingWindow,
  deterministicUnitFloat,
  enforceOutsideViewportSpawn,
  mixValue,
  rayViewportEdgeClearance,
} from './strategyHelpers';

export interface WaveFormationState {
  readonly waveCos: number;
  readonly waveSin: number;
  readonly wavePhase: number;
  readonly spanHalfExtent: number;
}

/**
 * Wave Formation strategy:
 * Coordinated spatial wave fronts sweep gracefully across the canvas along a seeded
 * gentle wave vector while glyphs ride smooth bounded harmonic crests to their targets.
 */
export const waveFormationStrategy: AnimationStyleStrategy<WaveFormationState> = {
  id: 'WAVE_FORMATION',

  createState(ctx: PreparedStyleContext): WaveFormationState {
    const rAngle = deterministicUnitFloat(ctx.seed, 0, 0x3b8f19c5);
    const rPhase = deterministicUnitFloat(ctx.seed, 1, 0x49d2a1b3);
    // Sweeps left-to-right or right-to-left along a gentle diagonal wave front
    const flip = rAngle >= 0.5 ? 0 : Math.PI;
    const tilt = (rAngle * 2 - 1) * 0.28;
    const phi = flip + tilt;
    const waveCos = Math.cos(phi);
    const waveSin = Math.sin(phi);
    const spanHalfExtent = Math.max(
      1e-4,
      0.5 *
        (Math.abs(waveCos) * ctx.viewportBounds.widthNorm +
          Math.abs(waveSin) * ctx.viewportBounds.heightNorm),
    );
    return {
      waveCos,
      waveSin,
      wavePhase: rPhase * Math.PI * 2,
      spanHalfExtent,
    };
  },

  computeTargetTrajectory(
    target: CharacterTarget,
    index: number,
    ctx: PreparedStyleContext,
    state: WaveFormationState,
  ): ParticleTrajectoryParams {
    const rDepth = deterministicUnitFloat(ctx.seed, index, 0x517cc1b7);
    const rJitter = deterministicUnitFloat(ctx.seed, index, 0x2f6e2b1d);
    const rScale = deterministicUnitFloat(ctx.seed, index, 0x94d049bb);
    const rRot = deterministicUnitFloat(ctx.seed, index, 0xbf58476d);
    const rTint = deterministicUnitFloat(ctx.seed, index, 0xd6e8feb8);

    // Coordinate along wave sweep axis & perpendicular transverse crest axis
    const waveProj = target.targetX * state.waveCos + target.targetY * state.waveSin;
    const transProj = -target.targetX * state.waveSin + target.targetY * state.waveCos;

    const rippleShift = Math.sin(transProj * 4.5 + state.wavePhase) * 0.08;
    const waveCoord = clampFinite((waveProj / state.spanHalfExtent + 1) * 0.5 + rippleShift, 0, 1);

    // Glyphs enter from behind the trailing edge of the sweeping wave
    const entryDirX = -state.waveCos;
    const entryDirY = -state.waveSin;
    const minRayDist = rayViewportEdgeClearance(
      entryDirX,
      entryDirY,
      ctx.viewportBounds.halfWidth,
      ctx.viewportBounds.halfHeight,
      ctx.baseClearance,
    );
    const depth = minRayDist + 0.05 + 0.28 * rDepth;

    // Preserve coherent transverse stream offset along perpendicular axis without distorting viewport clearance
    const spawnX = entryDirX * depth - state.waveSin * (transProj * 0.85 + (rJitter - 0.5) * 0.05);
    const spawnY = entryDirY * depth + state.waveCos * (transProj * 0.85 + (rJitter - 0.5) * 0.05);

    // Smooth harmonic wave crest control point perpendicular to wave propagation
    const dx = target.targetX - spawnX;
    const dy = target.targetY - spawnY;
    const dist = Math.hypot(dx, dy);
    const crestPhase = waveCoord * Math.PI * 2.2 + transProj * 3.0 + state.wavePhase;
    const waveAmplitude = Math.sin(crestPhase) * 0.16 * Math.min(1.0, dist);

    const perpX = dist > 1e-6 ? -dy / dist : -state.waveSin;
    const perpY = dist > 1e-6 ? dx / dist : state.waveCos;
    const controlX = mixValue(spawnX, target.targetX, 0.5) + perpX * waveAmplitude;
    const controlY = mixValue(spawnY, target.targetY, 0.5) + perpY * waveAmplitude;

    // Coordinated progressive wave arrival by spatial coordinate + subtle priority layer
    const priorityOffset = target.priority <= 0 ? 0 : target.priority === 1 ? 380 : 760;
    const startTimeMs = clampFinite(
      waveCoord * 2650 + priorityOffset + rJitter * 160,
      0,
      ctx.finSafetyMaxArrivalMs - 1400,
    );
    const durationMs = 1550 + 550 * rDepth + 150 * Math.abs(Math.cos(crestPhase));
    const timing = clampTimingWindow(startTimeMs, durationMs, ctx.finSafetyMaxArrivalMs);

    const spawnRotation = target.targetRotation + Math.sin(crestPhase) * 0.42 + (rRot - 0.5) * 0.22;
    const spawnScale = mixValue(0.76, 1.14, rScale);

    // Luminous oceanic teal-azure crest highlight converging cleanly into portrait palette
    const crestHighlight = 0.22 + 0.16 * rTint;
    const tintR = clampFinite(target.colorR * 0.65 + crestHighlight * 0.55, 0.06, 0.98);
    const tintG = clampFinite(target.colorG * 0.72 + crestHighlight * 0.95, 0.06, 0.98);
    const tintB = clampFinite(target.colorB * 0.78 + crestHighlight * 1.15, 0.08, 0.99);

    return enforceOutsideViewportSpawn(
      {
        targetId: target.id,
        spawnX,
        spawnY,
        controlX,
        controlY,
        spawnRotation,
        spawnScale,
        spawnTintR: tintR,
        spawnTintG: tintG,
        spawnTintB: tintB,
        startTimeMs: timing.startTimeMs,
        durationMs: timing.durationMs,
      },
      target,
      ctx.viewportBounds,
      ctx.baseClearance,
      ctx.maxAspectRatio,
    );
  },
};
