import type { Dispatch } from 'react';
import {
  QUALITY_TIER_PROFILES,
  type GenerationConfig,
  type GlyphPriority,
  type PortraitComposition,
  type TypographyMetricsPreflight,
} from '../../types/contracts';
import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from '../../types/worker-messages';
import type { StudioImageSource } from '../../state/studioConfig';
import type { StudioAction } from '../../state/studioReducer';
import { computeTypographyMetricsPreflight } from '../typography/typographyPreflight';
import { decodeContractBToComposition } from './contractB';

export interface GenerationCoordinatorDeps {
  readonly createWorker?: () => Worker;
  readonly decodeImageBitmap?: (objectUrl: string) => Promise<ImageBitmap>;
}

function countPriorityTiers(composition: PortraitComposition): readonly [number, number, number] {
  let p0 = 0;
  let p1 = 0;
  let p2 = 0;
  for (const t of composition.targets) {
    const p: GlyphPriority = t.priority;
    if (p === 0) p0 += 1;
    else if (p === 1) p1 += 1;
    else p2 += 1;
  }
  return [p0, p1, p2];
}

async function defaultDecodeImageBitmap(objectUrl: string): Promise<ImageBitmap> {
  if (!objectUrl.startsWith('blob:')) {
    throw new Error('Refusing non-local ObjectURL source during local portrait generation.');
  }
  const response = await fetch(objectUrl);
  if (!response.ok) {
    throw new Error('Failed to load local ObjectURL for portrait generation.');
  }
  const blob = await response.blob();
  return createImageBitmap(blob, { imageOrientation: 'from-image' });
}

export interface GenerationCoordinator {
  activate(): void;
  /** Cooperative bounded shutdown: CANCEL + cleanup ack, then terminate. */
  dispose(): Promise<void>;
  invalidatePending(dispatch?: Dispatch<StudioAction>): void;
  cancelActiveGeneration(dispatch: Dispatch<StudioAction>): Promise<void>;
  startGeneration(params: {
    readonly image: StudioImageSource;
    readonly config: GenerationConfig;
    readonly dispatch: Dispatch<StudioAction>;
  }): Promise<void>;
  startFaceDetection(params: {
    readonly image: StudioImageSource;
    readonly dispatch: Dispatch<StudioAction>;
    readonly maxEdgePx?: number | undefined;
  }): Promise<void>;
  cancelFaceDetection(dispatch?: Dispatch<StudioAction>): void;
}

/**
 * Coordinates main-thread typography preflight, ImageBitmap transfer, dedicated Web Worker execution,
 * monotonic generationId filtering, cooperative cancellation, and Contract B buffer decoding.
 */
