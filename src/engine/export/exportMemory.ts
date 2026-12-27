import { CANONICAL_ANIMATION_DURATION_MS, type ExportFormat } from '../../types/contracts';
import { EXPORT_LIMITS, isAnimatedExportFormat } from './exportValidation';

export const BYTES_PER_RGBA_PIXEL = 4 as const;
export const DEC_MB_BYTES = 1_000_000 as const;
export const BIN_MIB_BYTES = 1_048_576 as const;
export const REFERENCE_64MP_PIXELS = 64_000_000 as const;

export interface Reference64MpMemoryBreakdown {
  readonly pixelCount: number;
  readonly rawSingleRgbaBytes: number;
  readonly rawSingleRgbaDecimalMb: number;
  readonly rawSingleRgbaBinaryMib: number;
  readonly estimatedPeakAppMemoryBytes: number;
  readonly estimatedPeakAppMemoryDecimalMb: number;
  readonly estimatedPeakAppMemoryBinaryMib: number;
  readonly staticMaxPixels: number;
  readonly animatedMaxPixels: number;
  readonly explanation: string;
}

export interface ExportMemoryEstimateInput {
  readonly format: ExportFormat;
  readonly animated: boolean;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly targetCount: number;
  readonly fps: number;
  readonly gifMaxColors?: number | undefined;
  readonly sourceWidthPx?: number | undefined;
  readonly sourceHeightPx?: number | undefined;
  readonly usesMediaRecorderFallback?: boolean | undefined;
}

export interface ExportMemoryEstimate {
  readonly format: ExportFormat;
  readonly animated: boolean;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly pixelCount: number;
  readonly sourceImageBytes: number;
  readonly singleFrameRgbaBytes: number;
  readonly workingFrameBuffersBytes: number;
  readonly encoderWorkingBytes: number;
  readonly encoderAccumulationBytes: number;
  readonly peakWorkingAppMemoryBytes: number;
  readonly estimatedOutputBytesMin: number;
  readonly estimatedOutputBytesMax: number;
  readonly frameCount: number;
  readonly exceedsSafeLimit: boolean;
  readonly limitExceededReason: string | null;
  readonly overheadNote: string;
  readonly breakdownLabel: string;
}

export function formatBytesDecimalMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0.00 MB';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < DEC_MB_BYTES) {
    return `${(bytes / 1000).toFixed(1)} KB`;
  }
  return `${(bytes / DEC_MB_BYTES).toFixed(2)} MB`;
}

export function formatBytesBinaryMib(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0.00 MiB';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < BIN_MIB_BYTES) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / BIN_MIB_BYTES).toFixed(2)} MiB`;
}

/**
 * Computes exact engineering baseline for a 64-megapixel RGBA8 export buffer
 * paired with the live readback + vertical-flip + raster encoding working set.
 */
export function calculate64MpReferenceMemory(): Reference64MpMemoryBreakdown {
  const rawSingleRgbaBytes = REFERENCE_64MP_PIXELS * BYTES_PER_RGBA_PIXEL; // 256,000,000 bytes
  // WebGL2 readPixels buffer + vertical flip buffer + Canvas/ImageData/encoder surface (~3x live RGBA) + 8 MB atlas/GPU metadata
  const estimatedPeakAppMemoryBytes = rawSingleRgbaBytes * 3 + 8 * DEC_MB_BYTES;

  return {
    pixelCount: REFERENCE_64MP_PIXELS,
    rawSingleRgbaBytes,
    rawSingleRgbaDecimalMb: rawSingleRgbaBytes / DEC_MB_BYTES,
    rawSingleRgbaBinaryMib: rawSingleRgbaBytes / BIN_MIB_BYTES,
    estimatedPeakAppMemoryBytes,
    estimatedPeakAppMemoryDecimalMb: estimatedPeakAppMemoryBytes / DEC_MB_BYTES,
    estimatedPeakAppMemoryBinaryMib: estimatedPeakAppMemoryBytes / BIN_MIB_BYTES,
    staticMaxPixels: EXPORT_LIMITS.maxStaticPixels,
    animatedMaxPixels: EXPORT_LIMITS.maxAnimatedPixels,
    explanation:
      'A single 64 MP RGBA8 frame buffer is 64,000,000 x 4 = 256,000,000 bytes (256.00 MB / 244.14 MiB). ' +
      'Because WebGL readPixels, top-to-bottom row flipping, and canvas raster encoding hold up to ~3 concurrent buffers ' +
      '(~776 MB application-managed memory, before browser compositor and GPU driver overhead), NUMORA caps static raster/SVG ' +
      `exports at ${EXPORT_LIMITS.maxStaticPixels.toLocaleString('en-US')} px and animated exports at ${EXPORT_LIMITS.maxAnimatedPixels.toLocaleString('en-US')} px.`,
  };
}

