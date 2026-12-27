import type { FramePerformanceSnapshot } from './framePerformanceMonitor';

export type AdaptiveDegradationLevel = 0 | 1 | 2 | 3;

/** Approved Phase 6 lower bound for adaptiveDprScale (range [0.65..1.0]). */
export const MIN_ADAPTIVE_DPR_SCALE = 0.65 as const;

export interface AdaptiveQualityState {
  readonly level: AdaptiveDegradationLevel;
  readonly dprScale: number;
  readonly finishingGlowAllowed: boolean;
  readonly isDegraded: boolean;
  readonly reason: string | null;
  readonly degradationCount: number;
  readonly recoveryCount: number;
}

export interface AdaptiveQualityOptions {
  readonly degradeEmaFrameMsThreshold?: number | undefined;
  readonly degradeP95FrameMsThreshold?: number | undefined;
  readonly recoverEmaFrameMsThreshold?: number | undefined;
  readonly recoverP95FrameMsThreshold?: number | undefined;
  readonly minSamplesBeforeDegrade?: number | undefined;
  readonly minSamplesBeforeRecover?: number | undefined;
  readonly degradeCooldownMs?: number | undefined;
  readonly recoverCooldownMs?: number | undefined;
}

const LEVEL_DPR_SCALE: Readonly<Record<AdaptiveDegradationLevel, number>> = {
  0: 1.0,
  1: 1.0,
  2: 0.75,
  3: MIN_ADAPTIVE_DPR_SCALE,
} as const;

/**
 * Hysteresis-driven adaptive DPR & finishing-FX scaler.
 * Downscales finishing glow first (level 1), then DPR scale (0.75 at level 2, 0.65 at level 3),
 * without altering selected tier labels or dropping settled portrait targets.
 */
export class AdaptiveQualityController {
  private readonly degradeEmaThreshold: number;
  private readonly degradeP95Threshold: number;
  private readonly recoverEmaThreshold: number;
  private readonly recoverP95Threshold: number;
  private readonly minSamplesBeforeDegrade: number;
  private readonly minSamplesBeforeRecover: number;
  private readonly degradeCooldownMs: number;
  private readonly recoverCooldownMs: number;

  private level: AdaptiveDegradationLevel = 0;
  private degradationCount = 0;
  private recoveryCount = 0;
  private lastTransitionMs = -Infinity;
  private sustainedSlowMs = 0;
  private sustainedFastMs = 0;
  private lastEvalMs: number | null = null;
  private reason: string | null = null;

  constructor(options: AdaptiveQualityOptions = {}) {
    this.degradeEmaThreshold = options.degradeEmaFrameMsThreshold ?? 24.0;
    this.degradeP95Threshold = options.degradeP95FrameMsThreshold ?? 28.0;
    this.recoverEmaThreshold = options.recoverEmaFrameMsThreshold ?? 17.8;
    this.recoverP95Threshold = options.recoverP95FrameMsThreshold ?? 20.0;
    this.minSamplesBeforeDegrade = Math.max(6, options.minSamplesBeforeDegrade ?? 12);
    this.minSamplesBeforeRecover = Math.max(12, options.minSamplesBeforeRecover ?? 30);
    this.degradeCooldownMs = Math.max(200, options.degradeCooldownMs ?? 650);
    this.recoverCooldownMs = Math.max(600, options.recoverCooldownMs ?? 2400);
  }

  getState(): AdaptiveQualityState {
    return {
      level: this.level,
      dprScale: LEVEL_DPR_SCALE[this.level],
      finishingGlowAllowed: this.level === 0,
      isDegraded: this.level > 0,
      reason: this.reason,
      degradationCount: this.degradationCount,
      recoveryCount: this.recoveryCount,
    };
  }

  reset(): AdaptiveQualityState {
    this.level = 0;
    this.lastTransitionMs = -Infinity;
    this.sustainedSlowMs = 0;
    this.sustainedFastMs = 0;
    this.lastEvalMs = null;
    this.reason = null;
    return this.getState();
  }

  /**
   * Restores full native DPR cleanly once animation settles (`COMPLETED` or `READY` at rest)
   * so final static portrait quality never stays downscaled, while preserving session degradation counts.
   */
  restoreRestResolution(): AdaptiveQualityState {
    if (this.level !== 0) {
      this.level = 0;
      this.recoveryCount += 1;
      this.sustainedSlowMs = 0;
      this.sustainedFastMs = 0;
      this.reason = null;
    }
    return this.getState();
  }

  evaluate(
    snapshot: FramePerformanceSnapshot,
    nowMs: number,
    isActivelyPlaying: boolean,
  ): AdaptiveQualityState {
    if (!isActivelyPlaying || snapshot.sampleCount < this.minSamplesBeforeDegrade) {
      this.lastEvalMs = nowMs;
      return this.getState();
    }

    const dt =
      this.lastEvalMs !== null && nowMs >= this.lastEvalMs
        ? Math.min(500, nowMs - this.lastEvalMs)
        : 0;
    this.lastEvalMs = nowMs;

    const isSlow =
      snapshot.emaFrameMs > this.degradeEmaThreshold ||
      snapshot.p95FrameMs > this.degradeP95Threshold;

    const isFast =
      snapshot.sampleCount >= this.minSamplesBeforeRecover &&
      snapshot.emaFrameMs > 0 &&
      snapshot.emaFrameMs <= this.recoverEmaThreshold &&
      snapshot.p95FrameMs <= this.recoverP95Threshold;

    if (isSlow) {
      this.sustainedSlowMs += dt;
      this.sustainedFastMs = 0;
      if (
        this.level < 3 &&
        this.sustainedSlowMs >= 350 &&
        nowMs - this.lastTransitionMs >= this.degradeCooldownMs
      ) {
        this.level = (this.level + 1) as AdaptiveDegradationLevel;
        this.degradationCount += 1;
        this.lastTransitionMs = nowMs;
        this.sustainedSlowMs = 0;
        this.reason =
          this.level === 1
            ? `Adaptive quality paused finishing glow (${snapshot.emaFrameMs.toFixed(1)}ms EMA)`
            : `Adaptive quality scaled DPR to ${LEVEL_DPR_SCALE[this.level]}× (${snapshot.emaFrameMs.toFixed(1)}ms EMA)`;
      }
    } else if (isFast) {
      this.sustainedFastMs += dt;
      this.sustainedSlowMs = 0;
      if (
        this.level > 0 &&
        this.sustainedFastMs >= 1200 &&
        nowMs - this.lastTransitionMs >= this.recoverCooldownMs
      ) {
        this.level = (this.level - 1) as AdaptiveDegradationLevel;
        this.recoveryCount += 1;
        this.lastTransitionMs = nowMs;
        this.sustainedFastMs = 0;
        this.reason =
          this.level === 0
            ? null
            : `Adaptive quality stepped DPR back to ${LEVEL_DPR_SCALE[this.level]}×`;
      }
    } else {
      this.sustainedSlowMs = Math.max(0, this.sustainedSlowMs - dt * 0.5);
      this.sustainedFastMs = Math.max(0, this.sustainedFastMs - dt * 0.5);
    }

    return this.getState();
  }
}
