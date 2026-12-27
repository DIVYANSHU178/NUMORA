import { describe, expect, it, vi } from 'vitest';
import {
  CANONICAL_TIMELINE_STAGES,
  clampAnimationTimeMs,
  clampNormalizedProgress,
  clampPlaybackSpeed,
  computeFinishingIntensity,
  computeFinishingProgress,
  computeFinishingSweepOffset,
  computeTimelineKeyboardSeekMs,
  formatAnimationStageLabel,
  getAnimationStageAtTime,
} from '../../src/engine/animation/animationTimeline';
import { createManualAnimationScheduler } from '../../src/engine/animation/animationScheduler';
import {
  easeOutQuartic,
  evaluateParticleStateAtTime,
  evaluateQuadraticBezier,
  smoothstep,
} from '../../src/engine/animation/particleAnimation';
import {
  MAX_ANIMATION_FRAME_DELTA_MS,
  ParticleAnimationController,
} from '../../src/engine/animation/particleAnimationController';
import {
  computeCanonicalViewportBounds,
  generateParticleTrajectories,
  generateParticleTrajectoriesCooperative,
  verifySpawnOutsideViewport,
} from '../../src/engine/animation/particleTrajectory';
import {
  applyContractCTrajectories,
  buildContractCBuffer,
} from '../../src/engine/renderer/contractC';
import {
  Canvas2DFallbackPortraitRenderer,
  MAX_CANVAS2D_ANIMATED_PARTICLES,
  selectCanvas2DAnimatedTargetIndices,
} from '../../src/engine/renderer/canvas2dFallbackRenderer';
import {
  createInitialStudioState,
  isStudioPlaybackEnabled,
  isStudioPlaybackPreparing,
} from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import { WebGL2PortraitRenderer } from '../../src/engine/renderer/webglPortraitRenderer';
import {
  buildSinglePageGlyphAtlasWithRasterizer,
  type PureGlyphRasterizer,
} from '../../src/engine/typography/glyphAtlas';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  CANONICAL_STAGE_BOUNDARIES_MS,
  GPU_INSTANCE_FLOATS_PER_INSTANCE,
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
  count = 18,
  seed = 424242,
  widthNorm = 0.75,
  heightNorm = 1.0,
): PortraitComposition {
  const chars = ['N', 'U', 'M', 'O', 'R', 'A'];
  const targets: CharacterTarget[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / Math.max(1, count - 1);
    const priority = i % 3 === 0 ? 0 : i % 3 === 1 ? 1 : 2;
    targets.push({
      id: i,
      char: chars[i % chars.length]!,
      glyphIndex: i % chars.length,
      targetX: -0.3 + t * 0.6,
      targetY: -0.4 + Math.sin(t * Math.PI * 2) * 0.35,
      colorR: 0.25 + 0.65 * t,
      colorG: 0.4 + 0.4 * (1 - t),
      colorB: 0.7 - 0.3 * t,
      targetAlpha: 0.88,
      targetSize: 0.015 + (i % 4) * 0.004,
      targetRotation: (i % 5) * 0.22 - 0.4,
      priority,
    });
  }
  return {
    generationId: 1,
    seed,
    aspectRatio: widthNorm / heightNorm,
    widthNorm,
    heightNorm,
    uniqueGraphemes: chars,
    targets,
  };
}