/**
 * Estimates path-specific application-managed working memory for NUMORA's 6 export paths
 * (pure SVG serialization vs isolated WebGL2 raster vs GIF PNN vs WebCodecs/MediaRecorder video).
 */
export function estimateExportMemoryAndLimits(
  input: ExportMemoryEstimateInput,
): ExportMemoryEstimate {
  const widthPx = Math.max(0, Math.round(input.widthPx));
  const heightPx = Math.max(0, Math.round(input.heightPx));
  const pixelCount = Math.max(0, widthPx * heightPx);
  const targetCount = Math.max(0, Math.round(input.targetCount));
  const animated = isAnimatedExportFormat(input.format) && input.animated;
  const maxEdgePx = animated ? EXPORT_LIMITS.maxAnimatedEdgePx : EXPORT_LIMITS.maxStaticEdgePx;
  const maxPixels = animated ? EXPORT_LIMITS.maxAnimatedPixels : EXPORT_LIMITS.maxStaticPixels;

  let limitExceededReason: string | null = null;
  if (
    !Number.isInteger(input.widthPx) ||
    !Number.isInteger(input.heightPx) ||
    widthPx < EXPORT_LIMITS.minEdgePx ||
    heightPx < EXPORT_LIMITS.minEdgePx
  ) {
    limitExceededReason = `Width and height must be whole pixels >= ${EXPORT_LIMITS.minEdgePx}px.`;
  } else if (widthPx > maxEdgePx || heightPx > maxEdgePx) {
    limitExceededReason = `${widthPx}x${heightPx} exceeds the maximum ${maxEdgePx}px ${animated ? 'animated' : 'static'} edge limit.`;
  } else if (pixelCount > maxPixels) {
    limitExceededReason = `${(pixelCount / DEC_MB_BYTES).toFixed(2)} MP exceeds the ${(maxPixels / DEC_MB_BYTES).toFixed(2)} MP (${maxPixels.toLocaleString('en-US')} px) ${animated ? 'animated' : 'static'} safety ceiling.`;
  }

  const sourcePixels =
    input.sourceWidthPx && input.sourceHeightPx
      ? Math.max(0, Math.round(input.sourceWidthPx * input.sourceHeightPx))
      : 0;
  const sourceImageBytes = sourcePixels * BYTES_PER_RGBA_PIXEL;
  const compositionBytes = targetCount * 128; // Contract A + trajectories overhead
  const overheadNote =
    'Additional browser compositor, WebGL driver textures, and hardware codec caches cannot be measured directly from JavaScript.';

  if (input.format === 'SVG') {
    const svgTextBytes = Math.max(1024, 512 + targetCount * 145);
    const peakSvgWorking = sourceImageBytes + compositionBytes + svgTextBytes * 2;
    return {
      format: 'SVG',
      animated: false,
      widthPx,
      heightPx,
      pixelCount,
      sourceImageBytes,
      singleFrameRgbaBytes: 0,
      workingFrameBuffersBytes: 0,
      encoderWorkingBytes: svgTextBytes,
      encoderAccumulationBytes: svgTextBytes,
      peakWorkingAppMemoryBytes: peakSvgWorking,
      estimatedOutputBytesMin: Math.round(svgTextBytes * 0.8),
      estimatedOutputBytesMax: Math.round(svgTextBytes * 1.2),
      frameCount: 1,
      exceedsSafeLimit: limitExceededReason !== null,
      limitExceededReason,
      overheadNote,
      breakdownLabel:
        'Pure vector XML serialization (0 full-resolution RGBA framebuffers allocated)',
    };
  }

  const singleFrameRgbaBytes = pixelCount * BYTES_PER_RGBA_PIXEL;
  const atlasAndContractCBytes = 2_097_152 + targetCount * 96; // 1024x1024xRGBA typical mipmap atlas + Contract C instance buffer

  if (input.format === 'PNG' || input.format === 'JPEG') {
    // Isolated WebGL2 readPixels + vertical flip + 2D surface ImageData backing + compressed PNG/JPEG Blob
    const workingFrameBuffersBytes = singleFrameRgbaBytes * 3;
    const estOutMin =
      input.format === 'PNG'
        ? Math.max(8192, Math.round(singleFrameRgbaBytes * 0.04))
        : Math.max(4096, Math.round(singleFrameRgbaBytes * 0.015));
    const estOutMax =
      input.format === 'PNG'
        ? Math.max(32768, Math.round(singleFrameRgbaBytes * 0.28))
        : Math.max(16384, Math.round(singleFrameRgbaBytes * 0.12));

    return {
      format: input.format,
      animated: false,
      widthPx,
      heightPx,
      pixelCount,
      sourceImageBytes,
      singleFrameRgbaBytes,
      workingFrameBuffersBytes,
      encoderWorkingBytes: atlasAndContractCBytes,
      encoderAccumulationBytes: Math.round((estOutMin + estOutMax) / 2),
      peakWorkingAppMemoryBytes:
        sourceImageBytes +
        compositionBytes +
        atlasAndContractCBytes +
        workingFrameBuffersBytes +
        estOutMax,
      estimatedOutputBytesMin: estOutMin,
      estimatedOutputBytesMax: estOutMax,
      frameCount: 1,
      exceedsSafeLimit: limitExceededReason !== null,
      limitExceededReason,
      overheadNote,
      breakdownLabel:
        input.format === 'PNG'
          ? 'WebGL2 readback + vertical flip + lossless OffscreenCanvas/PNG encoding buffer'
          : 'WebGL2 readback + vertical flip + in-place solid composite + JPEG encoder buffer',
    };
  }

  const safeFps = Math.max(1, Math.round(input.fps));
  const frameCount = Math.ceil((CANONICAL_ANIMATION_DURATION_MS * safeFps) / 1000);

  if (input.format === 'GIF') {
    // 1 active frame readback + flip + tight slice/indexed frame + PNN histogram bins (~4.2 MB)
    const workingFrameBuffersBytes = singleFrameRgbaBytes * 2 + pixelCount;
    const colorRatio = Math.max(0.25, (input.gifMaxColors ?? 256) / 256);
    const pnnHistogramBytes = 4_200_000;
    const perFrameOutAvg = Math.max(1500, Math.round(pixelCount * 0.12 * colorRatio));
    const estOutMin = Math.round(perFrameOutAvg * frameCount * 0.55);
    const estOutMax = Math.round(perFrameOutAvg * frameCount * 1.45);
    const gifAccum = Math.round((estOutMin + estOutMax) / 2);

    return {
      format: 'GIF',
      animated: true,
      widthPx,
      heightPx,
      pixelCount,
      sourceImageBytes,
      singleFrameRgbaBytes,
      workingFrameBuffersBytes,
      encoderWorkingBytes: atlasAndContractCBytes + pnnHistogramBytes,
      encoderAccumulationBytes: gifAccum,
      peakWorkingAppMemoryBytes:
        sourceImageBytes +
        compositionBytes +
        atlasAndContractCBytes +
        pnnHistogramBytes +
        workingFrameBuffersBytes +
        estOutMax,
      estimatedOutputBytesMin: estOutMin,
      estimatedOutputBytesMax: estOutMax,
      frameCount,
      exceedsSafeLimit: limitExceededReason !== null,
      limitExceededReason,
      overheadNote,
      breakdownLabel: `Sequential 1-frame stream (${frameCount} frames @ ${safeFps} FPS) + PNN palette bins + LZW chunks`,
    };
  }

  // WEBM / MP4 sequential streaming pipeline
  // WebCodecs path: readback + flip + up to MAX_ENCODE_QUEUE_SIZE(4) queued VideoFrames + ArrayBufferTarget chunks
  // MediaRecorder fallback: readback + flip + isolated captureStream scratch canvas + compressed WebM Blob chunks
  const queuedFrames = input.usesMediaRecorderFallback ? 1 : 4;
  const workingFrameBuffersBytes =
    singleFrameRgbaBytes * 2 + singleFrameRgbaBytes * Math.min(queuedFrames, 2);
  const muxerMinBytes = Math.round((CANONICAL_ANIMATION_DURATION_MS / 1000) * 80_000);
  const muxerMaxBytes = Math.round(
    (CANONICAL_ANIMATION_DURATION_MS / 1000) * Math.max(200_000, pixelCount * safeFps * 0.035),
  );
  const muxerAccum = Math.round((muxerMinBytes + muxerMaxBytes) / 2);

  return {
    format: input.format,
    animated: true,
    widthPx,
    heightPx,
    pixelCount,
    sourceImageBytes,
    singleFrameRgbaBytes,
    workingFrameBuffersBytes,
    encoderWorkingBytes: atlasAndContractCBytes,
    encoderAccumulationBytes: muxerAccum,
    peakWorkingAppMemoryBytes:
      sourceImageBytes +
      compositionBytes +
      atlasAndContractCBytes +
      workingFrameBuffersBytes +
      muxerMaxBytes,
    estimatedOutputBytesMin: muxerMinBytes,
    estimatedOutputBytesMax: muxerMaxBytes,
    frameCount,
    exceedsSafeLimit: limitExceededReason !== null,
    limitExceededReason,
    overheadNote,
    breakdownLabel: input.usesMediaRecorderFallback
      ? `MediaRecorder scratch canvas stream (${frameCount} frames @ ${safeFps} FPS) + WebM chunks`
      : `Sequential WebCodecs stream (${frameCount} frames @ ${safeFps} FPS, bounded queue) + ${input.format} muxer`,
  };
}
