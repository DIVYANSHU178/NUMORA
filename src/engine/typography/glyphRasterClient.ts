import type { GlyphPreflightMetric } from '../../types/contracts';
import type { FontAssetFace } from './fontPresets';
import {
  type GlyphRasterWorkerRequest,
  type GlyphRasterWorkerResponse,
  type RasterizedGlyphCellData,
} from './glyphRasterRuntime';

export interface OffscreenAtlasRasterResult {
  readonly cells: ReadonlyMap<string, RasterizedGlyphCellData>;
  readonly workerRasterMs: number;
}

export interface OffscreenPreflightMeasureResult {
  readonly metricsByGlyph: readonly GlyphPreflightMetric[];
  readonly workerMeasureMs: number;
}

interface PendingJob<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
  readonly onAbortCleanup?: (() => void) | undefined;
}

export class GlyphRasterWorkerAbortedError extends Error {
  readonly code = 'ABORTED' as const;

  constructor(message = 'GlyphAtlas construction aborted.') {
    super(message);
    this.name = 'GlyphRasterWorkerAbortedError';
  }
}

export class GlyphRasterWorkerUnavailableError extends Error {
  readonly code = 'CANVAS_2D_UNAVAILABLE' as const;

  constructor(message: string) {
    super(message);
    this.name = 'GlyphRasterWorkerUnavailableError';
  }
}

let sharedWorker: Worker | null = null;
let nextJobId = 1;
const pendingAtlasJobs = new Map<number, PendingJob<OffscreenAtlasRasterResult>>();
const pendingPreflightJobs = new Map<number, PendingJob<OffscreenPreflightMeasureResult>>();

export function canUseOffscreenGlyphRasterWorker(): boolean {
  return typeof Worker === 'function' && typeof OffscreenCanvas === 'function';
}

export function getGlyphRasterWorkerState(): {
  readonly hasActiveWorker: boolean;
  readonly pendingJobCount: number;
} {
  return {
    hasActiveWorker: sharedWorker !== null,
    pendingJobCount: pendingAtlasJobs.size + pendingPreflightJobs.size,
  };
}

function rejectAllPendingJobs(error: Error): void {
  for (const job of pendingAtlasJobs.values()) {
    job.onAbortCleanup?.();
    job.reject(error);
  }
  pendingAtlasJobs.clear();

  for (const job of pendingPreflightJobs.values()) {
    job.onAbortCleanup?.();
    job.reject(error);
  }
  pendingPreflightJobs.clear();
}

export function disposeGlyphRasterWorker(): void {
  const existing = sharedWorker;
  sharedWorker = null;
  rejectAllPendingJobs(new GlyphRasterWorkerAbortedError('Glyph raster worker disposed.'));
  if (existing) {
    existing.onmessage = null;
    existing.onerror = null;
    existing.terminate();
  }
}

function ensureSharedWorker(): Worker {
  if (sharedWorker) {
    return sharedWorker;
  }
  const worker = new Worker(new URL('../../workers/glyphRaster.worker.ts', import.meta.url), {
    type: 'module',
  });

  worker.onmessage = (event: MessageEvent<GlyphRasterWorkerResponse>) => {
    const msg = event.data;
    const atlasJob = pendingAtlasJobs.get(msg.jobId);
    const preflightJob = pendingPreflightJobs.get(msg.jobId);
    const activeJob = atlasJob ?? preflightJob;
    if (!activeJob) {
      return;
    }

    if (atlasJob) {
      pendingAtlasJobs.delete(msg.jobId);
    } else {
      pendingPreflightJobs.delete(msg.jobId);
    }
    activeJob.onAbortCleanup?.();

    if (msg.type === 'CANCELLED') {
      activeJob.reject(new GlyphRasterWorkerAbortedError());
      return;
    }

    if (msg.type === 'ERROR') {
      activeJob.reject(new GlyphRasterWorkerUnavailableError(msg.message));
      return;
    }

    if (msg.type === 'ATLAS_CELLS_COMPLETE' && atlasJob) {
      const cells = new Map<string, RasterizedGlyphCellData>();
      for (const item of msg.cells) {
        cells.set(item.char, {
          maskAlpha: new Uint8Array(item.maskBuffer),
          width: item.width,
          height: item.height,
          inkMinX: item.inkMinX,
          inkMinY: item.inkMinY,
          inkWidth: item.inkWidth,
          inkHeight: item.inkHeight,
        });
      }
      atlasJob.resolve({ cells, workerRasterMs: msg.rasterMs });
      return;
    }

    if (msg.type === 'PREFLIGHT_COMPLETE' && preflightJob) {
      preflightJob.resolve({ metricsByGlyph: msg.metrics, workerMeasureMs: msg.measureMs });
    }
  };

  worker.onerror = (event) => {
    const error = new GlyphRasterWorkerUnavailableError(
      event.message || 'Offscreen glyph rasterization worker failed.',
    );
    const existing = sharedWorker;
    sharedWorker = null;
    rejectAllPendingJobs(error);
    if (existing) {
      existing.onmessage = null;
      existing.onerror = null;
      existing.terminate();
    }
  };

  sharedWorker = worker;
  return worker;
}

