import { GIFEncoder, applyPalette, quantize, type GifEncoderInstance } from 'gifenc';
import { compositeRgbaOverSolidBackground } from './rasterEncoder';

export const GIF89A_HEADER = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;
export const GIF_TRAILER_BYTE = 0x3b;

export type GifWorkerErrorCode =
  'INVALID_MESSAGE' | 'ENCODING_FAILED' | 'OUT_OF_MEMORY' | 'WORKER_FAILED';

export type GifWorkerRequest =
  | {
      readonly type: 'INIT';
      readonly jobId: number;
      readonly widthPx: number;
      readonly heightPx: number;
      readonly totalFrames: number;
      readonly maxColors: number;
      readonly transparentBackground: boolean;
      readonly backgroundHexColor: string;
      readonly loopRepeatCount: number;
    }
  | {
      readonly type: 'ENCODE_FRAME';
      readonly jobId: number;
      readonly frameIndex: number;
      readonly delayMs: number;
      readonly stage: string;
      readonly rgbaBuffer: ArrayBuffer;
    }
  | {
      readonly type: 'FINISH';
      readonly jobId: number;
    }
  | {
      readonly type: 'CANCEL';
      readonly jobId: number;
    };

export type GifWorkerResponse =
  | {
      readonly type: 'READY';
      readonly jobId: number;
    }
  | {
      readonly type: 'FRAME_ENCODED';
      readonly jobId: number;
      readonly frameIndex: number;
      readonly totalFrames: number;
      readonly stage: string;
      readonly encodeMs: number;
    }
  | {
      readonly type: 'COMPLETE';
      readonly jobId: number;
      readonly gifBuffer: ArrayBuffer;
      readonly encodeTotalMs: number;
    }
  | {
      readonly type: 'CANCELLED';
      readonly jobId: number;
    }
  | {
      readonly type: 'ERROR';
      readonly jobId: number;
      readonly code: GifWorkerErrorCode;
      readonly message: string;
    };

export interface GifWorkerRuntimeDeps {
  readonly postResponse: (message: GifWorkerResponse, transfer?: Transferable[]) => void;
  readonly nowMs?: () => number;
}

export interface GifWorkerRuntime {
  handleMessage(rawMessage: unknown): void;
  reset(): void;
  isActive(): boolean;
}

export function hasValidGif89aStructure(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 14) {
    return false;
  }
  for (let i = 0; i < GIF89A_HEADER.length; i += 1) {
    if (bytes[i] !== GIF89A_HEADER[i]) {
      return false;
    }
  }
  return bytes[bytes.byteLength - 1] === GIF_TRAILER_BYTE;
}

/** Validates incoming untrusted worker message payloads strictly before execution. */
export function validateGifWorkerRequest(
  raw: unknown,
):
  | { readonly ok: true; readonly request: GifWorkerRequest }
  | { readonly ok: false; readonly jobId: number; readonly message: string } {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, jobId: -1, message: 'GIF worker received a non-object message payload.' };
  }
  const msg = raw as Record<string, unknown>;
  const jobId =
    typeof msg['jobId'] === 'number' && Number.isInteger(msg['jobId']) && msg['jobId'] >= 0
      ? msg['jobId']
      : -1;
  if (jobId < 0) {
    return {
      ok: false,
      jobId: -1,
      message: 'GIF worker message is missing a valid integer jobId.',
    };
  }

  const type = msg['type'];
  if (type === 'CANCEL' || type === 'FINISH') {
    return { ok: true, request: { type, jobId } };
  }

  if (type === 'INIT') {
    const widthPx = msg['widthPx'];
    const heightPx = msg['heightPx'];
    const totalFrames = msg['totalFrames'];
    const maxColors = msg['maxColors'];
    const transparentBackground = msg['transparentBackground'];
    const backgroundHexColor = msg['backgroundHexColor'];
    const loopRepeatCount = msg['loopRepeatCount'];
    if (
      typeof widthPx !== 'number' ||
      !Number.isInteger(widthPx) ||
      widthPx <= 0 ||
      typeof heightPx !== 'number' ||
      !Number.isInteger(heightPx) ||
      heightPx <= 0 ||
      typeof totalFrames !== 'number' ||
      !Number.isInteger(totalFrames) ||
      totalFrames <= 0 ||
      typeof maxColors !== 'number' ||
      !Number.isInteger(maxColors) ||
      maxColors < 2 ||
      maxColors > 256 ||
      typeof transparentBackground !== 'boolean' ||
      typeof backgroundHexColor !== 'string' ||
      typeof loopRepeatCount !== 'number' ||
      !Number.isInteger(loopRepeatCount)
    ) {
      return {
        ok: false,
        jobId,
        message: 'GIF worker INIT payload has invalid dimensions or options.',
      };
    }
    return {
      ok: true,
      request: {
        type: 'INIT',
        jobId,
        widthPx,
        heightPx,
        totalFrames,
        maxColors,
        transparentBackground,
        backgroundHexColor,
        loopRepeatCount,
      },
    };
  }

  if (type === 'ENCODE_FRAME') {
    const frameIndex = msg['frameIndex'];
    const delayMs = msg['delayMs'];
    const stage = msg['stage'];
    const rgbaBuffer = msg['rgbaBuffer'];
    if (
      typeof frameIndex !== 'number' ||
      !Number.isInteger(frameIndex) ||
      frameIndex < 0 ||
      typeof delayMs !== 'number' ||
      !Number.isFinite(delayMs) ||
      delayMs < 0 ||
      typeof stage !== 'string' ||
      !(rgbaBuffer instanceof ArrayBuffer)
    ) {
      return { ok: false, jobId, message: 'GIF worker ENCODE_FRAME payload is invalid.' };
    }
    return {
      ok: true,
      request: {
        type: 'ENCODE_FRAME',
        jobId,
        frameIndex,
        delayMs,
        stage,
        rgbaBuffer,
      },
    };
  }

  return {
    ok: false,
    jobId,
    message: `GIF worker received unsupported message type "${String(type)}".`,
  };
}

