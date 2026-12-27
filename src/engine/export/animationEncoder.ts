import { CANONICAL_ANIMATION_DURATION_MS, type AnimationStage } from '../../types/contracts';
import { clampAnimationTimeMs, getAnimationStageAtTime } from '../animation/animationTimeline';
import { computeCanonicalViewportBounds } from '../animation/particleTrajectory';
import { DEFAULT_ANIMATION_STYLE } from '../animation/animationStyles';
import { generateTrajectoriesForStyle } from '../animation/styles/animationStyleRegistry';
import { ExportError, type ExportCompositionInput, type ExportRequest } from './exportTypes';

export const DEFAULT_VIDEO_FPS = 30 as const;
export const DEFAULT_GIF_FPS = 15 as const;
export const DEFAULT_GIF_MAX_COLORS = 256 as const;
export const CONTROLLED_VIDEO_FPS = [15, 24, 30, 60] as const;

export interface AnimationFrameSample {
  readonly frameIndex: number;
  readonly totalFrames: number;
  /** Exact nominal sample timestamp from frame index (`frameIndex * 1000 / fps`). */
  readonly timestampMs: number;
  /** Non-drifting integer timestamp in microseconds for WebCodecs (`Math.round(frameIndex * 1_000_000 / fps)`). */
  readonly timestampUs: number;
  /** Integer frame duration in microseconds such that frames cover exactly durationMs. */
  readonly durationUs: number;
  /** Cumulative-error-compensated integer centisecond delay (`10ms` units) for GIF89a (`>= 1`, total exact). */
  readonly gifDelayMs: number;
  /** Clamped timeline sample time (`[0..6500]`), reaching exact `6500ms` on final frame. */
  readonly renderElapsedMs: number;
  /** Canonical timeline stage corresponding to `renderElapsedMs`. */
  readonly stage: AnimationStage;
}

export function throwIfAnimationExportAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ExportError('CANCELLED', 'Animation export cancelled.');
  }
}

/**
 * Resolves the canonical target framerate for an animated export request.
 */
export function resolveAnimationFps(request: ExportRequest): number {
  if (request.format === 'GIF') {
    const fps = request.formatOptions?.gif?.fps ?? DEFAULT_GIF_FPS;
    if (!Number.isInteger(fps) || fps < 1 || fps > 30) {
      throw new ExportError('INVALID_REQUEST', 'GIF fps must be an integer between 1 and 30.');
    }
    return fps;
  }

  const fps = request.formatOptions?.video?.fps ?? DEFAULT_VIDEO_FPS;
  if (fps !== 15 && fps !== 24 && fps !== 30 && fps !== 60) {
    throw new ExportError('INVALID_REQUEST', 'Video fps must be 15, 24, 30, or 60.');
  }
  return fps;
}

/**
 * Builds a deterministic, drift-free timeline sample schedule covering `[0 .. 6500ms]`
 * with exact rational `frameIndex / fps` timestamps and guaranteed final `6500ms` completion frame.
 */
export function buildAnimationFrameSchedule(
  fps: number,
  durationMs: number = CANONICAL_ANIMATION_DURATION_MS,
): readonly AnimationFrameSample[] {
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new ExportError(
      'INVALID_REQUEST',
      'Animation export fps must be a positive finite number.',
    );
  }
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new ExportError(
      'INVALID_REQUEST',
      'Animation durationMs must be a positive finite number.',
    );
  }

  const totalFrames = Math.max(2, Math.ceil((durationMs * fps) / 1000));
  const totalDurationUs = Math.round(durationMs * 1000);
  const totalCentiseconds = Math.max(totalFrames, Math.round(durationMs / 10));

  const samples = new Array<AnimationFrameSample>(totalFrames);
  let emittedCentiseconds = 0;

  for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
    const timestampMs = (frameIndex * 1000) / fps;
    const timestampUs = Math.round((frameIndex * 1_000_000) / fps);
    const rawNextUs =
      frameIndex === totalFrames - 1
        ? totalDurationUs
        : Math.round(((frameIndex + 1) * 1_000_000) / fps);
    const durationUs = Math.max(1, rawNextUs - timestampUs);

    // Maintain zero cumulative timing error across GIF 10ms centisecond ticks while honoring exact end total
    const targetCumulativeCs = Math.round(((frameIndex + 1) * totalCentiseconds) / totalFrames);
    const deltaCs =
      frameIndex === totalFrames - 1
        ? Math.max(1, totalCentiseconds - emittedCentiseconds)
        : Math.max(1, targetCumulativeCs - emittedCentiseconds);
    emittedCentiseconds += deltaCs;

    const renderElapsedMs =
      frameIndex === totalFrames - 1 ? durationMs : clampAnimationTimeMs(timestampMs);

    samples[frameIndex] = {
      frameIndex,
      totalFrames,
      timestampMs,
      timestampUs,
      durationUs,
      gifDelayMs: deltaCs * 10,
      renderElapsedMs,
      stage: getAnimationStageAtTime(renderElapsedMs),
    };
  }

  return samples;
}

