import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAnalysisWorkerRuntime } from '../../src/engine/portrait/analysisRunner';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { AnalysisWorkerResponse } from '../../src/types/worker-messages';

class FakeOffscreenCanvas {
  width: number;
  height: number;
  constructor(w: number, h: number) {
    this.width = w;
    this.height = h;
  }
  getContext() {
    return {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      clearRect() {},
      drawImage() {},
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4).fill(255),
      }),
    };
  }
}

function makeBitmap() {
  let closeCalls = 0;
  const bitmap = {
    width: 8,
    height: 8,
    close: () => {
      closeCalls++;
    },
  } as unknown as ImageBitmap;
  return { bitmap, getCloseCalls: () => closeCalls };
}

function preflight(characterSource = 'DIVYANSHU') {
  const config = {
    ...createDefaultGenerationConfig(),
    characterSource,
    qualityTier: 'LOW' as const,
  };
  return buildTypographyMetricsPreflight(config, (g) => ({
    char: g,
    visualWidthPx: 40,
    visualHeightPx: 40,
    aspectRatio: 1,
    supported: true,
  }));
}

let savedOffscreenCanvas: unknown;
beforeEach(() => {
  savedOffscreenCanvas = (globalThis as unknown as { OffscreenCanvas?: unknown }).OffscreenCanvas;
  (globalThis as unknown as { OffscreenCanvas: typeof FakeOffscreenCanvas }).OffscreenCanvas =
    FakeOffscreenCanvas;
});
afterEach(() => {
  (globalThis as unknown as { OffscreenCanvas?: unknown }).OffscreenCanvas = savedOffscreenCanvas;
});

describe('P6-F003 ImageBitmap exactly-once ownership', () => {
  it('successful analysis (default extractCroppedRgbaFromBitmap path): close called exactly once', async () => {
    const { bitmap, getCloseCalls } = makeBitmap();
    const responses: AnalysisWorkerResponse[] = [];
    const runtime = createAnalysisWorkerRuntime({ postResponse: (m) => responses.push(m) });
    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 1,
      qualityTier: 'LOW' as const,
    };
    await runtime.handleMessage({
      type: 'ANALYZE_AND_GENERATE',
      generationId: 1,
      imageBitmap: bitmap,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      config,
      preflightMetrics: preflight(),
    });
    expect(getCloseCalls()).toBe(1);
    expect(runtime.getBitmapCloseCount()).toBe(1);
    expect(responses.some((r) => r.type === 'COMPLETE')).toBe(true);
  });

  it('cancellation-after-extraction (former double-close): close called exactly once', async () => {
    const { bitmap, getCloseCalls } = makeBitmap();
    let cancelled = false;
    let runtime: ReturnType<typeof createAnalysisWorkerRuntime>;
    runtime = createAnalysisWorkerRuntime({
      postResponse: () => {},
      yieldToEventLoop: async (stage?: string) => {
        if (!cancelled && stage !== undefined && stage !== 'PLACEMENT') {
          cancelled = true;
          await runtime.handleMessage({ type: 'CANCEL', generationId: 99 });
        }
      },
    });
    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 99,
      qualityTier: 'LOW' as const,
    };
    await runtime.handleMessage({
      type: 'ANALYZE_AND_GENERATE',
      generationId: 99,
      imageBitmap: bitmap,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      config,
      preflightMetrics: preflight(),
    });
    expect(cancelled).toBe(true);
    expect(getCloseCalls()).toBe(1);
    expect(runtime.getBitmapCloseCount()).toBe(1);
  });

  it('cancellation before extraction: close called exactly once', async () => {
    const { bitmap, getCloseCalls } = makeBitmap();
    let runtime: ReturnType<typeof createAnalysisWorkerRuntime>;
    runtime = createAnalysisWorkerRuntime({
      postResponse: () => {},
      yieldToEventLoop: async () => {
        await runtime.handleMessage({ type: 'CANCEL', generationId: 5 });
      },
    });
    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 5,
      qualityTier: 'LOW' as const,
    };
    await runtime.handleMessage({
      type: 'ANALYZE_AND_GENERATE',
      generationId: 5,
      imageBitmap: bitmap,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      config,
      preflightMetrics: preflight(),
    });
    expect(getCloseCalls()).toBe(1);
    expect(runtime.getBitmapCloseCount()).toBe(1);
  });

  it('no valid graphemes: close called exactly once', async () => {
    const { bitmap, getCloseCalls } = makeBitmap();
    const runtime = createAnalysisWorkerRuntime({ postResponse: () => {} });
    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 3,
      characterSource: '   ',
      qualityTier: 'LOW' as const,
    };
    await runtime.handleMessage({
      type: 'ANALYZE_AND_GENERATE',
      generationId: 3,
      imageBitmap: bitmap,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      config,
      preflightMetrics: preflight('   '),
    });
    expect(getCloseCalls()).toBe(1);
    expect(runtime.getBitmapCloseCount()).toBe(1);
  });

  it('superseded generation: close called exactly once; stale COMPLETE not emitted', async () => {
    const { bitmap, getCloseCalls } = makeBitmap();
    const responses: AnalysisWorkerResponse[] = [];
    let runtime: ReturnType<typeof createAnalysisWorkerRuntime>;
    runtime = createAnalysisWorkerRuntime({
      postResponse: (m) => responses.push(m),
      yieldToEventLoop: async () => {
        await runtime.handleMessage({ type: 'CANCEL', generationId: 1 });
      },
    });
    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 1,
      qualityTier: 'LOW' as const,
    };
    await runtime.handleMessage({
      type: 'ANALYZE_AND_GENERATE',
      generationId: 1,
      imageBitmap: bitmap,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      config,
      preflightMetrics: preflight(),
    });
    expect(getCloseCalls()).toBe(1);
    expect(runtime.getBitmapCloseCount()).toBe(1);
    expect(responses.some((r) => r.type === 'COMPLETE')).toBe(false);
  });
});
