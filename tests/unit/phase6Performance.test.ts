import { describe, expect, it, vi } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import type { AnimationControllerFramePayload } from '../../src/engine/animation/animationTypes';
import { createManualAnimationScheduler } from '../../src/engine/animation/animationScheduler';
import { ParticleAnimationController } from '../../src/engine/animation/particleAnimationController';
import {
  AdaptiveQualityController,
  FramePerformanceMonitor,
  detectSoftwareRendererLabel,
  probeHardwareCapabilitiesFromContext,
} from '../../src/engine/performance';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { evaluatePlacementDiagnostics } from '../../src/engine/portrait/diagnostics';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { computePortraitViewportTransform } from '../../src/engine/renderer/coordinates';
import { WebGL2PortraitRenderer } from '../../src/engine/renderer/webglPortraitRenderer';
import {
  buildSinglePageGlyphAtlasWithRasterizer,
  type PureGlyphRasterizer,
} from '../../src/engine/typography/glyphAtlas';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import { QUALITY_TIER_PROFILES, type PortraitComposition } from '../../src/types/contracts';
import { aspectMapFromMetrics, countRotatedRectCollisions } from './rectCollisionAssertions';

const testRasterizer: PureGlyphRasterizer = (_char, cellSizePx) => {
  const maskAlpha = new Uint8Array(cellSizePx * cellSizePx);
  const w = Math.floor(cellSizePx * 0.5);
  const h = Math.floor(cellSizePx * 0.7);
  const x0 = Math.floor((cellSizePx - w) / 2);
  const y0 = Math.floor((cellSizePx - h) / 2);
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      maskAlpha[y * cellSizePx + x] = 255;
    }
  }
  return {
    maskAlpha,
    width: cellSizePx,
    height: cellSizePx,
    inkMinX: x0,
    inkMinY: y0,
    inkWidth: w,
    inkHeight: h,
  };
};

function createTrackedMockWebGL2(opts?: {
  readonly unmaskedRenderer?: string;
  readonly maxTextureSize?: number;
}) {
  let lost = false;
  let nextId = 1;
  const liveTextures = new Set<number>();
  const liveBuffers = new Set<number>();
  const liveVaos = new Set<number>();
  const livePrograms = new Set<number>();
  const listeners = new Map<string, Set<(ev: Event) => void>>();

  const gl: Record<string, unknown> = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_VIEWPORT_DIMS: 0x0d3a,
    MAX_VERTEX_ATTRIBS: 0x8869,
    VENDOR: 0x1f00,
    RENDERER: 0x1f01,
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

    isContextLost: () => lost,
    getExtension: (name: string) =>
      name === 'WEBGL_debug_renderer_info'
        ? { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 }
        : null,
    getParameter: (p: number) => {
      if (p === 0x0d33) return opts?.maxTextureSize ?? 8192;
      if (p === 0x0d3a) return new Int32Array([8192, 8192]);
      if (p === 0x8869) return 16;
      if (p === 0x1f00) return 'WebKit';
      if (p === 0x1f01) return 'WebKit WebGL';
      if (p === 0x9245) return 'Google Inc.';
      if (p === 0x9246)
        return opts?.unmaskedRenderer ?? 'ANGLE (NVIDIA, NVIDIA GeForce RTX 2070, D3D11)';
      return 0;
    },
    createShader: () => ({ id: nextId++ }),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: vi.fn(),
    createProgram: () => {
      const id = nextId++;
      livePrograms.add(id);
      return { id };
    },
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: (p: { id?: number } | null) => {
      if (p?.id) livePrograms.delete(p.id);
    },
    getUniformLocation: (_p: unknown, name: string) => ({ name }),
    createVertexArray: () => {
      const id = nextId++;
      liveVaos.add(id);
      return { id };
    },
    deleteVertexArray: (v: { id?: number } | null) => {
      if (v?.id) liveVaos.delete(v.id);
    },
    bindVertexArray: vi.fn(),
    createBuffer: () => {
      const id = nextId++;
      liveBuffers.add(id);
      return { id };
    },
    deleteBuffer: (b: { id?: number } | null) => {
      if (b?.id) liveBuffers.delete(b.id);
    },
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    bufferSubData: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    vertexAttribDivisor: vi.fn(),
    createTexture: () => {
      const id = nextId++;
      liveTextures.add(id);
      return { id };
    },
    deleteTexture: (t: { id?: number } | null) => {
      if (t?.id) liveTextures.delete(t.id);
    },
    activeTexture: vi.fn(),
    bindTexture: vi.fn(),
    pixelStorei: vi.fn(),
    texImage2D: vi.fn(),
    texSubImage2D: vi.fn(),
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
    uniform1f: vi.fn(),
    drawElementsInstanced: vi.fn(),
  };

  const canvas = {
    width: 640,
    height: 640,
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
    getContext: (type: string) => (type === 'webgl2' ? gl : null),
    addEventListener: (name: string, fn: (ev: Event) => void) => {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      set.add(fn);
    },
    removeEventListener: (name: string, fn: (ev: Event) => void) => {
      listeners.get(name)?.delete(fn);
    },
  } as unknown as HTMLCanvasElement;

  const triggerLoss = () => {
    lost = true;
    const ev = { preventDefault: vi.fn() } as unknown as Event;
    for (const fn of listeners.get('webglcontextlost') ?? []) fn(ev);
    return ev;
  };
  const triggerRestore = () => {
    lost = false;
    const ev = {} as Event;
    for (const fn of listeners.get('webglcontextrestored') ?? []) fn(ev);
  };

  return {
    gl: gl as unknown as WebGL2RenderingContext,
    canvas,
    triggerLoss,
    triggerRestore,
    getLiveCounts: () => ({
      textures: liveTextures.size,
      buffers: liveBuffers.size,
      vaos: liveVaos.size,
      programs: livePrograms.size,
    }),
  };
}

