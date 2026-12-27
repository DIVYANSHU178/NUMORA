import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import {
  DEFAULT_VIDEO_FPS,
  buildAnimationFrameSchedule,
  resolveAnimationFps,
  resolveTargetVideoBitrateBps,
  streamAnimationFramesRgba,
  throwIfAnimationExportAborted,
  type AnimationFrameSample,
} from './animationEncoder';
import { DEFAULT_JPEG_BACKGROUND_COLOR, compositeRgbaOverSolidBackground } from './rasterEncoder';
import { ExportError, type ExportRequest, type ExportResourceTracker } from './exportTypes';

export interface VideoCodecCandidate<TMuxerCodec extends string> {
  readonly webCodecsCodec: string;
  readonly muxerCodec: TMuxerCodec;
  readonly outputMimeType: string;
}

/** Canonical ordered list of H.264/AVC profiles supported by NUMORA MP4 exports. */
export const MP4_AVC_CODEC_PROFILES = [
  'avc1.42E01E',
  'avc1.42001F',
  'avc1.420028',
  'avc1.4d002a',
  'avc1.640032',
] as const;

export const WEBM_WEBCODECS_CODEC_PROFILES = ['vp09.00.10.08', 'vp09.00.41.08', 'vp8'] as const;

export interface VideoMuxerSink {
  addVideoChunk(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void;
  finalize(): ArrayBuffer;
}

const MAX_ENCODE_QUEUE_SIZE = 4;

/** Checks whether browser WebCodecs `VideoEncoder` + `VideoFrame` APIs are present. */
export function hasWebCodecsVideoApi(): boolean {
  return (
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoEncoder.isConfigSupported === 'function' &&
    typeof VideoFrame !== 'undefined'
  );
}

/**
 * Probes an ordered list of WebCodecs video configurations for the exact target dimensions,
 * FPS, and bitrate, returning the first codec configuration supported by this browser.
 */
export async function selectSupportedWebCodecsConfig<TMuxerCodec extends string>(options: {
  readonly candidates: readonly VideoCodecCandidate<TMuxerCodec>[];
  readonly widthPx: number;
  readonly heightPx: number;
  readonly fps: number;
  readonly bitrateBps: number;
  readonly signal: AbortSignal;
}): Promise<{
  readonly candidate: VideoCodecCandidate<TMuxerCodec>;
  readonly encoderConfig: VideoEncoderConfig;
} | null> {
  if (!hasWebCodecsVideoApi()) {
    return null;
  }

  for (const candidate of options.candidates) {
    throwIfAnimationExportAborted(options.signal);
    const config: VideoEncoderConfig = {
      codec: candidate.webCodecsCodec,
      width: options.widthPx,
      height: options.heightPx,
      bitrate: options.bitrateBps,
      framerate: options.fps,
      latencyMode: 'quality',
    };

    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) {
        return {
          candidate,
          encoderConfig: support.config ?? config,
        };
      }
    } catch {
      // Continue trying remaining codec profiles/levels
    }
  }

  return null;
}

function waitForEncoderQueueDrain(encoder: VideoEncoder, signal: AbortSignal): Promise<void> {
  if (encoder.encodeQueueSize < MAX_ENCODE_QUEUE_SIZE || signal.aborted) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener('abort', onAbort);
      encoder.removeEventListener?.('dequeue', onDequeue);
      clearTimeout(fallbackTimer);
      resolve();
    };
    const onAbort = (): void => finish();
    const onDequeue = (): void => {
      if (encoder.encodeQueueSize < MAX_ENCODE_QUEUE_SIZE) {
        finish();
      }
    };

    signal.addEventListener('abort', onAbort, { once: true });
    encoder.addEventListener?.('dequeue', onDequeue);
    const fallbackTimer = setTimeout(finish, 32);
  });
}

function ensureTightBufferForVideoFrame(rgba: Uint8ClampedArray): Uint8ClampedArray<ArrayBuffer> {
  if (rgba.buffer instanceof ArrayBuffer) {
    return rgba as Uint8ClampedArray<ArrayBuffer>;
  }
  return new Uint8ClampedArray(rgba);
}

/**
 * Shared deterministic WebCodecs frame-to-muxer pipeline shared cleanly between WebM and MP4.
 */
