import { ExportError } from './exportTypes';
import {
  hasValidGif89aStructure,
  type GifWorkerErrorCode,
  type GifWorkerRequest,
  type GifWorkerResponse,
} from './gifWorkerRuntime';

export type GifWorkerOutgoingMessage =
  | GifWorkerRequest
  | {
      readonly type: 'ATTACH_FRAME_PORT';
      readonly jobId: number;
      readonly port: MessagePort;
    };

export interface GifWorkerLike {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: GifWorkerOutgoingMessage, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface GifWorkerClientOptions {
  readonly createWorker?: (() => GifWorkerLike) | undefined;
  readonly isWorkerSupported?: (() => boolean) | undefined;
}

export interface GifWorkerInitParams {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly totalFrames: number;
  readonly maxColors: number;
  readonly transparentBackground: boolean;
  readonly backgroundHexColor: string;
  readonly loopRepeatCount: number;
  readonly signal: AbortSignal;
}

export interface GifWorkerFrameResult {
  readonly frameIndex: number;
  readonly totalFrames: number;
  readonly stage: string;
  readonly encodeMs: number;
}

export interface GifWorkerCompleteResult {
  readonly gifBytes: Uint8Array;
  readonly encodeTotalMs: number;
}

export interface GifWorkerSession {
  readonly jobId: number;
  /** M7C-3: transfers one end of a MessageChannel for direct worker-to-worker RGBA frame relay. */
  attachFramePort(port: MessagePort): void;
  encodeFrame(
    frameIndex: number,
    delayMs: number,
    stage: string,
    rgba: Uint8ClampedArray,
  ): Promise<GifWorkerFrameResult>;
  finish(): Promise<GifWorkerCompleteResult>;
  dispose(): void;
}

interface PendingWaiter {
  readonly expectedType: 'READY' | 'FRAME_ENCODED' | 'COMPLETE';
  readonly expectedFrameIndex?: number | undefined;
  readonly resolve: (msg: GifWorkerResponse) => void;
  readonly reject: (err: ExportError) => void;
}

let nextGifJobId = 1;

export function canUseGifEncoderWorker(): boolean {
  return typeof Worker === 'function';
}

function defaultCreateGifWorker(): GifWorkerLike {
  return new Worker(new URL('../../workers/gifEncoder.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as GifWorkerLike;
}

/**
 * Returns a tightly owned ArrayBuffer for zero-copy Transferable posting to the GIF worker.
 * Copies only when the caller passed a sliced view or SharedArrayBuffer.
 */
export function extractTightOwnedArrayBuffer(rgba: Uint8ClampedArray): ArrayBuffer {
  if (
    rgba.buffer instanceof ArrayBuffer &&
    rgba.byteOffset === 0 &&
    rgba.byteLength === rgba.buffer.byteLength
  ) {
    return rgba.buffer;
  }
  const tight = new Uint8ClampedArray(rgba.byteLength);
  tight.set(rgba);
  return tight.buffer;
}

function isValidGifWorkerResponse(raw: unknown): raw is GifWorkerResponse {
  if (typeof raw !== 'object' || raw === null) {
    return false;
  }
  const msg = raw as Record<string, unknown>;
  const type = msg['type'];
  const jobId = msg['jobId'];
  if (typeof type !== 'string' || typeof jobId !== 'number' || !Number.isInteger(jobId)) {
    return false;
  }
  switch (type) {
    case 'READY':
    case 'CANCELLED':
      return true;
    case 'FRAME_ENCODED':
      return (
        typeof msg['frameIndex'] === 'number' &&
        typeof msg['totalFrames'] === 'number' &&
        typeof msg['stage'] === 'string' &&
        typeof msg['encodeMs'] === 'number'
      );
    case 'COMPLETE':
      return msg['gifBuffer'] instanceof ArrayBuffer && typeof msg['encodeTotalMs'] === 'number';
    case 'ERROR':
      return typeof msg['code'] === 'string' && typeof msg['message'] === 'string';
    default:
      return false;
  }
}

function mapWorkerErrorToExportError(code: GifWorkerErrorCode, message: string): ExportError {
  const details: Record<string, string> = { format: 'GIF', workerCode: code };
  return new ExportError('ENCODING_FAILED', message, details);
}

/**
 * Opens an isolated single-job GIF encoding worker session.
 * The worker is always terminated cleanly on completion, cancellation, error, or dispose().
 */
export async function openGifWorkerSession(
  params: GifWorkerInitParams,
  options: GifWorkerClientOptions = {},
): Promise<GifWorkerSession> {
  const { signal } = params;
  if (signal.aborted) {
    throw new ExportError('CANCELLED', 'Animation export cancelled.');
  }

  const supported = options.isWorkerSupported
    ? options.isWorkerSupported()
    : canUseGifEncoderWorker();
  if (!supported) {
    throw new ExportError('UNSUPPORTED_FORMAT', 'Web Worker API is unavailable for GIF encoding.', {
      format: 'GIF',
      stage: 'worker-init',
    });
  }

  const createWorker = options.createWorker ?? defaultCreateGifWorker;
  let worker: GifWorkerLike;
  try {
    worker = createWorker();
  } catch (err) {
    throw new ExportError(
      'ENCODING_FAILED',
      err instanceof Error ? err.message : 'Failed to initialize GIF encoder Web Worker.',
      { format: 'GIF', stage: 'worker-init' },
    );
  }

  const jobId = nextGifJobId++;
  let closed = false;
  let pending: PendingWaiter | null = null;

  const detachAndTerminate = (sendCancel: boolean): void => {
    if (closed) {
      return;
    }
    closed = true;
    signal.removeEventListener('abort', onAbort);
    if (sendCancel) {
      try {
        worker.postMessage({ type: 'CANCEL', jobId });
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
      // Ignore terminate failures
    }
  };

  const failPendingAndClose = (error: ExportError, sendCancel: boolean): void => {
    const waiter = pending;
    pending = null;
    detachAndTerminate(sendCancel);
    waiter?.reject(error);
  };

  const onAbort = (): void => {
    failPendingAndClose(new ExportError('CANCELLED', 'Animation export cancelled.'), true);
  };

  signal.addEventListener('abort', onAbort, { once: true });

  worker.onmessage = (event: MessageEvent<unknown>) => {
    if (closed) {
      return;
    }
    const raw = event.data;
    if (!isValidGifWorkerResponse(raw)) {
      failPendingAndClose(
        new ExportError('ENCODING_FAILED', 'GIF encoder worker sent an invalid response message.', {
          format: 'GIF',
          workerCode: 'INVALID_MESSAGE',
        }),
        true,
      );
      return;
    }

    if (raw.jobId !== jobId && raw.jobId !== -1) {
      // Ignore stale responses for other jobs
      return;
    }

    if (raw.type === 'ERROR') {
      failPendingAndClose(mapWorkerErrorToExportError(raw.code, raw.message), false);
      return;
    }

    if (raw.type === 'CANCELLED') {
      failPendingAndClose(new ExportError('CANCELLED', 'Animation export cancelled.'), false);
      return;
    }

    const waiter = pending;
    if (!waiter) {
      return;
    }

    if (raw.type !== waiter.expectedType) {
      failPendingAndClose(
        new ExportError(
          'ENCODING_FAILED',
          `GIF worker protocol mismatch: expected "${waiter.expectedType}", got "${raw.type}".`,
          { format: 'GIF', workerCode: 'INVALID_MESSAGE' },
        ),
        true,
      );
      return;
    }

    if (
      raw.type === 'FRAME_ENCODED' &&
      waiter.expectedFrameIndex !== undefined &&
      raw.frameIndex !== waiter.expectedFrameIndex
    ) {
      failPendingAndClose(
        new ExportError(
          'ENCODING_FAILED',
          `GIF worker returned out-of-order frame ${raw.frameIndex} (expected ${waiter.expectedFrameIndex}).`,
          { format: 'GIF', workerCode: 'INVALID_MESSAGE' },
        ),
        true,
      );
      return;
    }

    pending = null;
    waiter.resolve(raw);
  };

  worker.onerror = (event: ErrorEvent) => {
    if (closed) {
      return;
    }
    failPendingAndClose(
      new ExportError(
        'ENCODING_FAILED',
        event?.message || 'GIF encoder Web Worker crashed unexpectedly.',
        { format: 'GIF', workerCode: 'WORKER_FAILED' },
      ),
      false,
    );
  };

  if ('onmessageerror' in worker) {
    worker.onmessageerror = () => {
      if (closed) {
        return;
      }
      failPendingAndClose(
        new ExportError(
          'ENCODING_FAILED',
          'GIF encoder Web Worker failed to deserialize a response message.',
          { format: 'GIF', workerCode: 'INVALID_MESSAGE' },
        ),
        false,
      );
    };
  }

  const sendAndAwait = (
    message: GifWorkerRequest,
    transfer: Transferable[] | undefined,
    expectedType: PendingWaiter['expectedType'],
    expectedFrameIndex?: number,
  ): Promise<GifWorkerResponse> => {
    if (signal.aborted) {
      failPendingAndClose(new ExportError('CANCELLED', 'Animation export cancelled.'), true);
      return Promise.reject(new ExportError('CANCELLED', 'Animation export cancelled.'));
    }
    if (closed) {
      return Promise.reject(
        new ExportError('ENCODING_FAILED', 'GIF encoder worker session is already closed.', {
          format: 'GIF',
        }),
      );
    }
    if (pending) {
      return Promise.reject(
        new ExportError('ENCODING_FAILED', 'GIF encoder worker already has a pending operation.', {
          format: 'GIF',
        }),
      );
    }

    return new Promise<GifWorkerResponse>((resolve, reject) => {
      pending = { expectedType, expectedFrameIndex, resolve, reject };
      try {
        if (transfer && transfer.length > 0) {
          worker.postMessage(message, transfer);
        } else {
          worker.postMessage(message);
        }
      } catch (err) {
        const exportErr = new ExportError(
          'ENCODING_FAILED',
          err instanceof Error ? err.message : 'Failed to post message to GIF encoder worker.',
          { format: 'GIF', workerCode: 'WORKER_FAILED' },
        );
        failPendingAndClose(exportErr, false);
      }
    });
  };

  try {
    await sendAndAwait(
      {
        type: 'INIT',
        jobId,
        widthPx: params.widthPx,
        heightPx: params.heightPx,
        totalFrames: params.totalFrames,
        maxColors: params.maxColors,
        transparentBackground: params.transparentBackground,
        backgroundHexColor: params.backgroundHexColor,
        loopRepeatCount: params.loopRepeatCount,
      },
      undefined,
      'READY',
    );
  } catch (err) {
    detachAndTerminate(false);
    throw err;
  }

  return {
    jobId,

    attachFramePort(port) {
      if (closed || signal.aborted) {
        try {
          port.close();
        } catch {
          // Ignore close failures
        }
        throw new ExportError('CANCELLED', 'Animation export cancelled.');
      }
      worker.postMessage({ type: 'ATTACH_FRAME_PORT', jobId, port }, [port]);
    },

    async encodeFrame(frameIndex, delayMs, stage, rgba) {
      const ownedBuffer = extractTightOwnedArrayBuffer(rgba);
      const response = await sendAndAwait(
        {
          type: 'ENCODE_FRAME',
          jobId,
          frameIndex,
          delayMs,
          stage,
          rgbaBuffer: ownedBuffer,
        },
        [ownedBuffer],
        'FRAME_ENCODED',
        frameIndex,
      );
      if (response.type !== 'FRAME_ENCODED') {
        throw new ExportError('ENCODING_FAILED', 'Unexpected GIF worker frame response.', {
          format: 'GIF',
        });
      }
      return {
        frameIndex: response.frameIndex,
        totalFrames: response.totalFrames,
        stage: response.stage,
        encodeMs: response.encodeMs,
      };
    },

    async finish() {
      const response = await sendAndAwait({ type: 'FINISH', jobId }, undefined, 'COMPLETE');
      detachAndTerminate(false);
      if (signal.aborted) {
        throw new ExportError('CANCELLED', 'Animation export cancelled.');
      }
      if (response.type !== 'COMPLETE') {
        throw new ExportError('ENCODING_FAILED', 'Unexpected GIF worker completion response.', {
          format: 'GIF',
        });
      }
      const gifBytes = new Uint8Array(response.gifBuffer);
      if (!hasValidGif89aStructure(gifBytes)) {
        throw new ExportError(
          'ENCODING_FAILED',
          'GIF encoder produced an invalid or truncated GIF89a container.',
          { format: 'GIF', byteLength: gifBytes.byteLength },
        );
      }
      return {
        gifBytes,
        encodeTotalMs: response.encodeTotalMs,
      };
    },

    dispose() {
      failPendingAndClose(new ExportError('CANCELLED', 'Animation export cancelled.'), true);
    },
  };
}
