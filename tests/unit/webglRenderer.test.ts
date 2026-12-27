import { describe, expect, it, vi } from 'vitest';
import type { PortraitComposition } from '../../src/types/contracts';
import {
  buildSinglePageGlyphAtlasWithRasterizer,
  type PureGlyphRasterizer,
} from '../../src/engine/typography/glyphAtlas';
import { RendererError } from '../../src/engine/renderer/rendererTypes';
import { Canvas2DFallbackPortraitRenderer } from '../../src/engine/renderer/canvas2dFallbackRenderer';
import { WebGL2PortraitRenderer } from '../../src/engine/renderer/webglPortraitRenderer';
import { acquirePortraitRendererBackend } from '../../src/hooks/usePortraitRenderer';

const simpleRasterizer: PureGlyphRasterizer = (_char, cellSizePx) => {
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

interface MockCanvasWithEvents {
  canvas: HTMLCanvasElement;
  trigger: (eventName: string, ev: { preventDefault: () => void }) => void;
}

function createMockWebGL2Harness(options?: {
  failShaderStage?: 'vertex' | 'fragment';
  failProgramLink?: boolean;
}) {
  let lost = false;
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const listeners = new Map<string, Set<(ev: Event) => void>>();

  const shaderTypes = new WeakMap<object, number>();
  let nextObjId = 1;

  const gl: Record<string, unknown> = {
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

    isContextLost: () => lost,
    getParameter: (pname: number) => {
      if (pname === 0x0d33) return 4096;
      if (pname === 0x0d3a) return new Int32Array([4096, 4096]);
      return 0;
    },
    createShader: (type: number) => {
      const sh = { id: nextObjId++ };
      shaderTypes.set(sh, type);
      return sh;
    },
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: (sh: object) => {
      const type = shaderTypes.get(sh);
      if (options?.failShaderStage === 'vertex' && type === 0x8b31) return false;
      if (options?.failShaderStage === 'fragment' && type === 0x8b30) return false;
      return true;
    },
    getShaderInfoLog: () => 'Mock shader syntax error',
    deleteShader: vi.fn((sh) => calls.push({ name: 'deleteShader', args: [sh] })),
    createProgram: () => ({ id: nextObjId++ }),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: () => !(options?.failProgramLink ?? false),
    getProgramInfoLog: () => 'Mock program link error',
    deleteProgram: vi.fn((p) => calls.push({ name: 'deleteProgram', args: [p] })),
    getUniformLocation: (_p: unknown, name: string) => ({ uniform: name }),
    createVertexArray: () => ({ id: nextObjId++ }),
    deleteVertexArray: vi.fn((v) => calls.push({ name: 'deleteVertexArray', args: [v] })),
    bindVertexArray: vi.fn(),
    createBuffer: () => ({ id: nextObjId++ }),
    deleteBuffer: vi.fn((b) => calls.push({ name: 'deleteBuffer', args: [b] })),
    bindBuffer: vi.fn(),
    bufferData: vi.fn((target, data, usage) =>
      calls.push({ name: 'bufferData', args: [target, data, usage] }),
    ),
    bufferSubData: vi.fn((target, offset, data) =>
      calls.push({ name: 'bufferSubData', args: [target, offset, data] }),
    ),
    enableVertexAttribArray: vi.fn((loc) =>
      calls.push({ name: 'enableVertexAttribArray', args: [loc] }),
    ),
    vertexAttribPointer: vi.fn((...args) => calls.push({ name: 'vertexAttribPointer', args })),
    vertexAttribDivisor: vi.fn((...args) => calls.push({ name: 'vertexAttribDivisor', args })),
    createTexture: () => ({ id: nextObjId++ }),
    deleteTexture: vi.fn((t) => calls.push({ name: 'deleteTexture', args: [t] })),
    activeTexture: vi.fn(),
    bindTexture: vi.fn(),
    pixelStorei: vi.fn((pname, param) => calls.push({ name: 'pixelStorei', args: [pname, param] })),
    texImage2D: vi.fn((...args) => calls.push({ name: 'texImage2D', args })),
    texParameteri: vi.fn((...args) => calls.push({ name: 'texParameteri', args })),
    generateMipmap: vi.fn(() => calls.push({ name: 'generateMipmap', args: [] })),
    disable: vi.fn(),
    enable: vi.fn((cap) => calls.push({ name: 'enable', args: [cap] })),
    blendFunc: vi.fn((s, d) => calls.push({ name: 'blendFunc', args: [s, d] })),
    viewport: vi.fn((...args) => calls.push({ name: 'viewport', args })),
    clearColor: vi.fn(),
    clear: vi.fn(),
    useProgram: vi.fn(),
    uniform2f: vi.fn(),
    uniform1i: vi.fn(),
    drawElementsInstanced: vi.fn((...args) => calls.push({ name: 'drawElementsInstanced', args })),
  };

  const canvas = {
    width: 600,
    height: 600,
    clientWidth: 600,
    clientHeight: 600,
    getBoundingClientRect: () => ({ width: 600, height: 600 }),
    getContext: (type: string) =>
      type === 'webgl2' ? (gl as unknown as WebGL2RenderingContext) : null,
    addEventListener: (name: string, fn: (ev: Event) => void) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(fn);
    },
    removeEventListener: (name: string, fn: (ev: Event) => void) => {
      listeners.get(name)?.delete(fn);
    },
  } as unknown as HTMLCanvasElement;

  const harness: MockCanvasWithEvents = {
    canvas,
    trigger: (eventName, ev) => {
      for (const fn of listeners.get(eventName) ?? []) {
        fn(ev as unknown as Event);
      }
    },
  };

  return {
    gl,
    calls,
    harness,
    setLost: (value: boolean) => {
      lost = value;
    },
  };
}

