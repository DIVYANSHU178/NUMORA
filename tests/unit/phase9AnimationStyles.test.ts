import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createManualAnimationScheduler } from '../../src/engine/animation/animationScheduler';
import {
  ANIMATION_STYLE_METADATA,
  ANIMATION_STYLES,
  DEFAULT_ANIMATION_STYLE,
  getAnimationStyleMetadata,
  isValidAnimationStyle,
  type AnimationStyle,
} from '../../src/engine/animation/animationStyles';
import {
  computeFinishingIntensity,
  computeFinishingProgress,
  computeFinishingSweepOffset,
} from '../../src/engine/animation/animationTimeline';
import { evaluateParticleStateAtTime } from '../../src/engine/animation/particleAnimation';
import { ParticleAnimationController } from '../../src/engine/animation/particleAnimationController';
import {
  computeCanonicalViewportBounds,
  generateParticleTrajectories,
  verifySpawnOutsideViewport,
} from '../../src/engine/animation/particleTrajectory';
import {
  generateTrajectoriesForStyle,
  generateTrajectoriesForStyleCooperative,
} from '../../src/engine/animation/styles/animationStyleRegistry';
import { createExportCoordinator } from '../../src/engine/export/exportCoordinator';
import { buildExportCompositionInput } from '../../src/hooks/useExportWorkflow';
import {
  buildSinglePageGlyphAtlasWithRasterizer,
  type PureGlyphRasterizer,
} from '../../src/engine/typography/glyphAtlas';
import { AnimationStyleSelector } from '../../src/components/settings/AnimationStyleSelector';
import { ExportPanel } from '../../src/components/export/ExportPanel';
import { StudioContext } from '../../src/hooks/useStudioContext';
import { createInitialStudioState } from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  type CharacterTarget,
  type PortraitComposition,
} from '../../src/types/contracts';

const testRasterizer: PureGlyphRasterizer = (_char, cellSizePx) => {
  const maskAlpha = new Uint8Array(cellSizePx * cellSizePx);
  const side = Math.floor(cellSizePx * 0.55);
  const start = Math.floor((cellSizePx - side) / 2);
  for (let y = start; y < start + side; y += 1) {
    for (let x = start; x < start + side; x += 1) {
      maskAlpha[y * cellSizePx + x] = 255;
    }
  }
  return {
    maskAlpha,
    width: cellSizePx,
    height: cellSizePx,
    inkMinX: start,
    inkMinY: start,
    inkWidth: side,
    inkHeight: side,
  };
};

function makeComposition(
  count = 48,
  seed = 918273,
  widthNorm = 0.75,
  heightNorm = 1.0,
): PortraitComposition {
  const chars = ['N', 'U', 'M', 'O', 'R', 'A'];
  const targets: CharacterTarget[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = count <= 1 ? 0.5 : i / (count - 1);
    const angle = t * Math.PI * 4;
    const radius = 0.08 + 0.34 * t;
    const priority = i % 5 === 0 ? 0 : i % 3 === 0 ? 1 : 2;
    targets.push({
      id: i,
      char: chars[i % chars.length]!,
      glyphIndex: i % chars.length,
      targetX: Math.max(-widthNorm * 0.45, Math.min(widthNorm * 0.45, Math.cos(angle) * radius)),
      targetY: Math.max(-heightNorm * 0.45, Math.min(heightNorm * 0.45, Math.sin(angle) * radius)),
      colorR: 0.2 + 0.7 * t,
      colorG: 0.35 + 0.5 * (1 - t),
      colorB: 0.8 - 0.4 * t,
      targetAlpha: 0.86,
      targetSize: 0.014 + (i % 4) * 0.004,
      targetRotation: ((i % 7) - 3) * 0.14,
      priority,
    });
  }
  return {
    generationId: 7,
    seed,
    aspectRatio: widthNorm / heightNorm,
    widthNorm,
    heightNorm,
    uniqueGraphemes: chars,
    targets,
  };
}

