import {
  isDetachedArrayBuffer,
  validateExportRenderWorkerResponse,
  type ExportRenderBlobMimeType,
  type ExportRenderCapabilitiesInfo,
  type ExportRenderOutputMode,
  type ExportRenderWorkerErrorCode,
  type ExportRenderWorkerRequest,
  type ExportRenderWorkerResponse,
} from './exportRenderWorkerProtocol';

export interface ExportRenderWorkerLike {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: ExportRenderWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface ExportRenderWorkerClientOptions {
  readonly createWorker?: (() => ExportRenderWorkerLike) | undefined;
  readonly isWorkerSupported?: (() => boolean) | undefined;
  readonly jobId?: number | undefined;
}

export class ExportRenderWorkerError extends Error {
  readonly code: ExportRenderWorkerErrorCode;
  readonly jobId: number;
  readonly stage: 'worker-init' | 'scene-init' | 'render' | 'protocol';

  constructor(
    code: ExportRenderWorkerErrorCode,
    message: string,
    jobId: number,
    stage: 'worker-init' | 'scene-init' | 'render' | 'protocol',
  ) {
    super(message);
    this.name = 'ExportRenderWorkerError';
    this.code = code;
    this.jobId = jobId;
    this.stage = stage;
  }
}

export type ExportBufferOwnership = 'owned' | 'copy';

/**
 * Safely prepares an ArrayBuffer for Transferable posting to the export render worker.
 * - `'owned'`: transfers `view.buffer` zero-copy ONLY when tightly packed and non-detached.
 * - `'copy'`: always copies into a fresh standalone ArrayBuffer (safe for live renderer buffers).
 */
export function extractExportOwnedArrayBuffer(
  view: Uint8Array | Uint8ClampedArray | Float32Array,
  ownership: ExportBufferOwnership,
): ArrayBuffer {
  if (!(view.buffer instanceof ArrayBuffer)) {
    // Copy out of SharedArrayBuffer (never transfer SharedArrayBuffer)
    const copy = new Uint8Array(view.byteLength);
    copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return copy.buffer;
  }
  if (isDetachedArrayBuffer(view.buffer)) {
    throw new ExportRenderWorkerError(
      'INVALID_MESSAGE',
      'Cannot prepare a detached ArrayBuffer for export worker transfer.',
      -1,
      'scene-init',
    );
  }
  if (
    ownership === 'owned' &&
    view.byteOffset === 0 &&
    view.byteLength === view.buffer.byteLength
  ) {
    return view.buffer;
  }
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy.buffer;
}

export type ExportRenderInitMessageInput = Omit<
  Extract<ExportRenderWorkerRequest, { type: 'INIT_EXPORT_SCENE' }>,
  'type' | 'jobId'
>;

export interface ExportRenderFrameRequestParams {
  readonly frameIndex: number;
  readonly elapsedMs: number;
  readonly outputMode: ExportRenderOutputMode;
  readonly mimeType?: ExportRenderBlobMimeType | undefined;
  readonly quality?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type ExportRenderFrameOutcome =
  | {
      readonly outputMode: 'rgba';
      readonly frameIndex: number;
      readonly rgbaBuffer: ArrayBuffer;
      readonly renderMs?: number | undefined;
      readonly readbackMs?: number | undefined;
    }
  | {
      readonly outputMode: 'blob';
      readonly frameIndex: number;
      readonly blob: Blob;
      readonly mimeType: ExportRenderBlobMimeType;
      readonly renderMs?: number | undefined;
    };

export interface ExportRenderWorkerSession {
  readonly jobId: number;
  readonly capabilities: ExportRenderCapabilitiesInfo;
  renderFrame(params: ExportRenderFrameRequestParams): Promise<ExportRenderFrameOutcome>;
  cancel(): void;
  dispose(): void;
  isClosed(): boolean;
}

interface PendingRequest {
  readonly expectedType: 'SCENE_READY' | 'FRAME';
  readonly requestId?: number | undefined;
  readonly frameIndex?: number | undefined;
  readonly resolve: (response: ExportRenderWorkerResponse) => void;
  readonly reject: (error: ExportRenderWorkerError) => void;
  readonly cleanupAbort?: (() => void) | undefined;
}

let nextExportRenderJobId = 1;

export function canUseExportRenderWorker(): boolean {
  return typeof Worker === 'function' && typeof OffscreenCanvas === 'function';
}

function defaultCreateExportRenderWorker(): ExportRenderWorkerLike {
  return new Worker(new URL('../../workers/exportRender.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as ExportRenderWorkerLike;
}

function closeUntransferredBitmaps(initInput: ExportRenderInitMessageInput): void {
  if (initInput.sourceBitmap) {
    try {
      initInput.sourceBitmap.close();
    } catch {
      // Ignore bitmap close failures during pre-transfer cleanup
    }
  }
  if (initInput.residualBitmap) {
    try {
      initInput.residualBitmap.close();
    } catch {
      // Ignore bitmap close failures during pre-transfer cleanup
    }
  }
}

/**
 * Opens an isolated single-job Export Render Worker session using the M7B per-job
 * termination lifecycle. Never silently falls back on runtime crash — callers decide
 * fallback policy strictly on pre-frame-0 `worker-init` / `WEBGL2_UNAVAILABLE` errors.
 *
 * Bitmap ownership contract: once called, this function either transfers any supplied
 * `sourceBitmap` / `residualBitmap` into the worker or closes them on any pre-transfer failure.
 */
export async function openExportRenderWorkerSession(
  initInput: ExportRenderInitMessageInput,
  signal?: AbortSignal,
  options: ExportRenderWorkerClientOptions = {},
): Promise<ExportRenderWorkerSession> {
  const jobId = options.jobId ?? nextExportRenderJobId++;
  if (signal?.aborted) {
    closeUntransferredBitmaps(initInput);
    throw new ExportRenderWorkerError(
      'CANCELLED',
      'Export render worker session cancelled before startup.',
      jobId,
      'worker-init',
    );
  }

  const supported = options.isWorkerSupported
    ? options.isWorkerSupported()
    : canUseExportRenderWorker();
  if (!supported) {
    closeUntransferredBitmaps(initInput);
    throw new ExportRenderWorkerError(
      'OFFSCREEN_CANVAS_UNAVAILABLE',
      'OffscreenCanvas or Web Worker API is unavailable in this environment.',
      jobId,
      'worker-init',
    );
  }

  const createWorker = options.createWorker ?? defaultCreateExportRenderWorker;
  let worker: ExportRenderWorkerLike;
  try {
    worker = createWorker();
  } catch (err) {
    closeUntransferredBitmaps(initInput);
    throw new ExportRenderWorkerError(
      'RESOURCE_INITIALIZATION_FAILED',
      err instanceof Error ? err.message : 'Failed to construct export render Web Worker.',
      jobId,
      'worker-init',
    );
  }

  let closed = false;
  let nextRequestId = 1;
  let pending: PendingRequest | null = null;

  const detachAndTerminate = (terminalMsg?: 'CANCEL' | 'DISPOSE'): void => {
    if (closed) {
      return;
    }
    closed = true;
    signal?.removeEventListener('abort', onSessionAbort);
    if (terminalMsg) {
      try {
        worker.postMessage({ type: terminalMsg, jobId });
      } catch {
        // Ignore teardown postMessage failures
      }
    }
    worker.onmessage = null;
    worker.onerror = null;
    if ('onmessageerror' in worker) {
      worker.onmessageerror = null;
    }
    try {
      worker.terminate();
    } catch {
      // Ignore worker terminate failures
    }
  };

  const failAndTerminate = (
    error: ExportRenderWorkerError,
    terminalMsg?: 'CANCEL' | 'DISPOSE',
  ): void => {
    const waiter = pending;
    pending = null;
    waiter?.cleanupAbort?.();
    detachAndTerminate(terminalMsg);
    waiter?.reject(error);
  };

  const onSessionAbort = (): void => {
    failAndTerminate(
      new ExportRenderWorkerError(
        'CANCELLED',
        'Export render worker cancelled.',
        jobId,
        'scene-init',
      ),
      'CANCEL',
    );
  };

  signal?.addEventListener('abort', onSessionAbort, { once: true });

  worker.onmessage = (event: MessageEvent<unknown>) => {
    if (closed) {
      return;
    }
    const validated = validateExportRenderWorkerResponse(event.data);
    if (!validated.ok) {
      failAndTerminate(
        new ExportRenderWorkerError('INVALID_MESSAGE', validated.message, jobId, 'protocol'),
        'DISPOSE',
      );
      return;
    }

    const msg = validated.value;
    if (msg.jobId !== jobId && msg.jobId !== -1) {
      // Ignore stale responses belonging to previous jobs
      return;
    }

    if (msg.type === 'ERROR') {
      const stage = pending?.expectedType === 'SCENE_READY' ? 'scene-init' : 'render';
      failAndTerminate(new ExportRenderWorkerError(msg.code, msg.message, jobId, stage));
      return;
    }

    if (msg.type === 'CANCELLED') {
      failAndTerminate(
        new ExportRenderWorkerError(
          'CANCELLED',
          'Export render worker cancelled.',
          jobId,
          'render',
        ),
      );
      return;
    }

    if (msg.type === 'DISPOSED') {
      failAndTerminate(
        new ExportRenderWorkerError(
          'CANCELLED',
          'Export render worker disposed.',
          jobId,
          'protocol',
        ),
      );
      return;
    }

    const waiter = pending;
    if (!waiter) {
      return;
    }

    if (waiter.expectedType === 'SCENE_READY' && msg.type !== 'SCENE_READY') {
      failAndTerminate(
        new ExportRenderWorkerError(
          'INVALID_MESSAGE',
          `Expected SCENE_READY response, got "${msg.type}".`,
          jobId,
          'protocol',
        ),
        'DISPOSE',
      );
      return;
    }

    if (waiter.expectedType === 'FRAME') {
      if (msg.type !== 'FRAME_RGBA' && msg.type !== 'FRAME_BLOB') {
        failAndTerminate(
          new ExportRenderWorkerError(
            'INVALID_MESSAGE',
            `Expected frame response, got "${msg.type}".`,
            jobId,
            'protocol',
          ),
          'DISPOSE',
        );
        return;
      }
      if (
        (waiter.requestId !== undefined && msg.requestId !== waiter.requestId) ||
        (waiter.frameIndex !== undefined && msg.frameIndex !== waiter.frameIndex)
      ) {
        failAndTerminate(
          new ExportRenderWorkerError(
            'INVALID_MESSAGE',
            `Stale or mismatched frame response (got req=${msg.requestId}/frame=${msg.frameIndex}).`,
            jobId,
            'protocol',
          ),
          'DISPOSE',
        );
        return;
      }
    }

    pending = null;
    waiter.cleanupAbort?.();
    waiter.resolve(msg);
  };

  worker.onerror = (event: ErrorEvent) => {
    if (closed) {
      return;
    }
    const stage = pending?.expectedType === 'SCENE_READY' ? 'scene-init' : 'render';
    failAndTerminate(
      new ExportRenderWorkerError(
        'INTERNAL_ERROR',
        event?.message || 'Export render Web Worker crashed unexpectedly.',
        jobId,
        stage,
      ),
    );
  };

  if ('onmessageerror' in worker) {
    worker.onmessageerror = () => {
      if (closed) {
        return;
      }
      failAndTerminate(
        new ExportRenderWorkerError(
          'INVALID_MESSAGE',
          'Export render Web Worker failed to deserialize a response message.',
          jobId,
          'protocol',
        ),
      );
    };
  }

  // Collect transferable ownership list for INIT_EXPORT_SCENE
  const initTransfers: Transferable[] = [];
  for (const mip of initInput.atlas.mipLevels) {
    if (isDetachedArrayBuffer(mip.buffer)) {
      closeUntransferredBitmaps(initInput);
      detachAndTerminate();
      throw new ExportRenderWorkerError(
        'INVALID_MESSAGE',
        `Atlas mip level ${mip.level} buffer is already detached.`,
        jobId,
        'scene-init',
      );
    }
    initTransfers.push(mip.buffer);
  }
  if (isDetachedArrayBuffer(initInput.contractC.buffer)) {
    closeUntransferredBitmaps(initInput);
    detachAndTerminate();
    throw new ExportRenderWorkerError(
      'INVALID_MESSAGE',
      'Contract C buffer is already detached.',
      jobId,
      'scene-init',
    );
  }
  initTransfers.push(initInput.contractC.buffer);
  if (initInput.sourceBitmap) {
    initTransfers.push(initInput.sourceBitmap);
  }
  if (initInput.residualBitmap) {
    initTransfers.push(initInput.residualBitmap);
  }

  const readyResponse = await new Promise<ExportRenderWorkerResponse>((resolve, reject) => {
    pending = { expectedType: 'SCENE_READY', resolve, reject };
    const initMsg: ExportRenderWorkerRequest = {
      type: 'INIT_EXPORT_SCENE',
      jobId,
      ...initInput,
    };
    try {
      worker.postMessage(initMsg, initTransfers);
    } catch (err) {
      closeUntransferredBitmaps(initInput);
      failAndTerminate(
        new ExportRenderWorkerError(
          'RESOURCE_INITIALIZATION_FAILED',
          err instanceof Error ? err.message : 'Failed to post INIT_EXPORT_SCENE to worker.',
          jobId,
          'scene-init',
        ),
      );
    }
  });

  if (readyResponse.type !== 'SCENE_READY') {
    detachAndTerminate('DISPOSE');
    throw new ExportRenderWorkerError(
      'INVALID_MESSAGE',
      'Export render worker did not confirm SCENE_READY.',
      jobId,
      'scene-init',
    );
  }

  return {
    jobId,
    capabilities: readyResponse.capabilities,

    isClosed() {
      return closed;
    },

    cancel() {
      failAndTerminate(
        new ExportRenderWorkerError(
          'CANCELLED',
          'Export render worker cancelled.',
          jobId,
          'render',
        ),
        'CANCEL',
      );
    },

    dispose() {
      failAndTerminate(
        new ExportRenderWorkerError(
          'CANCELLED',
          'Export render worker disposed.',
          jobId,
          'protocol',
        ),
        'DISPOSE',
      );
    },

    renderFrame(params) {
      if (params.signal?.aborted) {
        failAndTerminate(
          new ExportRenderWorkerError(
            'CANCELLED',
            'Export render frame cancelled.',
            jobId,
            'render',
          ),
          'CANCEL',
        );
        return Promise.reject(
          new ExportRenderWorkerError(
            'CANCELLED',
            'Export render frame cancelled.',
            jobId,
            'render',
          ),
        );
      }
      if (closed) {
        return Promise.reject(
          new ExportRenderWorkerError(
            'INVALID_MESSAGE',
            'Export render worker session is already closed.',
            jobId,
            'render',
          ),
        );
      }
      if (pending) {
        return Promise.reject(
          new ExportRenderWorkerError(
            'INVALID_MESSAGE',
            'Export render worker already has an in-flight frame request.',
            jobId,
            'render',
          ),
        );
      }

      const requestId = nextRequestId++;
      return new Promise<ExportRenderFrameOutcome>((resolve, reject) => {
        const onFrameAbort = () => {
          failAndTerminate(
            new ExportRenderWorkerError(
              'CANCELLED',
              'Export render frame cancelled.',
              jobId,
              'render',
            ),
            'CANCEL',
          );
        };
        params.signal?.addEventListener('abort', onFrameAbort, { once: true });

        pending = {
          expectedType: 'FRAME',
          requestId,
          frameIndex: params.frameIndex,
          cleanupAbort: () => params.signal?.removeEventListener('abort', onFrameAbort),
          resolve: (resp) => {
            if (resp.type === 'FRAME_RGBA') {
              resolve({
                outputMode: 'rgba',
                frameIndex: resp.frameIndex,
                rgbaBuffer: resp.rgbaBuffer,
                ...(resp.renderMs !== undefined ? { renderMs: resp.renderMs } : {}),
                ...(resp.readbackMs !== undefined ? { readbackMs: resp.readbackMs } : {}),
              });
            } else if (resp.type === 'FRAME_BLOB') {
              resolve({
                outputMode: 'blob',
                frameIndex: resp.frameIndex,
                blob: resp.blob,
                mimeType: resp.mimeType,
                ...(resp.renderMs !== undefined ? { renderMs: resp.renderMs } : {}),
              });
            } else {
              reject(
                new ExportRenderWorkerError(
                  'INVALID_MESSAGE',
                  'Unexpected worker frame response.',
                  jobId,
                  'protocol',
                ),
              );
            }
          },
          reject,
        };

        const msg: ExportRenderWorkerRequest = {
          type: 'RENDER_FRAME',
          jobId,
          requestId,
          frameIndex: params.frameIndex,
          elapsedMs: params.elapsedMs,
          outputMode: params.outputMode,
          ...(params.mimeType !== undefined ? { mimeType: params.mimeType } : {}),
          ...(params.quality !== undefined ? { quality: params.quality } : {}),
        };

        try {
          worker.postMessage(msg);
        } catch (err) {
          failAndTerminate(
            new ExportRenderWorkerError(
              'RENDER_FAILED',
              err instanceof Error ? err.message : 'Failed to post RENDER_FRAME to worker.',
              jobId,
              'render',
            ),
          );
        }
      });
    },
  };
}