/**
 * Rasterizes unique atlas glyph cells asynchronously in a dedicated OffscreenCanvas worker
 * so cold font/emoji rasterization never blocks the main thread.
 */
export function rasterizeAtlasCellsOffscreen(params: {
  readonly graphemes: readonly string[];
  readonly cellSizePx: number;
  readonly fontFamily: string;
  readonly fontWeight: 400 | 600 | 700;
  readonly fontFaces?: readonly FontAssetFace[] | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<OffscreenAtlasRasterResult> {
  if (params.signal?.aborted) {
    return Promise.reject(new GlyphRasterWorkerAbortedError());
  }

  let worker: Worker;
  try {
    worker = ensureSharedWorker();
  } catch (error) {
    return Promise.reject(
      new GlyphRasterWorkerUnavailableError(
        error instanceof Error ? error.message : 'Failed to create GlyphRasterWorker.',
      ),
    );
  }

  const jobId = nextJobId++;
  return new Promise<OffscreenAtlasRasterResult>((resolve, reject) => {
    const onAbort = () => {
      if (!pendingAtlasJobs.has(jobId)) {
        return;
      }
      pendingAtlasJobs.delete(jobId);
      params.signal?.removeEventListener('abort', onAbort);
      const cancelMsg: GlyphRasterWorkerRequest = { type: 'CANCEL', jobId };
      try {
        sharedWorker?.postMessage(cancelMsg);
      } catch {
        // Ignore postMessage failures during teardown
      }
      reject(new GlyphRasterWorkerAbortedError());
    };

    if (params.signal) {
      params.signal.addEventListener('abort', onAbort, { once: true });
    }

    pendingAtlasJobs.set(jobId, {
      resolve,
      reject,
      onAbortCleanup: () => {
        params.signal?.removeEventListener('abort', onAbort);
      },
    });

    const req: GlyphRasterWorkerRequest = {
      type: 'RASTERIZE_ATLAS_CELLS',
      jobId,
      graphemes: params.graphemes,
      cellSizePx: params.cellSizePx,
      fontFamily: params.fontFamily,
      fontWeight: params.fontWeight,
      ...(params.fontFaces ? { fontFaces: params.fontFaces } : {}),
    };

    try {
      worker.postMessage(req);
    } catch (error) {
      pendingAtlasJobs.delete(jobId);
      params.signal?.removeEventListener('abort', onAbort);
      reject(
        new GlyphRasterWorkerUnavailableError(
          error instanceof Error ? error.message : 'Failed to post atlas job to worker.',
        ),
      );
    }
  });
}

/**
 * Measures preflight glyph bounding boxes and .notdef support inside the OffscreenCanvas worker.
 */
export function measurePreflightOffscreen(params: {
  readonly graphemes: readonly string[];
  readonly fontFamily: string;
  readonly fontWeight: 400 | 600 | 700;
  readonly measurementFontPx: number;
  readonly fontFaces?: readonly FontAssetFace[] | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<OffscreenPreflightMeasureResult> {
  if (params.signal?.aborted) {
    return Promise.reject(new GlyphRasterWorkerAbortedError());
  }

  let worker: Worker;
  try {
    worker = ensureSharedWorker();
  } catch (error) {
    return Promise.reject(
      new GlyphRasterWorkerUnavailableError(
        error instanceof Error ? error.message : 'Failed to create GlyphRasterWorker.',
      ),
    );
  }

  const jobId = nextJobId++;
  return new Promise<OffscreenPreflightMeasureResult>((resolve, reject) => {
    const onAbort = () => {
      if (!pendingPreflightJobs.has(jobId)) {
        return;
      }
      pendingPreflightJobs.delete(jobId);
      params.signal?.removeEventListener('abort', onAbort);
      const cancelMsg: GlyphRasterWorkerRequest = { type: 'CANCEL', jobId };
      try {
        sharedWorker?.postMessage(cancelMsg);
      } catch {
        // Ignore
      }
      reject(new GlyphRasterWorkerAbortedError());
    };

    if (params.signal) {
      params.signal.addEventListener('abort', onAbort, { once: true });
    }

    pendingPreflightJobs.set(jobId, {
      resolve,
      reject,
      onAbortCleanup: () => {
        params.signal?.removeEventListener('abort', onAbort);
      },
    });

    const req: GlyphRasterWorkerRequest = {
      type: 'MEASURE_PREFLIGHT',
      jobId,
      graphemes: params.graphemes,
      fontFamily: params.fontFamily,
      fontWeight: params.fontWeight,
      measurementFontPx: params.measurementFontPx,
      ...(params.fontFaces ? { fontFaces: params.fontFaces } : {}),
    };

    try {
      worker.postMessage(req);
    } catch (error) {
      pendingPreflightJobs.delete(jobId);
      params.signal?.removeEventListener('abort', onAbort);
      reject(
        new GlyphRasterWorkerUnavailableError(
          error instanceof Error ? error.message : 'Failed to post preflight job to worker.',
        ),
      );
    }
  });
}