describe('Phase 9 advanced animation styles', () => {
  it('defines canonical style catalog with Particle Assembly as default and validates IDs', () => {
    expect(DEFAULT_ANIMATION_STYLE).toBe('PARTICLE_ASSEMBLY');
    expect(ANIMATION_STYLES).toEqual([
      'PARTICLE_ASSEMBLY',
      'DIGITAL_RAIN',
      'SPIRAL_FORMATION',
      'EXPLOSION_CONVERGENCE',
      'SEQUENTIAL_DRAWING',
      'WAVE_FORMATION',
    ]);
    expect(ANIMATION_STYLE_METADATA).toHaveLength(6);
    expect(getAnimationStyleMetadata('PARTICLE_ASSEMBLY').isDefault).toBe(true);
    expect(isValidAnimationStyle('DIGITAL_RAIN')).toBe(true);
    expect(isValidAnimationStyle('NON_EXISTENT')).toBe(false);
    expect(isValidAnimationStyle(123)).toBe(false);
  });

  it('keeps Particle Assembly 100% identical to original generateParticleTrajectories output', () => {
    const composition = makeComposition(60, 777111);
    const atlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: composition.uniqueGraphemes,
        qualityTier: 'LOW',
      },
      testRasterizer,
    ).atlas;
    const viewportBounds = computeCanonicalViewportBounds({
      widthNorm: composition.widthNorm,
      heightNorm: composition.heightNorm,
      cssWidthPx: 960,
      cssHeightPx: 720,
    });

    const baseline = generateParticleTrajectories({
      composition,
      atlas,
      qualityTier: 'LOW',
      viewportBounds,
    });
    const delegated = generateTrajectoriesForStyle('PARTICLE_ASSEMBLY', {
      composition,
      atlas,
      qualityTier: 'LOW',
      viewportBounds,
    });

    expect(delegated).toEqual(baseline);
  });

  it('produces deterministic trajectories, outside-viewport spawns across aspect ratios, finite states, distinct mid-flight paths, and exact 6500ms completion parity', () => {
    const aspectConfigs = [
      { widthNorm: 0.75, heightNorm: 1.0, cssWidthPx: 600, cssHeightPx: 900 },
      { widthNorm: 1.0, heightNorm: 1.0, cssWidthPx: 800, cssHeightPx: 800 },
      { widthNorm: 1.0, heightNorm: 0.5625, cssWidthPx: 1280, cssHeightPx: 720 },
      { widthNorm: 0.5, heightNorm: 1.0, cssWidthPx: 360, cssHeightPx: 800 },
      { widthNorm: 1.0, heightNorm: 0.4, cssWidthPx: 1400, cssHeightPx: 400 },
    ] as const;

    const primaryComposition = makeComposition(72, 135790, 0.75, 1.0);
    const altSeedComposition = makeComposition(72, 246801, 0.75, 1.0);
    const atlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: primaryComposition.uniqueGraphemes,
        qualityTier: 'MEDIUM',
      },
      testRasterizer,
    ).atlas;
    const primaryBounds = computeCanonicalViewportBounds({
      widthNorm: primaryComposition.widthNorm,
      heightNorm: primaryComposition.heightNorm,
      cssWidthPx: 900,
      cssHeightPx: 760,
    });

    const baselineAtEnd = generateTrajectoriesForStyle('PARTICLE_ASSEMBLY', {
      composition: primaryComposition,
      atlas,
      qualityTier: 'MEDIUM',
      viewportBounds: primaryBounds,
    });

    const midFlightSnapshots = new Map<AnimationStyle, Float32Array>();

    for (const style of ANIMATION_STYLES) {
      // Aspect ratio outside-viewport spawn sweep
      for (const cfg of aspectConfigs) {
        const comp = makeComposition(42, 551122, cfg.widthNorm, cfg.heightNorm);
        const bounds = computeCanonicalViewportBounds(cfg);
        const traj = generateTrajectoriesForStyle(style, {
          composition: comp,
          atlas,
          qualityTier: 'MEDIUM',
          viewportBounds: bounds,
        });
        expect(traj).toHaveLength(comp.targets.length);
        for (let idx = 0; idx < traj.length; idx += 1) {
          const item = traj[idx]!;
          const target = comp.targets[idx]!;
          expect(verifySpawnOutsideViewport(item, target, bounds)).toBe(true);
          if (style === 'DIGITAL_RAIN') {
            expect(item.spawnY).toBeLessThan(-bounds.halfHeight);
          }
        }
      }

      // Determinism & seed sensitivity
      const runA = generateTrajectoriesForStyle(style, {
        composition: primaryComposition,
        atlas,
        qualityTier: 'MEDIUM',
        viewportBounds: primaryBounds,
      });
      const runB = generateTrajectoriesForStyle(style, {
        composition: primaryComposition,
        atlas,
        qualityTier: 'MEDIUM',
        viewportBounds: primaryBounds,
      });
      const altRun = generateTrajectoriesForStyle(style, {
        composition: altSeedComposition,
        atlas,
        qualityTier: 'MEDIUM',
        viewportBounds: primaryBounds,
      });
      expect(runA).toEqual(runB);
      expect(runA).not.toEqual(altRun);

      // Finite coordinates, timing budget (<= 5700ms before sweep), and exact 6500ms final parity
      const snapshot1800 = new Float32Array(primaryComposition.targets.length * 2);
      for (let i = 0; i < runA.length; i += 1) {
        const p = runA[i]!;
        const target = primaryComposition.targets[i]!;
        expect(Number.isFinite(p.spawnX)).toBe(true);
        expect(Number.isFinite(p.spawnY)).toBe(true);
        expect(Number.isFinite(p.controlX)).toBe(true);
        expect(Number.isFinite(p.controlY)).toBe(true);
        expect(p.startTimeMs).toBeGreaterThanOrEqual(0);
        expect(p.durationMs).toBeGreaterThan(0);
        expect(p.startTimeMs + p.durationMs).toBeLessThanOrEqual(5700);

        const sMid = evaluateParticleStateAtTime(target, p, 1800);
        expect(Number.isFinite(sMid.x)).toBe(true);
        expect(Number.isFinite(sMid.y)).toBe(true);
        expect(Number.isFinite(sMid.size)).toBe(true);
        expect(Number.isFinite(sMid.alpha)).toBe(true);
        expect(Number.isFinite(sMid.rotation)).toBe(true);
        snapshot1800[i * 2] = sMid.x;
        snapshot1800[i * 2 + 1] = sMid.y;

        const sEnd = evaluateParticleStateAtTime(target, p, CANONICAL_ANIMATION_DURATION_MS);
        const refEnd = evaluateParticleStateAtTime(
          target,
          baselineAtEnd[i]!,
          CANONICAL_ANIMATION_DURATION_MS,
        );
        expect(sEnd.x).toBeCloseTo(refEnd.x, 6);
        expect(sEnd.y).toBeCloseTo(refEnd.y, 6);
        expect(sEnd.size).toBeCloseTo(refEnd.size, 6);
        expect(sEnd.alpha).toBeCloseTo(refEnd.alpha, 6);
        expect(sEnd.rotation).toBeCloseTo(refEnd.rotation, 6);
        expect(sEnd.x).toBeCloseTo(target.targetX, 6);
        expect(sEnd.y).toBeCloseTo(target.targetY, 6);
      }
      midFlightSnapshots.set(style, snapshot1800);
    }

    // Verify all 6 styles produce measurably distinct mid-animation spatial trajectories at t=1800ms
    for (let a = 0; a < ANIMATION_STYLES.length; a += 1) {
      for (let b = a + 1; b < ANIMATION_STYLES.length; b += 1) {
        const snapA = midFlightSnapshots.get(ANIMATION_STYLES[a]!)!;
        const snapB = midFlightSnapshots.get(ANIMATION_STYLES[b]!)!;
        let sumDiff = 0;
        for (let i = 0; i < snapA.length; i += 1) {
          sumDiff += Math.abs(snapA[i]! - snapB[i]!);
        }
        expect(sumDiff / snapA.length).toBeGreaterThan(0.01);
      }
    }

    // Sequential Drawing priority ordering check: priority 0 arrives earlier on average than priority 2
    const seqTraj = generateTrajectoriesForStyle('SEQUENTIAL_DRAWING', {
      composition: primaryComposition,
      atlas,
      qualityTier: 'MEDIUM',
      viewportBounds: primaryBounds,
    });
    let p0EndSum = 0;
    let p0Count = 0;
    let p2EndSum = 0;
    let p2Count = 0;
    for (let i = 0; i < primaryComposition.targets.length; i += 1) {
      const target = primaryComposition.targets[i]!;
      const endMs = seqTraj[i]!.startTimeMs + seqTraj[i]!.durationMs;
      if (target.priority === 0) {
        p0EndSum += endMs;
        p0Count += 1;
      } else if (target.priority === 2) {
        p2EndSum += endMs;
        p2Count += 1;
      }
    }
    expect(p0EndSum / p0Count).toBeLessThan(p2EndSum / p2Count);

    // Stage 7 finishing sweep timing invariance
    const sweepProgress = computeFinishingProgress(6125);
    expect(sweepProgress).toBeCloseTo(0.5, 4);
    expect(computeFinishingIntensity(6125)).toBeGreaterThan(0.8);
    expect(computeFinishingSweepOffset(sweepProgress)).toBeGreaterThan(-2);
  });

  it('handles empty and single-target compositions plus 55,000-particle ULTRA generation within bounded time', () => {
    const emptyComp = makeComposition(0, 123);
    const singleComp = makeComposition(1, 123);
    const bounds = computeCanonicalViewportBounds({
      widthNorm: 0.75,
      heightNorm: 1.0,
      cssWidthPx: 1000,
      cssHeightPx: 1000,
    });

    for (const style of ANIMATION_STYLES) {
      expect(
        generateTrajectoriesForStyle(style, {
          composition: emptyComp,
          qualityTier: 'LOW',
          viewportBounds: bounds,
        }),
      ).toEqual([]);

      const single = generateTrajectoriesForStyle(style, {
        composition: singleComp,
        qualityTier: 'LOW',
        viewportBounds: bounds,
      });
      expect(single).toHaveLength(1);
      expect(Number.isFinite(single[0]!.spawnX)).toBe(true);
      expect(Number.isFinite(single[0]!.controlX)).toBe(true);
    }

    // 55k ULTRA performance sanity across styles (non-flaky ceiling)
    const ultraComp = makeComposition(55_000, 999888);
    for (const style of ANIMATION_STYLES) {
      const start = performance.now();
      const out = generateTrajectoriesForStyle(style, {
        composition: ultraComp,
        qualityTier: 'ULTRA',
        viewportBounds: bounds,
      });
      const elapsedMs = performance.now() - start;
      expect(out).toHaveLength(55_000);
      expect(elapsedMs).toBeLessThan(2000);
    }
  });

  it('supports cooperative async cancellation and controller style switching across READY/PLAYING/PAUSED/COMPLETED/DISPOSED without duplicate rAF loops', async () => {
    const composition = makeComposition(24, 555666);
    const bounds = computeCanonicalViewportBounds({
      widthNorm: composition.widthNorm,
      heightNorm: composition.heightNorm,
      cssWidthPx: 800,
      cssHeightPx: 800,
    });

    // Cooperative abort
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const aborted = await generateTrajectoriesForStyleCooperative(
      'SPIRAL_FORMATION',
      { composition, qualityTier: 'LOW', viewportBounds: bounds },
      { signal: abortCtrl.signal },
    );
    expect(aborted).toBeNull();

    // Controller state machine & single rAF preservation during live switches
    const scheduler = createManualAnimationScheduler(1000);
    const controller = new ParticleAnimationController({ scheduler });
    const trajectoryUpdates: number[] = [];
    const unsubscribeTraj = controller.subscribeTrajectories((traj) => {
      trajectoryUpdates.push(traj.length);
    });

    controller.initialize({
      composition,
      qualityTier: 'LOW',
      viewport: { cssWidthPx: 800, cssHeightPx: 800 },
      animationStyle: 'PARTICLE_ASSEMBLY',
      startAtEnd: false,
    });
    expect(controller.getState()).toBe('READY');
    expect(controller.getAnimationStyle()).toBe('PARTICLE_ASSEMBLY');

    // Switch in READY stays READY (initialize + switch = 2 trajectory notifications)
    controller.switchAnimationStyle('DIGITAL_RAIN');
    expect(controller.getState()).toBe('READY');
    expect(controller.getAnimationStyle()).toBe('DIGITAL_RAIN');
    expect(trajectoryUpdates).toHaveLength(2);

    // Play -> advance -> switch mid-PLAYING -> stays PLAYING with single active timer
    controller.play();
    scheduler.advanceBy(500);
    scheduler.advanceBy(600);
    expect(controller.getState()).toBe('PLAYING');
    expect(scheduler.getPendingFrameCount()).toBe(1);

    controller.switchAnimationStyle('SPIRAL_FORMATION');
    expect(controller.getState()).toBe('PLAYING');
    expect(controller.getAnimationStyle()).toBe('SPIRAL_FORMATION');
    expect(scheduler.getPendingFrameCount()).toBe(1);

    // Pause -> switch -> stays PAUSED cleanly at same time
    controller.pause();
    const pausedTime = controller.getTelemetry().elapsedMs;
    expect(controller.getState()).toBe('PAUSED');
    controller.switchAnimationStyle('EXPLOSION_CONVERGENCE');
    expect(controller.getState()).toBe('PAUSED');
    expect(controller.getTelemetry().elapsedMs).toBe(pausedTime);

    // Seek to end -> COMPLETED -> switch -> stays COMPLETED cleanly
    controller.seek(CANONICAL_ANIMATION_DURATION_MS);
    expect(controller.getState()).toBe('COMPLETED');
    controller.switchAnimationStyle('WAVE_FORMATION');
    expect(controller.getState()).toBe('COMPLETED');

    // Replay with selected style stays on WAVE_FORMATION
    controller.replay();
    expect(controller.getState()).toBe('PLAYING');
    expect(controller.getAnimationStyle()).toBe('WAVE_FORMATION');

    // Disposed terminal guard
    controller.dispose();
    expect(controller.getState()).toBe('DISPOSED');
    controller.switchAnimationStyle('SEQUENTIAL_DRAWING');
    expect(controller.getAnimationStyle()).toBe('WAVE_FORMATION');

    unsubscribeTraj();
  });

  it('integrates studio state, style selection without regeneration, SSR UI, and export composition forwarding', async () => {
    const baseComp = makeComposition(12, 101010);
    let state = createInitialStudioState();
    expect(state.animationStyle).toBe('PARTICLE_ASSEMBLY');

    state = studioReducer(state, {
      type: 'SET_IMAGE_SOURCE',
      image: {
        fileName: 'portrait.png',
        mimeType: 'image/png',
        format: 'PNG',
        fileSizeBytes: 2048,
        naturalWidth: 600,
        naturalHeight: 800,
        objectUrl: 'blob:p9-unit',
      },
    });
    state = studioReducer(state, {
      type: 'GENERATION_STARTED',
      generationId: 1,
      requestedTargetCount: baseComp.targets.length,
      unsupportedGraphemes: [],
    });
    state = studioReducer(state, {
      type: 'GENERATION_COMPLETED',
      generationId: 1,
      composition: baseComp,
      preflightMetrics: null,
      requestedTargetCount: baseComp.targets.length,
      passCounts: [baseComp.targets.length, 0, 0],
      analysisTimeMs: 42,
      unsupportedGraphemes: [],
    });

    expect(state.generation.staleSinceEdit).toBe(false);
    const nextState = studioReducer(state, {
      type: 'SET_ANIMATION_STYLE',
      style: 'WAVE_FORMATION',
    });
    expect(nextState.animationStyle).toBe('WAVE_FORMATION');
    // Crucial: switching animation style must never mutate generation.config or trigger regeneration staleness
    expect(nextState.config).toBe(state.config);
    expect(nextState.generation).toBe(state.generation);
    expect(nextState.generation.staleSinceEdit).toBe(false);

    // Invalid style action returns state unchanged
    const invalidState = studioReducer(nextState, {
      type: 'SET_ANIMATION_STYLE',
      style: 'INVALID_STYLE' as AnimationStyle,
    });
    expect(invalidState).toBe(nextState);

    // Reset restores default PARTICLE_ASSEMBLY
    const resetState = studioReducer(nextState, { type: 'RESET_STUDIO_DEFAULTS' });
    expect(resetState.animationStyle).toBe('PARTICLE_ASSEMBLY');

    // SSR selector & Export panel compatibility
    const selectorHtml = renderToStaticMarkup(
      createElement(
        StudioContext.Provider,
        { value: { state: nextState, dispatch: () => {} } },
        createElement(AnimationStyleSelector),
      ),
    );
    expect(selectorHtml).toContain('role="radiogroup"');
    for (const meta of ANIMATION_STYLE_METADATA) {
      expect(selectorHtml).toContain(meta.label);
    }
    expect(selectorHtml).toContain('Default');

    let exportState = studioReducer(nextState, { type: 'OPEN_EXPORT_DIALOG', open: true });
    exportState = studioReducer(exportState, { type: 'SET_EXPORT_FORMAT', format: 'GIF' });
    const exportPanelHtml = renderToStaticMarkup(
      createElement(
        StudioContext.Provider,
        { value: { state: exportState, dispatch: () => {} } },
        createElement(ExportPanel),
      ),
    );
    expect(exportPanelHtml).toContain('Wave Formation');

    const exportInput = buildExportCompositionInput(exportState);
    expect(exportInput?.animationStyle).toBe('WAVE_FORMATION');

    // Ensure coordinator capability remains wired cleanly
    const coordinator = createExportCoordinator();
    const capabilities = await coordinator.getCapabilities();
    expect(capabilities.formats.SVG.usable).toBe(true);
    coordinator.dispose();
  });
});
