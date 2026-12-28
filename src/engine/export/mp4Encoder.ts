import { ArrayBufferTarget, Muxer as Mp4Muxer } from 'mp4-muxer';
import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import {
  buildAnimationFrameSchedule,
  resolveAnimationFps,
  throwIfAnimationExportAborted,
} from './animationEncoder';
import { DEFAULT_JPEG_BACKGROUND_COLOR } from './rasterEncoder';
import { ExportError, type ExportEncoderAdapter } from './exportTypes';
import {
  MP4_AVC_CODEC_PROFILES,
  computeResolvedBitrate,
  encodeAnimationViaWebCodecs,
  hasWebCodecsVideoApi,
  selectSupportedWebCodecsConfig,
  type VideoCodecCandidate,
} from './videoCodecPipeline';

const MP4_AVC_CODEC_CANDIDATES: readonly VideoCodecCandidate<'avc'>[] = MP4_AVC_CODEC_PROFILES.map(
  (codec) => ({
    webCodecsCodec: codec,
    muxerCodec: 'avc' as const,
    outputMimeType: `video/mp4;codecs=${codec}`,
  }),
);

function readFourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function readUint32Be(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) >>> 0) +
    ((bytes[offset + 1] ?? 0) << 16) +
    ((bytes[offset + 2] ?? 0) << 8) +
    (bytes[offset + 3] ?? 0)
  );
}

/**
 * Walks top-level ISO BMFF / MP4 boxes and confirms leading `ftyp` plus `moov` and `mdat` boxes exist.
 */
export function hasValidMp4ContainerBoxes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 24) {
    return false;
  }
  if (readFourCc(bytes, 4) !== 'ftyp') {
    return false;
  }

  let hasFtyp = false;
  let hasMoov = false;
  let hasMdat = false;
  let offset = 0;

  while (offset + 8 <= bytes.byteLength) {
    const rawSize = readUint32Be(bytes, offset);
    const boxType = readFourCc(bytes, offset + 4);
    if (boxType === 'ftyp') hasFtyp = true;
    if (boxType === 'moov') hasMoov = true;
    if (boxType === 'mdat') hasMdat = true;

    let step = rawSize;
    if (rawSize === 0) {
      step = bytes.byteLength - offset;
    } else if (rawSize === 1) {
      if (offset + 16 > bytes.byteLength) {
        return false;
      }
      const hi = readUint32Be(bytes, offset + 8);
      const lo = readUint32Be(bytes, offset + 12);
      step = hi * 4_294_967_296 + lo;
    }

    if (!Number.isFinite(step) || step < 8 || offset + step > bytes.byteLength) {
      return false;
    }
    offset += step;
  }

  return hasFtyp && hasMoov && hasMdat;
}

/**
 * MP4 (ISO BMFF / H.264 AVC) animation encoder powered by WebCodecs `VideoEncoder`
 * and pure-TS `mp4-muxer` (`fastStart: 'in-memory'`).
 * Never fakes MP4 using WebM bytes; fails truthfully when browser H.264 encoding is unsupported.
 */
export function createMp4ExportEncoder(): ExportEncoderAdapter {
  return {
    format: 'MP4',
    async encode({
      request,
      signal,
      resources,
      renderFrameRgba,
      runVideoWorkerExport,
      onProgress,
    }) {
      throwIfAnimationExportAborted(signal);

      if (!hasWebCodecsVideoApi()) {
        throw new ExportError(
          'UNSUPPORTED_FORMAT',
          'MP4 encoding requires WebCodecs VideoEncoder and VideoFrame support in a secure context.',
          { format: 'MP4' },
        );
      }

      if (request.widthPx % 2 !== 0 || request.heightPx % 2 !== 0) {
        throw new ExportError(
          'UNSUPPORTED_FORMAT',
          `MP4 H.264/AVC encoding requires even pixel dimensions (received ${request.widthPx}x${request.heightPx}).`,
          { format: 'MP4', widthPx: request.widthPx, heightPx: request.heightPx },
        );
      }

      const fps = resolveAnimationFps(request);
      const bitrateBps = computeResolvedBitrate(request, fps);

      const selected = await selectSupportedWebCodecsConfig({
        candidates: MP4_AVC_CODEC_CANDIDATES,
        widthPx: request.widthPx,
        heightPx: request.heightPx,
        fps,
        bitrateBps,
        signal,
      });

      if (!selected) {
        throw new ExportError(
          'UNSUPPORTED_FORMAT',
          `No H.264/AVC WebCodecs encoder configuration is supported for ${request.widthPx}x${request.heightPx} at ${fps} FPS in this browser.`,
          { format: 'MP4', widthPx: request.widthPx, heightPx: request.heightPx, fps },
        );
      }

      let rawBuffer: ArrayBuffer | null = null;
      let resolvedMime = selected.candidate.outputMimeType;

      if (typeof runVideoWorkerExport === 'function' && typeof OffscreenCanvas !== 'undefined') {
        const schedule = buildAnimationFrameSchedule(fps, CANONICAL_ANIMATION_DURATION_MS);
        const totalFrames = schedule.length;
        onProgress(
          0,
          totalFrames,
          `Initializing MP4 worker encoder (${selected.candidate.webCodecsCodec})...`,
        );
        const workerOut = await runVideoWorkerExport({
          format: 'MP4',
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
              `Encoded MP4 frame ${frameIdx + 1}/${total} (${stage})`,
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
          formatLabel: 'MP4',
          request,
          signal,
          resources,
          renderFrameRgba,
          onProgress,
          candidate: selected.candidate,
          encoderConfig: selected.encoderConfig,
          createMuxer: (resolvedFps) => {
            const target = new ArrayBufferTarget();
            const muxer = new Mp4Muxer({
              target,
              fastStart: 'in-memory',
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

      const bytes = new Uint8Array(rawBuffer);
      if (!hasValidMp4ContainerBoxes(bytes)) {
        throw new ExportError(
          'ENCODING_FAILED',
          'MP4 muxer produced an invalid ISO BMFF container structure.',
          { format: 'MP4', byteLength: bytes.byteLength },
        );
      }

      return {
        blob: new Blob([bytes], { type: 'video/mp4' }),
        mimeType: resolvedMime,
      };
    },
  };
}
