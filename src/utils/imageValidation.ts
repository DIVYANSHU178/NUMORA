export type ValidatedImageFormat = 'JPEG' | 'PNG' | 'WEBP';

export const SUPPORTED_IMAGE_MIME_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];

export const SUPPORTED_IMAGE_EXTENSIONS: readonly string[] = ['.jpg', '.jpeg', '.png', '.webp'];

export const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB local browser decode safety cap

export type ImageValidationErrorCode =
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_EXTENSION'
  | 'UNSUPPORTED_MIME'
  | 'INVALID_MAGIC_BYTES'
  | 'FORMAT_MISMATCH'
  | 'DECODE_FAILED'
  | 'INVALID_DIMENSIONS';

export type ImageValidationResult =
  | { readonly ok: true; readonly format: ValidatedImageFormat }
  | { readonly ok: false; readonly code: ImageValidationErrorCode; readonly message: string };

export interface ImageCandidateDescriptor {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly headerBytes: Uint8Array;
}

export interface DecodedLocalImageMeta {
  readonly fileName: string;
  readonly mimeType: string;
  readonly format: ValidatedImageFormat;
  readonly fileSizeBytes: number;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly objectUrl: string;
}

/**
 * Inspects file header magic bytes so spoofed MIME types or renamed non-image files
 * are rejected before attempting decode.
 */
export function detectImageFormatFromBytes(bytes: Uint8Array): ValidatedImageFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'JPEG';
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'PNG';
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'WEBP';
  }

  return null;
}

function extractFileExtension(fileName: string): {
  readonly hasExtension: boolean;
  readonly ext: string;
} {
  const trimmed = fileName.trim();
  const baseName = trimmed.split(/[/\\]/).pop() ?? '';
  const lastDot = baseName.lastIndexOf('.');
  if (lastDot === -1) {
    return { hasExtension: false, ext: '' };
  }
  return {
    hasExtension: true,
    ext: baseName.slice(lastDot).toLowerCase(),
  };
}

function isExtensionCompatibleWithFormat(ext: string, format: ValidatedImageFormat): boolean {
  if (format === 'JPEG') {
    return ext === '.jpg' || ext === '.jpeg';
  }
  if (format === 'PNG') {
    return ext === '.png';
  }
  return ext === '.webp';
}

function isMimeCompatibleWithFormat(mimeType: string, format: ValidatedImageFormat): boolean {
  if (mimeType === '') {
    return true;
  }
  const normalized = mimeType.toLowerCase();
  if (format === 'JPEG') {
    return normalized === 'image/jpeg';
  }
  if (format === 'PNG') {
    return normalized === 'image/png';
  }
  return normalized === 'image/webp';
}

function validateFileMetadata(
  name: string,
  type: string,
  size: number,
):
  | {
      readonly ok: true;
      readonly normalizedMime: string;
      readonly hasExtension: boolean;
      readonly ext: string;
    }
  | { readonly ok: false; readonly code: ImageValidationErrorCode; readonly message: string } {
  if (size <= 0) {
    return {
      ok: false,
      code: 'EMPTY_FILE',
      message: 'The selected file is empty and cannot be decoded as an image.',
    };
  }

  if (size > MAX_IMAGE_FILE_BYTES) {
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      message: `Image exceeds the ${formatFileSize(MAX_IMAGE_FILE_BYTES)} local studio limit (${formatFileSize(size)}).`,
    };
  }

  const { hasExtension, ext } = extractFileExtension(name);
  const normalizedMime = type.trim().toLowerCase();

  if (hasExtension && !SUPPORTED_IMAGE_EXTENSIONS.includes(ext)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_EXTENSION',
      message: `Unsupported file extension "${ext === '.' ? '(trailing dot)' : ext}". Allowed formats: JPEG (.jpg, .jpeg), PNG (.png), WebP (.webp).`,
    };
  }

  if (normalizedMime !== '' && !SUPPORTED_IMAGE_MIME_TYPES.includes(normalizedMime)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_MIME',
      message: `Unsupported file type "${type}". Please choose a JPEG, PNG, or WebP photograph.`,
    };
  }

  // Require at least one format indicator when extension is absent
  if (!hasExtension && normalizedMime === '') {
    return {
      ok: false,
      code: 'UNSUPPORTED_EXTENSION',
      message:
        'Cannot verify file format without a valid image extension (.jpg, .jpeg, .png, .webp) or MIME type.',
    };
  }

  return {
    ok: true,
    normalizedMime,
    hasExtension,
    ext,
  };
}