describe('Phase 5 animation timeline, trajectories, interpolation & GPU/CPU parity', () => {
  it('validates canonical 6500ms timeline, stage boundaries, clamping, and finishing sweep', () => {
    expect(CANONICAL_TIMELINE_STAGES.length).toBe(6);
    expect(clampAnimationTimeMs(-250)).toBe(0);
    expect(clampAnimationTimeMs(Number.NaN)).toBe(0);
    expect(clampAnimationTimeMs(12_000)).toBe(CANONICAL_ANIMATION_DURATION_MS);
    expect(clampNormalizedProgress(-0.5)).toBe(0);
    expect(clampNormalizedProgress(2)).toBe(1);
    expect(clampPlaybackSpeed(0.05)).toBe(0.25);
    expect(clampPlaybackSpeed(10)).toBe(4.0);
    expect(clampPlaybackSpeed(Number.NaN)).toBe(1.0);

    expect(getAnimationStageAtTime(0)).toBe('EMPTY');
    expect(getAnimationStageAtTime(1)).toBe('EMERGENCE');
    expect(getAnimationStageAtTime(CANONICAL_STAGE_BOUNDARIES_MS.INWARD_FLIGHT_START)).toBe(
      'INWARD_FLIGHT',
    );
    expect(getAnimationStageAtTime(CANONICAL_STAGE_BOUNDARIES_MS.PORTRAIT_FORMATION_START)).toBe(
      'PORTRAIT_FORMATION',
    );
    expect(getAnimationStageAtTime(CANONICAL_STAGE_BOUNDARIES_MS.DETAIL_REFINEMENT_START)).toBe(
      'DETAIL_REFINEMENT',
    );
    expect(getAnimationStageAtTime(CANONICAL_STAGE_BOUNDARIES_MS.COLOR_STABILIZATION_START)).toBe(
      'COLOR_STABILIZATION',
    );
    expect(getAnimationStageAtTime(CANONICAL_STAGE_BOUNDARIES_MS.FINISHING_EFFECT_START)).toBe(
      'FINISHING_EFFECT',
    );
    expect(getAnimationStageAtTime(6500)).toBe('COMPLETED');
    expect(formatAnimationStageLabel('INWARD_FLIGHT')).toBe('Inward Flight');

    // Stage 7 finishing intensity: sin(pi * f), zero before 5750 and zero at 6500
    expect(computeFinishingProgress(5750)).toBe(0);
    expect(computeFinishingIntensity(5750)).toBe(0);
    expect(computeFinishingIntensity(6125)).toBeCloseTo(1.0, 5);
    expect(computeFinishingProgress(6500)).toBe(1);
    expect(computeFinishingIntensity(6500)).toBe(0);
    expect(computeFinishingSweepOffset(0)).toBe(-0.85);
    expect(computeFinishingSweepOffset(1)).toBe(0.85);
  });

  it('guarantees monotonic quartic ease, curved Bézier paths, and bit-exact 6500ms static parity', () => {
    expect(easeOutQuartic(0)).toBe(0);
    expect(easeOutQuartic(1)).toBe(1);
    let prev = -1;
    for (let i = 0; i <= 20; i += 1) {
      const val = easeOutQuartic(i / 20);
      expect(val).toBeGreaterThanOrEqual(prev);
      prev = val;
    }
    expect(evaluateQuadraticBezier(-2, 0.5, 0.3, 0)).toBe(-2);
    expect(evaluateQuadraticBezier(-2, 0.5, 0.3, 1)).toBe(0.3);
    expect(smoothstep(0, 1, -0.2)).toBe(0);
    expect(smoothstep(0, 1, 1.4)).toBe(1);

    const composition = makeComposition(12);
    const bounds = computeCanonicalViewportBounds({
      widthNorm: composition.widthNorm,
      heightNorm: composition.heightNorm,
      cssWidthPx: 800,
      cssHeightPx: 600,
    });
    const trajectories = generateParticleTrajectories({
      composition,
      qualityTier: 'HIGH',
      viewportBounds: bounds,
    });

    for (let i = 0; i < composition.targets.length; i += 1) {
      const target = composition.targets[i]!;
      const traj = trajectories[i]!;

      // Spawn is off-viewport and curved mid-flight diverges from straight chord
      const midTime = traj.startTimeMs + traj.durationMs * 0.35;
      const mid = evaluateParticleStateAtTime(target, traj, midTime);
      expect(mid.progressU).toBeCloseTo(0.35, 4);
      expect(Math.hypot(mid.x - target.targetX, mid.y - target.targetY)).toBeGreaterThan(0.05);

      // Exact static portrait convergence at 6500ms
      const finalState = evaluateParticleStateAtTime(target, traj, 6500);
      expect(finalState.x).toBe(target.targetX);
      expect(finalState.y).toBe(target.targetY);
      expect(finalState.size).toBe(target.targetSize);
      expect(finalState.rotation).toBe(target.targetRotation);
      expect(finalState.colorR).toBe(target.colorR);
      expect(finalState.colorG).toBe(target.colorG);
      expect(finalState.colorB).toBe(target.colorB);
      expect(finalState.alpha).toBe(target.targetAlpha);
      expect(finalState.finishingEnvelope).toBe(0);
    }
  });

  it('spawns 100% of particles strictly outside viewport bounds across 16:9, 21:9, 9:16 and obeys P0/P1/P2 wave windows', () => {
    const viewports = [
      { cssW: 1280, cssH: 720, wNorm: 1.0, hNorm: 0.75 }, // 16:9
      { cssW: 1470, cssH: 630, wNorm: 1.0, hNorm: 0.43 }, // 21:9 ultrawide
      { cssW: 450, cssH: 800, wNorm: 0.5625, hNorm: 1.0 }, // 9:16 tall mobile
    ];

    for (const vp of viewports) {
      const composition = makeComposition(120, 777, vp.wNorm, vp.hNorm);
      const bounds = computeCanonicalViewportBounds({
        widthNorm: composition.widthNorm,
        heightNorm: composition.heightNorm,
        cssWidthPx: vp.cssW,
        cssHeightPx: vp.cssH,
      });
      const trajectories = generateParticleTrajectories({
        composition,
        qualityTier: 'ULTRA',
        viewportBounds: bounds,
      });

      expect(trajectories.length).toBe(composition.targets.length);
      for (let i = 0; i < composition.targets.length; i += 1) {
        const target = composition.targets[i]!;
        const traj = trajectories[i]!;
        expect(verifySpawnOutsideViewport(traj, target, bounds, 2.2)).toBe(true);

        const arrivalMs = traj.startTimeMs + traj.durationMs;
        if (target.priority === 0) {
          expect(arrivalMs).toBeGreaterThanOrEqual(2800 - 1e-6);
          expect(arrivalMs).toBeLessThanOrEqual(4150 + 1e-6);
        } else if (target.priority === 1) {
          expect(arrivalMs).toBeGreaterThanOrEqual(4200 - 1e-6);
          expect(arrivalMs).toBeLessThanOrEqual(5050 + 1e-6);
        } else {
          expect(arrivalMs).toBeGreaterThanOrEqual(5100 - 1e-6);
          expect(arrivalMs).toBeLessThanOrEqual(5700 + 1e-6);
        }
      }
    }

    // Deterministic seed check
    const comp = makeComposition(25, 998877);
    const bounds = computeCanonicalViewportBounds({
      widthNorm: comp.widthNorm,
      heightNorm: comp.heightNorm,
      cssWidthPx: 800,
      cssHeightPx: 600,
    });
    const runA = generateParticleTrajectories({
      composition: comp,
      qualityTier: 'MEDIUM',
      viewportBounds: bounds,
    });
    const runB = generateParticleTrajectories({
      composition: comp,
      qualityTier: 'MEDIUM',
      viewportBounds: bounds,
    });
    const runDiffSeed = generateParticleTrajectories({
      composition: { ...comp, seed: 112233 },
      qualityTier: 'MEDIUM',
      viewportBounds: bounds,
    });
    expect(runA).toEqual(runB);
    expect(runDiffSeed[0]!.spawnX).not.toBe(runA[0]!.spawnX);
  });

  it('produces bit-identical cooperative trajectories across chunk yields and aborts cleanly', async () => {
    const comp = makeComposition(1200, 998877);
    const bounds = computeCanonicalViewportBounds({
      widthNorm: comp.widthNorm,
      heightNorm: comp.heightNorm,
      cssWidthPx: 1280,
      cssHeightPx: 720,
    });
    const syncTraj = generateParticleTrajectories({
      composition: comp,
      qualityTier: 'HIGH',
      viewportBounds: bounds,
    });
    const asyncTraj = await generateParticleTrajectoriesCooperative(
      {
        composition: comp,
        qualityTier: 'HIGH',
        viewportBounds: bounds,
      },
      { chunkSize: 500 },
    );
    expect(asyncTraj).toEqual(syncTraj);

    const abortController = new AbortController();
    abortController.abort();
    const aborted = await generateParticleTrajectoriesCooperative(
      {
        composition: comp,
        qualityTier: 'HIGH',
        viewportBounds: bounds,
      },
      { chunkSize: 500, signal: abortController.signal },
    );
    expect(aborted).toBeNull();
  });

  it('enforces full 5-state FSM, intent/visibility/context races, delta clamping, and idempotent disposal without duplicate rAF', () => {
    const scheduler = createManualAnimationScheduler(1000);
    const renderedFrames: number[] = [];
    const controller = new ParticleAnimationController({
      scheduler,
      sink: {
        setAnimationFrame: (frame) => {
          renderedFrames.push(frame.elapsedMs);
        },
      },
    });

    const comp = makeComposition(15, 555);
    controller.initialize({
      composition: comp,
      qualityTier: 'HIGH',
      crispZoomLimit: 4.5,
      viewport: { cssWidthPx: 800, cssHeightPx: 600 },
    });

    expect(controller.getState()).toBe('READY');
    expect(controller.getTelemetry().elapsedMs).toBe(0);
    expect(scheduler.getPendingFrameCount()).toBe(0);

    // Duplicate play only keeps 1 active rAF
    controller.play();
    controller.play();
    expect(controller.getState()).toBe('PLAYING');
    expect(controller.getTelemetry().userPlaybackIntent).toBe('PLAY');
    expect(scheduler.getPendingFrameCount()).toBe(1);

    // Advance normally (16ms -> ~16ms elapsed)
    scheduler.advanceBy(16);
    expect(controller.getTelemetry().elapsedMs).toBe(16);
    expect(scheduler.getPendingFrameCount()).toBe(1);

    // Delta clamping on big stall / background jump (> 50ms clamped to 50ms)
    scheduler.advanceBy(900);
    expect(controller.getTelemetry().elapsedMs).toBe(16 + MAX_ANIMATION_FRAME_DELTA_MS);

    // Speed multiplier scales monotonic advance
    controller.setSpeed(2);
    scheduler.advanceBy(25);
    expect(controller.getTelemetry().elapsedMs).toBe(66 + 25 * 2);

    // Duplicate pause cleanly freezes frame & cancels rAF
    controller.pause();
    const pausedAt = controller.getTelemetry().elapsedMs;
    controller.pause();
    expect(controller.getState()).toBe('PAUSED');
    expect(controller.getTelemetry().userPlaybackIntent).toBe('PAUSE');
    expect(scheduler.getPendingFrameCount()).toBe(0);
    scheduler.advanceBy(100);
    expect(controller.getTelemetry().elapsedMs).toBe(pausedAt);

    // Visibility hidden while PLAYING suspends rAF without losing PLAY intent, resumes smoothly on visible
    controller.setSpeed(1);
    controller.resume();
    expect(controller.getState()).toBe('PLAYING');
    controller.setVisibility(false);
    expect(scheduler.getPendingFrameCount()).toBe(0);
    expect(controller.getTelemetry().visibilitySuspended).toBe(true);
    expect(controller.getTelemetry().userPlaybackIntent).toBe('PLAY');

    // Explicit pause while hidden overrides visibility resume!
    controller.pause();
    controller.setVisibility(true);
    expect(controller.getState()).toBe('PAUSED');
    expect(scheduler.getPendingFrameCount()).toBe(0);

    // Play while visible -> context lost -> context restored resumes automatically
    controller.play();
    expect(scheduler.getPendingFrameCount()).toBe(1);
    const elapsedBeforeLoss = controller.getTelemetry().elapsedMs;
    controller.handleContextLost();
    expect(scheduler.getPendingFrameCount()).toBe(0);
    controller.handleContextRestored();
    expect(controller.getTelemetry().elapsedMs).toBe(elapsedBeforeLoss);
    expect(scheduler.getPendingFrameCount()).toBe(1);

    // Seek bounds: negative, NaN, out-of-range, backward from COMPLETED
    controller.seek(-500);
    expect(controller.getTelemetry().elapsedMs).toBe(0);
    controller.seek(Number.NaN);
    expect(controller.getTelemetry().elapsedMs).toBe(0);
    controller.seek(99999);
    expect(controller.getTelemetry().elapsedMs).toBe(CANONICAL_ANIMATION_DURATION_MS);
    expect(controller.getState()).toBe('COMPLETED');
    expect(scheduler.getPendingFrameCount()).toBe(0);

    // Seek backward from COMPLETED renders intermediate state cleanly in PAUSED
    controller.seek(1800);
    expect(controller.getState()).toBe('PAUSED');
    expect(controller.getTelemetry().stage).toBe('INWARD_FLIGHT');

    // Replay jumps cleanly from any state to 0 and plays through completion without extra rAF
    controller.replay();
    expect(controller.getTelemetry().elapsedMs).toBe(0);
    expect(controller.getState()).toBe('PLAYING');
    for (let step = 0; step < 200; step += 1) {
      if (controller.getState() === 'COMPLETED') break;
      scheduler.advanceBy(40);
    }
    expect(controller.getState()).toBe('COMPLETED');
    expect(controller.getTelemetry().elapsedMs).toBe(CANONICAL_ANIMATION_DURATION_MS);
    expect(scheduler.getPendingFrameCount()).toBe(0);

    // Resize preserves elapsed time and PLAYING continuity
    controller.replay();
    scheduler.advanceBy(30);
    const tBeforeResize = controller.getTelemetry().elapsedMs;
    controller.resize({ cssWidthPx: 1200, cssHeightPx: 480 });
    expect(controller.getState()).toBe('PLAYING');
    expect(controller.getTelemetry().elapsedMs).toBe(tBeforeResize);

    // Dispose during active playback cancels rAF and is idempotent
    expect(scheduler.getPendingFrameCount()).toBe(1);
    controller.dispose();
    expect(controller.getState()).toBe('DISPOSED');
    expect(scheduler.getPendingFrameCount()).toBe(0);
    controller.dispose();
    controller.play();
    expect(controller.getState()).toBe('DISPOSED');
    expect(scheduler.getPendingFrameCount()).toBe(0);
    expect(renderedFrames.length).toBeGreaterThan(5);

    // Idle dispose also works cleanly
    const idleController = new ParticleAnimationController({ scheduler });
    idleController.dispose();
    expect(idleController.getState()).toBe('DISPOSED');
  });

  it('packs Contract C trajectories cleanly, updates WebGL2 scalar uniforms per frame, and animates Canvas2D fallback', () => {
    const comp = makeComposition(10, 1234);
    const atlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'sans-serif',
        fontWeight: 600,
        uniqueGraphemes: ['N', 'U', 'M', 'O'], // R & A intentionally omitted to verify index alignment
        qualityTier: 'LOW',
        maxTextureSizePx: 1024,
      },
      testRasterizer,
    );
    const bounds = computeCanonicalViewportBounds({
      widthNorm: comp.widthNorm,
      heightNorm: comp.heightNorm,
      cssWidthPx: 800,
      cssHeightPx: 600,
    });
    const trajectories = generateParticleTrajectories({
      composition: comp,
      atlas: atlas.atlas,
      qualityTier: 'LOW',
      viewportBounds: bounds,
    });

    const contractC = buildContractCBuffer(comp, atlas.atlas, {
      omittedGraphemes: ['R', 'A'],
      trajectories,
    });
    expect(contractC.metadata.floatsPerInstance).toBe(GPU_INSTANCE_FLOATS_PER_INSTANCE);
    expect(contractC.omittedTargetCount).toBeGreaterThan(0);

    // Verify retained target index alignment against trajectories (exact float32 match)
    const secondRetainedSourceIdx = contractC.retainedIndices[1]!;
    expect(contractC.data[GPU_INSTANCE_FLOATS_PER_INSTANCE + 0]).toBe(
      Math.fround(trajectories[secondRetainedSourceIdx]!.spawnX),
    );
    expect(contractC.data[GPU_INSTANCE_FLOATS_PER_INSTANCE + 22]).toBe(
      Math.fround(trajectories[secondRetainedSourceIdx]!.startTimeMs),
    );

    // applyContractCTrajectories updates spawn coordinates cleanly on resize
    const resizedBounds = computeCanonicalViewportBounds({
      widthNorm: comp.widthNorm,
      heightNorm: comp.heightNorm,
      cssWidthPx: 1200,
      cssHeightPx: 400,
    });
    const resizedTrajectories = generateParticleTrajectories({
      composition: comp,
      atlas: atlas.atlas,
      qualityTier: 'LOW',
      viewportBounds: resizedBounds,
    });
    applyContractCTrajectories(contractC, resizedTrajectories);
    expect(contractC.data[0]).toBe(Math.fround(resizedTrajectories[0]!.spawnX));

    // WebGL2 renderer uniform updates during playback + context restore at current elapsedMs
    const uniformCalls: Array<{ name: string; value: number }> = [];
    const mockGl: Record<string, unknown> = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      MAX_TEXTURE_SIZE: 0x0d33,
      MAX_VIEWPORT_DIMS: 0x0d3a,
      TEXTURE_2D: 0x0de1,
      TEXTURE0: 0x84c0,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
      UNPACK_ALIGNMENT: 0x0cf5,
      RGBA8: 0x8058,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      UNSIGNED_SHORT: 0x1403,
      TEXTURE_BASE_LEVEL: 0x813c,
      TEXTURE_MAX_LEVEL: 0x813d,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      LINEAR_MIPMAP_LINEAR: 0x2703,
      LINEAR: 0x2601,
      CLAMP_TO_EDGE: 0x812f,
      DEPTH_TEST: 0x0b71,
      CULL_FACE: 0x0b44,
      BLEND: 0x0be2,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      COLOR_BUFFER_BIT: 0x4000,
      ARRAY_BUFFER: 0x8892,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      TRIANGLES: 0x0004,
      isContextLost: () => false,
      getParameter: (pname: number) => (pname === 0x0d3a ? new Int32Array([4096, 4096]) : 4096),
      createShader: () => ({}),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: () => true,
      getShaderInfoLog: () => '',
      deleteShader: vi.fn(),
      createProgram: () => ({}),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      deleteProgram: vi.fn(),
      getUniformLocation: (_p: unknown, name: string) => ({ name }),
      createVertexArray: () => ({}),
      deleteVertexArray: vi.fn(),
      bindVertexArray: vi.fn(),
      createBuffer: () => ({}),
      deleteBuffer: vi.fn(),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      vertexAttribDivisor: vi.fn(),
      createTexture: () => ({}),
      deleteTexture: vi.fn(),
      activeTexture: vi.fn(),
      bindTexture: vi.fn(),
      pixelStorei: vi.fn(),
      texImage2D: vi.fn(),
      texParameteri: vi.fn(),
      disable: vi.fn(),
      enable: vi.fn(),
      blendFunc: vi.fn(),
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      useProgram: vi.fn(),
      uniform2f: vi.fn(),
      uniform1i: vi.fn(),
      uniform1f: (loc: { name: string }, val: number) => {
        uniformCalls.push({ name: loc.name, value: val });
      },
      drawElementsInstanced: vi.fn(),
    };
    const glCanvas = {
      width: 640,
      height: 640,
      clientWidth: 640,
      clientHeight: 640,
      getBoundingClientRect: () => ({ width: 640, height: 640 }),
      getContext: (id: string) =>
        id === 'webgl2' ? (mockGl as unknown as WebGL2RenderingContext) : null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const webglRenderer = new WebGL2PortraitRenderer(glCanvas, {
      attachResizeObserver: false,
      qualityTier: 'LOW',
    });
    const simpleComp = makeComposition(6, 1234);
    const simpleAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'sans-serif',
        fontWeight: 600,
        uniqueGraphemes: simpleComp.uniqueGraphemes,
        qualityTier: 'LOW',
        maxTextureSizePx: 1024,
      },
      testRasterizer,
    );
    const simpleTraj = generateParticleTrajectories({
      composition: simpleComp,
      atlas: simpleAtlas.atlas,
      qualityTier: 'LOW',
      viewportBounds: bounds,
    });
    webglRenderer.setCompositionAndAtlas(simpleComp, simpleAtlas, {
      trajectories: simpleTraj,
      elapsedMs: 6500,
    });
    webglRenderer.setAnimationFrame({
      elapsedMs: 6125,
      finishingIntensity: 1.0,
      finishingSweepOffset: 0.0,
    });
    expect(uniformCalls.some((u) => u.name === 'uElapsedMs' && u.value === 6125)).toBe(true);
    expect(uniformCalls.some((u) => u.name === 'uFinishingIntensity' && u.value === 1.0)).toBe(
      true,
    );
    webglRenderer.dispose();

    // Canvas2D fallback animation renders mid-flight glyphs at distinct positions vs completed portrait
    const translatedCoordsMid: number[] = [];
    const translatedCoordsEnd: number[] = [];
    let activeList = translatedCoordsEnd;
    const mockCtx2d = {
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: (x: number, y: number) => activeList.push(x, y),
      rotate: vi.fn(),
      fillText: vi.fn(),
      globalAlpha: 1,
      fillStyle: '#000',
      font: '12px sans-serif',
      textAlign: 'center',
      textBaseline: 'middle',
    };
    const c2dCanvas = {
      width: 640,
      height: 640,
      clientWidth: 640,
      clientHeight: 640,
      getBoundingClientRect: () => ({ width: 640, height: 640 }),
      getContext: (id: string) =>
        id === '2d' ? (mockCtx2d as unknown as CanvasRenderingContext2D) : null,
    } as unknown as HTMLCanvasElement;

    const c2dRenderer = new Canvas2DFallbackPortraitRenderer(c2dCanvas, {
      attachResizeObserver: false,
      qualityTier: 'LOW',
    });
    c2dRenderer.setCompositionAndAtlas(simpleComp, simpleAtlas, {
      trajectories: simpleTraj,
      elapsedMs: 6500,
    });
    activeList = translatedCoordsMid;
    c2dRenderer.setAnimationFrame({
      elapsedMs: 1800,
      finishingIntensity: 0,
      finishingSweepOffset: -0.85,
    });
    expect(translatedCoordsMid.length).toBeGreaterThan(0);
    expect(translatedCoordsMid[0]).not.toBeCloseTo(translatedCoordsEnd[0]!, 1);
    c2dRenderer.dispose();
  });
});

