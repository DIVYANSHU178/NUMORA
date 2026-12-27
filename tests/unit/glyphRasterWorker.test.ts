import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GlyphRasterWorkerAbortedError,
  GlyphRasterWorkerUnavailableError,
  disposeGlyphRasterWorker,
  getGlyphRasterWorkerState,
  measurePreflightOffscreen,
  rasterizeAtlasCellsOffscreen,
} from '../../src/engine/typography/glyphRasterClient';
import {
  createGlyphRasterWorkerRuntime,
  rasterizeSingleGlyphCell,
  type GlyphRasterWorkerResponse,
  type RasterWorkSurface,
} from '../../src/engine/typography/glyphRasterRuntime';

function createSyntheticCanvasSurface(): {
  surface: RasterWorkSurface;
  releaseCalls: number;
  getCtxCalls: number;
} {
  let width = 128;
  let height = 128;
  let lastText = '';
  let lastFontPx = 40;
  let releaseCalls = 0;

  const ctx = {
    font: '600 40px Georgia',
    textAlign: 'center',
    textBaseline: 'middle',
    fillStyle: '#ffffff',
    clearRect: vi.fn(),
    fillText: vi.fn((text: string) => {
      lastText = text;
      const match = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
      lastFontPx = match ? Number(match[1]) : 40;
    }),
    measureText: vi.fn((text: string) => {
      if (text === '\u0000') {
        return {
          width: 0,
          actualBoundingBoxLeft: 0,
          actualBoundingBoxRight: 0,
          actualBoundingBoxAscent: 0,
          actualBoundingBoxDescent: 0,
        };
      }
      const w = text.startsWith('👨‍') ? 38 : 26;
      return {
        width: w,
        actualBoundingBoxLeft: w * 0.5,
        actualBoundingBoxRight: w * 0.5,
        actualBoundingBoxAscent: 24,
        actualBoundingBoxDescent: 6,
      };
    }),
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4);
      if (lastText === '\uFFFD') {
        // Blank/minimal .notdef signature
        return { data };
      }
      const inkHalfW = Math.max(4, Math.min(Math.floor(w * 0.4), Math.round(lastFontPx * 0.35)));
      const inkHalfH = Math.max(4, Math.min(Math.floor(h * 0.4), Math.round(lastFontPx * 0.4)));
      const cx = Math.floor(w * 0.5);
      const cy = Math.floor(h * 0.5);
      for (let y = cy - inkHalfH; y < cy + inkHalfH; y += 1) {
        for (let x = cx - inkHalfW; x < cx + inkHalfW; x += 1) {
          const idx = (y * w + x) * 4;
          if (lastText.startsWith('👨‍')) {
            // Color emoji RGBA -> perceptual luma luminance-alpha mask conversion
            data[idx] = 240;
            data[idx + 1] = 160;
            data[idx + 2] = 60;
            data[idx + 3] = 255;
          } else {
            data[idx] = 255;
            data[idx + 1] = 255;
            data[idx + 2] = 255;
            data[idx + 3] = 240;
          }
        }
      }
      return { data };
    }),
  } as unknown as CanvasRenderingContext2D;

  const surface: RasterWorkSurface = {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    resize(nextW: number, nextH: number) {
      width = nextW;
      height = nextH;
    },
    ctx,
    release() {
      releaseCalls += 1;
      width = 0;
      height = 0;
    },
  };

  return {
    surface,
    get releaseCalls() {
      return releaseCalls;
    },
    getCtxCalls: 1,
  };
}