export function validateImageCandidate(candidate: ImageCandidateDescriptor): ImageValidationResult {
  const metadata = validateFileMetadata(candidate.name, candidate.type, candidate.size);
  if (!metadata.ok) {
    return metadata;
  }

  const detectedFormat = detectImageFormatFromBytes(candidate.headerBytes);
  if (detectedFormat === null) {
    return {
      ok: false,
      code: 'INVALID_MAGIC_BYTES',
      message:
        'File contents do not match a valid JPEG, PNG, or WebP signature. Choose an uncorrupted photograph.',
    };
  }

  if (metadata.hasExtension && !isExtensionCompatibleWithFormat(metadata.ext, detectedFormat)) {
    return {
      ok: false,
      code: 'FORMAT_MISMATCH',
      message: `File extension (${metadata.ext}) does not match detected ${detectedFormat} image bytes.`,
    };
  }

  if (!isMimeCompatibleWithFormat(metadata.normalizedMime, detectedFormat)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_MIME',
      message: `File MIME type (${candidate.type}) does not match detected ${detectedFormat} image bytes.`,
    };
  }

  return { ok: true, format: detectedFormat };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatAspectRatioLabel(width: number, height: number): string {
  if (width <= 0 || height <= 0) {
    return '—';
  }
  const ratio = width / height;
  if (Math.abs(ratio - 1) < 0.02) {
    return '1:1 (Square)';
  }
  if (Math.abs(ratio - 0.8) < 0.02) {
    return '4:5 (Portrait)';
  }
  if (Math.abs(ratio - 0.75) < 0.02) {
    return '3:4 (Portrait)';
  }
  if (Math.abs(ratio - 16 / 9) < 0.03) {
    return '16:9 (Landscape)';
  }
  if (Math.abs(ratio - 4 / 3) < 0.03) {
    return '4:3 (Landscape)';
  }
  return `${ratio.toFixed(2)}:1`;
}

export interface DecodeImageCallbacks {
  readonly createObjectUrl?: (file: File) => string;
  readonly revokeObjectUrl?: (url: string) => void;
  readonly probeDimensions?: (objectUrl: string) => Promise<{ width: number; height: number }>;
}

function defaultProbeDimensions(objectUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      reject(new Error('Browser image decoder failed to decode the selected file.'));
    };
    img.src = objectUrl;
  });
}

/**
 * Validates file metadata & magic bytes locally, then decodes dimensions in-browser
 * using a temporary ObjectURL. Any failure automatically revokes the created ObjectURL.
 */
export async function validateAndDecodeLocalImage(
  file: File,
  callbacks: DecodeImageCallbacks = {},
): Promise<
  | { readonly ok: true; readonly image: DecodedLocalImageMeta }
  | { readonly ok: false; readonly code: ImageValidationErrorCode; readonly message: string }
> {
  // Check lightweight file metadata before reading header bytes from disk
  const metadata = validateFileMetadata(file.name, file.type, file.size);
  if (!metadata.ok) {
    return metadata;
  }

  const headerSlice = file.slice(0, 16);
  const headerBuffer = await headerSlice.arrayBuffer();
  const headerBytes = new Uint8Array(headerBuffer);

  const preflight = validateImageCandidate({
    name: file.name,
    type: file.type,
    size: file.size,
    headerBytes,
  });

  if (!preflight.ok) {
    return preflight;
  }

  const createUrl = callbacks.createObjectUrl ?? ((target: File) => URL.createObjectURL(target));
  const revokeUrl = callbacks.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));
  const probe = callbacks.probeDimensions ?? defaultProbeDimensions;

  const objectUrl = createUrl(file);
  try {
    const { width, height } = await probe(objectUrl);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 16) {
      revokeUrl(objectUrl);
      return {
        ok: false,
        code: 'INVALID_DIMENSIONS',
        message: 'Image dimensions must be at least 16 × 16 pixels.',
      };
    }

    return {
      ok: true,
      image: {
        fileName: file.name,
        mimeType:
          file.type.trim().toLowerCase() ||
          (preflight.format === 'JPEG'
            ? 'image/jpeg'
            : preflight.format === 'PNG'
              ? 'image/png'
              : 'image/webp'),
        format: preflight.format,
        fileSizeBytes: file.size,
        naturalWidth: Math.round(width),
        naturalHeight: Math.round(height),
        objectUrl,
      },
    };
  } catch {
    revokeUrl(objectUrl);
    return {
      ok: false,
      code: 'DECODE_FAILED',
      message: 'This file could not be decoded locally as a valid photograph.',
    };
  }
}