function classifyEncodingError(error: unknown): {
  readonly code: GifWorkerErrorCode;
  readonly message: string;
} {
  if (error instanceof RangeError) {
    return {
      code: 'OUT_OF_MEMORY',
      message: error.message || 'GIF encoder exceeded available memory.',
    };
  }
  if (error instanceof Error) {
    const lower = error.message.toLowerCase();
    if (
      lower.includes('out of memory') ||
      lower.includes('allocation failed') ||
      lower.includes('array buffer allocation')
    ) {
      return { code: 'OUT_OF_MEMORY', message: error.message };
    }
    return { code: 'ENCODING_FAILED', message: error.message || 'GIF encoding failed.' };
  }
  return { code: 'ENCODING_FAILED', message: 'GIF encoding failed due to an unexpected error.' };
}

interface ActiveGifJobState {
  readonly jobId: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly expectedFrameBytes: number;
  readonly totalFrames: number;
  readonly maxColors: number;
  readonly transparentBackground: boolean;
  readonly backgroundHexColor: string;
  readonly loopRepeatCount: number;
  readonly startedMs: number;
  gif: GifEncoderInstance | null;
  encodedFrames: number;
}

/**
 * Pure, DOM-free GIF89a encoding runtime designed to execute inside a dedicated Web Worker
 * (or cooperatively in Node unit tests without duplicating quantization logic).
 */
