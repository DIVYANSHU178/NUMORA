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

/**
 * Explosion Convergence strategy:
 * Glyphs spawn outside viewport along radially aligned scatter rays with energetic
 * high-velocity initial slingshot arcs (`easeOutQuartic` 4x entry -> 0 arrival velocity),
 * decelerating gracefully into exact targets without chaotic readability loss.
 */
export const explosionConvergenceStrategy: AnimationStyleStrategy = {
  id: 'EXPLOSION_CONVERGENCE',

  createState(): void {
    return undefined;
  },

  computeTargetTrajectory(
    target: CharacterTarget,
    index: number,
    ctx: PreparedStyleContext,
  ): ParticleTrajectoryParams {
    const rScatter = deterministicUnitFloat(ctx.seed, index, 0x7f4a7c15);
    const rDepth = deterministicUnitFloat(ctx.seed, index, 0x6a09e667);
    const rArc = deterministicUnitFloat(ctx.seed, index, 0xbb67ae85);
    const rWave = deterministicUnitFloat(ctx.seed, index, 0x3c6ef372);
    const rRot = deterministicUnitFloat(ctx.seed, index, 0xa54ff53a);
    const rScale = deterministicUnitFloat(ctx.seed, index, 0x510e527f);
    const rTint = deterministicUnitFloat(ctx.seed, index, 0x9b05688c);

    const rTarget = Math.hypot(target.targetX, target.targetY);
    const fallbackAngle = (index * 2.3999632) % (Math.PI * 2); // golden-angle radial distribution near center
    const baseAngle = rTarget > 1e-4 ? Math.atan2(target.targetY, target.targetX) : fallbackAngle;

    // Preserve clear outside-viewport origin aligned radially outward from each destination
    const radialAngle = baseAngle + (rScatter - 0.5) * 0.28;
    const dirX = Math.cos(radialAngle);
    const dirY = Math.sin(radialAngle);
    const minDist = rayViewportEdgeClearance(
      dirX,
      dirY,
      ctx.viewportBounds.halfWidth,
      ctx.viewportBounds.halfHeight,
      ctx.baseClearance,
    );
    const rSpawn = minDist + 0.04 + 0.34 * rDepth;
    const spawnX = dirX * rSpawn;
    const spawnY = dirY * rSpawn;

    // Energetic slingshot arc near entry that converges smoothly onto target
    const dx = target.targetX - spawnX;
    const dy = target.targetY - spawnY;
    const dist = Math.hypot(dx, dy);
    const perpX = dist > 1e-6 ? -dy / dist : -dirY;
    const perpY = dist > 1e-6 ? dx / dist : dirX;
    const arcSign = rArc >= 0.5 ? 1 : -1;
    const lateralKick = arcSign * (0.08 + 0.14 * rArc) * dist;

    // Bias control point toward target side so initial quartic burst shoots strongly inward then brakes smoothly
    const controlX = mixValue(spawnX, target.targetX, 0.62) + perpX * lateralKick;
    const controlY = mixValue(spawnY, target.targetY, 0.62) + perpY * lateralKick;

    const dNorm = clampFinite(rTarget / ctx.halfDiagonal, 0, 1);
    const priorityBurst = target.priority <= 0 ? 0 : target.priority === 1 ? 650 : 1250;
    const startTimeMs = clampFinite(
      priorityBurst + rWave * 1750 + (1 - dNorm) * 450,
      0,
      ctx.finSafetyMaxArrivalMs - 1150,
    );
    const durationMs = 1150 + 750 * rDepth + 250 * dNorm;
    const timing = clampTimingWindow(startTimeMs, durationMs, ctx.finSafetyMaxArrivalMs);

    // Bounded readable rotation and slight energetic zoom-in from outside edge
    const spawnRotation = target.targetRotation + arcSign * (0.35 + 0.52 * rRot);
    const spawnScale = mixValue(1.1, 1.35, rScale);

    // Warm radiant convergence flash easing into natural portrait ink
    const tintR = clampFinite(target.colorR * 0.72 + 0.28 + 0.12 * rTint, 0.08, 0.99);
    const tintG = clampFinite(target.colorG * 0.72 + 0.22 + 0.1 * rTint, 0.06, 0.98);
    const tintB = clampFinite(target.colorB * 0.78 + 0.14 + 0.08 * rTint, 0.05, 0.96);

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