describe('Phase 4 F4-02 OffscreenCanvas glyph rasterization worker & cleanup', () => {
  afterEach(() => {
    disposeGlyphRasterWorker();
    vi.unstubAllGlobals();
  });

  it('produces identical cell masks via worker runtime, transfers independent buffers, and releases surfaces', async () => {
    const responses: GlyphRasterWorkerResponse[] = [];
    const transfers: Transferable[][] = [];
    const synthA = createSyntheticCanvasSurface();
    const synthDirect = createSyntheticCanvasSurface();

    const runtime = createGlyphRasterWorkerRuntime({
      postResponse: (msg, transfer) => {
        responses.push(msg);
        transfers.push(transfer ?? []);
      },
      createSurface: () => synthA.surface,
      yieldToEventLoop: async () => Promise.resolve(),
    });

    const fixtures = ['👨‍👩‍👧', '😀', '👍🏽', '🇮🇳', 'e\u0301', 'A', 'g'];
    runtime.handleMessage({
      type: 'RASTERIZE_ATLAS_CELLS',
      jobId: 1,
      graphemes: fixtures,
      cellSizePx: 64,
      fontFamily: 'Georgia, serif',
      fontWeight: 700,
    });

    await vi.waitFor(() => {
      expect(responses.length).toBe(1);
    });

    const resp = responses[0]!;
    expect(resp.type).toBe('ATLAS_CELLS_COMPLETE');
    if (resp.type !== 'ATLAS_CELLS_COMPLETE') return;

    expect(resp.cells).toHaveLength(fixtures.length);
    expect(transfers[0]).toHaveLength(fixtures.length);
    expect(synthA.releaseCalls).toBe(1);

    for (let i = 0; i < fixtures.length; i += 1) {
      const ch = fixtures[i]!;
      const direct = rasterizeSingleGlyphCell({
        surface: synthDirect.surface,
        char: ch,
        cellSizePx: 64,
        fontFamily: 'Georgia, serif',
        fontWeight: 700,
      });
      const workerCell = resp.cells[i]!;
      expect(workerCell.char).toBe(ch);
      expect(workerCell.inkWidth).toBe(direct.inkWidth);
      expect(workerCell.inkHeight).toBe(direct.inkHeight);
      expect(Array.from(new Uint8Array(workerCell.maskBuffer))).toEqual(
        Array.from(direct.maskAlpha),
      );
    }

    // Also verifies MEASURE_PREFLIGHT path
    runtime.handleMessage({
      type: 'MEASURE_PREFLIGHT',
      jobId: 2,
      graphemes: fixtures,
      fontFamily: 'Georgia, serif',
      fontWeight: 700,
      measurementFontPx: 64,
    });
    await vi.waitFor(() => {
      expect(responses.length).toBe(2);
    });
    const preResp = responses[1]!;
    expect(preResp.type).toBe('PREFLIGHT_COMPLETE');
    if (preResp.type === 'PREFLIGHT_COMPLETE') {
      expect(preResp.metrics).toHaveLength(fixtures.length);
      expect(preResp.metrics.every((m) => m.supported)).toBe(true);
    }
  });

  it('cancels in-flight worker rasterization cleanly on CANCEL without committing partial cells', async () => {
    const responses: GlyphRasterWorkerResponse[] = [];
    const synth = createSyntheticCanvasSurface();
    let releaseYield!: () => void;

    const runtime = createGlyphRasterWorkerRuntime({
      postResponse: (msg) => {
        responses.push(msg);
      },
      createSurface: () => synth.surface,
      yieldToEventLoop: () =>
        new Promise<void>((resolve) => {
          releaseYield = resolve;
        }),
    });

    const originalNow = performance.now.bind(performance);
    let tick = 0;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
      tick += 10;
      return tick;
    });

    try {
      runtime.handleMessage({
        type: 'RASTERIZE_ATLAS_CELLS',
        jobId: 9,
        graphemes: ['A', 'B', 'C', 'D'],
        cellSizePx: 48,
        fontFamily: 'Georgia, serif',
        fontWeight: 600,
      });

      await vi.waitFor(() => {
        expect(typeof releaseYield).toBe('function');
      });

      runtime.handleMessage({ type: 'CANCEL', jobId: 9 });
      releaseYield();

      await vi.waitFor(() => {
        expect(responses.length).toBe(1);
      });
      expect(responses[0]).toEqual({ type: 'CANCELLED', jobId: 9 });
      expect(synth.releaseCalls).toBe(1);
    } finally {
      nowSpy.mockRestore();
      void originalNow;
    }
  });

  it('manages client AbortSignal cancellation, worker termination, and zero pending job leaks', async () => {
    const terminated = vi.fn();
    const posted: unknown[] = [];

    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage(msg: unknown) {
        posted.push(msg);
      }
      terminate() {
        terminated();
      }
    }

    vi.stubGlobal('Worker', MockWorker);
    vi.stubGlobal('OffscreenCanvas', function MockOffscreenCanvas() {});

    const controller = new AbortController();
    const pendingAtlas = rasterizeAtlasCellsOffscreen({
      graphemes: ['👨‍👩‍👧'],
      cellSizePx: 64,
      fontFamily: 'Georgia',
      fontWeight: 700,
      signal: controller.signal,
    });

    expect(getGlyphRasterWorkerState()).toEqual({ hasActiveWorker: true, pendingJobCount: 1 });

    controller.abort();
    await expect(pendingAtlas).rejects.toBeInstanceOf(GlyphRasterWorkerAbortedError);
    expect(getGlyphRasterWorkerState().pendingJobCount).toBe(0);
    expect(posted.some((m) => (m as { type: string }).type === 'CANCEL')).toBe(true);

    // Worker dispose cleans up pending preflight job and calls worker.terminate()
    const pendingPreflight = measurePreflightOffscreen({
      graphemes: ['😀'],
      fontFamily: 'Georgia',
      fontWeight: 700,
      measurementFontPx: 64,
    });
    expect(getGlyphRasterWorkerState().pendingJobCount).toBe(1);

    disposeGlyphRasterWorker();
    await expect(pendingPreflight).rejects.toBeInstanceOf(GlyphRasterWorkerAbortedError);
    expect(terminated).toHaveBeenCalledTimes(1);
    expect(getGlyphRasterWorkerState()).toEqual({ hasActiveWorker: false, pendingJobCount: 0 });
  });

  it('reports GlyphRasterWorkerUnavailableError cleanly when worker OffscreenCanvas 2d fails', async () => {
    const responses: GlyphRasterWorkerResponse[] = [];
    const runtime = createGlyphRasterWorkerRuntime({
      postResponse: (msg) => responses.push(msg),
      createSurface: () => null,
    });

    runtime.handleMessage({
      type: 'RASTERIZE_ATLAS_CELLS',
      jobId: 1,
      graphemes: ['A'],
      cellSizePx: 48,
      fontFamily: 'Inter',
      fontWeight: 600,
    });
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    expect(responses[0]!.type).toBe('ERROR');
    if (responses[0]!.type === 'ERROR') {
      expect(responses[0]!.code).toBe('CANVAS_2D_UNAVAILABLE');
    }
    expect(new GlyphRasterWorkerUnavailableError('fallback').code).toBe('CANVAS_2D_UNAVAILABLE');
  });
});
