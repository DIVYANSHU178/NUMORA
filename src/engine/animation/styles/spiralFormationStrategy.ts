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

const SPIRAL_ARM_COUNT = 3;

export interface SpiralFormationState {
  readonly chirality: 1 | -1;
}

/**
 * Spiral Formation strategy:
 * Glyphs spawn outside viewport along multi-arm outer spiral angles and sweep around
 * an offset tangential orbit arc into their targets—never funneling through (0, 0).
 */
export const spiralFormationStrategy: AnimationStyleStrategy<SpiralFormationState> = {
  id: 'SPIRAL_FORMATION',

  createState(ctx: PreparedStyleContext): SpiralFormationState {
    const dir = deterministicUnitFloat(ctx.seed, 0, 0x51a7b119) >= 0.5 ? 1 : -1;
    return { chirality: dir };
  },

  computeTargetTrajectory(
    target: CharacterTarget,
    index: number,
    ctx: PreparedStyleContext,
    state: SpiralFormationState,
  ): ParticleTrajectoryParams {
    const rArm = deterministicUnitFloat(ctx.seed, index, 0x45d9f3b1);
    const rAngleJitter = deterministicUnitFloat(ctx.seed, index, 0x27d4eb2f);
    const rDepth = deterministicUnitFloat(ctx.seed, index, 0x165667b1);
    const rArc = deterministicUnitFloat(ctx.seed, index, 0x9e3779b9);
    const rRot = deterministicUnitFloat(ctx.seed, index, 0xc2b2ae35);
    const rScale = deterministicUnitFloat(ctx.seed, index, 0x85ebca6b);
    const rTint = deterministicUnitFloat(ctx.seed, index, 0x6c8e9cf5);

    const rTarget = Math.hypot(target.targetX, target.targetY);
    const radialNorm = clampFinite(rTarget / ctx.halfDiagonal, 0, 1);

    // Deterministic azimuth fallback for near-origin targets so no glyph points through (0,0)
    const fallbackAngle =
      (index % SPIRAL_ARM_COUNT) * ((Math.PI * 2) / SPIRAL_ARM_COUNT) + rArm * 0.4;
    const thetaTarget = rTarget > 1e-4 ? Math.atan2(target.targetY, target.targetX) : fallbackAngle;

    // Multi-arm angular wind-up scales gracefully with inverse radius to maintain wide sweeping arms
    const armIndex = Math.floor(rArm * SPIRAL_ARM_COUNT) % SPIRAL_ARM_COUNT;
    const armSpread = (armIndex - 1) * 0.14;
    const angularWind =
      state.chirality * (0.85 + 0.55 * (1 - radialNorm) + armSpread) + (rAngleJitter - 0.5) * 0.18;
    const thetaSpawn = thetaTarget + angularWind;

    const dirX = Math.cos(thetaSpawn);
    const dirY = Math.sin(thetaSpawn);
    const minDist = rayViewportEdgeClearance(
      dirX,
      dirY,
      ctx.viewportBounds.halfWidth,
      ctx.viewportBounds.halfHeight,
      ctx.baseClearance,
    );
    const rSpawn = minDist + 0.06 + 0.3 * rDepth;
    const spawnX = dirX * rSpawn;
    const spawnY = dirY * rSpawn;

    // Tangential orbital control arc keeps glyphs sweeping cleanly outside portrait center
    const thetaControl = thetaTarget + angularWind * (0.46 + 0.08 * rArc);
    const minControlOrbit = Math.max(rTarget + 0.12, 0.24);
    const rControl = clampFinite(
      Math.max(minControlOrbit, 0.62 * rSpawn),
      minControlOrbit,
      rSpawn * 1.05,
    );
    const controlX = Math.cos(thetaControl) * rControl;
    const controlY = Math.sin(thetaControl) * rControl;

    // Cinematic progressive reveal: inner core spirals first, mid/outer tones trail around arms
    const armPhaseMs = armIndex * 220;
    const priorityMs = target.priority <= 0 ? 0 : target.priority === 1 ? 760 : 1480;
    const startTimeMs = clampFinite(
      armPhaseMs + radialNorm * 1150 + priorityMs + rArc * 280,
      0,
      ctx.finSafetyMaxArrivalMs - 1400,
    );
    const durationMs = 1750 + 500 * radialNorm + 220 * rDepth;
    const timing = clampTimingWindow(startTimeMs, durationMs, ctx.finSafetyMaxArrivalMs);

    const spawnRotation = target.targetRotation + state.chirality * (0.45 + 1.05 * rRot);
    const spawnScale = mixValue(0.65, 1.18, rScale);

    const tintLift = 0.2 + 0.18 * rTint;
    const tintR = clampFinite(
      target.colorR * 0.68 + tintLift * (armIndex === 0 ? 1.1 : 0.7),
      0.06,
      0.98,
    );
    const tintG = clampFinite(
      target.colorG * 0.68 + tintLift * (armIndex === 1 ? 1.1 : 0.85),
      0.06,
      0.98,
    );
    const tintB = clampFinite(
      target.colorB * 0.72 + tintLift * (armIndex === 2 ? 1.2 : 0.95),
      0.06,
      0.98,
    );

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