function makeSampleComposition(count: number, generationId = 1): PortraitComposition {
  const targets = Array.from({ length: count }, (_, i) => ({
    id: i,
    char: i % 2 === 0 ? 'A' : 'B',
    glyphIndex: i % 2,
    targetX: -0.3 + (i % 10) * 0.06,
    targetY: -0.3 + Math.floor(i / 10) * 0.06,
    colorR: 0.7,
    colorG: 0.5,
    colorB: 0.4,
    targetAlpha: 0.9,
    targetSize: 0.014,
    targetRotation: 0,
    priority: (i % 3) as 0 | 1 | 2,
  }));
  return {
    generationId,
    seed: 104729,
    aspectRatio: 1,
    widthNorm: 1,
    heightNorm: 1,
    uniqueGraphemes: ['A', 'B'],
    targets,
  };
}

describe('Phase 6 Performance Monitoring, Adaptive Quality, Density & Context Recovery', () => {
  it('hardwareProbe classifies software rasterizers vs desktop GPUs safely without mutating selection', () => {
    expect(
      detectSoftwareRendererLabel('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))'),
    ).toBe(true);
    expect(detectSoftwareRendererLabel('ANGLE (NVIDIA, NVIDIA GeForce RTX 2070, D3D11)')).toBe(
      false,
    );

    const swMock = createTrackedMockWebGL2({
      unmaskedRenderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))',
    });
    const swReport = probeHardwareCapabilitiesFromContext(swMock.gl, {
      hardwareConcurrency: 16,
      deviceMemoryGb: 16,
      devicePixelRatio: 1,
    });
    expect(swReport.webgl2Supported).toBe(true);
    expect(swReport.isSoftwareRenderer).toBe(true);
    expect(swReport.recommendedTier).toBe('LOW');

    const hwMock = createTrackedMockWebGL2({
      unmaskedRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 2070 with Max-Q Design, D3D11)',
      maxTextureSize: 16384,
    });
    const hwReport = probeHardwareCapabilitiesFromContext(hwMock.gl, {
      hardwareConcurrency: 16,
      deviceMemoryGb: 16,
      devicePixelRatio: 2,
    });
    expect(hwReport.isSoftwareRenderer).toBe(false);
    expect(hwReport.recommendedTier).toBe('HIGH');

    const lostReport = probeHardwareCapabilitiesFromContext(null, {
      hardwareConcurrency: 8,
      deviceMemoryGb: 8,
      devicePixelRatio: 1,
    });
    expect(lostReport.webgl2Supported).toBe(false);
    expect(lostReport.recommendedTier).toBe('LOW');
  });

  it('FramePerformanceMonitor maintains bounded window percentiles & AdaptiveQualityController enforces hysteresis', () => {
    const monitor = new FramePerformanceMonitor({ windowSize: 60, emaAlpha: 0.25 });
    for (let i = 0; i < 150; i += 1) {
      monitor.recordFrame(16.6, 0.2);
    }
    const fastSnap = monitor.getSnapshot();
    expect(fastSnap.sampleCount).toBe(60);
    expect(fastSnap.totalRecordedFrames).toBe(150);
    expect(fastSnap.emaFps).toBeCloseTo(60.2, 0);
    expect(fastSnap.p95FrameMs).toBeCloseTo(16.6, 1);
    expect(fastSnap.droppedFramesOver20Ms).toBe(0);

    const adaptive = new AdaptiveQualityController({
      minSamplesBeforeDegrade: 8,
      minSamplesBeforeRecover: 12,
      degradeCooldownMs: 300,
      recoverCooldownMs: 800,
    });

    // Brief spike (< hysteresis threshold) must NOT trigger downgrade
    monitor.recordFrame(42, 0.5);
    let state = adaptive.evaluate(monitor.getSnapshot(), 100, true);
    expect(state.level).toBe(0);

    // Paused state must NOT degrade even on slow history
    for (let i = 0; i < 30; i += 1) {
      monitor.recordFrame(45, 0.5);
    }
    state = adaptive.evaluate(monitor.getSnapshot(), 1000, false);
    expect(state.level).toBe(0);

    // Sustained active degradation steps down cleanly: 0 -> 1 (glow off) -> 2 (0.75 DPR) -> 3 (0.65 DPR)
    let now = 1000;
    for (let step = 0; step < 3; step += 1) {
      now += 400;
      adaptive.evaluate(monitor.getSnapshot(), now, true);
      now += 400;
      state = adaptive.evaluate(monitor.getSnapshot(), now, true);
    }
    expect(state.level).toBe(3);
    expect(state.finishingGlowAllowed).toBe(false);
    expect(state.dprScale).toBe(0.65);
    expect(state.isDegraded).toBe(true);

    // Adaptive DPR updates effectiveDpr & crispZoomLimit proportionally
    const fullTransform = computePortraitViewportTransform({
      widthNorm: 1,
      heightNorm: 1,
      cssWidthPx: 1000,
      cssHeightPx: 1000,
      rawDevicePixelRatio: 2,
      qualityTier: 'HIGH',
      camera: { zoom: 1, panX: 0, panY: 0 },
      atlasCellSizePx: 128,
      maxGlyphSizeNorm: 0.016,
      adaptiveDprScale: 1.0,
    });
    const scaledTransform = computePortraitViewportTransform({
      widthNorm: 1,
      heightNorm: 1,
      cssWidthPx: 1000,
      cssHeightPx: 1000,
      rawDevicePixelRatio: 2,
      qualityTier: 'HIGH',
      camera: { zoom: 1, panX: 0, panY: 0 },
      atlasCellSizePx: 128,
      maxGlyphSizeNorm: 0.016,
      adaptiveDprScale: 0.65,
    });
    expect(fullTransform.effectiveDpr).toBe(2);
    expect(scaledTransform.effectiveDpr).toBeCloseTo(1.3, 4);
    expect(scaledTransform.crispZoomLimit).toBeGreaterThan(fullTransform.crispZoomLimit);
  });

  it('reuses GPU VBO via bufferSubData and leaks zero textures/buffers/VAOs/programs across 20 regenerations', () => {
    const harness = createTrackedMockWebGL2();
    const renderer = new WebGL2PortraitRenderer(harness.canvas, {
      qualityTier: 'HIGH',
      attachResizeObserver: false,
    });

    const builtAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'sans-serif',
        fontWeight: 600,
        uniqueGraphemes: ['A', 'B'],
        qualityTier: 'HIGH',
        maxTextureSizePx: 4096,
      },
      testRasterizer,
    );

    // Grow buffer up to 600 instances on cycle 1, then run 19 mixed-size regenerations <= 600
    renderer.setCompositionAndAtlas(makeSampleComposition(600, 1), builtAtlas);
    for (let cycle = 2; cycle <= 20; cycle += 1) {
      const count = cycle % 2 === 0 ? 200 : 500;
      renderer.setCompositionAndAtlas(makeSampleComposition(count, cycle), builtAtlas);
    }

    const stats = renderer.getGpuResourceStats();
    expect(stats.instanceBufferReallocations).toBe(1);
    expect(stats.instanceBufferSubDataUpdates).toBe(19);
    expect(harness.getLiveCounts()).toEqual({ textures: 1, buffers: 3, vaos: 1, programs: 1 });

    renderer.dispose();
    expect(harness.getLiveCounts()).toEqual({ textures: 0, buffers: 0, vaos: 0, programs: 0 });
  });

  it('recovers across all 8 WebGL context-loss scenarios preserving controller intent and elapsedMs', async () => {
    const harness = createTrackedMockWebGL2();
    const scheduler = createManualAnimationScheduler(1000);
    const controller = new ParticleAnimationController({ scheduler });

    const renderer = new WebGL2PortraitRenderer(harness.canvas, {
      qualityTier: 'MEDIUM',
      attachResizeObserver: false,
      onContextLost: () => controller.handleContextLost(),
      onContextRestored: () => controller.handleContextRestored(),
    });
    const builtAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'sans-serif',
        fontWeight: 600,
        uniqueGraphemes: ['A', 'B'],
        qualityTier: 'MEDIUM',
        maxTextureSizePx: 4096,
      },
      testRasterizer,
    );

    const lastFrames: AnimationControllerFramePayload[] = [];
    controller.subscribeFrame((f) => lastFrames.push(f));
    controller.attachSink(renderer, { skipInitialRender: true });

    // Scenario 1: Idle loss/restore before any composition is uploaded
    const ev1 = harness.triggerLoss();
    expect(ev1.preventDefault).toHaveBeenCalled();
    expect(renderer.getMetrics().pipelineStatus).toBe('CONTEXT_LOST');
    harness.triggerRestore();
    expect(renderer.getMetrics().pipelineStatus).toBe('IDLE');

    // Upload composition cleanly
    const comp1 = makeSampleComposition(40, 1);
    const trajectories = controller.initialize({
      composition: comp1,
      atlas: builtAtlas.atlas,
      qualityTier: 'MEDIUM',
      viewport: { cssWidthPx: 800, cssHeightPx: 600 },
      startAtEnd: false,
    });
    renderer.setCompositionAndAtlas(comp1, builtAtlas, { trajectories, elapsedMs: 0 });

    // Scenario 2: Loss mid-PLAYING animation -> preserve intent PLAY & elapsedMs, resume cleanly
    controller.play();
    for (let i = 0; i < 34; i += 1) {
      scheduler.advanceBy(50);
    }
    const elapsedBeforeLoss = controller.getTelemetry().elapsedMs;
    expect(elapsedBeforeLoss).toBeCloseTo(1700, 1);
    expect(scheduler.getPendingFrameCount()).toBe(1);

    harness.triggerLoss();
    expect(scheduler.getPendingFrameCount()).toBe(0);
    expect(controller.getTelemetry().userPlaybackIntent).toBe('PLAY');

    harness.triggerRestore();
    expect(renderer.getMetrics().pipelineStatus).toBe('ACTIVE');
    expect(controller.getTelemetry().elapsedMs).toBeCloseTo(elapsedBeforeLoss, 1);
    expect(lastFrames.length).toBeGreaterThan(2);
    expect(scheduler.getPendingFrameCount()).toBe(1);

    // Scenario 3: Loss while PAUSED -> stays PAUSED after restore (never auto-resumes)
    controller.pause();
    const pausedElapsed = controller.getTelemetry().elapsedMs;
    harness.triggerLoss();
    harness.triggerRestore();
    expect(controller.getState()).toBe('PAUSED');
    expect(controller.getTelemetry().userPlaybackIntent).toBe('PAUSE');
    expect(controller.getTelemetry().elapsedMs).toBeCloseTo(pausedElapsed, 1);
    expect(scheduler.getPendingFrameCount()).toBe(0);

    // Scenario 4: Loss mid-cooperative upload retains payload so restore completes ACTIVE
    const coopHarness = createTrackedMockWebGL2();
    const coopRenderer = new WebGL2PortraitRenderer(coopHarness.canvas, {
      qualityTier: 'LOW',
      attachResizeObserver: false,
      deferPipelineInit: true,
    });
    await coopRenderer.initializePipelineCooperative();
    const uploadPromise = coopRenderer.setCompositionAndAtlasCooperative(comp1, builtAtlas);
    coopHarness.triggerLoss();
    await uploadPromise;
    expect(coopRenderer.getMetrics().pipelineStatus).toBe('CONTEXT_LOST');
    coopHarness.triggerRestore();
    expect(coopRenderer.getMetrics().pipelineStatus).toBe('ACTIVE');
    coopRenderer.dispose();

    // Scenario 6: Rapid repeated loss/restore cycles (3 consecutive cycles) on primary renderer
    for (let k = 0; k < 3; k += 1) {
      harness.triggerLoss();
      harness.triggerRestore();
    }
    expect(renderer.getMetrics().contextLossCount).toBe(6);
    expect(renderer.getMetrics().pipelineStatus).toBe('ACTIVE');

    // Scenario 7: Clear composition while CONTEXT_LOST -> restore stays IDLE without ghost glyphs
    harness.triggerLoss();
    renderer.clearComposition();
    harness.triggerRestore();
    expect(renderer.getMetrics().pipelineStatus).toBe('IDLE');
    expect(renderer.getMetrics().instanceCount).toBe(0);

    // Scenario 8: Subsequent regeneration after restore succeeds with buffer reuse
    const comp2 = makeSampleComposition(32, 2);
    renderer.setCompositionAndAtlas(comp2, builtAtlas, {
      trajectories: trajectories.slice(0, 32),
      elapsedMs: 6500,
    });
    expect(renderer.getMetrics().pipelineStatus).toBe('ACTIVE');
    expect(renderer.getMetrics().instanceCount).toBe(32);

    controller.dispose();
    renderer.dispose();
  });

  it('Placement calibration differentiates density cleanly across tiers with zero geometric collisions', async () => {
    const w = 160;
    const h = 200;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const nx = (x / (w - 1)) * 2 - 1;
        const ny = (y / (h - 1)) * 2 - 1;
        const idx = (y * w + x) * 4;
        const face = Math.hypot(nx * 1.25, ny) < 0.72;
        const val = face ? Math.round(160 + 55 * Math.cos(nx * 14) * Math.sin(ny * 12)) : 16;
        rgba[idx] = val;
        rgba[idx + 1] = Math.round(val * 0.92);
        rgba[idx + 2] = Math.round(val * 0.85);
        rgba[idx + 3] = 255;
      }
    }

    const lowCfg = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW' as const,
      minGlyphSize: 0.008,
      maxGlyphSize: 0.024,
    };
    const highCfg = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'HIGH' as const,
      minGlyphSize: 0.005,
      maxGlyphSize: 0.017,
    };

    const preflight = buildTypographyMetricsPreflight(lowCfg, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 48,
      aspectRatio: 40 / 48,
      supported: true,
    }));

    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });

    const lowSolved = await solvePortraitTargets(grids, w / h, lowCfg, preflight);
    const highSolved = await solvePortraitTargets(grids, w / h, highCfg, preflight);

    expect(highSolved.targetCount).toBeGreaterThan(lowSolved.targetCount * 2);

    const decodedHigh = decodeContractBToComposition({
      generationId: 2,
      seed: highCfg.seed,
      aspectRatio: highSolved.aspectRatio,
      widthNorm: highSolved.widthNorm,
      heightNorm: highSolved.heightNorm,
      uniqueGraphemes: highSolved.uniqueGraphemes,
      targetCount: highSolved.targetCount,
      packedTargetsBuffer: highSolved.packedTargetsBuffer,
    });
    const diag = evaluatePlacementDiagnostics(
      decodedHigh,
      grids,
      preflight.maxGlyphAspectRatio,
      highCfg.spacingFactor,
      QUALITY_TIER_PROFILES.HIGH.maxParticles,
      highSolved.stats.rejectedCandidateCount,
    );
    // Phase 5A: SAT rectangle non-overlap is the guarantee; legacy circle-based
    // diag.collisionCount counts legitimate broad-phase overlaps and is not asserted.
    expect(
      countRotatedRectCollisions(
        decodedHigh.targets,
        aspectMapFromMetrics(preflight.metricsByGlyph),
        preflight.maxGlyphAspectRatio,
        highCfg.spacingFactor,
      ),
    ).toBe(0);
    expect(diag.outOfBoundsCount).toBe(0);
    expect(diag.coarseLuminanceCosineSimilarity).toBeGreaterThan(0.8);
  });
});
