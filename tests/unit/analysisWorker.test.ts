import { describe, expect, it, vi } from 'vitest';
import { createAnalysisWorkerRuntime } from '../../src/engine/portrait/analysisRunner';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import {
  createDefaultGenerationConfig,
  createInitialStudioState,
} from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import type { AnalysisWorkerResponse } from '../../src/types/worker-messages';

function makeMockBitmap(w: number, h: number, closeSpy = vi.fn()): ImageBitmap {
  return {
    width: w,
    height: h,
    close: closeSpy,
  } as unknown as ImageBitmap;
}

function makeFakePixels(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      rgba[i] = x > w / 2 ? 230 : 20;
      rgba[i + 1] = 160;
      rgba[i + 2] = 140;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

describe('Phase 3 cooperative Web Worker runtime, cancellation & generationId protection', () => {
  it('executes valid generation pipeline with progress phases, bitmap closure, and Transferable Contract B buffer', async () => {
    const closeSpy = vi.fn();
    const responses: AnalysisWorkerResponse[] = [];
    const transfers: Transferable[][] = [];

    const runtime = createAnalysisWorkerRuntime({
      postResponse: (msg, transfer = []) => {
        responses.push(msg);
        transfers.push(transfer);
      },
      decodeBitmapToRgba: () => ({
        width: 64,
        height: 48,
        aspectRatio: 64 / 48,
        rgbaPixels: makeFakePixels(64, 48),
      }),
    });

    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 7,
      qualityTier: 'LOW' as const,
    };
    const preflightMetrics = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 50,
      aspectRatio: 0.8,
      supported: true,
    }));

    await runtime.handleMessage({
      type: 'ANALYZE_AND_GENERATE',
      generationId: 7,
      imageBitmap: makeMockBitmap(64, 48, closeSpy),
      crop: { x: 0, y: 0, width: 1, height: 1 },
      config,
      preflightMetrics,
    });

    expect(closeSpy).toHaveBeenCalledTimes(1);
    const phases = responses
      .filter(
        (r): r is Extract<AnalysisWorkerResponse, { type: 'PROGRESS' }> => r.type === 'PROGRESS',
      )
      .map((r) => r.phase);
    expect(phases[0]).toBe('DECODING');
    expect(phases).toContain('ANALYZING');
    expect(phases).toContain('PLACING');
    expect(phases).toContain('SEQUENCING');
    expect(phases).toContain('PACKING');

    const complete = responses.find(
      (r): r is Extract<AnalysisWorkerResponse, { type: 'COMPLETE' }> => r.type === 'COMPLETE',
    );
    expect(complete).toBeDefined();
    expect(complete?.generationId).toBe(7);
    expect(complete?.packedTargetsBuffer.byteLength).toBe((complete?.targetCount ?? 0) * 40);
    expect(transfers[responses.length - 1]).toEqual([complete?.packedTargetsBuffer]);
  });

  it('cooperatively cancels mid-execution, closes ImageBitmap, and emits zero COMPLETE or post-cancel PROGRESS', async () => {
    const closeSpy = vi.fn();
    const responses: AnalysisWorkerResponse[] = [];
    let yields = 0;

    const runtime = createAnalysisWorkerRuntime({
      postResponse: (msg) => responses.push(msg),
      decodeBitmapToRgba: () => ({
        width: 128,
        height: 128,
        aspectRatio: 1,
        rgbaPixels: makeFakePixels(128, 128),
      }),
      yieldToEventLoop: async () => {
        yields += 1;
        if (yields === 2) {
          await runtime.handleMessage({ type: 'CANCEL', generationId: 11 });
        }
      },
    });

    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 11,
      qualityTier: 'MEDIUM' as const,
    };
    const preflightMetrics = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 50,
      aspectRatio: 0.8,
      supported: true,
    }));

    await runtime.handleMessage({
      type: 'ANALYZE_AND_GENERATE',
      generationId: 11,
      imageBitmap: makeMockBitmap(128, 128, closeSpy),
      crop: { x: 0, y: 0, width: 1, height: 1 },
      config,
      preflightMetrics,
    });

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(responses.some((r) => r.type === 'COMPLETE')).toBe(false);
    const err = responses.find(
      (r): r is Extract<AnalysisWorkerResponse, { type: 'ERROR' }> => r.type === 'ERROR',
    );
    expect(err?.code).toBe('CANCELLED');
    expect(err?.generationId).toBe(11);
    const errIdx = responses.findIndex((r) => r.type === 'ERROR');
    expect(errIdx).toBe(responses.length - 1);
  });

  it('rejects empty/unsupported grapheme preflight cleanly with NO_VALID_GRAPHEMES and closes bitmap', async () => {
    const closeSpy = vi.fn();
    const responses: AnalysisWorkerResponse[] = [];

    const runtime = createAnalysisWorkerRuntime({
      postResponse: (msg) => responses.push(msg),
    });

    const config = { ...createDefaultGenerationConfig(), generationId: 3, characterSource: '   ' };
    const preflightMetrics = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 40,
      aspectRatio: 1,
      supported: true,
    }));

    await runtime.handleMessage({
      type: 'ANALYZE_AND_GENERATE',
      generationId: 3,
      imageBitmap: makeMockBitmap(64, 64, closeSpy),
      crop: { x: 0, y: 0, width: 1, height: 1 },
      config,
      preflightMetrics,
    });

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(responses).toEqual([
      {
        type: 'ERROR',
        generationId: 3,
        code: 'NO_VALID_GRAPHEMES',
        message: 'Character source contains no renderable graphemes in the active font.',
      },
    ]);
  });

  it('enforces generationId gating so stale A never overwrites newer B in worker or studioReducer', async () => {
    const closeA = vi.fn();
    const closeB = vi.fn();
    const responses: AnalysisWorkerResponse[] = [];
    let triggeredB = false;

    const runtime = createAnalysisWorkerRuntime({
      postResponse: (msg) => responses.push(msg),
      decodeBitmapToRgba: () => ({
        width: 48,
        height: 48,
        aspectRatio: 1,
        rgbaPixels: makeFakePixels(48, 48),
      }),
      yieldToEventLoop: async () => {
        if (!triggeredB) {
          triggeredB = true;
          const configB = {
            ...createDefaultGenerationConfig(),
            generationId: 2,
            qualityTier: 'LOW' as const,
          };
          const prefB = buildTypographyMetricsPreflight(configB, (g) => ({
            char: g,
            visualWidthPx: 40,
            visualHeightPx: 40,
            aspectRatio: 1,
            supported: true,
          }));
          void runtime.handleMessage({
            type: 'ANALYZE_AND_GENERATE',
            generationId: 2,
            imageBitmap: makeMockBitmap(48, 48, closeB),
            crop: { x: 0, y: 0, width: 1, height: 1 },
            config: configB,
            preflightMetrics: prefB,
          });
        }
      },
    });

    const configA = {
      ...createDefaultGenerationConfig(),
      generationId: 1,
      qualityTier: 'LOW' as const,
    };
    const prefA = buildTypographyMetricsPreflight(configA, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 40,
      aspectRatio: 1,
      supported: true,
    }));

    await runtime.handleMessage({
      type: 'ANALYZE_AND_GENERATE',
      generationId: 1,
      imageBitmap: makeMockBitmap(48, 48, closeA),
      crop: { x: 0, y: 0, width: 1, height: 1 },
      config: configA,
      preflightMetrics: prefA,
    });

    // Wait a tick for B to finish cleanly
    await new Promise((r) => setTimeout(r, 40));

    expect(closeA).toHaveBeenCalledTimes(1);
    expect(closeB).toHaveBeenCalledTimes(1);
    const completes = responses.filter((r) => r.type === 'COMPLETE');
    expect(completes).toHaveLength(1);
    expect(completes[0]?.generationId).toBe(2);

    // Verify studioReducer rejects stale generationId 1 once generationId 2 starts
    let state = createInitialStudioState();
    state = studioReducer(state, {
      type: 'GENERATION_STARTED',
      generationId: 2,
      requestedTargetCount: 6000,
      unsupportedGraphemes: [],
    });
    const afterStaleProg = studioReducer(state, {
      type: 'GENERATION_PROGRESS',
      generationId: 1,
      phase: 'PACKING',
      percent: 99,
    });
    expect(afterStaleProg).toBe(state);
  });

  it('F3-04: cancels cooperatively inside PERCENTILE, SOBEL, CONTRAST, and SALIENCY without emitting COMPLETE', async () => {
    for (const targetStage of ['PERCENTILE', 'SOBEL', 'CONTRAST', 'SALIENCY'] as const) {
      const closeSpy = vi.fn();
      const responses: AnalysisWorkerResponse[] = [];
      let cancelled = false;

      const runtime = createAnalysisWorkerRuntime({
        postResponse: (msg) => responses.push(msg),
        decodeBitmapToRgba: () => ({
          width: 96,
          height: 96,
          aspectRatio: 1,
          rgbaPixels: makeFakePixels(96, 96),
        }),
        yieldToEventLoop: async (stage) => {
          if (!cancelled && stage === targetStage) {
            cancelled = true;
            await runtime.handleMessage({ type: 'CANCEL', generationId: 42 });
          }
        },
      });

      const config = {
        ...createDefaultGenerationConfig(),
        generationId: 42,
        qualityTier: 'LOW' as const,
      };
      const preflightMetrics = buildTypographyMetricsPreflight(config, (g) => ({
        char: g,
        visualWidthPx: 40,
        visualHeightPx: 40,
        aspectRatio: 1,
        supported: true,
      }));

      await runtime.handleMessage({
        type: 'ANALYZE_AND_GENERATE',
        generationId: 42,
        imageBitmap: makeMockBitmap(96, 96, closeSpy),
        crop: { x: 0, y: 0, width: 1, height: 1 },
        config,
        preflightMetrics,
      });

      expect(cancelled).toBe(true);
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(responses.some((r) => r.type === 'COMPLETE')).toBe(false);
      const err = responses.find(
        (r): r is Extract<AnalysisWorkerResponse, { type: 'ERROR' }> => r.type === 'ERROR',
      );
      expect(err?.code).toBe('CANCELLED');
    }
  });
});