/**
 * Computes a sensible deterministic target video bitrate (bps) scaled by pixel area and FPS
 * when the caller omits `formatOptions.video.bitrateBps`.
 */
export function resolveTargetVideoBitrateBps(
  widthPx: number,
  heightPx: number,
  fps: number,
  request: ExportRequest,
): number {
  const explicit = request.formatOptions?.video?.bitrateBps;
  if (explicit !== undefined) {
    return Math.round(explicit);
  }
  const qualityFactor = request.quality ?? 0.92;
  const pixels = Math.max(1, widthPx * heightPx);
  const rawBps = Math.round(pixels * fps * (0.14 + 0.14 * qualityFactor));
  return Math.max(400_000, Math.min(25_000_000, rawBps));
}

/**
 * Guarantees that an animated ExportCompositionInput carries deterministic canonical
 * off-viewport particle trajectories for the export viewport dimensions, without mutating caller input.
 */
export function ensureAnimatedCompositionTrajectories(
  compositionInput: ExportCompositionInput,
  widthPx: number,
  heightPx: number,
): ExportCompositionInput {
  if (
    compositionInput.trajectories &&
    compositionInput.trajectories.length === compositionInput.composition.targets.length
  ) {
    return compositionInput;
  }

  const viewportBounds = computeCanonicalViewportBounds({
    widthNorm: compositionInput.composition.widthNorm,
    heightNorm: compositionInput.composition.heightNorm,
    cssWidthPx: widthPx,
    cssHeightPx: heightPx,
    fitCoverage: 1,
  });

  const trajectories = generateTrajectoriesForStyle(
    compositionInput.animationStyle ?? DEFAULT_ANIMATION_STYLE,
    {
      composition: compositionInput.composition,
      qualityTier: compositionInput.qualityTier,
      viewportBounds,
    },
  );

  return {
    ...compositionInput,
    trajectories,
  };
}

/**
 * Streams rendered RGBA frames sequentially one frame at a time so peak memory stays O(frameBytes)
 * instead of buffering hundreds of decoded RGBA frames before encoding.
 */
export async function streamAnimationFramesRgba(options: {
  readonly schedule: readonly AnimationFrameSample[];
  readonly widthPx: number;
  readonly heightPx: number;
  readonly signal: AbortSignal;
  readonly renderFrameRgba: (elapsedMs: number) => Promise<Uint8ClampedArray>;
  readonly onFrame: (rgba: Uint8ClampedArray, sample: AnimationFrameSample) => Promise<void> | void;
}): Promise<void> {
  const { schedule, widthPx, heightPx, signal, renderFrameRgba, onFrame } = options;
  const expectedByteLength = widthPx * heightPx * 4;

  for (let i = 0; i < schedule.length; i += 1) {
    throwIfAnimationExportAborted(signal);
    const sample = schedule[i]!;
    const rgba = await renderFrameRgba(sample.renderElapsedMs);
    throwIfAnimationExportAborted(signal);

    if (!(rgba instanceof Uint8ClampedArray) || rgba.byteLength !== expectedByteLength) {
      throw new ExportError(
        'RENDER_FAILED',
        `Animation frame ${sample.frameIndex} returned unexpected byte length (${rgba instanceof Uint8ClampedArray ? rgba.byteLength : 'invalid'} vs expected ${expectedByteLength}).`,
      );
    }

    await onFrame(rgba, sample);
    throwIfAnimationExportAborted(signal);
  }
}
