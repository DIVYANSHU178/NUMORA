import { describe, expect, it } from 'vitest';
import { FramePerformanceMonitor } from '../../src/engine/performance';
import { createManualAnimationScheduler } from '../../src/engine/animation/animationScheduler';
import { ParticleAnimationController } from '../../src/engine/animation/particleAnimationController';
import type { GlyphAtlas, PortraitComposition } from '../../src/types/contracts';

const atlas: GlyphAtlas = {
  fontFamily: 'sans-serif',
  fontWeight: 600,
  textureWidth: 1,
  textureHeight: 1,
  cellSizePx: 1,
  gutterPx: 0,
  maxMipLevel: 0,
  maxGlyphAspectRatio: 1,
  entries: new Map(),
  indexedEntries: [],
};

const composition: PortraitComposition = {
  generationId: 1,
  seed: 1,
  aspectRatio: 1,
  widthNorm: 1,
  heightNorm: 1,
  uniqueGraphemes: [],
  targets: [],
};

describe('P6-F001 dedicated CPU callback measurement', () => {
  it('FramePerformanceMonitor keeps rAF interval, CPU WebGL submission and CPU callback distinct', () => {
    const m = new FramePerformanceMonitor({ windowSize: 8 });
    m.recordFrame(16.7, 0.2);
    m.recordCpuCallback(3);
    let snap = m.getSnapshot();
    expect(snap.p95FrameMs).toBeCloseTo(16.7, 5);
    expect(snap.meanCpuDrawMs).toBeCloseTo(0.2, 5);
    expect(snap.meanCpuCallbackMs).toBeCloseTo(3, 5);
    expect(snap.p50CpuCallbackMs).toBeCloseTo(3, 5);
    expect(snap.p95CpuCallbackMs).toBeCloseTo(3, 5);
    expect(snap.cpuCallbackSampleCount).toBe(1);
    // rAF interval != callback != webgl submission
    expect(snap.meanCpuCallbackMs).not.toBe(snap.meanCpuDrawMs);
    expect(snap.meanCpuCallbackMs).not.toBe(snap.p95FrameMs);

    m.recordCpuCallback(NaN);
    m.recordCpuCallback(-1);
    snap = m.getSnapshot();
    expect(snap.cpuCallbackSampleCount).toBe(1);

    // bounded
    for (let i = 0; i < 100; i++) {
      m.recordFrame(16.7, 0.1);
      m.recordCpuCallback(i);
    }
    expect(m.getSnapshot().cpuCallbackSampleCount).toBe(16);
    m.reset();
    snap = m.getSnapshot();
    expect(snap.meanCpuCallbackMs).toBe(0);
    expect(snap.cpuCallbackSampleCount).toBe(0);
    expect(snap.sampleCount).toBe(0);
  });

  it('records complete animation callback without confusing it with rAF interval; pause/context/disposal safe', () => {
    const scheduler = createManualAnimationScheduler();
    const controller = new ParticleAnimationController({ scheduler });
    const callbacks: number[] = [];
    const frames: number[] = [];
    controller.subscribeCpuCallback((ms) => callbacks.push(ms));
    controller.subscribeFrame((f) => frames.push(f.frameDeltaMs ?? -1));
    controller.initialize({
      composition,
      atlas,
      qualityTier: 'MEDIUM',
      viewport: { cssWidthPx: 100, cssHeightPx: 100 },
    });
    controller.play();

    scheduler.advanceBy(16.7);
    expect(callbacks.length).toBe(1);
    expect(frames.length).toBeGreaterThanOrEqual(1);
    expect(callbacks[0]).toBeGreaterThanOrEqual(0);
    expect(callbacks[0]).not.toBe(frames[frames.length - 1]); // not rAF interval

    // pause: no callback while paused
    controller.pause();
    const before = callbacks.length;
    scheduler.advanceBy(16.7);
    expect(callbacks.length).toBe(before);

    // context loss + restoration: no duplicate instrumentation
    controller.resume();
    const activeBeforeLoss = callbacks.length;
    controller.handleContextLost();
    scheduler.advanceBy(16.7);
    expect(callbacks.length).toBe(activeBeforeLoss);
    controller.handleContextRestored();
    scheduler.advanceBy(16.7);
    expect(callbacks.length).toBe(activeBeforeLoss + 1);

    // subscriber cleanup + disposal
    const count = callbacks.length;
    controller.dispose();
    scheduler.advanceBy(16.7);
    expect(callbacks.length).toBe(count);
  });
});
