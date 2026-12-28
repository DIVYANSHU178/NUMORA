import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import {
  BACKGROUND_RESIDUAL_DEFAULT,
  buildBlurredResidualCanvas,
  normalizeBackgroundResidualStrength,
} from '../renderer/backgroundResidual';
import { buildContractCBuffer } from '../renderer/contractC';
import { normalizeVibrance, VIBRANCE_NEUTRAL } from '../image/colorMath';
import { prepareCroppedSourceTexture } from '../renderer/sourceTextureResource';
import { buildSinglePageGlyphAtlas, GlyphAtlasError } from '../typography/glyphAtlas';
import type { ExportResourceRegistry } from './exportResources';
import {
  ExportError,
  type ExportBackgroundConfig,
  type ExportCompositionInput,
  type ExportGifWorkerRelayParams,
  type ExportVideoWorkerParams,
} from './exportTypes';
import {
  canUseExportRenderWorker,
  extractExportOwnedArrayBuffer,
  openExportRenderWorkerSession,
  ExportRenderWorkerError,
  type ExportRenderWorkerClientOptions,
  type ExportRenderWorkerSession,
} from './exportRenderWorkerClient';

export interface WorkerExportSurfaceOptions {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly background: ExportBackgroundConfig;
  readonly signal?: AbortSignal | undefined;
  readonly resourceRegistry: ExportResourceRegistry;
  readonly workerClient?: ExportRenderWorkerClientOptions | undefined;
}

export interface WorkerExportSurfaceHandle {
  readonly backend: 'webgl2-worker';
  readonly renderFrameToRgba: (elapsedMs?: number) => Promise<Uint8ClampedArray>;
  readonly renderFrameToBlob: (
    elapsedMs: number,
    mimeType: 'image/png' | 'image/jpeg',
    quality?: number,
  ) => Promise<Blob>;
  readonly runGifRelay: (params: ExportGifWorkerRelayParams) => Promise<void>;
  readonly runVideoExport: (
    params: ExportVideoWorkerParams,
  ) => Promise<{ readonly buffer: ArrayBuffer; readonly mimeType: string }>;
  readonly getStats: () => {
    readonly framesRendered: number;
    readonly totalRenderMs: number;
    readonly totalReadbackMs: number;
    readonly maxTextureSizePx: number;
  };
  readonly dispose: () => void;
}

export type WorkerSurfaceAcquisitionResult =
  | { readonly ok: true; readonly surface: WorkerExportSurfaceHandle }
  | { readonly ok: false; readonly fallbackReason: string };

function closeBitmapSafely(bitmap: ImageBitmap | undefined): void {
  if (!bitmap) {
    return;
  }
  try {
    bitmap.close();
  } catch {
    // Ignore close failures during cleanup
  }
}

/**
 * Prepares all browser/DOM-dependent export resources on the main thread (atlas, Contract C copy,
 * source & blurred residual ImageBitmaps) and opens an isolated OffscreenCanvas WebGL2 worker session.
 *
 * Returns `{ ok: false, fallbackReason }` strictly for pre-frame-0 initialization failures so callers
 * can fall back cleanly to the existing main-thread `createIsolatedExportSurface()`.
 * Never detaches live renderer buffers.
 */
