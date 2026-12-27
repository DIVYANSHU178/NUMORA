import type { CharacterTarget } from '../../types/contracts';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  FINISHING_SWEEP_AMPLITUDE,
  FINISHING_SWEEP_SIGMA,
  clampAnimationTimeMs,
  clampNormalizedProgress,
  computeFinishingIntensity,
  computeFinishingProgress,
  computeFinishingSweepOffset,
} from './animationTimeline';
import type { EvaluatedParticleState, ParticleTrajectoryParams } from './animationTypes';

export function clampUnit(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (!Number.isFinite(span) || Math.abs(span) < 1e-8) {
    return x >= edge1 ? 1 : 0;
  }
  const t = clampUnit((x - edge0) / span);
  return t * t * (3 - 2 * t);
}

/**
 * Quartic ease-out matching GLSL shader:
 * p = 1.0 - (1.0 - u)^4
 */
export function easeOutQuartic(u: number): number {
  const safeU = clampUnit(u);
  const inv = 1 - safeU;
  return 1 - inv * inv * inv * inv;
}

export function evaluateQuadraticBezier(p0: number, p1: number, p2: number, p: number): number {
  const safeP = clampUnit(p);
  const inv = 1 - safeP;
  return inv * inv * p0 + 2 * inv * safeP * p1 + safeP * safeP * p2;
}

export function computeParticleProgress(
  elapsedMs: number,
  startTimeMs: number,
  durationMs: number,
): number {
  const safeElapsed = clampAnimationTimeMs(elapsedMs);
  if (safeElapsed >= CANONICAL_ANIMATION_DURATION_MS) {
    return 1;
  }
  const safeDuration = Number.isFinite(durationMs) && durationMs > 1e-3 ? durationMs : 1e-3;
  return clampNormalizedProgress((safeElapsed - startTimeMs) / safeDuration);
}

/**
 * Pure CPU evaluator matching the WebGL2 vertex + fragment equations 1:1.
 * Guarantees bit-exact convergence to static target state at elapsedMs >= duration or >= 6500ms.
 */
export function evaluateParticleStateAtTime(
  target: CharacterTarget,
  trajectory: ParticleTrajectoryParams,
  elapsedMs: number,
  options?: { readonly enableFinishingGlow?: boolean | undefined },
): EvaluatedParticleState {
  const safeElapsed = clampAnimationTimeMs(elapsedMs);
  const u = computeParticleProgress(safeElapsed, trajectory.startTimeMs, trajectory.durationMs);
  const p = easeOutQuartic(u);

  const x =
    u >= 1
      ? target.targetX
      : evaluateQuadraticBezier(trajectory.spawnX, trajectory.controlX, target.targetX, p);
  const y =
    u >= 1
      ? target.targetY
      : evaluateQuadraticBezier(trajectory.spawnY, trajectory.controlY, target.targetY, p);

  const scaleMix = u >= 1 ? 1 : trajectory.spawnScale + (1 - trajectory.spawnScale) * p;
  const size = Math.max(0, target.targetSize * scaleMix);

  const rotT = smoothstep(0, 0.92, u);
  const rotation =
    u >= 1
      ? target.targetRotation
      : trajectory.spawnRotation + (target.targetRotation - trajectory.spawnRotation) * rotT;

  const alpha = u >= 1 ? target.targetAlpha : target.targetAlpha * smoothstep(0, 0.25, u);

  const colorT = smoothstep(0.35, 0.98, u);
  let colorR =
    u >= 1
      ? target.colorR
      : trajectory.spawnTintR + (target.colorR - trajectory.spawnTintR) * colorT;
  let colorG =
    u >= 1
      ? target.colorG
      : trajectory.spawnTintG + (target.colorG - trajectory.spawnTintG) * colorT;
  let colorB =
    u >= 1
      ? target.colorB
      : trajectory.spawnTintB + (target.colorB - trajectory.spawnTintB) * colorT;

  let finishingEnvelope = 0;
  if (options?.enableFinishingGlow !== false) {
    const f = computeFinishingProgress(safeElapsed);
    const intensity = computeFinishingIntensity(safeElapsed);
    if (intensity > 0) {
      const dSweep = computeFinishingSweepOffset(f);
      const dDiag = 0.7071 * (x + y);
      const diff = dDiag - dSweep;
      const gaussian = Math.exp(
        -(diff * diff) / (2 * FINISHING_SWEEP_SIGMA * FINISHING_SWEEP_SIGMA),
      );
      finishingEnvelope = gaussian * intensity * FINISHING_SWEEP_AMPLITUDE;
      colorR = Math.min(1, colorR * (1 + finishingEnvelope) + 0.2 * finishingEnvelope);
      colorG = Math.min(1, colorG * (1 + finishingEnvelope) + 0.2 * finishingEnvelope);
      colorB = Math.min(1, colorB * (1 + finishingEnvelope) + 0.2 * finishingEnvelope);
    }
  }

  return {
    x,
    y,
    size,
    rotation,
    alpha,
    colorR,
    colorG,
    colorB,
    progressU: u,
    finishingEnvelope,
  };
}