export function createGifWorkerRuntime(deps: GifWorkerRuntimeDeps): GifWorkerRuntime {
  const nowMs =
    deps.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  let activeJob: ActiveGifJobState | null = null;
  const cancelledJobs = new Set<number>();

  const releaseActiveJob = (): void => {
    if (activeJob?.gif) {
      try {
        activeJob.gif.reset();
      } catch {
        // Ignore teardown exceptions
      }
      activeJob.gif = null;
    }
    activeJob = null;
  };

  const encodeSingleFrame = (
    job: ActiveGifJobState,
    rgba: Uint8ClampedArray,
    frameIndex: number,
    delayMs: number,
  ): void => {
    const gif = job.gif;
    if (!gif) {
      throw new Error('GIF encoder instance has already been released.');
    }

    if (job.transparentBackground) {
      const palette = quantize(rgba, job.maxColors, {
        format: 'rgba4444',
        oneBitAlpha: 127,
        clearAlpha: true,
        clearAlphaThreshold: 127,
        clearAlphaColor: 0,
      });
      const indexed = applyPalette(rgba, palette, 'rgba4444');
      const transparentIndex = palette.findIndex((entry) => entry.length >= 4 && entry[3] === 0);
      const hasTransparent = transparentIndex >= 0;

      gif.writeFrame(indexed, job.widthPx, job.heightPx, {
        palette,
        delay: delayMs,
        repeat: job.loopRepeatCount,
        transparent: hasTransparent,
        transparentIndex: hasTransparent ? transparentIndex : 0,
        dispose: 2,
        first: frameIndex === 0,
      });
    } else {
      const opaqueRgba = compositeRgbaOverSolidBackground(rgba, job.backgroundHexColor, {
        inPlace: true,
      });
      const palette = quantize(opaqueRgba, job.maxColors, { format: 'rgb565' });
      const indexed = applyPalette(opaqueRgba, palette, 'rgb565');

      gif.writeFrame(indexed, job.widthPx, job.heightPx, {
        palette,
        delay: delayMs,
        repeat: job.loopRepeatCount,
        transparent: false,
        dispose: 2,
        first: frameIndex === 0,
      });
    }
  };

  return {
    isActive() {
      return activeJob !== null;
    },

    reset() {
      releaseActiveJob();
      cancelledJobs.clear();
    },

    handleMessage(rawMessage: unknown) {
      const validated = validateGifWorkerRequest(rawMessage);
      if (!validated.ok) {
        deps.postResponse({
          type: 'ERROR',
          jobId: validated.jobId,
          code: 'INVALID_MESSAGE',
          message: validated.message,
        });
        return;
      }

      const req = validated.request;

      if (req.type === 'CANCEL') {
        cancelledJobs.add(req.jobId);
        if (activeJob && activeJob.jobId === req.jobId) {
          releaseActiveJob();
        }
        deps.postResponse({ type: 'CANCELLED', jobId: req.jobId });
        return;
      }

      if (cancelledJobs.has(req.jobId)) {
        return;
      }

      if (req.type === 'INIT') {
        if (activeJob && activeJob.jobId !== req.jobId) {
          releaseActiveJob();
        }
        try {
          const initialCapacity = Math.min(262_144, Math.max(8192, req.widthPx * req.heightPx));
          const gif = GIFEncoder({ initialCapacity });
          activeJob = {
            jobId: req.jobId,
            widthPx: req.widthPx,
            heightPx: req.heightPx,
            expectedFrameBytes: req.widthPx * req.heightPx * 4,
            totalFrames: req.totalFrames,
            maxColors: req.maxColors,
            transparentBackground: req.transparentBackground,
            backgroundHexColor: req.backgroundHexColor,
            loopRepeatCount: req.loopRepeatCount,
            startedMs: nowMs(),
            gif,
            encodedFrames: 0,
          };
          deps.postResponse({ type: 'READY', jobId: req.jobId });
        } catch (err) {
          releaseActiveJob();
          const classified = classifyEncodingError(err);
          deps.postResponse({
            type: 'ERROR',
            jobId: req.jobId,
            code: classified.code,
            message: classified.message,
          });
        }
        return;
      }

      const job = activeJob;
      if (!job || job.jobId !== req.jobId) {
        deps.postResponse({
          type: 'ERROR',
          jobId: req.jobId,
          code: 'INVALID_MESSAGE',
          message: `No active GIF job matching jobId ${req.jobId}.`,
        });
        return;
      }

      if (req.type === 'ENCODE_FRAME') {
        if (req.frameIndex !== job.encodedFrames) {
          releaseActiveJob();
          deps.postResponse({
            type: 'ERROR',
            jobId: req.jobId,
            code: 'INVALID_MESSAGE',
            message: `Out-of-order GIF frame index ${req.frameIndex}; expected ${job.encodedFrames}.`,
          });
          return;
        }
        if (req.rgbaBuffer.byteLength !== job.expectedFrameBytes) {
          releaseActiveJob();
          deps.postResponse({
            type: 'ERROR',
            jobId: req.jobId,
            code: 'INVALID_MESSAGE',
            message: `GIF frame ${req.frameIndex} byteLength mismatch: expected ${job.expectedFrameBytes}, got ${req.rgbaBuffer.byteLength}.`,
          });
          return;
        }

        const frameStartMs = nowMs();
        try {
          const rgba = new Uint8ClampedArray(req.rgbaBuffer);
          encodeSingleFrame(job, rgba, req.frameIndex, req.delayMs);
          job.encodedFrames += 1;
          deps.postResponse({
            type: 'FRAME_ENCODED',
            jobId: req.jobId,
            frameIndex: req.frameIndex,
            totalFrames: job.totalFrames,
            stage: req.stage,
            encodeMs: Math.max(0, nowMs() - frameStartMs),
          });
        } catch (err) {
          releaseActiveJob();
          const classified = classifyEncodingError(err);
          deps.postResponse({
            type: 'ERROR',
            jobId: req.jobId,
            code: classified.code,
            message: classified.message,
          });
        }
        return;
      }

      // req.type === 'FINISH'
      if (job.encodedFrames !== job.totalFrames) {
        const received = job.encodedFrames;
        const expected = job.totalFrames;
        releaseActiveJob();
        deps.postResponse({
          type: 'ERROR',
          jobId: req.jobId,
          code: 'ENCODING_FAILED',
          message: `Cannot finalize GIF: encoded ${received} of ${expected} expected frames.`,
        });
        return;
      }

      try {
        const gif = job.gif;
        if (!gif) {
          throw new Error('GIF encoder instance unavailable during finalization.');
        }
        gif.finish();
        const view = gif.bytesView();
        if (!hasValidGif89aStructure(view)) {
          throw new Error('GIF encoder produced an invalid or truncated GIF89a container.');
        }
        // Copy into a tight standalone ArrayBuffer before transferring and releasing encoder buffer
        const payload = new Uint8Array(view.byteLength);
        payload.set(view);
        const encodeTotalMs = Math.max(0, nowMs() - job.startedMs);
        releaseActiveJob();
        deps.postResponse(
          {
            type: 'COMPLETE',
            jobId: req.jobId,
            gifBuffer: payload.buffer,
            encodeTotalMs,
          },
          [payload.buffer],
        );
      } catch (err) {
        releaseActiveJob();
        const classified = classifyEncodingError(err);
        deps.postResponse({
          type: 'ERROR',
          jobId: req.jobId,
          code: classified.code,
          message: classified.message,
        });
      }
    },
  };
}
