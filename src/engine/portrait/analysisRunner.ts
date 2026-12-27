import { QUALITY_TIER_PROFILES } from '../../types/contracts';
import type {
  AnalysisWorkerErrorCode,
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from '../../types/worker-messages';
import { analyzeImagePixels, type AnalysisSubStage } from '../image/imageAnalysis';
import {
  extractCroppedRgbaFromBitmap,
  type PreprocessedRgbaResult,
} from '../image/imagePreprocess';
import {
  DEFAULT_FACE_DETECT_MAX_EDGE_PX,
  detectFaces,
  type FaceDetectionResult,
} from './faceDetection';
import { solvePortraitTargets } from './portraitGenerator';

export interface AnalysisWorkerRuntimeDeps {
  readonly postResponse: (message: AnalysisWorkerResponse, transfer?: Transferable[]) => void;
  readonly decodeBitmapToRgba?: (
    request: Extract<AnalysisWorkerRequest, { type: 'ANALYZE_AND_GENERATE' }>,
  ) => PreprocessedRgbaResult;
  readonly decodeFaceBitmapToRgba?: (
    request: Extract<AnalysisWorkerRequest, { type: 'DETECT_FACES' }>,
  ) => PreprocessedRgbaResult;
  readonly yieldToEventLoop?: (stage?: AnalysisSubStage | 'PLACEMENT') => Promise<void>;
}

const defaultYield = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

function classifyWorkerError(error: unknown): {
  readonly code: AnalysisWorkerErrorCode;
  readonly message: string;
} {
  if (error instanceof Error) {
    if (error.message === 'CANCELLED') {
      return { code: 'CANCELLED', message: 'Portrait generation was cancelled.' };
    }
    if (error.message.startsWith('NO_VALID_GRAPHEMES')) {
      return {
        code: 'NO_VALID_GRAPHEMES',
        message: 'No renderable glyphs remain after grapheme preflight filtering.',
      };
    }
    if (error instanceof RangeError || /memory|allocation/i.test(error.message)) {
      return {
        code: 'OUT_OF_MEMORY',
        message: 'Browser ran out of memory during local image analysis.',
      };
    }
    if (/bitmap|dimensions|decode|context/i.test(error.message)) {
      return {
        code: 'DECODE_FAILED',
        message: error.message,
      };
    }
    return { code: 'UNKNOWN', message: error.message };
  }
  return { code: 'UNKNOWN', message: 'Unexpected worker failure during portrait generation.' };
}

/**
 * Shared cooperative worker runtime engine used directly by analysis.worker.ts
 * and testable deterministically in headless unit suites without browser globals.
 */
export function createAnalysisWorkerRuntime(deps: AnalysisWorkerRuntimeDeps) {
  const yieldToEventLoop = deps.yieldToEventLoop ?? defaultYield;
  const cancelledIds = new Set<number>();
  const cancelledFaceRequestIds = new Set<number>();
  const faceAbortControllers = new Map<number, AbortController>();
  let latestGenerationId = 0;
  let latestFaceRequestId = 0;
  /** Worker-side count of ImageBitmap.close() invocations (for ownership verification). */
  let workerBitmapCloseCalls = 0;

  const isSupersededOrCancelled = (generationId: number): boolean =>
    cancelledIds.has(generationId) || generationId !== latestGenerationId;

  const safePostProgress = (
    generationId: number,
    phase: Extract<AnalysisWorkerResponse, { type: 'PROGRESS' }>['phase'],
    percent: number,
  ) => {
    if (isSupersededOrCancelled(generationId)) {
      return;
    }
    deps.postResponse({
      type: 'PROGRESS',
      generationId,
      phase,
      percent: Math.min(100, Math.max(0, Math.round(percent))),
    });
  };

  async function runGeneration(
    request: Extract<AnalysisWorkerRequest, { type: 'ANALYZE_AND_GENERATE' }>,
  ): Promise<void> {
    const { generationId, imageBitmap, crop, config, preflightMetrics } = request;
    const tStart = performance.now();

    let bitmapClosed = false;
    const closeOwnedBitmap = () => {
      if (bitmapClosed) {
        return;
      }
      bitmapClosed = true;
      if (imageBitmap && typeof imageBitmap.close === 'function') {
        workerBitmapCloseCalls += 1;
        try {
          imageBitmap.close();
        } catch {
          // Ignore already-closed bitmap cleanly; no second close attempt.
        }
      }
    };

    try {
      // Checkpoint 1: Generation initialization
      if (isSupersededOrCancelled(generationId)) {
        closeOwnedBitmap();
        if (cancelledIds.has(generationId)) {
          deps.postResponse({
            type: 'ERROR',
            generationId,
            code: 'CANCELLED',
            message: 'Portrait generation cancelled.',
          });
        }
        return;
      }

      if (
        preflightMetrics.visibleSequence.length === 0 ||
        preflightMetrics.uniqueGraphemes.length === 0
      ) {
        closeOwnedBitmap();
        deps.postResponse({
          type: 'ERROR',
          generationId,
          code: 'NO_VALID_GRAPHEMES',
          message: 'Character source contains no renderable graphemes in the active font.',
        });
        return;
      }

      safePostProgress(generationId, 'DECODING', 5);
      await yieldToEventLoop();
      if (isSupersededOrCancelled(generationId)) {
        throw new Error('CANCELLED');
      }

      // Checkpoint 2: Image preprocessing. The worker runtime is the single owner of the
      // transferred ImageBitmap; extraction no longer closes it independently. closeOwnedBitmap()
      // runs exactly once via `finally`, is idempotent, and any later cancellation/error no-ops.
      const tierProfile = QUALITY_TIER_PROFILES[config.qualityTier];
      let preprocessed: PreprocessedRgbaResult;
      if (deps.decodeBitmapToRgba) {
        try {
          preprocessed = deps.decodeBitmapToRgba(request);
        } finally {
          closeOwnedBitmap();
        }
      } else {
        try {
          preprocessed = extractCroppedRgbaFromBitmap(
            imageBitmap,
            crop,
            tierProfile.analysisMaxEdgePx,
            { closeBitmap: false, exposureEV: config.exposureEV ?? 0 },
          );
        } finally {
          closeOwnedBitmap();
        }
      }

      if (isSupersededOrCancelled(generationId)) {
        throw new Error('CANCELLED');
      }

      safePostProgress(generationId, 'ANALYZING', 15);

      // Checkpoints 3–4: Linear luminance, Gaussian pyramid, DoG, Sobel, 5x5 Contrast & Saliency
      let lastAnalyzeYieldTs = performance.now();
      let lastAnalyzeStage: AnalysisSubStage | undefined;
      const { grids } = await analyzeImagePixels(
        preprocessed.rgbaPixels,
        preprocessed.width,
        preprocessed.height,
        {
          backgroundColor: config.backgroundColor,
          subjectFocusBias: config.subjectFocusBias,
          onChunk: async (frac, stage) => {
            if (isSupersededOrCancelled(generationId)) {
              throw new Error('CANCELLED');
            }
            safePostProgress(generationId, 'ANALYZING', 15 + frac * 35);
            const now = performance.now();
            const stageChanged = stage !== undefined && stage !== lastAnalyzeStage;
            if (stageChanged || now - lastAnalyzeYieldTs >= 6) {
              lastAnalyzeStage = stage;
              await yieldToEventLoop(stage);
              lastAnalyzeYieldTs = performance.now();
              if (isSupersededOrCancelled(generationId)) {
                throw new Error('CANCELLED');
              }
            }
          },
        },
      );

      // Checkpoints 5–9: Spatial placement passes 1–3, sequencing Pass 4, and Contract B packing
      const solved = await solvePortraitTargets(
        grids,
        preprocessed.aspectRatio,
        config,
        preflightMetrics,
        {
          shouldCancel: () => isSupersededOrCancelled(generationId),
          yieldToEventLoop: () => yieldToEventLoop('PLACEMENT'),
          onStageProgress: (phase, frac) => {
            if (phase === 'PLACING') {
              safePostProgress(generationId, 'PLACING', 50 + frac * 38);
            } else if (phase === 'SEQUENCING') {
              safePostProgress(generationId, 'SEQUENCING', 88 + frac * 4);
            } else {
              safePostProgress(generationId, 'PACKING', 92 + frac * 8);
            }
          },
        },
      );

      // Checkpoint 10: Final pre-dispatch guard before transferable handoff
      if (isSupersededOrCancelled(generationId)) {
        throw new Error('CANCELLED');
      }

      const elapsedMs = Math.max(0, performance.now() - tStart);
      deps.postResponse(
        {
          type: 'COMPLETE',
          generationId,
          aspectRatio: solved.aspectRatio,
          widthNorm: solved.widthNorm,
          heightNorm: solved.heightNorm,
          uniqueGraphemes: solved.uniqueGraphemes,
          targetCount: solved.targetCount,
          packedTargetsBuffer: solved.packedTargetsBuffer,
          analysisTimeMs: elapsedMs,
        },
        [solved.packedTargetsBuffer],
      );
    } catch (error) {
      closeOwnedBitmap();
      const classified = classifyWorkerError(error);
      if (generationId === latestGenerationId) {
        deps.postResponse({
          type: 'ERROR',
          generationId,
          code: classified.code,
          message: classified.message,
        });
      }
    }
  }

  async function runFaceDetection(
    request: Extract<AnalysisWorkerRequest, { type: 'DETECT_FACES' }>,
  ): Promise<void> {
    const { requestId, imageBitmap, crop, maxEdgePx, cascadeBytes } = request;
    let bitmapClosed = false;
    const closeOwnedBitmap = () => {
      if (bitmapClosed) return;
      bitmapClosed = true;
      if (imageBitmap && typeof imageBitmap.close === 'function') {
        workerBitmapCloseCalls += 1;
        try {
          imageBitmap.close();
        } catch {
          // Ignore already-closed bitmap cleanly; no second close attempt.
        }
      }
    };

    const isFaceCancelledOrStale = (): boolean =>
      cancelledFaceRequestIds.has(requestId) || requestId !== latestFaceRequestId;

    const controller = new AbortController();
    faceAbortControllers.set(requestId, controller);

    try {
      if (isFaceCancelledOrStale()) {
        closeOwnedBitmap();
        if (requestId === latestFaceRequestId || cancelledFaceRequestIds.has(requestId)) {
          deps.postResponse({
            type: 'FACES_DETECTED',
            requestId,
            result: {
              status: 'cancelled',
              faces: [],
              backend: 'local-pico',
              initTimeMs: 0,
              inferenceTimeMs: 0,
              imageWidth: 0,
              imageHeight: 0,
            },
          });
        }
        return;
      }

      const targetMaxEdge = Math.min(
        1024,
        Math.max(64, maxEdgePx ?? DEFAULT_FACE_DETECT_MAX_EDGE_PX),
      );
      let preprocessed: PreprocessedRgbaResult;
      try {
        preprocessed = deps.decodeFaceBitmapToRgba
          ? deps.decodeFaceBitmapToRgba(request)
          : extractCroppedRgbaFromBitmap(imageBitmap, crop, targetMaxEdge, {
              closeBitmap: false,
            });
      } finally {
        closeOwnedBitmap();
      }

      if (isFaceCancelledOrStale()) {
        deps.postResponse({
          type: 'FACES_DETECTED',
          requestId,
          result: {
            status: 'cancelled',
            faces: [],
            backend: 'local-pico',
            initTimeMs: 0,
            inferenceTimeMs: 0,
            imageWidth: preprocessed.width,
            imageHeight: preprocessed.height,
          },
        });
        return;
      }

      const result: FaceDetectionResult = await detectFaces(
        {
          width: preprocessed.width,
          height: preprocessed.height,
          data: preprocessed.rgbaPixels,
        },
        {
          maxEdgePx: targetMaxEdge,
          cascadeBytes,
          signal: controller.signal,
        },
      );

      if (isFaceCancelledOrStale()) {
        if (cancelledFaceRequestIds.has(requestId)) {
          deps.postResponse({
            type: 'FACES_DETECTED',
            requestId,
            result: {
              status: 'cancelled',
              faces: [],
              backend: result.backend,
              initTimeMs: result.initTimeMs,
              inferenceTimeMs: result.inferenceTimeMs,
              imageWidth: result.imageWidth,
              imageHeight: result.imageHeight,
            },
          });
        }
        return;
      }

      deps.postResponse({
        type: 'FACES_DETECTED',
        requestId,
        result,
      });
    } catch (error) {
      closeOwnedBitmap();
      if (requestId === latestFaceRequestId) {
        deps.postResponse({
          type: 'FACES_DETECTED',
          requestId,
          result: {
            status: cancelledFaceRequestIds.has(requestId) ? 'cancelled' : 'failed',
            faces: [],
            backend: 'local-pico',
            initTimeMs: 0,
            inferenceTimeMs: 0,
            imageWidth: 0,
            imageHeight: 0,
            error:
              error instanceof Error
                ? error.message
                : 'Unexpected worker failure during local face detection.',
          },
        });
      }
    } finally {
      faceAbortControllers.delete(requestId);
    }
  }

  return {
    handleMessage(request: AnalysisWorkerRequest): Promise<void> {
      if (request.type === 'CANCEL') {
        cancelledIds.add(request.generationId);
        return Promise.resolve();
      }
      if (request.type === 'CANCEL_FACE_DETECTION') {
        cancelledFaceRequestIds.add(request.requestId);
        faceAbortControllers.get(request.requestId)?.abort();
        return Promise.resolve();
      }
      if (request.type === 'DETECT_FACES') {
        if (request.requestId > latestFaceRequestId) {
          latestFaceRequestId = request.requestId;
        }
        return runFaceDetection(request);
      }
      if (request.generationId > latestGenerationId) {
        latestGenerationId = request.generationId;
      }
      return runGeneration(request);
    },
    getLatestGenerationId(): number {
      return latestGenerationId;
    },
    /** Worker-side count of ImageBitmap.close() invocations (ownership verification). */
    getBitmapCloseCount(): number {
      return workerBitmapCloseCalls;
    },
  };
}