export function createGenerationCoordinator(
  deps: GenerationCoordinatorDeps = {},
): GenerationCoordinator {
  let worker: Worker | null = null;
  let disposed = false;
  let latestGenerationId = 0;
  let latestFaceRequestId = 0;
  let pendingRequestedCount = 0;
  let pendingSeed = 104729;
  let pendingUnsupportedGraphemes: readonly string[] = [];
  let pendingPreflightMetrics: TypographyMetricsPreflight | null = null;
  let activeDispatch: Dispatch<StudioAction> | null = null;
  let activeFaceDispatch: Dispatch<StudioAction> | null = null;

  const ensureWorker = (): Worker => {
    if (worker) {
      return worker;
    }
    const nextWorker = deps.createWorker
      ? deps.createWorker()
      : new Worker(new URL('../../workers/analysis.worker.ts', import.meta.url), {
          type: 'module',
        });

    nextWorker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
      const msg = event.data;
      if (disposed) {
        return;
      }
      if (msg.type === 'FACES_DETECTED') {
        if (!activeFaceDispatch || msg.requestId !== latestFaceRequestId) {
          return;
        }
        if (msg.result.status === 'cancelled') {
          activeFaceDispatch({
            type: 'FACE_DETECTION_CANCELLED',
            requestId: msg.requestId,
          });
        } else {
          activeFaceDispatch({
            type: 'FACE_DETECTION_COMPLETED',
            requestId: msg.requestId,
            result: msg.result,
          });
        }
        return;
      }
      if (!activeDispatch || msg.generationId !== latestGenerationId) {
        return;
      }

      if (msg.type === 'PROGRESS') {
        activeDispatch({
          type: 'GENERATION_PROGRESS',
          generationId: msg.generationId,
          phase: msg.phase,
          percent: msg.percent,
        });
        return;
      }

      if (msg.type === 'COMPLETE') {
        try {
          const composition = decodeContractBToComposition({
            generationId: msg.generationId,
            seed: pendingSeed,
            aspectRatio: msg.aspectRatio,
            widthNorm: msg.widthNorm,
            heightNorm: msg.heightNorm,
            uniqueGraphemes: msg.uniqueGraphemes,
            targetCount: msg.targetCount,
            packedTargetsBuffer: msg.packedTargetsBuffer,
          });
          const passCounts = countPriorityTiers(composition);
          activeDispatch({
            type: 'GENERATION_COMPLETED',
            generationId: msg.generationId,
            composition,
            requestedTargetCount: pendingRequestedCount,
            analysisTimeMs: msg.analysisTimeMs,
            passCounts,
            unsupportedGraphemes: pendingUnsupportedGraphemes,
            preflightMetrics: pendingPreflightMetrics,
          });
        } catch (decodeErr) {
          activeDispatch({
            type: 'GENERATION_FAILED',
            generationId: msg.generationId,
            error:
              decodeErr instanceof Error
                ? decodeErr.message
                : 'Malformed Contract B worker buffer received.',
          });
        }
        return;
      }

      if (msg.code === 'CANCELLED') {
        activeDispatch({
          type: 'GENERATION_CANCELLED',
          generationId: msg.generationId,
        });
      } else {
        activeDispatch({
          type: 'GENERATION_FAILED',
          generationId: msg.generationId,
          error: msg.message,
        });
      }
    };

    nextWorker.onerror = (err) => {
      if (disposed || !activeDispatch || latestGenerationId === 0) {
        return;
      }
      activeDispatch({
        type: 'GENERATION_FAILED',
        generationId: latestGenerationId,
        error: err.message || 'Analysis Web Worker crashed unexpectedly.',
      });
    };

    worker = nextWorker;
    return worker;
  };

  const terminateWorker = () => {
    if (worker) {
      worker.terminate();
      worker = null;
    }
  };

  /**
   * Cooperative shutdown without changing frozen worker message schemas:
   * post CANCEL, wait bounded for worker `ERROR CANCELLED` ack (sent after closeOwnedBitmap),
   * restore handler, then caller terminates. No explicit close is claimed if no ack.
   */
  const shutdownActiveGeneration = async (
    targetWorker: Worker,
    targetId: number,
  ): Promise<'ack' | 'timeout'> => {
    if (targetId <= 0) {
      return 'ack';
    }
    return new Promise((resolve) => {
      const previousOnMessage = targetWorker.onmessage;
      let settled = false;
      const finish = (result: 'ack' | 'timeout') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        targetWorker.onmessage = previousOnMessage;
        resolve(result);
      };
      const timer = setTimeout(() => finish('timeout'), 500);
      targetWorker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
        const msg = event.data;
        if (msg.type === 'ERROR' && msg.generationId === targetId && msg.code === 'CANCELLED') {
          finish('ack');
        }
      };
      try {
        const cancelMsg: AnalysisWorkerRequest = { type: 'CANCEL', generationId: targetId };
        targetWorker.postMessage(cancelMsg);
      } catch {
        finish('timeout');
      }
    });
  };

  return {
    activate() {
      disposed = false;
    },

    async dispose() {
      const targetWorker = worker;
      if (targetWorker && latestGenerationId > 0) {
        await shutdownActiveGeneration(targetWorker, latestGenerationId);
      }
      disposed = true;
      latestGenerationId += 1;
      latestFaceRequestId += 1;
      terminateWorker();
      activeDispatch = null;
      activeFaceDispatch = null;
    },

    invalidatePending(dispatch?: Dispatch<StudioAction>) {
      const prevId = latestGenerationId;
      if (worker && prevId > 0) {
        const cancelMsg: AnalysisWorkerRequest = { type: 'CANCEL', generationId: prevId };
        worker.postMessage(cancelMsg);
      }
      latestGenerationId += 1;
      const prevFaceId = latestFaceRequestId;
      if (worker && prevFaceId > 0) {
        worker.postMessage({
          type: 'CANCEL_FACE_DETECTION',
          requestId: prevFaceId,
        } satisfies AnalysisWorkerRequest);
      }
      latestFaceRequestId += 1;
      if (!disposed && dispatch && prevId > 0) {
        dispatch({ type: 'GENERATION_CANCELLED', generationId: prevId });
      }
    },

    cancelFaceDetection(dispatch?: Dispatch<StudioAction>) {
      const prevFaceId = latestFaceRequestId;
      if (worker && prevFaceId > 0) {
        worker.postMessage({
          type: 'CANCEL_FACE_DETECTION',
          requestId: prevFaceId,
        } satisfies AnalysisWorkerRequest);
      }
      latestFaceRequestId += 1;
      if (!disposed && dispatch && prevFaceId > 0) {
        dispatch({ type: 'FACE_DETECTION_CANCELLED', requestId: prevFaceId });
      }
    },

    async startFaceDetection({ image, dispatch, maxEdgePx }) {
      const prevFaceId = latestFaceRequestId;
      if (worker && prevFaceId > 0) {
        worker.postMessage({
          type: 'CANCEL_FACE_DETECTION',
          requestId: prevFaceId,
        } satisfies AnalysisWorkerRequest);
      }
      const nextRequestId = prevFaceId + 1;
      latestFaceRequestId = nextRequestId;
      activeFaceDispatch = dispatch;

      if (disposed) {
        return;
      }

      dispatch({
        type: 'FACE_DETECTION_STARTED',
        requestId: nextRequestId,
      });

      let transferredBitmap: ImageBitmap | null = null;
      try {
        const decodeFn = deps.decodeImageBitmap ?? defaultDecodeImageBitmap;
        const bitmap = await decodeFn(image.objectUrl);
        if (disposed || latestFaceRequestId !== nextRequestId) {
          bitmap.close();
          return;
        }
        transferredBitmap = bitmap;
        const workerInstance = ensureWorker();
        const req: AnalysisWorkerRequest = {
          type: 'DETECT_FACES',
          requestId: nextRequestId,
          imageBitmap: bitmap,
          crop: image.crop,
          maxEdgePx,
        };
        workerInstance.postMessage(req, [bitmap]);
        transferredBitmap = null;
      } catch (err) {
        if (transferredBitmap) {
          try {
            transferredBitmap.close();
          } catch {
            // ignore
          }
        }
        if (!disposed && latestFaceRequestId === nextRequestId) {
          dispatch({
            type: 'FACE_DETECTION_COMPLETED',
            requestId: nextRequestId,
            result: {
              status: 'failed',
              faces: [],
              backend: 'local-pico',
              initTimeMs: 0,
              inferenceTimeMs: 0,
              imageWidth: 0,
              imageHeight: 0,
              error:
                err instanceof Error ? err.message : 'Failed to decode local image for detection.',
            },
          });
        }
      }
    },

    async cancelActiveGeneration(dispatch: Dispatch<StudioAction>) {
      const targetId = latestGenerationId;
      const targetWorker = worker;
      if (targetWorker && targetId > 0) {
        await shutdownActiveGeneration(targetWorker, targetId);
      }
      latestGenerationId = targetId + 1;
      if (!disposed && targetId > 0) {
        dispatch({ type: 'GENERATION_CANCELLED', generationId: targetId });
      }
    },

    async startGeneration({ image, config, dispatch }) {
      const previousId = latestGenerationId;
      if (worker && previousId > 0) {
        worker.postMessage({
          type: 'CANCEL',
          generationId: previousId,
        } satisfies AnalysisWorkerRequest);
      }

      const nextGenerationId = Math.max(previousId + 1, config.generationId + 1);
      latestGenerationId = nextGenerationId;
      activeDispatch = dispatch;

      const requestedTargetCount = QUALITY_TIER_PROFILES[config.qualityTier].maxParticles;
      pendingRequestedCount = requestedTargetCount;
      pendingSeed = config.seed;
      pendingUnsupportedGraphemes = [];
      pendingPreflightMetrics = null;

      if (disposed) {
        return;
      }

      dispatch({
        type: 'GENERATION_STARTED',
        generationId: nextGenerationId,
        requestedTargetCount,
        unsupportedGraphemes: [],
      });

      let transferredBitmap: ImageBitmap | null = null;
      try {
        const preflightMetrics = await computeTypographyMetricsPreflight(config);
        if (disposed || latestGenerationId !== nextGenerationId) {
          return;
        }
        pendingUnsupportedGraphemes = preflightMetrics.unsupportedGraphemes;
        pendingPreflightMetrics = preflightMetrics;

        if (preflightMetrics.visibleSequence.length === 0) {
          dispatch({
            type: 'GENERATION_FAILED',
            generationId: nextGenerationId,
            error: 'Character source has no renderable glyphs supported by the selected font.',
          });
          return;
        }

        const decodeFn = deps.decodeImageBitmap ?? defaultDecodeImageBitmap;
        const bitmap = await decodeFn(image.objectUrl);
        if (disposed || latestGenerationId !== nextGenerationId) {
          bitmap.close();
          return;
        }

        transferredBitmap = bitmap;
        const workerInstance = ensureWorker();
        const extendedConfig = config as GenerationConfig & {
          readonly edgeAlignmentStrength?: number;
        };
        const nextConfig = {
          ...config,
          generationId: nextGenerationId,
          edgeAlignmentStrength:
            typeof extendedConfig.edgeAlignmentStrength === 'number' &&
            Number.isFinite(extendedConfig.edgeAlignmentStrength)
              ? Math.max(0, Math.min(1, extendedConfig.edgeAlignmentStrength))
              : config.alignToEdges
                ? 1
                : 0,
        };

        const req: AnalysisWorkerRequest = {
          type: 'ANALYZE_AND_GENERATE',
          generationId: nextGenerationId,
          imageBitmap: bitmap,
          crop: image.crop,
          config: nextConfig,
          preflightMetrics,
        };
        workerInstance.postMessage(req, [bitmap]);
        transferredBitmap = null;
      } catch (err) {
        if (transferredBitmap) {
          try {
            transferredBitmap.close();
          } catch {
            // ignore
          }
        }
        if (!disposed && latestGenerationId === nextGenerationId) {
          dispatch({
            type: 'GENERATION_FAILED',
            generationId: nextGenerationId,
            error:
              err instanceof Error
                ? err.message
                : 'Failed to initialize local portrait generation.',
          });
        }
      }
    },
  };
}
