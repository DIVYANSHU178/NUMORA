import { ArrayBufferTarget, Muxer as WebmMuxer } from 'webm-muxer';
import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import {
  buildAnimationFrameSchedule,
  resolveAnimationFps,
  streamAnimationFramesRgba,
  throwIfAnimationExportAborted,
} from './animationEncoder';
import { DEFAULT_JPEG_BACKGROUND_COLOR, compositeRgbaOverSolidBackground } from './rasterEncoder';
import { ExportError, type ExportEncoderAdapter, type ExportResourceTracker } from './exportTypes';
import {
  computeResolvedBitrate,
  encodeAnimationViaWebCodecs,
  hasWebCodecsVideoApi,
  selectSupportedWebCodecsConfig,
  type VideoCodecCandidate,
} from './videoCodecPipeline';

const WEBM_CODEC_CANDIDATES: readonly VideoCodecCandidate<'V_VP9' | 'V_VP8'>[] = [
  { webCodecsCodec: 'vp09.00.10.08', muxerCodec: 'V_VP9', outputMimeType: 'video/webm;codecs=vp9' },
  { webCodecsCodec: 'vp09.00.41.08', muxerCodec: 'V_VP9', outputMimeType: 'video/webm;codecs=vp9' },
  { webCodecsCodec: 'vp8', muxerCodec: 'V_VP8', outputMimeType: 'video/webm;codecs=vp8' },
] as const;

const WEBM_RECORDER_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
] as const;

const EBML_MAGIC_HEADER = [0x1a, 0x45, 0xdf, 0xa3] as const;
const EBML_SEGMENT_ID = 0x18538067;
const EBML_INFO_ID = 0x1549a966;
const EBML_TIMESTAMP_SCALE_ID = 0x2ad7b1;
const EBML_DURATION_ID = 0x4489;
const DEFAULT_MATROSKA_TIMESTAMP_SCALE_NS = 1_000_000;

interface EbmlToken {
  readonly id: number;
  readonly dataStart: number;
  readonly dataEnd: number;
  readonly dataSize: number;
  readonly elementEnd: number;
}

function readEbmlElementHeader(bytes: Uint8Array, offset: number, limit: number): EbmlToken | null {
  if (offset >= limit) {
    return null;
  }
  const b0 = bytes[offset] ?? 0;
  let idLen = 0;
  for (let i = 0; i < 4; i += 1) {
    if ((b0 & (0x80 >> i)) !== 0) {
      idLen = i + 1;
      break;
    }
  }
  if (idLen === 0 || offset + idLen >= limit) {
    return null;
  }

  let id = 0;
  for (let i = 0; i < idLen; i += 1) {
    id = id * 256 + (bytes[offset + i] ?? 0);
  }

  const sizeOff = offset + idLen;
  const s0 = bytes[sizeOff] ?? 0;
  let sizeLen = 0;
  let mask = 0;
  for (let i = 0; i < 8; i += 1) {
    const bit = 0x80 >> i;
    if ((s0 & bit) !== 0) {
      sizeLen = i + 1;
      mask = bit;
      break;
    }
  }
  if (sizeLen === 0 || sizeOff + sizeLen > limit) {
    return null;
  }

  let dataSize = s0 & (mask - 1);
  let allOnes = dataSize === mask - 1;
  for (let i = 1; i < sizeLen; i += 1) {
    const byteVal = bytes[sizeOff + i] ?? 0;
    if (byteVal !== 0xff) {
      allOnes = false;
    }
    dataSize = dataSize * 256 + byteVal;
  }

  const dataStart = sizeOff + sizeLen;
  if (allOnes) {
    return {
      id,
      dataStart,
      dataEnd: limit,
      dataSize: limit - dataStart,
      elementEnd: limit,
    };
  }

  const dataEnd = dataStart + dataSize;
  if (!Number.isFinite(dataSize) || dataSize < 0 || dataEnd > limit) {
    return null;
  }

  return {
    id,
    dataStart,
    dataEnd,
    dataSize,
    elementEnd: dataEnd,
  };
}

function readBigEndianUint(bytes: Uint8Array, start: number, end: number): number {
  let val = 0;
  for (let i = start; i < end; i += 1) {
    val = val * 256 + (bytes[i] ?? 0);
  }
  return val;
}

/**
 * Safely parses EBML -> Segment -> Info and updates the fixed-size IEEE-754 float Duration element
 * so the WebM Segment Duration reflects exact canonical duration without shifting any element offsets.
 */
