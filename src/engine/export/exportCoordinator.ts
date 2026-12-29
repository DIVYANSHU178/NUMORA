import { CANONICAL_ANIMATION_DURATION_MS, type ExportFormat } from '../../types/contracts';
import {
  detectExportCapabilitiesAsync,
  type CapabilityProbeEnvironment,
  type DetectExportCapabilitiesOptions,
} from './exportCapabilities';
import { ensureAnimatedCompositionTrajectories } from './animationEncoder';
import { isMimeCompatibleWithFormat, sanitizeDownloadFilename } from './exportDownload';
import { createJpegExportEncoder } from './jpegEncoder';
import { createPngExportEncoder } from './pngEncoder';
import { createIsolatedExportSurface, type IsolatedExportSurfaceResult } from './exportRenderer';
import {
  tryAcquireExportRenderWorkerSurface,
  type WorkerExportSurfaceHandle,
} from './exportRenderWorkerAdapter';
import {
  canUseExportRenderWorker,
  type ExportRenderWorkerClientOptions,
} from './exportRenderWorkerClient';
import { ExportResourceRegistry } from './exportResources';
import {
  ExportError,
  formatPublicExportError,
  type ExportCapabilitiesSnapshot,
  type ExportCompositionInput,
  type ExportEncoderAdapter,
  type ExportJobSnapshot,
  type ExportProgress,
  type ExportRequest,
  type ExportResult,
  type ExportStatus,
} from './exportTypes';
import { validateExportRequest } from './exportValidation';

export interface ExportCoordinatorOptions {
  readonly encoders?: readonly ExportEncoderAdapter[] | undefined;
  readonly capabilityEnvironment?: CapabilityProbeEnvironment | undefined;
  readonly forceRendererBackend?: 'webgl2' | 'canvas2d' | undefined;
  readonly preferOffscreen?: boolean | undefined;
  /** Prefer isolated OffscreenCanvas WebGL2 render worker for raster/animation exports (default true). */
  readonly preferRenderWorker?: boolean | undefined;
  /** Optional worker client dependency injection for deterministic testing. */
  readonly renderWorkerClient?: ExportRenderWorkerClientOptions | undefined;
}

export interface ExportCoordinator {
  subscribe(listener: (snapshot: ExportJobSnapshot) => void): () => void;
  getSnapshot(): ExportJobSnapshot;
  getCapabilities(
    refresh?: boolean,
    probeOptions?: DetectExportCapabilitiesOptions,
  ): Promise<ExportCapabilitiesSnapshot>;
  startExport(
    request: ExportRequest,
    compositionInput: ExportCompositionInput | null | undefined,
  ): Promise<ExportResult>;
  cancelCurrentExport(): boolean;
  reset(): void;
  dispose(): void;
}

const IDLE_SNAPSHOT: ExportJobSnapshot = {
  status: 'IDLE',
  jobId: null,
  progress: null,
  result: null,
  error: null,
};

function makeProgress(
  jobId: number,
  stage: ExportStatus,
  percent: number,
  completedWork: number,
  totalWork: number,
  statusText: string,
): ExportProgress {
  const clampedPercent = Math.max(0, Math.min(100, Math.round(percent)));
  const safeTotal = Math.max(1, Math.round(totalWork));
  const safeCompleted = Math.max(0, Math.min(safeTotal, Math.round(completedWork)));
  return {
    jobId,
    stage,
    percent: clampedPercent,
    completedWork: safeCompleted,
    totalWork: safeTotal,
    statusText,
  };
}

function createLazyExportEncoder(
  format: ExportFormat,
  loadAdapter: () => Promise<ExportEncoderAdapter>,
): ExportEncoderAdapter {
  let cachedAdapter: ExportEncoderAdapter | null = null;
  let pendingLoad: Promise<ExportEncoderAdapter> | null = null;

  const getAdapter = (): Promise<ExportEncoderAdapter> => {
    if (cachedAdapter) {
      return Promise.resolve(cachedAdapter);
    }
    if (!pendingLoad) {
      pendingLoad = loadAdapter()
        .then((adapter) => {
          cachedAdapter = adapter;
          return adapter;
        })
        .catch((err) => {
          pendingLoad = null;
          throw err;
        });
    }
    return pendingLoad;
  };

  return {
    format,
    async encode(context) {
      if (context.signal.aborted) {
        throw new ExportError('CANCELLED', `${format} export cancelled.`);
      }
      const adapter = await getAdapter();
      if (context.signal.aborted) {
        throw new ExportError('CANCELLED', `${format} export cancelled.`);
      }
      return adapter.encode(context);
    },
  };
}

