import { describe, expect, it } from 'vitest';
import {
  AdaptiveQualityController,
  MIN_ADAPTIVE_DPR_SCALE,
  type FramePerformanceSnapshot,
} from '../../src/engine/performance';
import { computePortraitViewportTransform } from '../../src/engine/renderer/coordinates';
import { QUALITY_TIER_PROFILES } from '../../src/types/contracts';

const slowSnap: FramePerformanceSnapshot = {
  sampleCount: 30,
  totalRecordedFrames: 30,
  emaFps: 20,
  emaFrameMs: 50,
  p50FrameMs: 50,
  p95FrameMs: 60,
  p99FrameMs: 70,
  meanCpuCallbackMs: 0,
  p50CpuCallbackMs: 0,
  p95CpuCallbackMs: 0,
  cpuCallbackSampleCount: 0,
  maxFrameMs: 80,
  meanCpuDrawMs: 0.3,
  droppedFramesOver20Ms: 10,
  droppedFramesOver33Ms: 10,
  missedFrameRatio: 10 / 30,
  targetRefreshHz: 60,
  nominalFrameIntervalMs: 1000 / 60,
};

function baseTransformInput(adaptiveDprScale: number, rawDpr: number) {
  return {
    widthNorm: 1,
    heightNorm: 1,
    cssWidthPx: 1000,
    cssHeightPx: 1000,
    rawDevicePixelRatio: rawDpr,
    qualityTier: 'HIGH' as const,
    camera: { zoom: 1, panX: 0, panY: 0 },
    atlasCellSizePx: 128,
    maxGlyphSizeNorm: 0.016,
    adaptiveDprScale,
  };
}

describe('P6-F002 adaptive DPR floor 0.65', () => {
  it('exposes approved minimum', () => {
    expect(MIN_ADAPTIVE_DPR_SCALE).toBe(0.65);
  });

  it('controller never emits dprScale below 0.65', () => {
    const ctrl = new AdaptiveQualityController({
      minSamplesBeforeDegrade: 8,
      minSamplesBeforeRecover: 12,
      degradeCooldownMs: 300,
      recoverCooldownMs: 800,
    });
    let now = 1000;
    let state = ctrl.evaluate(slowSnap, now, true);
    for (let step = 0; step < 6; step++) {
      now += 400;
      ctrl.evaluate(slowSnap, now, true);
      now += 400;
      state = ctrl.evaluate(slowSnap, now, true);
    }
    expect(state.level).toBe(3);
    expect(state.dprScale).toBe(0.65);
    expect(state.dprScale).toBeGreaterThanOrEqual(MIN_ADAPTIVE_DPR_SCALE);
    // cannot push below minimum
    now += 1000;
    state = ctrl.evaluate(slowSnap, now, true);
    expect(state.dprScale).toBe(0.65);
  });

  it('clamps adaptiveDprScale input to [0.65..1.0]; no path below 0.65', () => {
    for (const bad of [-1, 0, 0.4, 0.5, 0.55, 0.64]) {
      const t = computePortraitViewportTransform(baseTransformInput(bad, 1));
      expect(t.effectiveDpr).toBeGreaterThanOrEqual(0.65);
      expect(t.backingWidthPx).toBeGreaterThanOrEqual(650); // 1000 * 0.65
    }
    // above 1 clamped to 1
    expect(computePortraitViewportTransform(baseTransformInput(2, 1)).effectiveDpr).toBe(1);
  });

  it('hiDPI + adaptive minimum: effectiveDpr = tierCap*0.65', () => {
    const t = computePortraitViewportTransform(baseTransformInput(0.65, 2));
    expect(t.effectiveDpr).toBeCloseTo(QUALITY_TIER_PROFILES.HIGH.dprCap * 0.65, 6);
  });

  it('restoreRestResolution returns native 1.0', () => {
    const ctrl = new AdaptiveQualityController({
      minSamplesBeforeDegrade: 8,
      minSamplesBeforeRecover: 12,
      degradeCooldownMs: 300,
      recoverCooldownMs: 800,
    });
    let now = 1000;
    for (let step = 0; step < 4; step++) {
      now += 400;
      ctrl.evaluate(slowSnap, now, true);
      now += 400;
      ctrl.evaluate(slowSnap, now, true);
    }
    expect(ctrl.getState().dprScale).toBe(0.65);
    const rest = ctrl.restoreRestResolution();
    expect(rest.dprScale).toBe(1.0);
    expect(rest.level).toBe(0);
    expect(rest.finishingGlowAllowed).toBe(true);
    const t = computePortraitViewportTransform(baseTransformInput(rest.dprScale, 1));
    expect(t.effectiveDpr).toBe(1);
  });
});
