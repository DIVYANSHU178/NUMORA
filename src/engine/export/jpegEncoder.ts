import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import { ExportError, type ExportEncoderAdapter } from './exportTypes';
import {
  DEFAULT_JPEG_BACKGROUND_COLOR,
  DEFAULT_JPEG_QUALITY,
  compositeRgbaOverSolidBackground,
  encodeRgbaToRasterBlob,
  type RasterSurfaceFactory,
} from './rasterEncoder';

export interface JpegEncoderOptions {
  readonly defaultBackgroundColor?: string | undefined;
  readonly surfaceFactory?: RasterSurfaceFactory | undefined;
}

/**
 * Phase 8.2 JPEG encoder compositing any transparent/semi-transparent pixels
 * against an explicit opaque background color before lossy quality-controlled encoding.
 */
export function createJpegExportEncoder(options: JpegEncoderOptions = {}): ExportEncoderAdapter {
  return {
    format: 'JPEG',
    async encode(context) {
      const { request, signal, resources, renderFrameRgba, renderFrameBlob, onProgress } = context;

      if (request.format !== 'JPEG') {
        throw new ExportError(
          'INVALID_REQUEST',
          `JPEG encoder received "${request.format}" request.`,
        );
      }
      if (request.animated) {
        throw new ExportError(
          'INVALID_REQUEST',
          'JPEG export does not support animated timelines.',
        );
      }
      if (request.background.mode === 'transparent') {
        throw new ExportError(
          'INVALID_REQUEST',
          'JPEG format does not support transparent background output.',
        );
      }
      if (signal.aborted) {
        throw new ExportError('CANCELLED', 'JPEG export cancelled.');
      }

      const explicitBackgroundHex =
        request.background.mode === 'solid'
          ? request.background.hexColor
          : (options.defaultBackgroundColor ?? DEFAULT_JPEG_BACKGROUND_COLOR);
      const quality = request.quality ?? DEFAULT_JPEG_QUALITY;
      const elapsedMs = request.elapsedMs ?? CANONICAL_ANIMATION_DURATION_MS;

      const canUseWorkerBlob =
        typeof renderFrameBlob === 'function' &&
        !options.surfaceFactory &&
        request.background.mode === 'solid' &&
        typeof OffscreenCanvas !== 'undefined' &&
        typeof OffscreenCanvas.prototype.convertToBlob === 'function';

      if (canUseWorkerBlob) {
        onProgress(1, 3, 'Rendering & encoding JPEG in worker...');
        const workerBlob = await renderFrameBlob(elapsedMs, 'image/jpeg', quality);
        if (signal.aborted) {
          throw new ExportError('CANCELLED', 'JPEG export cancelled.');
        }
        if (workerBlob) {
          if (workerBlob.size <= 0 || workerBlob.type !== 'image/jpeg') {
            throw new ExportError(
              'ENCODING_FAILED',
              `Worker JPEG encoding returned invalid Blob (type="${workerBlob.type}", size=${workerBlob.size}).`,
              { format: 'JPEG' },
            );
          }
          onProgress(3, 3, 'JPEG ready.');
          return {
            blob: workerBlob,
            mimeType: 'image/jpeg',
            filename: request.filename,
          };
        }
      }

      onProgress(1, 3, 'Rendering JPEG frame...');
      const rgba = await renderFrameRgba(elapsedMs);

      if (signal.aborted) {
        throw new ExportError('CANCELLED', 'JPEG export cancelled before compositing.');
      }

      onProgress(2, 3, 'Compositing background and encoding JPEG...');
      // Composite in-place on the single-use frame buffer to avoid a second full-resolution copy.
      compositeRgbaOverSolidBackground(rgba, explicitBackgroundHex, { inPlace: true });

      const encoded = await encodeRgbaToRasterBlob({
        rgba,
        widthPx: request.widthPx,
        heightPx: request.heightPx,
        format: 'JPEG',
        quality,
        signal,
        resources,
        surfaceFactory: options.surfaceFactory,
      });

      onProgress(3, 3, 'JPEG ready.');
      return {
        blob: encoded.blob,
        mimeType: encoded.mimeType,
        filename: request.filename,
      };
    },
  };
}
