import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import { getAnimationStageAtTime } from '../animation/animationTimeline';
import {
  DEFAULT_GIF_FPS,
  DEFAULT_GIF_MAX_COLORS,
  buildAnimationFrameSchedule,
  streamAnimationFramesRgba,
  throwIfAnimationExportAborted,
  type AnimationFrameSample,
} from './animationEncoder';
import { ExportError, type ExportEncoderAdapter, type ExportRequest } from './exportTypes';
import {
  canUseGifEncoderWorker,
  extractTightOwnedArrayBuffer,
  openGifWorkerSession,
  type GifWorkerClientOptions,
  type GifWorkerSession,
} from './gifWorkerClient';
import { createGifWorkerRuntime, type GifWorkerResponse } from './gifWorkerRuntime';

export interface GifEncoderOptions {
  /** Optional loop count override for GIF Netscape extension (0 = repeat forever, -1 = once). */
  readonly loopRepeatCount?: number | undefined;
  /** Optional worker factory overrides for testing or custom runtime environments. */
  readonly workerClient?: GifWorkerClientOptions | undefined;
  /** Force cooperative non-worker runtime (primarily for deterministic fallback testing). */
  readonly forceCooperativeFallback?: boolean | undefined;
}

const GIF_PROGRESS_THROTTLE_MS = 40;

function yieldGifTurn(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new ExportError('CANCELLED', 'Animation export cancelled.'));
  }
  if (typeof setTimeout !== 'function') {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
    };
    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new ExportError('CANCELLED', 'Animation export cancelled.'));
    };
    timerId = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve();
    }, 0);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function resolveGifFrameList(request: ExportRequest): readonly AnimationFrameSample[] {
  if (!request.animated) {
    const elapsedMs = request.elapsedMs ?? CANONICAL_ANIMATION_DURATION_MS;
    return [
      {
        frameIndex: 0,
        totalFrames: 1,
        timestampMs: 0,
        timestampUs: 0,
        durationUs: 100_000,
        gifDelayMs: 0,
        renderElapsedMs: elapsedMs,
        stage: getAnimationStageAtTime(elapsedMs),
      },
    ];
  }
  const fps = request.formatOptions?.gif?.fps ?? DEFAULT_GIF_FPS;
  return buildAnimationFrameSchedule(fps, CANONICAL_ANIMATION_DURATION_MS);
}

/**
 * Cooperative fallback used strictly when Web Workers are unavailable or fail to instantiate
 * before encoding begins. Yields after every frame so UI updates and cancellation stay responsive.
 */
async function encodeGifCooperatively(params: {
  readonly request: ExportRequest;
  readonly schedule: readonly AnimationFrameSample[];
  readonly maxColors: number;
  readonly transparentBackground: boolean;
  readonly loopRepeatCount: number;
  readonly signal: AbortSignal;
  readonly renderFrameRgba: (elapsedMs: number) => Promise<Uint8ClampedArray>;
  readonly onProgress: (completedWork: number, totalWork: number, statusText: string) => void;
}): Promise<Uint8Array> {
  const {
    request,
    schedule,
    maxColors,
    transparentBackground,
    loopRepeatCount,
    signal,
    renderFrameRgba,
    onProgress,
  } = params;
  const totalFrames = schedule.length;
  const jobId = 1;
  let lastError: ExportError | null = null;
  let completedBytes: Uint8Array | null = null;
  let lastProgressEmitMs = 0;

  const runtime = createGifWorkerRuntime({
    postResponse: (msg: GifWorkerResponse) => {
      if (msg.type === 'ERROR') {
        lastError = new ExportError('ENCODING_FAILED', msg.message, {
          format: 'GIF',
          workerCode: msg.code,
        });
      } else if (msg.type === 'COMPLETE') {
        completedBytes = new Uint8Array(msg.gifBuffer);
      }
    },
  });

  const assertNoRuntimeError = (): void => {
    if (lastError) {
      throw lastError;
    }
  };

  try {
    runtime.handleMessage({
      type: 'INIT',
      jobId,
      widthPx: request.widthPx,
      heightPx: request.heightPx,
      totalFrames,
      maxColors,
      transparentBackground,
      backgroundHexColor:
        request.background.mode === 'solid' ? request.background.hexColor : '#000000',
      loopRepeatCount,
    });
    assertNoRuntimeError();

    onProgress(0, totalFrames, `Rendering & quantizing GIF (0/${totalFrames})...`);

    await streamAnimationFramesRgba({
      schedule,
      widthPx: request.widthPx,
      heightPx: request.heightPx,
      signal,
      renderFrameRgba,
      onFrame: async (rawRgba, sample) => {
        throwIfAnimationExportAborted(signal);
        const rgbaBuffer = extractTightOwnedArrayBuffer(rawRgba);
        runtime.handleMessage({
          type: 'ENCODE_FRAME',
          jobId,
          frameIndex: sample.frameIndex,
          delayMs: sample.gifDelayMs,
          stage: sample.stage,
          rgbaBuffer,
        });
        assertNoRuntimeError();

        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (
          sample.frameIndex === 0 ||
          sample.frameIndex === totalFrames - 1 ||
          now - lastProgressEmitMs >= GIF_PROGRESS_THROTTLE_MS
        ) {
          onProgress(
            sample.frameIndex + 1,
            totalFrames,
            `Encoded GIF frame ${sample.frameIndex + 1}/${totalFrames} (${sample.stage})`,
          );
          lastProgressEmitMs = now;
        }

        // Always yield after every frame in fallback mode to prevent sustained main-thread blocking.
        if (sample.frameIndex < totalFrames - 1) {
          await yieldGifTurn(signal);
        }
      },
    });

    throwIfAnimationExportAborted(signal);
    onProgress(totalFrames, totalFrames, 'Finalizing GIF bitstream...');
    await yieldGifTurn(signal);
    runtime.handleMessage({ type: 'FINISH', jobId });
    assertNoRuntimeError();

    if (!completedBytes) {
      throw new ExportError(
        'ENCODING_FAILED',
        'GIF encoder did not produce an output GIF89a buffer.',
        { format: 'GIF' },
      );
    }
    return completedBytes;
  } finally {
    runtime.reset();
  }
}

