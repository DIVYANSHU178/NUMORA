import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import { ExportError, type ExportEncoderAdapter } from './exportTypes';
import { encodeRgbaToRasterBlob, type RasterSurfaceFactory } from './rasterEncoder';

export interface PngEncoderOptions {
  readonly surfaceFactory?: RasterSurfaceFactory | undefined;
}

/**
 * Lossless Phase 8.2 PNG encoder preserving alpha transparency, RGB fidelity,
 * and quality-independent semantics without Base64/data URL intermediates.
 */
export function createPngExportEncoder(options: PngEncoderOptions = {}): ExportEncoderAdapter {
  return {
    format: 'PNG',
    async encode(context) {
      const { request, signal, resources, renderFrameRgba, onProgress } = context;

      if (request.format !== 'PNG') {
        throw new ExportError(
          'INVALID_REQUEST',
          `PNG encoder received "${request.format}" request.`,
        );
      }
      if (request.animated) {
        throw new ExportError('INVALID_REQUEST', 'PNG export does not support animated timelines.');
      }
      if (signal.aborted) {
        throw new ExportError('CANCELLED', 'PNG export cancelled.');
      }

      onProgress(1, 3, 'Rendering PNG frame...');
      const rgba = await renderFrameRgba(request.elapsedMs ?? CANONICAL_ANIMATION_DURATION_MS);

      if (signal.aborted) {
        throw new ExportError('CANCELLED', 'PNG export cancelled before encoding.');
      }

      onProgress(2, 3, 'Encoding lossless PNG...');
      // PNG encoding is lossless and intentionally omits lossy quality parameters.
      const encoded = await encodeRgbaToRasterBlob({
        rgba,
        widthPx: request.widthPx,
        heightPx: request.heightPx,
        format: 'PNG',
        signal,
        resources,
        surfaceFactory: options.surfaceFactory,
      });

      onProgress(3, 3, 'PNG ready.');
      return {
        blob: encoded.blob,
        mimeType: encoded.mimeType,
        filename: request.filename,
      };
    },
  };
}