describe('Phase 5 Remediation (P5-02, P5-03, P5-04)', () => {
  const sampleImage = {
    fileName: 'remediation.png',
    mimeType: 'image/png' as const,
    format: 'PNG' as const,
    fileSizeBytes: 2048,
    naturalWidth: 400,
    naturalHeight: 400,
    objectUrl: 'blob:numora-remediation-test',
  };

  function makeDenseComposition(
    count: number,
    seed = 42,
    extraChars: readonly string[] = [],
  ): PortraitComposition {
    const glyphs = ['A', 'B', 'C', 'D', ...extraChars];
    const cols = Math.max(10, Math.ceil(Math.sqrt(count)));
    const rows = Math.max(1, Math.ceil(count / cols));
    const targets: CharacterTarget[] = [];
    for (let i = 0; i < count; i += 1) {
      const cx = (i % cols) / Math.max(1, cols - 1);
      const ry = Math.floor(i / cols) / Math.max(1, rows - 1);
      const priority: 0 | 1 | 2 = i % 30 === 0 ? 0 : i % 3 === 0 ? 1 : 2;
      targets.push({
        id: i + 1,
        char: glyphs[i % glyphs.length]!,
        glyphIndex: i % glyphs.length,
        targetX: (cx * 2 - 1) * 0.9,
        targetY: (ry * 2 - 1) * 0.9,
        targetSize: 0.025,
        targetRotation: 0,
        targetAlpha: 0.92,
        colorR: 0.8,
        colorG: 0.6,
        colorB: 0.4,
        priority,
      });
    }
    return {
      generationId: 1,
      seed,
      aspectRatio: 1,
      widthNorm: 1,
      heightNorm: 1,
      uniqueGraphemes: glyphs,
      targets,
    };
  }

  it('P5-03: selectCanvas2DAnimatedTargetIndices enforces 2,500 cap deterministically with P0 priority and spatial coverage', () => {
    const exact2500 = makeDenseComposition(2500).targets;
    const all2500 = selectCanvas2DAnimatedTargetIndices(exact2500);
    expect(all2500.length).toBe(2500);
    expect(all2500[0]).toBe(0);
    expect(all2500[2499]).toBe(2499);

    for (const total of [2501, 6000, 15000, 55000]) {
      const targets = makeDenseComposition(total).targets;
      const a = selectCanvas2DAnimatedTargetIndices(targets);
      const b = selectCanvas2DAnimatedTargetIndices(targets);
      expect(a.length).toBe(MAX_CANVAS2D_ANIMATED_PARTICLES);
      expect(Array.from(a)).toEqual(Array.from(b));

      // Verify all P0 targets are preserved
      const p0Count = targets.filter((t) => t.priority === 0).length;
      const expectedAllP0 = Math.min(p0Count, MAX_CANVAS2D_ANIMATED_PARTICLES);
      let retainedP0 = 0;
      let qPP = 0;
      let qPN = 0;
      let qNP = 0;
      let qNN = 0;
      for (let i = 0; i < a.length; i += 1) {
        const target = targets[a[i]!]!;
        if (target.priority === 0) retainedP0 += 1;
        if (target.targetX >= 0 && target.targetY >= 0) qPP += 1;
        else if (target.targetX >= 0 && target.targetY < 0) qPN += 1;
        else if (target.targetX < 0 && target.targetY >= 0) qNP += 1;
        else qNN += 1;
      }
      expect(retainedP0).toBe(expectedAllP0);
      expect(Math.min(qPP, qPN, qNP, qNN)).toBeGreaterThan(250);
    }
  });

  it('P5-03: Canvas2D fallback caps animated fillText calls at <= 2,500 across 2.5k/6k/15k/55k and renders 100% at rest', () => {
    for (const count of [2500, 6000, 15000, 55000]) {
      let fillTextCount = 0;
      const mockCtx = {
        setTransform: vi.fn(),
        fillRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        fillText: () => {
          fillTextCount += 1;
        },
        globalAlpha: 1,
        fillStyle: '#000',
        font: '12px sans-serif',
        textAlign: 'center',
        textBaseline: 'middle',
      };
      const canvas = {
        width: 640,
        height: 640,
        clientWidth: 640,
        clientHeight: 640,
        getBoundingClientRect: () => ({ width: 640, height: 640 }),
        getContext: (id: string) =>
          id === '2d' ? (mockCtx as unknown as CanvasRenderingContext2D) : null,
      } as unknown as HTMLCanvasElement;

      const comp = makeDenseComposition(count, 900 + count);
      const atlas = buildSinglePageGlyphAtlasWithRasterizer(
        {
          fontFamily: 'sans-serif',
          fontWeight: 600,
          uniqueGraphemes: comp.uniqueGraphemes,
          qualityTier: 'ULTRA',
          maxTextureSizePx: 1024,
        },
        testRasterizer,
      );
      const bounds = computeCanonicalViewportBounds({
        widthNorm: 1,
        heightNorm: 1,
        cssWidthPx: 640,
        cssHeightPx: 640,
      });
      const trajectories = generateParticleTrajectories({
        composition: comp,
        atlas: atlas.atlas,
        qualityTier: 'ULTRA',
        viewportBounds: bounds,
      });

      const renderer = new Canvas2DFallbackPortraitRenderer(canvas, {
        attachResizeObserver: false,
        qualityTier: 'ULTRA',
        chunkSize: 60000,
      });

      fillTextCount = 0;
      renderer.setCompositionAndAtlas(comp, atlas, {
        trajectories,
        elapsedMs: 6500,
      });
      expect(fillTextCount).toBe(count);

      fillTextCount = 0;
      renderer.setAnimationFrame({
        elapsedMs: 3800,
        finishingIntensity: 0,
        finishingSweepOffset: -0.85,
      });
      expect(fillTextCount).toBeLessThanOrEqual(MAX_CANVAS2D_ANIMATED_PARTICLES);
      expect(fillTextCount).toBe(2500);

      fillTextCount = 0;
      renderer.setAnimationFrame({
        elapsedMs: CANONICAL_ANIMATION_DURATION_MS,
        finishingIntensity: 0,
        finishingSweepOffset: 0.85,
      });
      expect(fillTextCount).toBe(count);

      renderer.dispose();
    }
  });

  it('P5-03: preserves omitted-grapheme index alignment in Canvas2D animated subsampling', () => {
    const comp = makeDenseComposition(4000, 777, ['EXCL']);
    const atlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'sans-serif',
        fontWeight: 600,
        uniqueGraphemes: ['A', 'B', 'C', 'D'],
        qualityTier: 'LOW',
        maxTextureSizePx: 1024,
      },
      testRasterizer,
    );
    const atlasWithOmitted = { ...atlas, omittedGraphemes: ['EXCL'] };
    const drawnX: number[] = [];
    const mockCtx = {
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: (x: number) => drawnX.push(x),
      rotate: vi.fn(),
      fillText: vi.fn(),
      globalAlpha: 1,
      fillStyle: '#000',
      font: '12px sans-serif',
      textAlign: 'center',
      textBaseline: 'middle',
    };
    const canvas = {
      width: 640,
      height: 640,
      clientWidth: 640,
      clientHeight: 640,
      getBoundingClientRect: () => ({ width: 640, height: 640 }),
      getContext: (id: string) =>
        id === '2d' ? (mockCtx as unknown as CanvasRenderingContext2D) : null,
    } as unknown as HTMLCanvasElement;

    const renderer = new Canvas2DFallbackPortraitRenderer(canvas, {
      attachResizeObserver: false,
      qualityTier: 'LOW',
    });
    const bounds = computeCanonicalViewportBounds({
      widthNorm: 1,
      heightNorm: 1,
      cssWidthPx: 640,
      cssHeightPx: 640,
    });
    const trajectories = generateParticleTrajectories({
      composition: comp,
      atlas: atlas.atlas,
      qualityTier: 'LOW',
      viewportBounds: bounds,
    });

    renderer.setCompositionAndAtlas(comp, atlasWithOmitted, {
      trajectories,
      elapsedMs: 1200,
    });
    expect(drawnX.length).toBeLessThanOrEqual(MAX_CANVAS2D_ANIMATED_PARTICLES);
    expect(renderer.getMetrics().omittedTargetCount).toBe(800);
    renderer.dispose();
  });

  it('P5-02: locks playback during regeneration, cooperative atlas upload, generation mismatch, failure, and restores on cancel', () => {
    let state = createInitialStudioState();
    expect(isStudioPlaybackEnabled(state)).toBe(false);
    expect(isStudioPlaybackPreparing(state)).toBe(false);

    state = studioReducer(state, { type: 'SET_IMAGE_SOURCE', image: sampleImage });
    expect(isStudioPlaybackEnabled(state)).toBe(false);
    expect(isStudioPlaybackPreparing(state)).toBe(false);

    const comp1 = makeDenseComposition(100, 1);
    state = studioReducer(state, {
      type: 'GENERATION_STARTED',
      generationId: 1,
      requestedTargetCount: 6000,
      unsupportedGraphemes: [],
    });
    expect(isStudioPlaybackEnabled(state)).toBe(false);
    expect(isStudioPlaybackPreparing(state)).toBe(true);

    state = studioReducer(state, {
      type: 'GENERATION_COMPLETED',
      generationId: 1,
      composition: comp1,
      requestedTargetCount: 6000,
      analysisTimeMs: 40,
      passCounts: [10, 30, 60],
      unsupportedGraphemes: [],
    });
    // Still locked before renderer finishes uploading generation 1
    expect(isStudioPlaybackEnabled(state)).toBe(false);
    expect(isStudioPlaybackPreparing(state)).toBe(true);

    state = studioReducer(state, {
      type: 'SET_RENDERER_STATE',
      renderer: {
        ...state.renderer,
        backend: 'webgl2',
        pipelineStatus: 'ACTIVE',
        isUploading: true,
        renderedGenerationId: null,
      },
    });
    expect(isStudioPlaybackEnabled(state)).toBe(false);
    expect(isStudioPlaybackPreparing(state)).toBe(true);

    state = studioReducer(state, {
      type: 'SET_RENDERER_STATE',
      renderer: {
        ...state.renderer,
        backend: 'webgl2',
        pipelineStatus: 'ACTIVE',
        isUploading: false,
        renderedGenerationId: 1,
      },
    });
    expect(isStudioPlaybackEnabled(state)).toBe(true);
    expect(isStudioPlaybackPreparing(state)).toBe(false);

    // Regeneration locks playback synchronously when GENERATION_STARTED fires
    state = studioReducer(state, {
      type: 'GENERATION_STARTED',
      generationId: 2,
      requestedTargetCount: 55000,
      unsupportedGraphemes: [],
    });
    expect(isStudioPlaybackEnabled(state)).toBe(false);
    expect(isStudioPlaybackPreparing(state)).toBe(true);

    // Cancellation while Gen 1 composition + uploaded GPU buffers remain valid unlocks Gen 1 again
    const cancelledState = studioReducer(state, {
      type: 'GENERATION_CANCELLED',
      generationId: 2,
    });
    expect(isStudioPlaybackEnabled(cancelledState)).toBe(true);
    expect(isStudioPlaybackPreparing(cancelledState)).toBe(false);

    // Failure keeps playback locked cleanly without remaining in preparing state
    const failedState = studioReducer(state, {
      type: 'GENERATION_FAILED',
      generationId: 2,
      error: 'Simulated worker failure',
    });
    expect(isStudioPlaybackEnabled(failedState)).toBe(false);
    expect(isStudioPlaybackPreparing(failedState)).toBe(false);

    // Gen 2 completion while renderer still holds Gen 1 remains locked until Gen 2 finishes upload
    const comp2 = { ...makeDenseComposition(200, 2), generationId: 2 };
    const postGen2 = studioReducer(state, {
      type: 'GENERATION_COMPLETED',
      generationId: 2,
      composition: comp2,
      requestedTargetCount: 55000,
      analysisTimeMs: 90,
      passCounts: [20, 60, 120],
      unsupportedGraphemes: [],
    });
    expect(isStudioPlaybackEnabled(postGen2)).toBe(false);
    expect(isStudioPlaybackPreparing(postGen2)).toBe(true);
  });

  it('P5-04: computeTimelineKeyboardSeekMs uses visible 100ms arrow steps, 25ms Shift steps, 500ms Page steps, and Home/End clamps', () => {
    expect(computeTimelineKeyboardSeekMs(0, 'ArrowRight')).toBe(100);
    expect(computeTimelineKeyboardSeekMs(100, 'ArrowRight')).toBe(200);
    expect(computeTimelineKeyboardSeekMs(250, 'ArrowUp')).toBe(350);
    expect(computeTimelineKeyboardSeekMs(250, 'ArrowLeft')).toBe(150);
    expect(computeTimelineKeyboardSeekMs(50, 'ArrowLeft')).toBe(0);
    expect(computeTimelineKeyboardSeekMs(6450, 'ArrowRight')).toBe(6500);
    expect(computeTimelineKeyboardSeekMs(1000, 'ArrowRight', true)).toBe(1025);
    expect(computeTimelineKeyboardSeekMs(1000, 'ArrowLeft', true)).toBe(975);
    expect(computeTimelineKeyboardSeekMs(1000, 'PageUp')).toBe(1500);
    expect(computeTimelineKeyboardSeekMs(200, 'PageDown')).toBe(0);
    expect(computeTimelineKeyboardSeekMs(3250, 'Home')).toBe(0);
    expect(computeTimelineKeyboardSeekMs(1200, 'End')).toBe(6500);
    expect(computeTimelineKeyboardSeekMs(1200, 'Enter')).toBeNull();
  });
});
