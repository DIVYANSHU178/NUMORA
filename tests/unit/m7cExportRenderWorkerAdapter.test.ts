import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GPU_INSTANCE_BYTES_PER_INSTANCE } from '../../src/types/contracts';
import type { ExportCompositionInput } from '../../src/engine/export/exportTypes';
import { createExportCoordinator } from '../../src/engine/export/exportCoordinator';
import { tryAcquireExportRenderWorkerSurface } from '../../src/engine/export/exportRenderWorkerAdapter';
import { ExportResourceRegistry } from '../../src/engine/export/exportResources';
import type { ExportRenderWorkerLike } from '../../src/engine/export/exportRenderWorkerClient';

const mockCreateIsolatedExportSurface = vi.fn();
const mockBuildSinglePageGlyphAtlas = vi.fn();
const mockBuildContractCBuffer = vi.fn();

vi.mock('../../src/engine/export/exportRenderer', () => ({
  createIsolatedExportSurface: (...args: unknown[]) => mockCreateIsolatedExportSurface(...args),
}));

vi.mock('../../src/engine/typography/glyphAtlas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/engine/typography/glyphAtlas')>();
  return {
    ...actual,
    buildSinglePageGlyphAtlas: (...args: unknown[]) => mockBuildSinglePageGlyphAtlas(...args),
  };
});

vi.mock('../../src/engine/renderer/contractC', () => ({
  buildContractCBuffer: (...args: unknown[]) => mockBuildContractCBuffer(...args),
}));

function makeMinimalCompositionInput(): ExportCompositionInput {
  return {
    qualityTier: 'LOW',
    fontFamily: 'Inter',
    fontWeight: 700,
    uniqueGraphemes: ['1'],
    composition: {
      generationId: 1,
      widthNorm: 1,
      heightNorm: 1,
      targets: [
        {
          index: 0,
          grapheme: '1',
          x: 0.5,
          y: 0.5,
          size: 0.05,
          rotationRad: 0,
          alpha: 1,
          r: 1,
          g: 0.5,
          b: 0.25,
          lum: 0.6,
          edgeStrength: 0.5,
          isEdgeAnchor: true,
        },
      ],
    },
  } as unknown as ExportCompositionInput;
}

function makeFakeAtlasAndContractC() {
  return {
    atlas: {
      atlas: {
        textureWidth: 4,
        textureHeight: 4,
        cellSizePx: 4,
        maxMipLevel: 0,
        entries: new Map(),
      },
      mipLevels: [
        {
          level: 0,
          width: 4,
          height: 4,
          data: new Uint8Array(4 * 4 * 4),
        },
      ],
      omittedGraphemes: [],
    },
    contractC: {
      data: new Float32Array((1 * GPU_INSTANCE_BYTES_PER_INSTANCE) / 4),
      maxGlyphSizeNorm: 0.05,
      metadata: { instanceCount: 1 },
    },
  };
}

function makeScriptedWorker(options: {
  readonly failOnInitCode?: 'WEBGL2_UNAVAILABLE' | 'RESOURCE_INITIALIZATION_FAILED';
  readonly failOnFrameIndex?: number;
  readonly failOnFrameCode?: 'CONTEXT_LOST' | 'RENDER_FAILED';
}) {
  let terminated = false;
  const stats = { terminateCalls: 0, renderCalls: 0 };
  const worker: ExportRenderWorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(msg) {
      if (terminated) return;
      queueMicrotask(() => {
        if (terminated || !worker.onmessage) return;
        if (msg.type === 'INIT_EXPORT_SCENE') {
          if (options.failOnInitCode) {
            worker.onmessage({
              data: {
                type: 'ERROR',
                jobId: msg.jobId,
                code: options.failOnInitCode,
                message: `Init failed: ${options.failOnInitCode}`,
              },
            } as MessageEvent<unknown>);
            return;
          }
          worker.onmessage({
            data: {
              type: 'SCENE_READY',
              jobId: msg.jobId,
              capabilities: {
                backend: 'webgl2',
                canvasWidthPx: msg.widthPx,
                canvasHeightPx: msg.heightPx,
                maxTextureSizePx: 4096,
                maxViewportWidthPx: 4096,
                maxViewportHeightPx: 4096,
              },
            },
          } as MessageEvent<unknown>);
          return;
        }
        if (msg.type === 'RENDER_FRAME') {
          stats.renderCalls += 1;
          if (options.failOnFrameIndex === msg.frameIndex) {
            worker.onmessage({
              data: {
                type: 'ERROR',
                jobId: msg.jobId,
                requestId: msg.requestId,
                code: options.failOnFrameCode ?? 'CONTEXT_LOST',
                message: 'Simulated mid-export worker context loss',
              },
            } as MessageEvent<unknown>);
            return;
          }
          const buf = new Uint8Array(16 * 16 * 4);
          buf[0] = 42 + msg.frameIndex;
          buf[3] = 255;
          worker.onmessage({
            data: {
              type: 'FRAME_RGBA',
              jobId: msg.jobId,
              requestId: msg.requestId,
              frameIndex: msg.frameIndex,
              rgbaBuffer: buf.buffer,
              renderMs: 1,
              readbackMs: 2,
            },
          } as MessageEvent<unknown>);
        }
      });
    },
    terminate() {
      terminated = true;
      stats.terminateCalls += 1;
    },
  };
  return { worker, stats };
}