/**
 * Pure local browser GIF89a encoder built on PNN quantization (`gifenc`)
 * paired with NUMORA's shared deterministic animation frame stream.
 * Offloads compositing, quantization, palette application, and LZW encoding
 * to a dedicated Web Worker with zero-copy Transferable ArrayBuffers.
 */
export function createGifExportEncoder(options: GifEncoderOptions = {}): ExportEncoderAdapter {
  const loopRepeatCount = options.loopRepeatCount ?? 0;

  return {
    format: 'GIF',
    async encode({ request, signal, resources, renderFrameRgba, runGifWorkerRelay, onProgress }) {
      throwIfAnimationExportAborted(signal);

      const maxColors = request.formatOptions?.gif?.maxColors ?? DEFAULT_GIF_MAX_COLORS;
      const schedule = resolveGifFrameList(request);
      const totalFrames = schedule.length;
      const transparentBackground = request.background.mode === 'transparent';
      const backgroundHexColor =
        request.background.mode === 'solid' ? request.background.hexColor : '#000000';

      const workerAvailable =
        !options.forceCooperativeFallback &&
        (options.workerClient?.isWorkerSupported
          ? options.workerClient.isWorkerSupported()
          : canUseGifEncoderWorker());

      let session: GifWorkerSession | null = null;
      if (workerAvailable) {
        try {
          session = await openGifWorkerSession(
            {
              widthPx: request.widthPx,
              heightPx: request.heightPx,
              totalFrames,
              maxColors,
              transparentBackground,
              backgroundHexColor,
              loopRepeatCount,
              signal,
            },
            options.workerClient,
          );
        } catch (err) {
          // Propagate cancellation immediately; fall back cooperatively only if worker init failed.
          if (signal.aborted || (err instanceof ExportError && err.code === 'CANCELLED')) {
            throw err;
          }
          if (
            err instanceof ExportError &&
            (err.details?.['stage'] === 'worker-init' || err.code === 'UNSUPPORTED_FORMAT')
          ) {
            session = null;
          } else {
            throw err;
          }
        }
      }

      if (!session) {
        const gifBytes = await encodeGifCooperatively({
          request,
          schedule,
          maxColors,
          transparentBackground,
          loopRepeatCount,
          signal,
          renderFrameRgba,
          onProgress,
        });
        return {
          blob: new Blob([gifBytes as Uint8Array<ArrayBuffer>], { type: 'image/gif' }),
          mimeType: 'image/gif',
        };
      }

      const activeSession = session;
      let sessionClosed = false;
      const closeSessionOnce = (): void => {
        if (!sessionClosed) {
          sessionClosed = true;
          activeSession.dispose();
        }
      };
      resources.registerDisposer(closeSessionOnce);

      let lastProgressEmitMs = 0;

      try {
        onProgress(0, totalFrames, `Rendering & quantizing GIF (0/${totalFrames})...`);

        let relayedDirectly = false;
        if (
          typeof runGifWorkerRelay === 'function' &&
          typeof MessageChannel === 'function' &&
          !options.forceCooperativeFallback
        ) {
          const channel = new MessageChannel();
          try {
            activeSession.attachFramePort(channel.port2);
          } catch (err) {
            try {
              channel.port1.close();
            } catch {
              // Ignore close failure
            }
            throw err;
          }
          relayedDirectly = await runGifWorkerRelay({
            gifJobId: activeSession.jobId,
            port: channel.port1,
            frames: schedule.map((sample) => ({
              frameIndex: sample.frameIndex,
              delayMs: sample.gifDelayMs,
              renderElapsedMs: sample.renderElapsedMs,
              stage: sample.stage,
            })),
            onFrameEncoded: (frameIndex, total, stage) => {
              onProgress(
                frameIndex + 1,
                total,
                `Encoded GIF frame ${frameIndex + 1}/${total} (${stage})`,
              );
            },
          });
        }

        if (!relayedDirectly) {
          await streamAnimationFramesRgba({
            schedule,
            widthPx: request.widthPx,
            heightPx: request.heightPx,
            signal,
            renderFrameRgba,
            onFrame: async (rawRgba, sample) => {
              throwIfAnimationExportAborted(signal);
              await activeSession.encodeFrame(
                sample.frameIndex,
                sample.gifDelayMs,
                sample.stage,
                rawRgba,
              );

              const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
              if (
                sample.frameIndex === 0 ||
                sample.frameIndex === totalFrames - 1 ||
                now - lastProgressEmitMs >= GIF_PROGRESS_THROTTLE_MS
              ) {
                onProgress(
                  sample.frameIndex + 1,
                  totalFrames,
                  `Encoded GIF frame ${sample.frameIndex + 1}/${totalFrames} (${sample.stage})`,
                );
                lastProgressEmitMs = now;
              }
            },
          });
        }

        throwIfAnimationExportAborted(signal);
        onProgress(totalFrames, totalFrames, 'Finalizing GIF bitstream...');
        const finished = await activeSession.finish();
        sessionClosed = true;

        return {
          blob: new Blob([finished.gifBytes as Uint8Array<ArrayBuffer>], { type: 'image/gif' }),
          mimeType: 'image/gif',
        };
      } finally {
        closeSessionOnce();
      }
    },
  };
}