export async function tryAcquireExportRenderWorkerSurface(
  compositionInput: ExportCompositionInput,
  options: WorkerExportSurfaceOptions,
): Promise<WorkerSurfaceAcquisitionResult> {
  const signal = options.signal;
  if (signal?.aborted) {
    throw new ExportError('CANCELLED', 'Export rendering cancelled.');
  }

  const supported = options.workerClient?.isWorkerSupported
    ? options.workerClient.isWorkerSupported()
    : canUseExportRenderWorker();
  if (!supported) {
    return { ok: false, fallbackReason: 'OffscreenCanvas or Web Worker API unavailable.' };
  }

  let sourceBitmap: ImageBitmap | undefined;
  let residualBitmap: ImageBitmap | undefined;
  let transferredBitmaps = false;

  try {
    const colorVibrance = normalizeVibrance(compositionInput.colorVibrance, VIBRANCE_NEUTRAL);
    const residualStrength = normalizeBackgroundResidualStrength(
      compositionInput.backgroundResidualStrength,
      BACKGROUND_RESIDUAL_DEFAULT,
    );
    const shouldRenderResidual = options.background.mode === 'solid' && residualStrength > 0;

    // 1. Prepare source & residual bitmaps on main thread (avoids OffscreenCanvas ctx.filter quirks on Safari).
    if (
      compositionInput.sourceObjectUrl &&
      compositionInput.sourceCrop &&
      compositionInput.sourceNaturalWidthPx &&
      compositionInput.sourceNaturalHeightPx
    ) {
      const sourceResource = await prepareCroppedSourceTexture({
        objectUrl: compositionInput.sourceObjectUrl,
        crop: compositionInput.sourceCrop,
        naturalWidthPx: compositionInput.sourceNaturalWidthPx,
        naturalHeightPx: compositionInput.sourceNaturalHeightPx,
        maxTextureSizePx: 4096,
        exposureEV: compositionInput.exposureEV ?? 0,
        revision: compositionInput.composition.generationId,
        signal,
      });
      try {
        sourceBitmap = await createImageBitmap(sourceResource.canvas, {
          premultiplyAlpha: 'none',
          colorSpaceConversion: 'none',
        });
        if (shouldRenderResidual) {
          const residualCanvas = buildBlurredResidualCanvas(sourceResource.canvas);
          if (residualCanvas) {
            try {
              residualBitmap = await createImageBitmap(residualCanvas, {
                premultiplyAlpha: 'none',
                colorSpaceConversion: 'none',
              });
            } finally {
              residualCanvas.width = 0;
              residualCanvas.height = 0;
            }
          }
        }
      } finally {
        sourceResource.close();
      }
    }

    if (signal?.aborted) {
      throw new ExportError('CANCELLED', 'Export rendering cancelled.');
    }

    // 2. Build fresh export-owned GlyphAtlas (uses existing glyphRaster.worker.ts when available)
    let builtAtlas;
    try {
      builtAtlas = await buildSinglePageGlyphAtlas({
        fontFamily: compositionInput.fontFamily,
        fontWeight: compositionInput.fontWeight,
        uniqueGraphemes: compositionInput.uniqueGraphemes,
        qualityTier: compositionInput.qualityTier,
        maxTextureSizePx: 4096,
        preflightMetrics: compositionInput.preflightMetrics,
        signal,
      });
    } catch (err) {
      if (signal?.aborted || (err instanceof GlyphAtlasError && err.code === 'ABORTED')) {
        throw new ExportError('CANCELLED', 'Export rendering cancelled.');
      }
      throw err;
    }

    if (signal?.aborted) {
      throw new ExportError('CANCELLED', 'Export rendering cancelled.');
    }

    // 3. Pack Contract C copy and clone all transferable buffers so live renderer buffers are never detached
    const contractC = buildContractCBuffer(compositionInput.composition, builtAtlas.atlas, {
      omittedGraphemes: builtAtlas.omittedGraphemes,
      trajectories: compositionInput.trajectories,
    });

    const mipPayloads = builtAtlas.mipLevels.map((mip) => ({
      level: mip.level,
      width: mip.width,
      height: mip.height,
      buffer: extractExportOwnedArrayBuffer(mip.data, 'copy'),
    }));
    const contractBuffer = extractExportOwnedArrayBuffer(contractC.data, 'copy');

    let session: ExportRenderWorkerSession;
    // Ownership of sourceBitmap/residualBitmap passes to openExportRenderWorkerSession:
    // it either transfers them to the worker or closes them on any pre-transfer failure.
    transferredBitmaps = true;
    try {
      session = await openExportRenderWorkerSession(
        {
          widthPx: options.widthPx,
          heightPx: options.heightPx,
          widthNorm: compositionInput.composition.widthNorm,
          heightNorm: compositionInput.composition.heightNorm,
          background: options.background,
          colorVibrance,
          backgroundResidualStrength: residualStrength,
          atlas: {
            textureWidth: builtAtlas.atlas.textureWidth,
            textureHeight: builtAtlas.atlas.textureHeight,
            cellSizePx: builtAtlas.atlas.cellSizePx,
            maxMipLevel: builtAtlas.atlas.maxMipLevel,
            mipLevels: mipPayloads,
          },
          contractC: {
            instanceCount: contractC.metadata.instanceCount,
            bytesPerInstance: 96,
            maxGlyphSizeNorm: contractC.maxGlyphSizeNorm,
            buffer: contractBuffer,
          },
          ...(sourceBitmap ? { sourceBitmap } : {}),
          ...(residualBitmap ? { residualBitmap } : {}),
        },
        signal,
        options.workerClient,
      );
    } catch (err) {
      if (signal?.aborted || (err instanceof ExportRenderWorkerError && err.code === 'CANCELLED')) {
        throw new ExportError('CANCELLED', 'Export rendering cancelled.');
      }
      if (
        err instanceof ExportRenderWorkerError &&
        (err.stage === 'worker-init' ||
          err.stage === 'scene-init' ||
          err.code === 'OFFSCREEN_CANVAS_UNAVAILABLE' ||
          err.code === 'WEBGL2_UNAVAILABLE' ||
          err.code === 'RESOURCE_INITIALIZATION_FAILED')
      ) {
        return { ok: false, fallbackReason: err.message };
      }
      throw err;
    }

    let disposed = false;
    let frameIndex = 0;
    let totalRenderMs = 0;
    let totalReadbackMs = 0;

    const dispose = (): void => {
      if (disposed) {
        return;
      }
      disposed = true;
      session.dispose();
    };
    options.resourceRegistry.registerDisposer(dispose);

    return {
      ok: true,
      surface: {
        backend: 'webgl2-worker',
        async renderFrameToRgba(elapsedMs = CANONICAL_ANIMATION_DURATION_MS) {
          if (signal?.aborted) {
            dispose();
            throw new ExportError('CANCELLED', 'Export rendering cancelled.');
          }
          const idx = frameIndex;
          frameIndex += 1;
          try {
            const outcome = await session.renderFrame({
              frameIndex: idx,
              elapsedMs,
              outputMode: 'rgba',
              signal,
            });
            if (outcome.outputMode !== 'rgba') {
              throw new ExportError(
                'RENDER_FAILED',
                'Export render worker returned non-RGBA output.',
              );
            }
            totalRenderMs += outcome.renderMs ?? 0;
            totalReadbackMs += outcome.readbackMs ?? 0;
            return new Uint8ClampedArray(outcome.rgbaBuffer);
          } catch (err) {
            dispose();
            if (err instanceof ExportRenderWorkerError) {
              throw new ExportError(
                err.code === 'CANCELLED'
                  ? 'CANCELLED'
                  : err.code === 'CONTEXT_LOST'
                    ? 'CONTEXT_LOST'
                    : 'RENDER_FAILED',
                err.message,
              );
            }
            throw err;
          }
        },
        async renderFrameToBlob(elapsedMs, mimeType, quality) {
          if (signal?.aborted) {
            dispose();
            throw new ExportError('CANCELLED', 'Export rendering cancelled.');
          }
          const idx = frameIndex;
          frameIndex += 1;
          try {
            const outcome = await session.renderFrame({
              frameIndex: idx,
              elapsedMs,
              outputMode: 'blob',
              mimeType,
              ...(quality !== undefined ? { quality } : {}),
              signal,
            });
            if (outcome.outputMode !== 'blob') {
              throw new ExportError(
                'RENDER_FAILED',
                'Export render worker returned non-Blob output.',
              );
            }
            totalRenderMs += outcome.renderMs ?? 0;
            return outcome.blob;
          } catch (err) {
            dispose();
            if (err instanceof ExportRenderWorkerError) {
              throw new ExportError(
                err.code === 'CANCELLED'
                  ? 'CANCELLED'
                  : err.code === 'CONTEXT_LOST'
                    ? 'CONTEXT_LOST'
                    : 'RENDER_FAILED',
                err.message,
              );
            }
            throw err;
          }
        },
        async runGifRelay(params) {
          if (signal?.aborted) {
            try {
              params.port.close();
            } catch {
              // Ignore close failure
            }
            dispose();
            throw new ExportError('CANCELLED', 'Export rendering cancelled.');
          }
          try {
            const result = await session.runGifRelay({
              gifJobId: params.gifJobId,
              port: params.port,
              frames: params.frames,
              signal,
              onProgress: params.onFrameEncoded,
            });
            frameIndex += result.totalFrames;
            totalRenderMs += result.renderMs;
            totalReadbackMs += result.readbackMs;
          } catch (err) {
            dispose();
            if (err instanceof ExportRenderWorkerError) {
              throw new ExportError(
                err.code === 'CANCELLED'
                  ? 'CANCELLED'
                  : err.code === 'CONTEXT_LOST'
                    ? 'CONTEXT_LOST'
                    : 'RENDER_FAILED',
                err.message,
              );
            }
            throw err;
          }
        },
        async runVideoExport(params) {
          if (signal?.aborted) {
            dispose();
            throw new ExportError('CANCELLED', 'Export rendering cancelled.');
          }
          try {
            const result = await session.runVideoExport({
              format: params.format,
              fps: params.fps,
              bitrateBps: params.bitrateBps,
              codec: params.codec,
              muxerCodec: params.muxerCodec,
              outputMimeType: params.outputMimeType,
              fallbackOpaqueHex: params.fallbackOpaqueHex,
              frames: params.frames,
              signal,
              onProgress: params.onFrameEncoded,
            });
            frameIndex += result.totalFrames;
            totalRenderMs += result.renderMs;
            return {
              buffer: result.containerBuffer,
              mimeType: result.mimeType,
            };
          } catch (err) {
            dispose();
            if (err instanceof ExportRenderWorkerError) {
              throw new ExportError(
                err.code === 'CANCELLED'
                  ? 'CANCELLED'
                  : err.code === 'CONTEXT_LOST'
                    ? 'CONTEXT_LOST'
                    : 'RENDER_FAILED',
                err.message,
              );
            }
            throw err;
          }
        },
        getStats: () => ({
          framesRendered: frameIndex,
          totalRenderMs,
          totalReadbackMs,
          maxTextureSizePx: session.capabilities.maxTextureSizePx,
        }),
        dispose,
      },
    };
  } catch (err) {
    if (!transferredBitmaps) {
      closeBitmapSafely(sourceBitmap);
      closeBitmapSafely(residualBitmap);
    }
    throw err;
  }
}
