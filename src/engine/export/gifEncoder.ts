import { GIFEncoder, applyPalette, quantize } from 'gifenc';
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
import { compositeRgbaOverSolidBackground } from './rasterEncoder';
import { ExportError, type ExportEncoderAdapter, type ExportRequest } from './exportTypes';

export interface GifEncoderOptions {
  /** Optional loop count override for GIF Netscape extension (0 = repeat forever, -1 = once). */
  readonly loopRepeatCount?: number | undefined;
}

const GIF89A_HEADER = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;
const GIF_TRAILER_BYTE = 0x3b;
const GIF_UI_YIELD_BUDGET_MS = 24;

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

/** Ensures underlying ArrayBuffer offset/length match exact pixel buffer expected by gifenc. */
function normalizeTightRgbaBuffer(rgba: Uint8ClampedArray): Uint8ClampedArray {
  if (rgba.byteOffset === 0 && rgba.byteLength === rgba.buffer.byteLength) {
    return rgba;
  }
  return rgba.slice();
}

function hasValidGif89aStructure(bytes: Uint8Array): boolean {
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
 * Pure local browser GIF89a encoder built on PNN quantization (`gifenc`)
 * paired with NUMORA's shared deterministic animation frame stream.
 */
export function createGifExportEncoder(options: GifEncoderOptions = {}): ExportEncoderAdapter {
  const loopRepeatCount = options.loopRepeatCount ?? 0;

  return {
    format: 'GIF',
    async encode({ request, signal, renderFrameRgba, onProgress }) {
      throwIfAnimationExportAborted(signal);

      const maxColors = request.formatOptions?.gif?.maxColors ?? DEFAULT_GIF_MAX_COLORS;
      const schedule = resolveGifFrameList(request);
      const totalFrames = schedule.length;
      const transparentBackground = request.background.mode === 'transparent';
      const gif = GIFEncoder({
        initialCapacity: Math.min(262_144, Math.max(8192, request.widthPx * request.heightPx)),
      });

      onProgress(0, totalFrames, `Rendering & quantizing GIF (0/${totalFrames})...`);
      let lastYieldWallMs = Date.now();

      await streamAnimationFramesRgba({
        schedule,
        widthPx: request.widthPx,
        heightPx: request.heightPx,
        signal,
        renderFrameRgba,
        onFrame: async (rawRgba, sample) => {
          throwIfAnimationExportAborted(signal);

          // Each frame buffer from renderFrameRgba is owned exclusively by this encoding step
          const rgba = normalizeTightRgbaBuffer(rawRgba);

          if (transparentBackground) {
            const palette = quantize(rgba, maxColors, {
              format: 'rgba4444',
              oneBitAlpha: 127,
              clearAlpha: true,
              clearAlphaThreshold: 127,
              clearAlphaColor: 0,
            });
            const indexed = applyPalette(rgba, palette, 'rgba4444');
            const transparentIndex = palette.findIndex(
              (entry) => entry.length >= 4 && entry[3] === 0,
            );
            const hasTransparent = transparentIndex >= 0;

            gif.writeFrame(indexed, request.widthPx, request.heightPx, {
              palette,
              delay: sample.gifDelayMs,
              repeat: loopRepeatCount,
              transparent: hasTransparent,
              transparentIndex: hasTransparent ? transparentIndex : 0,
              dispose: 2,
              first: sample.frameIndex === 0,
            });
          } else {
            // Solid background requested: composite semi-transparent edges over exact solid RGB
            const opaqueRgba = compositeRgbaOverSolidBackground(rgba, request.background.hexColor, {
              inPlace: true,
            });
            const palette = quantize(opaqueRgba, maxColors, { format: 'rgb565' });
            const indexed = applyPalette(opaqueRgba, palette, 'rgb565');

            gif.writeFrame(indexed, request.widthPx, request.heightPx, {
              palette,
              delay: sample.gifDelayMs,
              repeat: loopRepeatCount,
              transparent: false,
              dispose: 2,
              first: sample.frameIndex === 0,
            });
          }

          onProgress(
            sample.frameIndex + 1,
            totalFrames,
            `Encoded GIF frame ${sample.frameIndex + 1}/${totalFrames} (${sample.stage})`,
          );

          // Yield cooperatively so browser progress renders and Cancel button events remain responsive.
          if (
            sample.frameIndex < totalFrames - 1 &&
            Date.now() - lastYieldWallMs >= GIF_UI_YIELD_BUDGET_MS
          ) {
            await yieldGifTurn(signal);
            lastYieldWallMs = Date.now();
          }
        },
      });

      throwIfAnimationExportAborted(signal);
      onProgress(totalFrames, totalFrames, 'Finalizing GIF bitstream...');
      gif.finish();

      const view = gif.bytesView();
      if (!hasValidGif89aStructure(view)) {
        throw new ExportError(
          'ENCODING_FAILED',
          'GIF encoder produced an invalid or truncated GIF89a container.',
          { format: 'GIF', byteLength: view.byteLength },
        );
      }

      const payload = new Uint8Array(view.byteLength);
      payload.set(view);
      return {
        blob: new Blob([payload], { type: 'image/gif' }),
        mimeType: 'image/gif',
      };
    },
  };
}
