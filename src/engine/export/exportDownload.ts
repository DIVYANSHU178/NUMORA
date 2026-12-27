import type { ExportResourceRegistry } from './exportResources';
import { ExportError, type ExportFormat } from './exportTypes';
import { sanitizeExportFilename } from './exportValidation';

export const EXPORT_MIME_TYPES: Readonly<Record<ExportFormat, readonly string[]>> = {
  PNG: ['image/png'],
  JPEG: ['image/jpeg'],
  SVG: ['image/svg+xml'],
  WEBM: ['video/webm', 'video/webm;codecs=vp8', 'video/webm;codecs=vp9'],
  MP4: ['video/mp4', 'video/mp4;codecs=avc1.42E01E'],
  GIF: ['image/gif'],
} as const;

export const EXPORT_FILE_EXTENSIONS: Readonly<Record<ExportFormat, string>> = {
  PNG: 'png',
  JPEG: 'jpg',
  SVG: 'svg',
  WEBM: 'webm',
  MP4: 'mp4',
  GIF: 'gif',
} as const;

/** Returns true when a MIME type's base subtype matches expected ExportFormat MIME types. */
export function isMimeCompatibleWithFormat(mimeType: string, format: ExportFormat): boolean {
  const normalizedType = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  if (normalizedType.length === 0) {
    return false;
  }
  const allowedBaseTypes = EXPORT_MIME_TYPES[format].map(
    (mime) => mime.toLowerCase().split(';')[0]?.trim() ?? '',
  );
  return allowedBaseTypes.includes(normalizedType);
}

/** Normalizes download filename while avoiding extension duplication (e.g. `foo.png.png`). */
export function sanitizeDownloadFilename(
  rawFilename: string | undefined,
  format: ExportFormat,
): string {
  return sanitizeExportFilename(rawFilename, format);
}

/** Validates Blob payload integrity and MIME prefix consistency before initiating local download. */
export function validateDownloadBlob(blob: Blob, format: ExportFormat): void {
  if (!(blob instanceof Blob)) {
    throw new ExportError('DOWNLOAD_FAILED', 'Download payload must be a valid Blob instance.');
  }
  if (!Number.isFinite(blob.size) || blob.size <= 0) {
    throw new ExportError('DOWNLOAD_FAILED', 'Cannot download an empty export Blob.');
  }
  if (blob.type.length > 0 && !isMimeCompatibleWithFormat(blob.type, format)) {
    throw new ExportError(
      'DOWNLOAD_FAILED',
      `Blob MIME type "${blob.type}" does not match expected ${format} output.`,
      { format, mimeType: blob.type },
    );
  }
}

export interface InitiateDownloadOptions {
  readonly revokeDelayMs?: number | undefined;
  readonly resourceRegistry?: ExportResourceRegistry | undefined;
  readonly urlApi?:
    | {
        readonly createObjectURL: (obj: Blob) => string;
        readonly revokeObjectURL: (url: string) => void;
      }
    | undefined;
  readonly anchorTrigger?: ((objectUrl: string, filename: string) => void) | undefined;
}

export interface InitiatedDownloadReceipt {
  readonly filename: string;
  readonly byteSize: number;
  readonly mimeType: string;
  readonly objectUrlRevoked: boolean;
  readonly revoke: () => void;
}

function defaultAnchorTrigger(objectUrl: string, filename: string): void {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    throw new ExportError(
      'DOWNLOAD_FAILED',
      'Document environment is unavailable to trigger a file download.',
    );
  }
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body?.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
}

/**
 * Initiates a strictly local Blob download with validated filename/MIME type
 * and deterministic ObjectURL revocation so exported assets never leak memory.
 */
export function initiateBlobDownload(
  blob: Blob,
  format: ExportFormat,
  filename?: string,
  options?: InitiateDownloadOptions,
): InitiatedDownloadReceipt {
  validateDownloadBlob(blob, format);
  const safeFilename = sanitizeDownloadFilename(filename, format);

  const urlApi =
    options?.urlApi ??
    (typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    typeof URL.revokeObjectURL === 'function'
      ? URL
      : null);

  if (!urlApi) {
    throw new ExportError(
      'DOWNLOAD_FAILED',
      'Browser URL.createObjectURL / revokeObjectURL APIs are unavailable.',
    );
  }

  const objectUrl = urlApi.createObjectURL(blob);
  const revokeDelayMs =
    options?.revokeDelayMs !== undefined && Number.isFinite(options.revokeDelayMs)
      ? Math.max(0, options.revokeDelayMs)
      : 1000;

  let revoked = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  const revokeOnce = (): void => {
    if (timerId !== null && typeof clearTimeout === 'function') {
      clearTimeout(timerId);
      timerId = null;
    }
    if (revoked) {
      return;
    }
    revoked = true;
    urlApi.revokeObjectURL(objectUrl);
  };

  try {
    const trigger = options?.anchorTrigger ?? defaultAnchorTrigger;
    trigger(objectUrl, safeFilename);
  } catch (error) {
    revokeOnce();
    if (error instanceof ExportError) {
      throw error;
    }
    throw new ExportError(
      'DOWNLOAD_FAILED',
      error instanceof Error ? error.message : 'Failed to initiate local file download.',
    );
  }

  // Keep ObjectURL alive for revokeDelayMs decoupled from immediate render-resource cleanup.
  if (revokeDelayMs === 0) {
    revokeOnce();
  } else if (typeof setTimeout === 'function') {
    timerId = setTimeout(revokeOnce, revokeDelayMs);
  }

  return {
    filename: safeFilename,
    byteSize: blob.size,
    mimeType: blob.type || EXPORT_MIME_TYPES[format][0] || 'application/octet-stream',
    objectUrlRevoked: revoked,
    revoke: revokeOnce,
  };
}
