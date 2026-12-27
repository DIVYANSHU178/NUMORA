import type { CharacterTarget } from '../../../types/contracts';
import type { ParticleTrajectoryParams } from '../animationTypes';
import type { AnimationStyleStrategy, PreparedStyleContext } from '../animationStyles';
import {
  clampFinite,
  clampTimingWindow,
  deterministicUnitFloat,
  enforceOutsideViewportSpawn,
  mixValue,
} from './strategyHelpers';

const DIGITAL_RAIN_COLUMNS = 28;

export interface DigitalRainState {
  readonly columnDelaysMs: Float32Array;
  readonly widthNorm: number;
  readonly heightNorm: number;
}

/**
 * Digital Rain strategy:
 * Glyphs spawn strictly above the visible top edge along seeded vertical rain columns,
 * fall down gentle stream-aligned Bézier lanes, and converge crisply onto targets.
 */
export const digitalRainStrategy: AnimationStyleStrategy<DigitalRainState> = {
  id: 'DIGITAL_RAIN',

  createState(ctx: PreparedStyleContext): DigitalRainState {
    const columnDelaysMs = new Float32Array(DIGITAL_RAIN_COLUMNS);
    for (let col = 0; col < DIGITAL_RAIN_COLUMNS; col += 1) {
      const rCol = deterministicUnitFloat(ctx.seed, col, 0x12345671);
      // Stagger columns non-uniformly so faces emerge through organic asynchronous streams
      columnDelaysMs[col] = 2100 * rCol + (col % 3) * 140;
    }
    return {
      columnDelaysMs,
      widthNorm: Math.max(1e-4, ctx.viewportBounds.widthNorm),
      heightNorm: Math.max(1e-4, ctx.viewportBounds.heightNorm),
    };
  },

  computeTargetTrajectory(
    target: CharacterTarget,
    index: number,
    ctx: PreparedStyleContext,
    state: DigitalRainState,
  ): ParticleTrajectoryParams {
    const rLane = deterministicUnitFloat(ctx.seed, index, 0x243f6a88);
    const rDepth = deterministicUnitFloat(ctx.seed, index, 0x85a308d3);
    const rSway = deterministicUnitFloat(ctx.seed, index, 0x13198a2e);
    const rDur = deterministicUnitFloat(ctx.seed, index, 0x03707344);
    const rRot = deterministicUnitFloat(ctx.seed, index, 0xa4093822);
    const rScale = deterministicUnitFloat(ctx.seed, index, 0x299f31d0);
    const rTint = deterministicUnitFloat(ctx.seed, index, 0x082efa98);

    const colNorm = clampFinite(
      (target.targetX + 0.5 * state.widthNorm) / state.widthNorm,
      0,
      0.9999,
    );
    const colIndex = Math.floor(colNorm * DIGITAL_RAIN_COLUMNS);
    const colCenterX = ((colIndex + 0.5) / DIGITAL_RAIN_COLUMNS - 0.5) * state.widthNorm;

    // Spawn strictly above the top viewport boundary aligned closely to vertical column lane
    const spawnX = mixValue(colCenterX, target.targetX, 0.65) + (rLane - 0.5) * 0.045;
    const spawnY = -(ctx.viewportBounds.halfHeight + ctx.baseClearance + 0.04 + 0.28 * rDepth);

    // Subtle vertical rain curve gently funnels into final target X
    const swaySign = colIndex % 2 === 0 ? 1 : -1;
    const controlX = mixValue(spawnX, target.targetX, 0.55) + swaySign * (0.015 + 0.025 * rSway);
    const controlY = mixValue(spawnY, target.targetY, 0.52);

    // Top targets & P0 core targets land in leading drops; P1/P2 shade subsequent drops cleanly
    const yNorm = clampFinite((target.targetY + 0.5 * state.heightNorm) / state.heightNorm, 0, 1);
    const priorityDelayMs = target.priority <= 0 ? 0 : target.priority === 1 ? 680 : 1280;
    const colStartMs = state.columnDelaysMs[colIndex] ?? 0;
    const startTimeMs = clampFinite(
      colStartMs * 0.65 + yNorm * 950 + priorityDelayMs + rLane * 240,
      0,
      ctx.finSafetyMaxArrivalMs - 1100,
    );
    const durationMs = 1350 + 550 * rDur + (1 - yNorm) * 250;

    const timing = clampTimingWindow(startTimeMs, durationMs, ctx.finSafetyMaxArrivalMs);

    const spawnRotation = target.targetRotation + (rRot - 0.5) * 0.34;
    const spawnScale = mixValue(0.76, 1.08, rScale);

    // Subtle digital emerald/cyan rain shimmer transitioning smoothly to canonical target RGB
    const tintR = clampFinite(target.colorR * 0.55 + 0.14 * rTint, 0.05, 0.96);
    const tintG = clampFinite(target.colorG * 0.65 + 0.32 + 0.16 * rTint, 0.08, 0.98);
    const tintB = clampFinite(target.colorB * 0.65 + 0.22 + 0.18 * rTint, 0.06, 0.98);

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