export async function encodeAnimationViaWebCodecs<TMuxerCodec extends string>(options: {
  readonly formatLabel: 'WEBM' | 'MP4';
  readonly request: ExportRequest;
  readonly signal: AbortSignal;
  readonly resources: ExportResourceTracker;
  readonly renderFrameRgba: (elapsedMs: number) => Promise<Uint8ClampedArray>;
  readonly onProgress: (completedWork: number, totalWork: number, statusText: string) => void;
  readonly candidate: VideoCodecCandidate<TMuxerCodec>;
  readonly encoderConfig: VideoEncoderConfig;
  readonly createMuxer: (fps: number) => VideoMuxerSink;
}): Promise<{ readonly buffer: ArrayBuffer; readonly mimeType: string }> {
  const {
    formatLabel,
    request,
    signal,
    resources,
    renderFrameRgba,
    onProgress,
    candidate,
    encoderConfig,
    createMuxer,
  } = options;

  throwIfAnimationExportAborted(signal);
  const fps =
    request.formatOptions?.video?.fps ?? resolveAnimationFps(request) ?? DEFAULT_VIDEO_FPS;
  const schedule: readonly AnimationFrameSample[] = buildAnimationFrameSchedule(
    fps,
    CANONICAL_ANIMATION_DURATION_MS,
  );
  const totalFrames = schedule.length;
  const keyFrameInterval = Math.max(1, Math.round(fps));

  const muxer = createMuxer(fps);
  let encoderFailure: Error | null = null;
  let encoderClosed = false;

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        muxer.addVideoChunk(chunk, meta);
      } catch (err) {
        encoderFailure = err instanceof Error ? err : new Error(String(err));
      }
    },
    error: (err) => {
      encoderFailure = err instanceof Error ? err : new Error(String(err));
    },
  });

  const safeCloseEncoder = (): void => {
    if (encoderClosed) {
      return;
    }
    encoderClosed = true;
    try {
      if (encoder.state !== 'closed') {
        encoder.close();
      }
    } catch {
      // Ignore duplicate close during error/abort recovery
    }
  };

  resources.registerDisposer(safeCloseEncoder);

  const assertHealthy = (): void => {
    throwIfAnimationExportAborted(signal);
    if (encoderFailure) {
      throw new ExportError(
        'ENCODING_FAILED',
        `${formatLabel} VideoEncoder failed: ${encoderFailure.message}`,
        { format: formatLabel },
      );
    }
    if (encoder.state === 'closed') {
      throw new ExportError(
        'ENCODING_FAILED',
        `${formatLabel} VideoEncoder closed unexpectedly during export.`,
        { format: formatLabel },
      );
    }
  };

  onProgress(
    0,
    totalFrames,
    `Initializing ${formatLabel} encoder (${candidate.webCodecsCodec})...`,
  );

  try {
    encoder.configure(encoderConfig);
    assertHealthy();

    await streamAnimationFramesRgba({
      schedule,
      widthPx: request.widthPx,
      heightPx: request.heightPx,
      signal,
      renderFrameRgba,
      onFrame: async (rawRgba, sample) => {
        assertHealthy();
        await waitForEncoderQueueDrain(encoder, signal);
        assertHealthy();

        const bgHex =
          request.background.mode === 'solid'
            ? request.background.hexColor
            : DEFAULT_JPEG_BACKGROUND_COLOR;
        const opaqueRgba = compositeRgbaOverSolidBackground(rawRgba, bgHex, { inPlace: true });
        const frameBytes = ensureTightBufferForVideoFrame(opaqueRgba);

        const videoFrame = new VideoFrame(frameBytes, {
          format: 'RGBA',
          codedWidth: request.widthPx,
          codedHeight: request.heightPx,
          timestamp: sample.timestampUs,
          duration: sample.durationUs,
        });

        try {
          const isKeyFrame = sample.frameIndex === 0 || sample.frameIndex % keyFrameInterval === 0;
          encoder.encode(videoFrame, { keyFrame: isKeyFrame });
        } finally {
          videoFrame.close();
        }

        assertHealthy();
        onProgress(
          sample.frameIndex + 1,
          totalFrames,
          `Encoded ${formatLabel} frame ${sample.frameIndex + 1}/${totalFrames} (${sample.stage})`,
        );
      },
    });

    assertHealthy();
    onProgress(totalFrames, totalFrames, `Flushing ${formatLabel} video stream...`);
    await encoder.flush();
    assertHealthy();

    const buffer = muxer.finalize();
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) {
      throw new ExportError(
        'ENCODING_FAILED',
        `${formatLabel} muxer produced an empty container buffer.`,
        { format: formatLabel },
      );
    }

    return {
      buffer,
      mimeType: candidate.outputMimeType,
    };
  } finally {
    safeCloseEncoder();
  }
}

export function computeResolvedBitrate(request: ExportRequest, fps: number): number {
  return resolveTargetVideoBitrateBps(request.widthPx, request.heightPx, fps, request);
}