/** Default production encoder set enabled in Phase 8.4 (PNG, JPEG, SVG, GIF, WEBM, MP4). */
export function createDefaultExportEncoders(): readonly ExportEncoderAdapter[] {
  return [
    createPngExportEncoder(),
    createJpegExportEncoder(),
    createLazyExportEncoder('SVG', async () =>
      (await import('./svgEncoder')).createSvgExportEncoder(),
    ),
    createLazyExportEncoder('GIF', async () =>
      (await import('./gifEncoder')).createGifExportEncoder(),
    ),
    createLazyExportEncoder('WEBM', async () =>
      (await import('./webmEncoder')).createWebmExportEncoder(),
    ),
    createLazyExportEncoder('MP4', async () =>
      (await import('./mp4Encoder')).createMp4ExportEncoder(),
    ),
  ];
}

/**
 * Authoritative single-active-job export orchestrator managing validation,
 * monotonic job IDs, AbortController cancellation, isolated surface lifecycles,
 * and deterministic cleanup guarantees.
 */
export function createExportCoordinator(options: ExportCoordinatorOptions = {}): ExportCoordinator {
  const encoderMap = new Map<ExportFormat, ExportEncoderAdapter>();
  const resolvedEncoders = options.encoders ?? createDefaultExportEncoders();
  for (const adapter of resolvedEncoders) {
    encoderMap.set(adapter.format, adapter);
  }

  let disposed = false;
  let nextJobId = 1;
  let activeJobId: number | null = null;
  let activeAbortController: AbortController | null = null;
  let activeRegistry: ExportResourceRegistry | null = null;
  let snapshot: ExportJobSnapshot = IDLE_SNAPSHOT;
  let cachedCapabilities: ExportCapabilitiesSnapshot | null = null;
  let cachedCapabilitiesKey: string | null = null;
  const listeners = new Set<(next: ExportJobSnapshot) => void>();

  const emitSnapshot = (next: ExportJobSnapshot): void => {
    snapshot = next;
    for (const listener of listeners) {
      listener(snapshot);
    }
  };

  const isActiveStage = (status: ExportStatus): boolean =>
    status === 'VALIDATING' ||
    status === 'PREPARING' ||
    status === 'RENDERING' ||
    status === 'ENCODING';

  const getCapabilities = async (
    refresh = false,
    probeOptions?: DetectExportCapabilitiesOptions,
  ): Promise<ExportCapabilitiesSnapshot> => {
    if (disposed) {
      throw new ExportError('DISPOSED', 'ExportCoordinator has been disposed.');
    }
    const target = probeOptions?.mp4Target;
    const requestedKey = target
      ? `${target.widthPx}x${target.heightPx}@${target.fps}:${target.bitrateBps ?? 'auto'}`
      : 'baseline';
    if (!cachedCapabilities || refresh || cachedCapabilitiesKey !== requestedKey) {
      cachedCapabilities = await detectExportCapabilitiesAsync(
        options.capabilityEnvironment,
        Array.from(encoderMap.keys()),
        {
          mp4Target: target,
          refreshMp4Cache: refresh || probeOptions?.refreshMp4Cache,
        },
      );
      cachedCapabilitiesKey = requestedKey;
    }
    return cachedCapabilities;
  };

  const cancelCurrentExport = (): boolean => {
    if (disposed || activeJobId === null || !activeAbortController) {
      return false;
    }
    const cancelledJobId = activeJobId;
    activeAbortController.abort();
    activeJobId = null;
    activeAbortController = null;
    if (activeRegistry) {
      try {
        activeRegistry.releaseAll();
      } catch {
        // Ignore teardown error during user-initiated abort
      }
      activeRegistry = null;
    }
    emitSnapshot({
      status: 'CANCELLED',
      jobId: cancelledJobId,
      progress: snapshot.progress,
      result: null,
      error: null,
    });
    return true;
  };

  const reset = (): void => {
    if (disposed) {
      return;
    }
    if (activeJobId !== null) {
      cancelCurrentExport();
    }
    emitSnapshot(IDLE_SNAPSHOT);
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    if (activeAbortController) {
      activeAbortController.abort();
    }
    activeJobId = null;
    activeAbortController = null;
    if (activeRegistry) {
      try {
        activeRegistry.releaseAll();
      } catch {
        // Best-effort cleanup on coordinator teardown
      }
      activeRegistry = null;
    }
    disposed = true;
    listeners.clear();
  };

  const startExport = async (
    request: ExportRequest,
    compositionInput: ExportCompositionInput | null | undefined,
  ): Promise<ExportResult> => {
    if (disposed) {
      throw new ExportError('DISPOSED', 'Cannot start export on a disposed ExportCoordinator.');
    }
    if (activeJobId !== null || isActiveStage(snapshot.status)) {
      throw new ExportError(
        'CONCURRENT_EXPORT',
        'An export job is already active. Cancel or await completion before starting another.',
      );
    }

    const jobId = nextJobId;
    nextJobId += 1;
    const abortController = new AbortController();
    const registry = new ExportResourceRegistry();
    activeJobId = jobId;
    activeAbortController = abortController;
    activeRegistry = registry;
    const startedMs = performance.now();

    const isJobStillCurrent = (): boolean =>
      !disposed && activeJobId === jobId && !abortController.signal.aborted;

    const assertCurrent = (): void => {
      if (disposed) {
        throw new ExportError('DISPOSED', 'ExportCoordinator disposed during export.');
      }
      if (abortController.signal.aborted) {
        throw new ExportError('CANCELLED', 'Export cancelled.');
      }
      if (activeJobId !== jobId) {
        throw new ExportError('CANCELLED', 'Superseded export job aborted.');
      }
    };

    try {
      emitSnapshot({
        status: 'VALIDATING',
        jobId,
        progress: makeProgress(jobId, 'VALIDATING', 5, 1, 20, 'Validating export request...'),
        result: null,
        error: null,
      });

      if (!compositionInput || compositionInput.composition.targets.length === 0) {
        throw new ExportError(
          'MISSING_COMPOSITION',
          'A generated portrait composition with targets is required before exporting.',
        );
      }

      const validated = validateExportRequest(request);
      assertCurrent();

      const adapter = encoderMap.get(validated.request.format);
      if (!adapter) {
        throw new ExportError(
          'UNSUPPORTED_FORMAT',
          `${validated.request.format} encoder is not implemented in this export coordinator.`,
          { format: validated.request.format },
        );
      }

      emitSnapshot({
        status: 'PREPARING',
        jobId,
        progress: makeProgress(
          jobId,
          'PREPARING',
          20,
          4,
          20,
          'Allocating isolated export surface...',
        ),
        result: null,
        error: null,
      });
      assertCurrent();

      const resolvedCompositionInput = validated.request.animated
        ? ensureAnimatedCompositionTrajectories(
            compositionInput,
            validated.geometry.widthPx,
            validated.geometry.heightPx,
          )
        : compositionInput;

      type ActiveExportSurface = IsolatedExportSurfaceResult | WorkerExportSurfaceHandle;
      let surfaceHandle: ActiveExportSurface | null = null;
      const shouldTryRenderWorker =
        options.preferRenderWorker !== false &&
        options.preferOffscreen !== false &&
        options.forceRendererBackend !== 'canvas2d';

      const ensureSurface = async (): Promise<ActiveExportSurface> => {
        if (surfaceHandle) {
          return surfaceHandle;
        }
        if (shouldTryRenderWorker) {
          const workerAttempt = await tryAcquireExportRenderWorkerSurface(
            resolvedCompositionInput,
            {
              widthPx: validated.geometry.widthPx,
              heightPx: validated.geometry.heightPx,
              background: validated.request.background,
              signal: abortController.signal,
              resourceRegistry: registry,
              workerClient: options.renderWorkerClient,
            },
          );
          assertCurrent();
          if (workerAttempt.ok) {
            surfaceHandle = workerAttempt.surface;
            return surfaceHandle;
          }
        }
        surfaceHandle = await createIsolatedExportSurface(resolvedCompositionInput, {
          widthPx: validated.geometry.widthPx,
          heightPx: validated.geometry.heightPx,
          background: validated.request.background,
          preferOffscreen: options.preferOffscreen,
          forceBackend: options.forceRendererBackend,
          signal: abortController.signal,
          resourceRegistry: registry,
        });
        assertCurrent();
        return surfaceHandle;
      };

      let emittedRenderingStage = false;
      let hasReportedEncodingProgress = false;
      const renderFrameRgba = async (
        elapsedMs: number = validated.request.elapsedMs ?? CANONICAL_ANIMATION_DURATION_MS,
      ): Promise<Uint8ClampedArray> => {
        assertCurrent();
        const surface = await ensureSurface();
        if (!emittedRenderingStage && !hasReportedEncodingProgress && isJobStillCurrent()) {
          emittedRenderingStage = true;
          emitSnapshot({
            status: 'RENDERING',
            jobId,
            progress: makeProgress(
              jobId,
              'RENDERING',
              40,
              8,
              20,
              'Rendering isolated portrait frame...',
            ),
            result: null,
            error: null,
          });
        }
        const pixels = await surface.renderFrameToRgba(elapsedMs);
        assertCurrent();
        return pixels;
      };

      const canTryRenderWorker =
        shouldTryRenderWorker &&
        (options.renderWorkerClient?.isWorkerSupported
          ? options.renderWorkerClient.isWorkerSupported()
          : canUseExportRenderWorker());

      const renderFrameBlob = async (
        elapsedMs: number,
        mimeType: 'image/png' | 'image/jpeg',
        quality?: number,
      ): Promise<Blob | null> => {
        assertCurrent();
        if (!canTryRenderWorker) {
          return null;
        }
        const surface = await ensureSurface();
        if (surface.backend !== 'webgl2-worker') {
          return null;
        }
        if (!emittedRenderingStage && !hasReportedEncodingProgress && isJobStillCurrent()) {
          emittedRenderingStage = true;
          emitSnapshot({
            status: 'RENDERING',
            jobId,
            progress: makeProgress(
              jobId,
              'RENDERING',
              40,
              8,
              20,
              'Rendering & encoding frame in worker...',
            ),
            result: null,
            error: null,
          });
        }
        const blob = await surface.renderFrameToBlob(elapsedMs, mimeType, quality);
        assertCurrent();
        return blob;
      };

      const runGifWorkerRelay = async (
        params: import('./exportTypes').ExportGifWorkerRelayParams,
      ): Promise<boolean> => {
        assertCurrent();
        if (!canTryRenderWorker) {
          try {
            params.port.close();
          } catch {
            // Ignore close failure
          }
          return false;
        }
        const surface = await ensureSurface();
        if (surface.backend !== 'webgl2-worker') {
          try {
            params.port.close();
          } catch {
            // Ignore close failure
          }
          return false;
        }
        if (!emittedRenderingStage && !hasReportedEncodingProgress && isJobStillCurrent()) {
          emittedRenderingStage = true;
          emitSnapshot({
            status: 'RENDERING',
            jobId,
            progress: makeProgress(
              jobId,
              'RENDERING',
              40,
              8,
              20,
              'Relaying frames directly between workers...',
            ),
            result: null,
            error: null,
          });
        }
        await surface.runGifRelay(params);
        assertCurrent();
        return true;
      };

      const runVideoWorkerExport = async (
        params: import('./exportTypes').ExportVideoWorkerParams,
      ): Promise<{ readonly buffer: ArrayBuffer; readonly mimeType: string } | null> => {
        assertCurrent();
        if (!canTryRenderWorker) {
          return null;
        }
        const surface = await ensureSurface();
        if (surface.backend !== 'webgl2-worker') {
          return null;
        }
        if (!emittedRenderingStage && !hasReportedEncodingProgress && isJobStillCurrent()) {
          emittedRenderingStage = true;
          emitSnapshot({
            status: 'RENDERING',
            jobId,
            progress: makeProgress(
              jobId,
              'RENDERING',
              40,
              8,
              20,
              `Encoding ${params.format} inside render worker...`,
            ),
            result: null,
            error: null,
          });
        }
        const output = await surface.runVideoExport(params);
        assertCurrent();
        return output;
      };

      emitSnapshot({
        status: 'ENCODING',
        jobId,
        progress: makeProgress(
          jobId,
          'ENCODING',
          45,
          9,
          20,
          `Encoding ${validated.request.format}...`,
        ),
        result: null,
        error: null,
      });

      const encoded = await adapter.encode({
        request: validated.request,
        compositionInput: resolvedCompositionInput,
        signal: abortController.signal,
        resources: registry,
        renderFrameRgba,
        ...(canTryRenderWorker ? { renderFrameBlob, runGifWorkerRelay, runVideoWorkerExport } : {}),
        onProgress: (completedWork, totalWork, statusText) => {
          if (!isJobStillCurrent()) {
            return;
          }
          hasReportedEncodingProgress = true;
          const fraction = totalWork > 0 ? Math.max(0, Math.min(1, completedWork / totalWork)) : 0;
          emitSnapshot({
            status: 'ENCODING',
            jobId,
            progress: makeProgress(
              jobId,
              'ENCODING',
              45 + fraction * 54,
              completedWork,
              totalWork,
              statusText,
            ),
            result: null,
            error: null,
          });
        },
      });

      assertCurrent();

      if (
        typeof encoded !== 'object' ||
        encoded === null ||
        !(encoded.blob instanceof Blob) ||
        !Number.isFinite(encoded.blob.size) ||
        encoded.blob.size <= 0
      ) {
        throw new ExportError(
          'ENCODING_FAILED',
          `${validated.request.format} encoder returned an empty or invalid Blob payload.`,
          { format: validated.request.format },
        );
      }
      if (
        typeof encoded.mimeType !== 'string' ||
        !isMimeCompatibleWithFormat(encoded.mimeType, validated.request.format)
      ) {
        throw new ExportError(
          'ENCODING_FAILED',
          `Encoder returned incompatible MIME type "${String(encoded.mimeType)}" for ${validated.request.format}.`,
          { format: validated.request.format },
        );
      }
      if (
        encoded.blob.type.length > 0 &&
        !isMimeCompatibleWithFormat(encoded.blob.type, validated.request.format)
      ) {
        throw new ExportError(
          'ENCODING_FAILED',
          `Encoded Blob MIME type "${encoded.blob.type}" does not match ${validated.request.format}.`,
          { format: validated.request.format },
        );
      }
      if (validated.request.format === 'SVG') {
        const svgText = await encoded.blob.text();
        assertCurrent();
        const { assertValidSvgDocumentPayload } = await import('./svgEncoder');
        assertValidSvgDocumentPayload(svgText);
      }

      const result: ExportResult = {
        jobId,
        format: validated.request.format,
        blob: encoded.blob,
        mimeType: encoded.mimeType,
        filename: sanitizeDownloadFilename(
          encoded.filename ?? validated.normalizedFilename,
          validated.request.format,
        ),
        widthPx: validated.geometry.widthPx,
        heightPx: validated.geometry.heightPx,
        byteSize: encoded.blob.size,
        durationMs: Math.max(0, performance.now() - startedMs),
        animated: validated.request.animated,
      };

      activeJobId = null;
      activeAbortController = null;
      emitSnapshot({
        status: 'COMPLETED',
        jobId,
        progress: makeProgress(jobId, 'COMPLETED', 100, 20, 20, 'Export completed.'),
        result,
        error: null,
      });
      return result;
    } catch (error) {
      const effectiveError =
        !disposed &&
        abortController.signal.aborted &&
        !(error instanceof ExportError && error.code === 'DISPOSED')
          ? error instanceof ExportError && error.code === 'CANCELLED'
            ? error
            : new ExportError('CANCELLED', 'Export cancelled.')
          : error;
      const publicError = formatPublicExportError(effectiveError);
      if (activeJobId === jobId) {
        activeJobId = null;
        activeAbortController = null;
        if (!disposed) {
          if (publicError.code === 'CANCELLED') {
            emitSnapshot({
              status: 'CANCELLED',
              jobId,
              progress: snapshot.progress,
              result: null,
              error: null,
            });
          } else {
            emitSnapshot({
              status: 'ERROR',
              jobId,
              progress: snapshot.progress,
              result: null,
              error: publicError,
            });
          }
        }
      }
      throw effectiveError instanceof ExportError
        ? effectiveError
        : new ExportError(publicError.code, publicError.message);
    } finally {
      try {
        registry.releaseAll();
      } catch {
        // Ensure cleanup failures do not mask active job outcomes
      }
      if (activeRegistry === registry) {
        activeRegistry = null;
      }
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getCapabilities,
    startExport,
    cancelCurrentExport,
    reset,
    dispose,
  };
}