export function patchWebmSegmentDurationMs(
  bytes: Uint8Array,
  expectedDurationMs: number,
): Uint8Array {
  if (!Number.isFinite(expectedDurationMs) || expectedDurationMs <= 0) {
    throw new ExportError(
      'INVALID_REQUEST',
      'WebM expectedDurationMs must be a positive finite number.',
    );
  }
  if (!hasValidEbmlWebmHeader(bytes)) {
    throw new ExportError(
      'ENCODING_FAILED',
      'Cannot set WebM Segment Duration on invalid EBML bytes.',
      {
        format: 'WEBM',
      },
    );
  }

  let segToken: EbmlToken | null = null;
  let off = 0;
  while (off < bytes.byteLength) {
    const tok = readEbmlElementHeader(bytes, off, bytes.byteLength);
    if (!tok) {
      break;
    }
    if (tok.id === EBML_SEGMENT_ID) {
      segToken = tok;
      break;
    }
    off = tok.elementEnd;
  }

  if (!segToken) {
    throw new ExportError('ENCODING_FAILED', 'WebM container missing EBML Segment element.', {
      format: 'WEBM',
    });
  }

  let infoToken: EbmlToken | null = null;
  let segOff = segToken.dataStart;
  while (segOff < segToken.dataEnd) {
    const child = readEbmlElementHeader(bytes, segOff, segToken.dataEnd);
    if (!child) {
      break;
    }
    if (child.id === EBML_INFO_ID) {
      infoToken = child;
      break;
    }
    segOff = child.elementEnd;
  }

  if (!infoToken) {
    throw new ExportError('ENCODING_FAILED', 'WebM Segment missing Info element.', {
      format: 'WEBM',
    });
  }

  let timestampScaleNs = DEFAULT_MATROSKA_TIMESTAMP_SCALE_NS;
  let durationToken: EbmlToken | null = null;
  let infoOff = infoToken.dataStart;
  while (infoOff < infoToken.dataEnd) {
    const field = readEbmlElementHeader(bytes, infoOff, infoToken.dataEnd);
    if (!field) {
      break;
    }
    if (field.id === EBML_TIMESTAMP_SCALE_ID && field.dataSize >= 1 && field.dataSize <= 8) {
      timestampScaleNs = readBigEndianUint(bytes, field.dataStart, field.dataEnd);
    } else if (field.id === EBML_DURATION_ID) {
      durationToken = field;
    }
    infoOff = field.elementEnd;
  }

  if (
    !durationToken ||
    (durationToken.dataSize !== 4 && durationToken.dataSize !== 8) ||
    !Number.isFinite(timestampScaleNs) ||
    timestampScaleNs <= 0
  ) {
    throw new ExportError(
      'ENCODING_FAILED',
      'WebM Segment Info missing valid fixed-width IEEE-754 Duration element.',
      { format: 'WEBM' },
    );
  }

  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const targetTicks = (expectedDurationMs * 1_000_000) / timestampScaleNs;
  if (durationToken.dataSize === 8) {
    view.setFloat64(durationToken.dataStart, targetTicks, false);
  } else {
    view.setFloat32(durationToken.dataStart, targetTicks, false);
  }
  return out;
}

/**
 * Sleeps only for remaining frame interval and wakes immediately when AbortSignal aborts,
 * cleaning up timers and listeners cleanly with zero busy waiting.
 */
export async function waitForPacedFrameInterval(
  remainingMs: number,
  signal: AbortSignal,
): Promise<void> {
  throwIfAnimationExportAborted(signal);
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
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
    }, remainingMs);

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function hasValidEbmlWebmHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 32) {
    return false;
  }
  for (let i = 0; i < EBML_MAGIC_HEADER.length; i += 1) {
    if (bytes[i] !== EBML_MAGIC_HEADER[i]) {
      return false;
    }
  }
  // Check for "webm" DocType string inside the initial EBML header bytes
  const headerSlice = bytes.subarray(0, Math.min(bytes.byteLength, 64));
  for (let i = 0; i <= headerSlice.length - 4; i += 1) {
    if (
      headerSlice[i] === 0x77 &&
      headerSlice[i + 1] === 0x65 &&
      headerSlice[i + 2] === 0x62 &&
      headerSlice[i + 3] === 0x6d
    ) {
      return true;
    }
  }
  return false;
}

interface CaptureStreamTrackLike extends MediaStreamTrack {
  requestFrame?: (() => void) | undefined;
}

interface CapturableHtmlCanvas extends HTMLCanvasElement {
  captureStream(frameRate?: number): MediaStream;
}

function resolveSupportedMediaRecorderWebmMime(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  for (const mime of WEBM_RECORDER_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Ignore failing probe candidate
    }
  }
  return null;
}