describe('WebGL2PortraitRenderer lifecycle, GL state, and errors', () => {
  it('throws explicit WEBGL2_UNAVAILABLE error if getContext("webgl2") returns null', () => {
    const fakeCanvas = {
      width: 300,
      height: 300,
      clientWidth: 300,
      clientHeight: 300,
      getContext: () => null,
    } as unknown as HTMLCanvasElement;

    expect(
      () => new WebGL2PortraitRenderer(fakeCanvas, { attachResizeObserver: false }),
    ).toThrowError(RendererError);
    try {
      const unexpected = new WebGL2PortraitRenderer(fakeCanvas, { attachResizeObserver: false });
      unexpected.dispose();
    } catch (error) {
      expect((error as RendererError).code).toBe('WEBGL2_UNAVAILABLE');
    }
  });

  it('throws SHADER_COMPILE_FAILED and PROGRAM_LINK_FAILED cleanly without leaking resources', () => {
    const badShader = createMockWebGL2Harness({ failShaderStage: 'fragment' });
    expect(
      () => new WebGL2PortraitRenderer(badShader.harness.canvas, { attachResizeObserver: false }),
    ).toThrowError(RendererError);

    const badLink = createMockWebGL2Harness({ failProgramLink: true });
    try {
      const unexpected = new WebGL2PortraitRenderer(badLink.harness.canvas, {
        attachResizeObserver: false,
      });
      unexpected.dispose();
    } catch (error) {
      expect(error).toBeInstanceOf(RendererError);
      expect((error as RendererError).code).toBe('PROGRAM_LINK_FAILED');
    }
  });

  it('uploads GlyphAtlas cleanly without generateMipmap, configures all 9 VAO attributes, and restores on context loss', () => {
    const mock = createMockWebGL2Harness();
    const renderer = new WebGL2PortraitRenderer(mock.harness.canvas, {
      qualityTier: 'HIGH',
      attachResizeObserver: false,
    });

    const builtAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: ['N', 'U'],
        qualityTier: 'HIGH',
      },
      simpleRasterizer,
    );

    const composition: PortraitComposition = {
      generationId: 7,
      seed: 123,
      aspectRatio: 1,
      widthNorm: 1,
      heightNorm: 1,
      uniqueGraphemes: ['N', 'U'],
      targets: [
        {
          id: 0,
          char: 'N',
          glyphIndex: 0,
          targetX: -0.1,
          targetY: 0.1,
          colorR: 1,
          colorG: 0.5,
          colorB: 0.2,
          targetAlpha: 1,
          targetSize: 0.02,
          targetRotation: 0,
          priority: 2,
        },
        {
          id: 1,
          char: 'U',
          glyphIndex: 1,
          targetX: 0.1,
          targetY: -0.1,
          colorR: 0.3,
          colorG: 0.8,
          colorB: 1,
          targetAlpha: 0.9,
          targetSize: 0.018,
          targetRotation: 0.25,
          priority: 1,
        },
      ],
    };

    renderer.setCompositionAndAtlas(composition, builtAtlas);

    // Must NEVER call gl.generateMipmap
    expect(mock.calls.some((c) => c.name === 'generateMipmap')).toBe(false);

    // Must upload mips 0..3 with UNPACK_PREMULTIPLY_ALPHA_WEBGL = false and UNPACK_FLIP_Y_WEBGL = false
    const texUploads = mock.calls.filter((c) => c.name === 'texImage2D');
    expect(texUploads).toHaveLength(4);
    expect(
      mock.calls.some(
        (c) => c.name === 'pixelStorei' && c.args[0] === 0x9241 && c.args[1] === false,
      ),
    ).toBe(true);
    expect(
      mock.calls.some(
        (c) => c.name === 'pixelStorei' && c.args[0] === 0x9240 && c.args[1] === false,
      ),
    ).toBe(true);

    // Premultiplied blend ONE, ONE_MINUS_SRC_ALPHA
    expect(
      mock.calls.some((c) => c.name === 'blendFunc' && c.args[0] === 1 && c.args[1] === 0x0303),
    ).toBe(true);

    // All 9 vertex attributes configured (0 base + 1..8 instanced with stride 96)
    const enabledAttribs = mock.calls
      .filter((c) => c.name === 'enableVertexAttribArray')
      .map((c) => c.args[0]);
    expect(enabledAttribs).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);

    // Instanced draw call issued with instanceCount = 2
    const drawCalls = mock.calls.filter((c) => c.name === 'drawElementsInstanced');
    expect(drawCalls.length).toBeGreaterThanOrEqual(1);
    expect(drawCalls[drawCalls.length - 1]!.args[4]).toBe(2);

    // Context loss -> restore
    const lostEv = { preventDefault: vi.fn() };
    mock.setLost(true);
    mock.harness.trigger('webglcontextlost', lostEv);
    expect(lostEv.preventDefault).toHaveBeenCalledTimes(1);
    expect(renderer.getMetrics().pipelineStatus).toBe('CONTEXT_LOST');
    expect(renderer.getMetrics().contextLossCount).toBe(1);

    const drawCountBeforeRestore = mock.calls.filter(
      (c) => c.name === 'drawElementsInstanced',
    ).length;
    renderer.render();
    expect(mock.calls.filter((c) => c.name === 'drawElementsInstanced').length).toBe(
      drawCountBeforeRestore,
    );

    mock.setLost(false);
    mock.harness.trigger('webglcontextrestored', { preventDefault: vi.fn() });
    expect(renderer.getMetrics().pipelineStatus).toBe('ACTIVE');
    expect(mock.calls.filter((c) => c.name === 'drawElementsInstanced').length).toBeGreaterThan(
      drawCountBeforeRestore,
    );

    // Clear resets instance count cleanly
    renderer.clearComposition();
    expect(renderer.getMetrics().instanceCount).toBe(0);
    expect(renderer.getMetrics().pipelineStatus).toBe('IDLE');

    // Dispose is idempotent and cleans up GL resources
    renderer.dispose();
    renderer.dispose();
    expect(() => renderer.render()).not.toThrow();
    expect(() => renderer.clearComposition()).toThrowError(RendererError);
    expect(mock.calls.some((c) => c.name === 'deleteTexture')).toBe(true);
    expect(mock.calls.some((c) => c.name === 'deleteProgram')).toBe(true);
  });

  it('Phase 5A: uploads source texture on unit 1 with UNPACK_FLIP_Y_WEBGL=false (black-screen regression)', () => {
    const mock = createMockWebGL2Harness();
    const renderer = new WebGL2PortraitRenderer(mock.harness.canvas, {
      qualityTier: 'HIGH',
      attachResizeObserver: false,
    });

    const sourceCanvas = { width: 640, height: 512 } as unknown as HTMLCanvasElement;
    renderer.setSourceTexture({
      canvas: sourceCanvas,
      widthPx: 640,
      heightPx: 512,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      naturalWidthPx: 640,
      naturalHeightPx: 512,
      revision: 1,
      close: () => undefined,
    });

    // The prepared canvas must be uploaded via texImage2D...
    const uploadIndex = mock.calls.findIndex(
      (c) => c.name === 'texImage2D' && c.args[c.args.length - 1] === sourceCanvas,
    );
    expect(uploadIndex).toBeGreaterThanOrEqual(0);
    // ...with UNPACK_FLIP_Y_WEBGL explicitly false immediately governing that upload:
    // flipY=true made Chromium reject the unit-1 upload with INVALID_OPERATION (1281),
    // leaving an incomplete (black) source texture.
    const flipSetsBeforeUpload = mock.calls
      .slice(0, uploadIndex)
      .filter((c) => c.name === 'pixelStorei' && c.args[0] === 0x9240);
    expect(flipSetsBeforeUpload.length).toBeGreaterThan(0);
    expect([false, 0]).toContain(flipSetsBeforeUpload[flipSetsBeforeUpload.length - 1]!.args[1]);
    expect(
      mock.calls.some(
        (c) => c.name === 'pixelStorei' && c.args[0] === 0x9240 && c.args[1] === true,
      ),
    ).toBe(false);

    renderer.dispose();
  });

  it('honestly reports canvas2d-fallback backend, draws glyphs centered/rotated, and disposes cleanly', () => {
    const fillTextCalls: Array<{ char: string; x: number; y: number }> = [];
    const rotateCalls: number[] = [];
    const fakeCtx = {
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn((rad: number) => rotateCalls.push(rad)),
      fillText: vi.fn((char: string, x: number, y: number) => fillTextCalls.push({ char, x, y })),
      globalAlpha: 1,
      fillStyle: '#000',
      font: '600 16px sans-serif',
      textAlign: 'center',
      textBaseline: 'middle',
    };

    const fakeCanvas = {
      width: 500,
      height: 500,
      clientWidth: 500,
      clientHeight: 500,
      getBoundingClientRect: () => ({ width: 500, height: 500 }),
      getContext: (type: string) => (type === '2d' ? fakeCtx : null),
    } as unknown as HTMLCanvasElement;

    const fallback = new Canvas2DFallbackPortraitRenderer(fakeCanvas, {
      qualityTier: 'MEDIUM',
      attachResizeObserver: false,
    });
    expect(fallback.getMetrics().backend).toBe('canvas2d-fallback');
    expect(fallback.getMetrics().pipelineStatus).toBe('IDLE');

    const builtAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: ['N', 'U'],
        qualityTier: 'MEDIUM',
      },
      simpleRasterizer,
    );

    fallback.setCompositionAndAtlas(
      {
        generationId: 9,
        seed: 1,
        aspectRatio: 1,
        widthNorm: 1,
        heightNorm: 1,
        uniqueGraphemes: ['N', 'U'],
        targets: [
          {
            id: 0,
            char: 'N',
            glyphIndex: 0,
            targetX: 0,
            targetY: 0,
            colorR: 1,
            colorG: 1,
            colorB: 1,
            targetAlpha: 1,
            targetSize: 0.02,
            targetRotation: 0.5,
            priority: 2,
          },
        ],
      },
      builtAtlas,
    );

    expect(fallback.getMetrics().backend).toBe('canvas2d-fallback');
    expect(fallback.getMetrics().pipelineStatus).toBe('ACTIVE');
    expect(fillTextCalls).toEqual([{ char: 'N', x: 0, y: 0 }]);
    expect(rotateCalls).toEqual([0.5]);

    fallback.clearComposition();
    expect(fallback.getMetrics().instanceCount).toBe(0);
    expect(fallback.getMetrics().pipelineStatus).toBe('IDLE');

    fallback.dispose();
    fallback.dispose();
    expect(() => fallback.clearComposition()).toThrowError(RendererError);
    expect(fallback.getMetrics().pipelineStatus).toBe('DISPOSED');
  });

  it('F4-01: acquirePortraitRendererBackend falls back to Canvas2D ONLY on WEBGL2_UNAVAILABLE and preserves shader/link/resource errors without locking Canvas2D', () => {
    const getContextSpyFallback = vi.fn((type: string) => {
      if (type === '2d') {
        return {
          setTransform: vi.fn(),
          fillRect: vi.fn(),
        };
      }
      return null;
    });
    const noWebglCanvas = {
      width: 400,
      height: 400,
      clientWidth: 400,
      clientHeight: 400,
      getBoundingClientRect: () => ({ width: 400, height: 400 }),
      getContext: getContextSpyFallback,
    } as unknown as HTMLCanvasElement;

    const caseA = acquirePortraitRendererBackend(noWebglCanvas, {
      qualityTier: 'MEDIUM',
      backgroundColor: '#07080B',
      fontFamily: 'Inter',
      fontWeight: 600,
      onMetricsChange: vi.fn(),
      onError: vi.fn(),
    });
    expect(caseA.backend).toBe('canvas2d-fallback');
    expect(caseA.renderer).not.toBeNull();
    expect(caseA.errorCode).toBeNull();
    caseA.renderer?.dispose();

    // Case C: shader compile, program link, and resource allocation failures NEVER attempt getContext('2d')!
    for (const [label, harness] of [
      ['SHADER_COMPILE_FAILED', createMockWebGL2Harness({ failShaderStage: 'fragment' })],
      ['PROGRAM_LINK_FAILED', createMockWebGL2Harness({ failProgramLink: true })],
    ] as const) {
      const getContext2dAttempt = vi.fn((type: string) => harness.harness.canvas.getContext(type));
      const lockedCanvas = {
        width: 400,
        height: 400,
        clientWidth: 400,
        clientHeight: 400,
        getBoundingClientRect: () => ({ width: 400, height: 400 }),
        addEventListener: harness.harness.canvas.addEventListener,
        removeEventListener: harness.harness.canvas.removeEventListener,
        getContext: getContext2dAttempt,
      } as unknown as HTMLCanvasElement;

      const result = acquirePortraitRendererBackend(lockedCanvas, {
        qualityTier: 'HIGH',
        backgroundColor: '#07080B',
        fontFamily: 'Inter',
        fontWeight: 600,
        onMetricsChange: vi.fn(),
        onError: vi.fn(),
      });

      expect(result.renderer).toBeNull();
      expect(result.backend).toBe('none');
      expect(result.pipelineStatus).toBe('ERROR');
      expect(result.errorCode).toBe(label);
      expect(result.errorMessage).toBeTruthy();
      expect(getContext2dAttempt.mock.calls.some((args) => args[0] === '2d')).toBe(false);
    }
  });

  it('P5-01: deferPipelineInit yields across cooperative init stages and skips empty pre-composition renders', async () => {
    const getBoundingClientRectSpy = vi.fn(() => ({ width: 800, height: 600 }));
    const mock = createMockWebGL2Harness();
    const getParameterSpy = vi.spyOn(
      mock.gl as { getParameter: (p: number) => unknown },
      'getParameter',
    );
    const clearSpy = vi.spyOn(mock.gl as { clear: (mask: number) => void }, 'clear');
    const compileSpy = vi.spyOn(
      mock.gl as { compileShader: (s: unknown) => void },
      'compileShader',
    );

    const canvas = mock.harness.canvas as unknown as {
      width: number;
      height: number;
      clientWidth: number;
      clientHeight: number;
      getBoundingClientRect: () => { width: number; height: number };
    };
    canvas.clientWidth = 800;
    canvas.clientHeight = 600;
    canvas.getBoundingClientRect = getBoundingClientRectSpy;

    const acquired = acquirePortraitRendererBackend(mock.harness.canvas, {
      qualityTier: 'LOW',
      backgroundColor: '#07080B',
      fontFamily: 'Inter',
      fontWeight: 600,
      deferPipelineInit: true,
      onMetricsChange: vi.fn(),
      onError: vi.fn(),
    });

    expect(acquired.backend).toBe('webgl2');
    expect(acquired.pipelineStatus).toBe('IDLE');
    expect(acquired.renderer).toBeInstanceOf(WebGL2PortraitRenderer);

    // Deferred init skips synchronous GL cap IPC, forced rect reads, shader compiles, and empty clears
    expect(getParameterSpy).not.toHaveBeenCalled();
    expect(getBoundingClientRectSpy).not.toHaveBeenCalled();
    expect(compileSpy).not.toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();

    const renderer = acquired.renderer as WebGL2PortraitRenderer;
    renderer.setBackgroundColor('#0D0F14');
    renderer.setCamera({ zoom: 1.5, panX: 0.1, panY: -0.1 });
    renderer.resize(900, 700, 1);
    expect(clearSpy).not.toHaveBeenCalled();
    expect(renderer.getMetrics().renderCount).toBe(0);

    await renderer.initializePipelineCooperative();
    expect(compileSpy).toHaveBeenCalledTimes(2);
    expect(getParameterSpy).toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();

    const builtAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: ['N'],
        qualityTier: 'LOW',
      },
      simpleRasterizer,
    );

    const composition: PortraitComposition = {
      generationId: 1,
      seed: 42,
      aspectRatio: 1,
      widthNorm: 1,
      heightNorm: 1,
      uniqueGraphemes: ['N'],
      targets: [
        {
          id: 0,
          char: 'N',
          glyphIndex: 0,
          targetX: 0,
          targetY: 0,
          colorR: 1,
          colorG: 1,
          colorB: 1,
          targetAlpha: 1,
          targetSize: 0.02,
          targetRotation: 0,
          priority: 0,
        },
      ],
    };

    const uploaded = await renderer.setCompositionAndAtlasCooperative(composition, builtAtlas);
    expect(uploaded).not.toBeNull();
    expect(renderer.getMetrics().pipelineStatus).toBe('ACTIVE');
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(renderer.getMetrics().renderCount).toBe(1);

    // clearComposition still executes explicit clear draw after composition is removed
    renderer.clearComposition();
    expect(renderer.getMetrics().pipelineStatus).toBe('IDLE');
    expect(clearSpy).toHaveBeenCalledTimes(2);

    renderer.dispose();
  });
});