describe('M7C-2 Adapter & Coordinator Pre-Frame-0 Fallback Boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const fake = makeFakeAtlasAndContractC();
    mockBuildSinglePageGlyphAtlas.mockResolvedValue(fake.atlas);
    mockBuildContractCBuffer.mockReturnValue(fake.contractC);
  });

  it('returns fallbackReason cleanly on pre-frame-0 WEBGL2_UNAVAILABLE without throwing', async () => {
    const { worker, stats } = makeScriptedWorker({ failOnInitCode: 'WEBGL2_UNAVAILABLE' });
    const registry = new ExportResourceRegistry();
    const res = await tryAcquireExportRenderWorkerSurface(makeMinimalCompositionInput(), {
      widthPx: 16,
      heightPx: 16,
      background: { mode: 'solid', hexColor: '#07080B' },
      resourceRegistry: registry,
      workerClient: {
        isWorkerSupported: () => true,
        createWorker: () => worker,
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fallbackReason).toContain('WEBGL2_UNAVAILABLE');
    }
    expect(stats.terminateCalls).toBe(1);
    registry.releaseAll();
  });

  it('coordinator falls back to main-thread surface on pre-frame-0 worker init failure', async () => {
    const { worker } = makeScriptedWorker({ failOnInitCode: 'WEBGL2_UNAVAILABLE' });
    const mainFrameRgba = new Uint8ClampedArray(16 * 16 * 4);
    mainFrameRgba[0] = 99;
    mockCreateIsolatedExportSurface.mockResolvedValue({
      backend: 'webgl2',
      renderFrameToRgba: vi.fn().mockResolvedValue(mainFrameRgba),
      dispose: vi.fn(),
    });

    const coord = createExportCoordinator({
      renderWorkerClient: {
        isWorkerSupported: () => true,
        createWorker: () => worker,
      },
      encoders: [
        {
          format: 'PNG',
          async encode(ctx) {
            const px = await ctx.renderFrameRgba(0);
            expect(px[0]).toBe(99);
            return {
              blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
              mimeType: 'image/png',
            };
          },
        },
      ],
    });

    const result = await coord.startExport(
      {
        format: 'PNG',
        widthPx: 16,
        heightPx: 16,
        background: { mode: 'solid', hexColor: '#07080B' },
        animated: false,
      },
      makeMinimalCompositionInput(),
    );
    expect(result.format).toBe('PNG');
    expect(mockCreateIsolatedExportSurface).toHaveBeenCalledTimes(1);
    coord.dispose();
  });

  it('coordinator NEVER falls back mid-export when worker fails after frame 0', async () => {
    const { worker, stats } = makeScriptedWorker({
      failOnFrameIndex: 1,
      failOnFrameCode: 'CONTEXT_LOST',
    });

    const coord = createExportCoordinator({
      renderWorkerClient: {
        isWorkerSupported: () => true,
        createWorker: () => worker,
      },
      encoders: [
        {
          format: 'GIF',
          async encode(ctx) {
            const frame0 = await ctx.renderFrameRgba(0);
            expect(frame0[0]).toBe(42);
            await ctx.renderFrameRgba(100); // throws CONTEXT_LOST
            return {
              blob: new Blob([new Uint8Array([1])], { type: 'image/gif' }),
              mimeType: 'image/gif',
            };
          },
        },
      ],
    });

    await expect(
      coord.startExport(
        {
          format: 'GIF',
          widthPx: 16,
          heightPx: 16,
          background: { mode: 'solid', hexColor: '#07080B' },
          animated: true,
        },
        makeMinimalCompositionInput(),
      ),
    ).rejects.toMatchObject({ code: 'CONTEXT_LOST' });

    expect(mockCreateIsolatedExportSurface).not.toHaveBeenCalled();
    expect(stats.renderCalls).toBe(2);
    expect(stats.terminateCalls).toBe(1);
    coord.dispose();
  });

  it('coordinator skips export render worker entirely for SVG exports and when preferRenderWorker is false', async () => {
    const createWorkerSpy = vi.fn();
    mockCreateIsolatedExportSurface.mockResolvedValue({
      backend: 'webgl2',
      renderFrameToRgba: vi.fn().mockResolvedValue(new Uint8ClampedArray(16 * 16 * 4)),
      dispose: vi.fn(),
    });

    const svgCoord = createExportCoordinator({
      renderWorkerClient: {
        isWorkerSupported: () => true,
        createWorker: createWorkerSpy,
      },
      encoders: [
        {
          format: 'SVG',
          async encode() {
            return {
              blob: new Blob(
                ['<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>'],
                {
                  type: 'image/svg+xml',
                },
              ),
              mimeType: 'image/svg+xml',
            };
          },
        },
      ],
    });

    await svgCoord.startExport(
      {
        format: 'SVG',
        widthPx: 16,
        heightPx: 16,
        background: { mode: 'solid', hexColor: '#07080B' },
        animated: false,
      },
      makeMinimalCompositionInput(),
    );
    expect(createWorkerSpy).not.toHaveBeenCalled();
    svgCoord.dispose();

    const mainOnlyCoord = createExportCoordinator({
      preferRenderWorker: false,
      renderWorkerClient: {
        isWorkerSupported: () => true,
        createWorker: createWorkerSpy,
      },
      encoders: [
        {
          format: 'PNG',
          async encode(ctx) {
            await ctx.renderFrameRgba(0);
            return {
              blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
              mimeType: 'image/png',
            };
          },
        },
      ],
    });
    await mainOnlyCoord.startExport(
      {
        format: 'PNG',
        widthPx: 16,
        heightPx: 16,
        background: { mode: 'solid', hexColor: '#07080B' },
        animated: false,
      },
      makeMinimalCompositionInput(),
    );
    expect(createWorkerSpy).not.toHaveBeenCalled();
    expect(mockCreateIsolatedExportSurface).toHaveBeenCalledTimes(1);
    mainOnlyCoord.dispose();
  });
});