/**
 * Fallback WebM path used only when WebCodecs `VideoEncoder` is unavailable.
 * Draws rendered frames exclusively to a dedicated off-DOM scratch HTMLCanvasElement
 * and records via `canvas.captureStream(0)` + `MediaRecorder` (never screen/UI capture).
 */
async function encodeWebmViaIsolatedMediaRecorder(options: {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly fps: number;
  readonly bitrateBps: number;
  readonly backgroundHex: string;
  readonly mimeType: string;
  readonly signal: AbortSignal;
  readonly resources: ExportResourceTracker;
  readonly renderFrameRgba: (elapsedMs: number) => Promise<Uint8ClampedArray>;
  readonly onProgress: (completedWork: number, totalWork: number, statusText: string) => void;
}): Promise<Blob> {
  const {
    widthPx,
    heightPx,
    fps,
    bitrateBps,
    backgroundHex,
    mimeType,
    signal,
    resources,
    renderFrameRgba,
    onProgress,
  } = options;

  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    throw new ExportError(
      'UNSUPPORTED_FORMAT',
      'HTMLCanvasElement is unavailable for MediaRecorder WebM fallback.',
      { format: 'WEBM' },
    );
  }

  const scratchCanvas = document.createElement('canvas') as CapturableHtmlCanvas;
  scratchCanvas.width = widthPx;
  scratchCanvas.height = heightPx;
  resources.registerCanvas(scratchCanvas);

  if (typeof scratchCanvas.captureStream !== 'function') {
    throw new ExportError(
      'UNSUPPORTED_FORMAT',
      'Canvas captureStream API is unavailable for MediaRecorder WebM encoding.',
      { format: 'WEBM' },
    );
  }

  const ctx = scratchCanvas.getContext('2d');
  if (!ctx) {
    throw new ExportError('RENDER_FAILED', 'Failed to acquire 2D context for WebM canvas stream.');
  }

  const stream = scratchCanvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CaptureStreamTrackLike | undefined;
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: bitrateBps,
  });

  const loopAbortController = new AbortController();
  const state: {
    cleanedUp: boolean;
    expectingNormalStop: boolean;
    tearingDown: boolean;
    settled: boolean;
    terminalError: ExportError | null;
  } = {
    cleanedUp: false,
    expectingNormalStop: false,
    tearingDown: false,
    settled: false,
    terminalError: null,
  };

  let resolveStopped!: (blob: Blob) => void;
  let rejectStopped!: (err: unknown) => void;
  const stoppedPromise = new Promise<Blob>((resolve, reject) => {
    resolveStopped = resolve;
    rejectStopped = reject;
  });
  // Ensure async recorder rejection before final await never triggers unhandledRejection.
  stoppedPromise.catch(() => undefined);

  const failRecorder = (error: ExportError): void => {
    if (!state.terminalError) {
      state.terminalError = error;
    }
    if (!loopAbortController.signal.aborted) {
      loopAbortController.abort();
    }
    if (!state.settled) {
      state.settled = true;
      rejectStopped(state.terminalError);
    }
  };

  const cleanupMediaResources = (): void => {
    if (state.cleanedUp) {
      return;
    }
    state.cleanedUp = true;
    state.tearingDown = true;
    signal.removeEventListener('abort', onExternalAbort);
    try {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
    } catch {
      // Preserve primary failure instead of surfacing cleanup stop errors.
    }
    for (const sTrack of stream.getTracks()) {
      try {
        sTrack.stop();
      } catch {
        // Ignore cleanup errors
      }
    }
  };

  const onExternalAbort = (): void => {
    state.expectingNormalStop = false;
    state.tearingDown = true;
    if (!loopAbortController.signal.aborted) {
      loopAbortController.abort();
    }
    if (!state.settled) {
      state.settled = true;
      rejectStopped(new ExportError('CANCELLED', 'Animation export cancelled.'));
    }
    cleanupMediaResources();
  };

  if (signal.aborted) {
    cleanupMediaResources();
    throw new ExportError('CANCELLED', 'Animation export cancelled.');
  }
  signal.addEventListener('abort', onExternalAbort, { once: true });
  resources.registerDisposer(cleanupMediaResources);

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };
  recorder.onerror = () => {
    if (state.settled || state.tearingDown || signal.aborted) {
      return;
    }
    failRecorder(
      new ExportError('ENCODING_FAILED', 'MediaRecorder encountered an encoding failure.'),
    );
    cleanupMediaResources();
  };
  recorder.onstop = () => {
    if (state.settled) {
      return;
    }
    if (signal.aborted) {
      state.settled = true;
      rejectStopped(new ExportError('CANCELLED', 'Animation export cancelled.'));
      return;
    }
    if (state.tearingDown) {
      return;
    }
    if (!state.expectingNormalStop) {
      failRecorder(
        new ExportError(
          'ENCODING_FAILED',
          'MediaRecorder stopped unexpectedly before completing animation encoding.',
        ),
      );
      cleanupMediaResources();
      return;
    }
    state.settled = true;
    resolveStopped(new Blob(chunks, { type: mimeType }));
  };

  const schedule = buildAnimationFrameSchedule(fps, CANONICAL_ANIMATION_DURATION_MS);
  const frameIntervalMs = 1000 / fps;
  let resultBlob: Blob | null = null;
  let streamError: unknown = null;

  try {
    recorder.start(Math.max(100, Math.round(frameIntervalMs)));
    let frameCycleStartedMs = performance.now();

    const timedRenderFrameRgba = async (elapsedMs: number): Promise<Uint8ClampedArray> => {
      frameCycleStartedMs = performance.now();
      return renderFrameRgba(elapsedMs);
    };

    await streamAnimationFramesRgba({
      schedule,
      widthPx,
      heightPx,
      signal: loopAbortController.signal,
      renderFrameRgba: timedRenderFrameRgba,
      onFrame: async (rawRgba, sample) => {
        throwIfAnimationExportAborted(loopAbortController.signal);
        if (recorder.state === 'inactive' && !state.expectingNormalStop && !signal.aborted) {
          failRecorder(
            new ExportError(
              'ENCODING_FAILED',
              'MediaRecorder stopped unexpectedly before completing animation encoding.',
            ),
          );
          cleanupMediaResources();
          throw state.terminalError!;
        }
        const opaque = compositeRgbaOverSolidBackground(rawRgba, backgroundHex, { inPlace: true });
        const clamped = new Uint8ClampedArray(opaque.byteLength);
        clamped.set(opaque);
        const imageData = new ImageData(clamped, widthPx, heightPx);
        ctx.putImageData(imageData, 0, 0);
        track?.requestFrame?.();
        onProgress(
          sample.frameIndex + 1,
          schedule.length,
          `Recorded WebM frame ${sample.frameIndex + 1}/${schedule.length} (${sample.stage})`,
        );

        const elapsedInCycleMs = performance.now() - frameCycleStartedMs;
        const remainingSleepMs = Math.max(0, Math.round(frameIntervalMs - elapsedInCycleMs));
        await waitForPacedFrameInterval(remainingSleepMs, loopAbortController.signal);
      },
    });

    if (signal.aborted) {
      throw new ExportError('CANCELLED', 'Animation export cancelled.');
    }
    if (state.terminalError) {
      throw state.terminalError;
    }
    if (recorder.state === 'inactive' && !state.settled) {
      failRecorder(
        new ExportError(
          'ENCODING_FAILED',
          'MediaRecorder stopped unexpectedly before completing animation encoding.',
        ),
      );
      throw state.terminalError!;
    }

    state.expectingNormalStop = true;
    try {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
    } catch (stopErr) {
      throw stopErr instanceof ExportError
        ? stopErr
        : new ExportError('ENCODING_FAILED', 'Failed to finalize MediaRecorder WebM stream.', {
            cause: stopErr instanceof Error ? stopErr.message : String(stopErr),
          });
    }

    resultBlob = await stoppedPromise;
  } catch (err) {
    streamError = err;
  } finally {
    cleanupMediaResources();
  }

  if (signal.aborted) {
    throw new ExportError('CANCELLED', 'Animation export cancelled.');
  }
  if (state.terminalError) {
    throw state.terminalError;
  }
  if (streamError !== null) {
    throw streamError;
  }
  if (!resultBlob) {
    throw new ExportError(
      'ENCODING_FAILED',
      'MediaRecorder completed without producing a WebM Blob.',
    );
  }
  return resultBlob;
}

