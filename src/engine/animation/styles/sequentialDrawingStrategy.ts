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

const SCAN_ROW_BANDS = 14;

export interface SequentialDrawingState {
  readonly widthNorm: number;
  readonly heightNorm: number;
}

/**
 * Sequential Drawing strategy:
 * Sketches portrait regions progressively across vertical contour bands with serpentine
 * left-to-right / right-to-left brush progression weighted cleanly by facial priority (P0 -> P1 -> P2).
 */
export const sequentialDrawingStrategy: AnimationStyleStrategy<SequentialDrawingState> = {
  id: 'SEQUENTIAL_DRAWING',

  createState(ctx: PreparedStyleContext): SequentialDrawingState {
    return {
      widthNorm: Math.max(1e-4, ctx.viewportBounds.widthNorm),
      heightNorm: Math.max(1e-4, ctx.viewportBounds.heightNorm),
    };
  },

  computeTargetTrajectory(
    target: CharacterTarget,
    index: number,
    ctx: PreparedStyleContext,
    state: SequentialDrawingState,
  ): ParticleTrajectoryParams {
    const rJitter = deterministicUnitFloat(ctx.seed, index, 0x1b873593);
    const rDepth = deterministicUnitFloat(ctx.seed, index, 0xcc9e2d51);
    const rArc = deterministicUnitFloat(ctx.seed, index, 0xe6546b64);
    const rRot = deterministicUnitFloat(ctx.seed, index, 0x85ebca77);
    const rScale = deterministicUnitFloat(ctx.seed, index, 0xc2b2ae3d);
    const rTint = deterministicUnitFloat(ctx.seed, index, 0x16566791);

    const xNorm = clampFinite((target.targetX + 0.5 * state.widthNorm) / state.widthNorm, 0, 1);
    const yNorm = clampFinite((target.targetY + 0.5 * state.heightNorm) / state.heightNorm, 0, 1);

    const rowBand = Math.floor(yNorm * (SCAN_ROW_BANDS - 0.001));
    const serpentineX = rowBand % 2 === 0 ? xNorm : 1 - xNorm;
    const strokeCursor = (rowBand + serpentineX) / SCAN_ROW_BANDS; // [0..1] progressive drawing trace

    // Enter from the stroke's side edge (left on even rows, right on odd rows) outside viewport
    const enterFromLeft = rowBand % 2 === 0;
    const edgeOffset = ctx.viewportBounds.halfWidth + ctx.baseClearance + 0.04 + 0.16 * rDepth;
    const spawnX = enterFromLeft ? -edgeOffset : edgeOffset;
    const spawnY = clampFinite(
      target.targetY - 0.08 + (rJitter - 0.5) * 0.12,
      -(ctx.viewportBounds.halfHeight + 0.15),
      ctx.viewportBounds.halfHeight + 0.15,
    );

    // Subtle pen nib curve keeping characters crisp and legible
    const dx = target.targetX - spawnX;
    const dy = target.targetY - spawnY;
    const dist = Math.hypot(dx, dy);
    const arcHeight = (enterFromLeft ? -1 : 1) * (0.04 + 0.06 * rArc) * dist;
    const controlX = mixValue(spawnX, target.targetX, 0.58);
    const controlY = mixValue(spawnY, target.targetY, 0.58) + arcHeight;

    // P0 outlines & facial landmarks sketch across [120..2950ms]; P1 details & P2 fills follow
    let bandStartMs: number;
    let bandSpanMs: number;
    let durationMs: number;

    if (target.priority <= 0) {
      bandStartMs = 120;
      bandSpanMs = 2150;
      durationMs = 680 + 220 * rArc;
    } else if (target.priority === 1) {
      bandStartMs = 1480;
      bandSpanMs = 2350;
      durationMs = 740 + 240 * rArc;
    } else {
      bandStartMs = 2750;
      bandSpanMs = 1850;
      durationMs = 780 + 250 * rArc;
    }

    const startTimeMs = clampFinite(
      bandStartMs + strokeCursor * bandSpanMs + rJitter * 110,
      0,
      ctx.finSafetyMaxArrivalMs - 700,
    );
    const timing = clampTimingWindow(startTimeMs, durationMs, ctx.finSafetyMaxArrivalMs);

    const spawnRotation = target.targetRotation + (rRot - 0.5) * 0.24;
    const spawnScale = mixValue(0.84, 1.06, rScale);

    // Soft graphite/ivory sketch highlight settling smoothly to full target color
    const tintR = clampFinite(target.colorR * 0.72 + 0.18 + 0.08 * rTint, 0.06, 0.96);
    const tintG = clampFinite(target.colorG * 0.72 + 0.17 + 0.08 * rTint, 0.06, 0.96);
    const tintB = clampFinite(target.colorB * 0.72 + 0.16 + 0.08 * rTint, 0.06, 0.96);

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