/**
 * WebM animation encoder prioritizing deterministic WebCodecs + `webm-muxer`,
 * with isolated scratch-canvas `MediaRecorder` fallback when WebCodecs VP8/VP9 is unavailable.
 */
export function createWebmExportEncoder(): ExportEncoderAdapter {
  return {
    format: 'WEBM',
    async encode({
      request,
      signal,
      resources,
      renderFrameRgba,
      runVideoWorkerExport,
      onProgress,
    }) {
      throwIfAnimationExportAborted(signal);

      const fps = resolveAnimationFps(request);
      const bitrateBps = computeResolvedBitrate(request, fps);

      if (hasWebCodecsVideoApi()) {
        const selected = await selectSupportedWebCodecsConfig({
          candidates: WEBM_CODEC_CANDIDATES,
          widthPx: request.widthPx,
          heightPx: request.heightPx,
          fps,
          bitrateBps,
          signal,
        });

        if (selected) {
          let rawBuffer: ArrayBuffer | null = null;
          let resolvedMime = selected.candidate.outputMimeType;

          if (
            typeof runVideoWorkerExport === 'function' &&
            typeof OffscreenCanvas !== 'undefined'
          ) {
            const schedule = buildAnimationFrameSchedule(fps, CANONICAL_ANIMATION_DURATION_MS);
            const totalFrames = schedule.length;
            onProgress(
              0,
              totalFrames,
              `Initializing WEBM worker encoder (${selected.candidate.webCodecsCodec})...`,
            );
            const workerOut = await runVideoWorkerExport({
              format: 'WEBM',
              fps,
              bitrateBps,
              codec: selected.encoderConfig.codec,
              muxerCodec: selected.candidate.muxerCodec,
              outputMimeType: selected.candidate.outputMimeType,
              fallbackOpaqueHex:
                request.background.mode === 'solid'
                  ? request.background.hexColor
                  : DEFAULT_JPEG_BACKGROUND_COLOR,
              frames: schedule.map((s) => ({
                frameIndex: s.frameIndex,
                renderElapsedMs: s.renderElapsedMs,
                timestampUs: s.timestampUs,
                durationUs: s.durationUs,
                stage: s.stage,
              })),
              onFrameEncoded: (frameIdx, total, stage) => {
                onProgress(
                  frameIdx + 1,
                  total,
                  `Encoded WEBM frame ${frameIdx + 1}/${total} (${stage})`,
                );
              },
            });
            if (workerOut) {
              rawBuffer = workerOut.buffer;
              resolvedMime = workerOut.mimeType;
            }
          }

          if (!rawBuffer) {
            const fallbackOut = await encodeAnimationViaWebCodecs({
              formatLabel: 'WEBM',
              request,
              signal,
              resources,
              renderFrameRgba,
              onProgress,
              candidate: selected.candidate,
              encoderConfig: selected.encoderConfig,
              createMuxer: (resolvedFps) => {
                const target = new ArrayBufferTarget();
                const muxer = new WebmMuxer({
                  target,
                  type: 'webm',
                  firstTimestampBehavior: 'strict',
                  video: {
                    codec: selected.candidate.muxerCodec,
                    width: request.widthPx,
                    height: request.heightPx,
                    frameRate: resolvedFps,
                  },
                });
                return {
                  addVideoChunk: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
                  finalize: () => {
                    muxer.finalize();
                    return target.buffer;
                  },
                };
              },
            });
            rawBuffer = fallbackOut.buffer;
            resolvedMime = fallbackOut.mimeType;
          }

          const rawHeaderView = new Uint8Array(rawBuffer);
          const correctedBytes = patchWebmSegmentDurationMs(
            rawHeaderView,
            CANONICAL_ANIMATION_DURATION_MS,
          );
          const stableBytes = new Uint8Array(correctedBytes.byteLength);
          stableBytes.set(correctedBytes);

          return {
            blob: new Blob([stableBytes], { type: resolvedMime }),
            mimeType: resolvedMime,
          };
        }
      }

      const fallbackMime = resolveSupportedMediaRecorderWebmMime();
      if (!fallbackMime) {
        throw new ExportError(
          'UNSUPPORTED_FORMAT',
          'Neither WebCodecs VP8/VP9 VideoEncoder nor MediaRecorder WebM codecs are supported for these dimensions in this browser.',
          { format: 'WEBM', widthPx: request.widthPx, heightPx: request.heightPx },
        );
      }

      const bgHex =
        request.background.mode === 'solid'
          ? request.background.hexColor
          : DEFAULT_JPEG_BACKGROUND_COLOR;

      const blob = await encodeWebmViaIsolatedMediaRecorder({
        widthPx: request.widthPx,
        heightPx: request.heightPx,
        fps,
        bitrateBps,
        backgroundHex: bgHex,
        mimeType: fallbackMime,
        signal,
        resources,
        renderFrameRgba,
        onProgress,
      });

      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!hasValidEbmlWebmHeader(bytes)) {
        throw new ExportError(
          'ENCODING_FAILED',
          'MediaRecorder WebM fallback produced an invalid EBML/WebM payload.',
          { format: 'WEBM', byteLength: bytes.byteLength },
        );
      }

      return {
        blob,
        mimeType: fallbackMime,
      };
    },
  };
}
