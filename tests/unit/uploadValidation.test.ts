import { describe, expect, it, vi } from 'vitest';
import {
  detectImageFormatFromBytes,
  MAX_IMAGE_FILE_BYTES,
  validateAndDecodeLocalImage,
  validateImageCandidate,
  type ImageValidationErrorCode,
} from '../../src/utils/imageValidation';

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_HEADER = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

function expectRejected(
  name: string,
  type: string,
  size: number,
  headerBytes: Uint8Array,
  expectedCode: ImageValidationErrorCode,
) {
  const result = validateImageCandidate({ name, type, size, headerBytes });
  expect(result.ok, `Expected "${name}" (${type}) to be rejected with ${expectedCode}`).toBe(false);
  if (!result.ok) {
    expect(result.code).toBe(expectedCode);
  }
}

describe('Phase 2 image upload validation (F-01 strict consistency)', () => {
  it('detects authentic JPEG, PNG, and WebP magic byte headers and rejects invalid signatures', () => {
    expect(detectImageFormatFromBytes(JPEG_HEADER)).toBe('JPEG');
    expect(detectImageFormatFromBytes(PNG_HEADER)).toBe('PNG');
    expect(detectImageFormatFromBytes(WEBP_HEADER)).toBe('WEBP');
    expect(detectImageFormatFromBytes(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(detectImageFormatFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(
      detectImageFormatFromBytes(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]),
      ),
    ).toBeNull();
  });

  it('accepts valid extension + MIME + magic-byte pairs including case-insensitive variants', () => {
    for (const [name, type, headerBytes, format] of [
      ['photo.jpg', 'image/jpeg', JPEG_HEADER, 'JPEG'],
      ['photo.jpeg', 'image/jpeg', JPEG_HEADER, 'JPEG'],
      ['PHOTO.JPG', 'IMAGE/JPEG', JPEG_HEADER, 'JPEG'],
      ['  photo.png  ', ' image/png ', PNG_HEADER, 'PNG'],
      ['photo.webp', 'image/webp', WEBP_HEADER, 'WEBP'],
      ['image.png', '', PNG_HEADER, 'PNG'],
      ['image.jpg', '', JPEG_HEADER, 'JPEG'],
      ['extensionless_upload', 'image/png', PNG_HEADER, 'PNG'],
    ] as const) {
      expect(
        validateImageCandidate({ name, type, size: 2048, headerBytes }),
        `Expected "${name}" (${type}) to be accepted`,
      ).toEqual({ ok: true, format });
    }
  });

  it('rejects unsupported extensions, extension/MIME/byte mismatches, and disguised filenames', () => {
    // Disguised non-image extensions with valid MIME + valid image bytes
    expectRejected('notes.txt', 'image/jpeg', 1024, JPEG_HEADER, 'UNSUPPORTED_EXTENSION');
    expectRejected('page.html', 'image/png', 1024, PNG_HEADER, 'UNSUPPORTED_EXTENSION');
    expectRejected('image.txt', '', 1024, PNG_HEADER, 'UNSUPPORTED_EXTENSION');
    expectRejected('photo.jpg.exe', 'image/jpeg', 1024, JPEG_HEADER, 'UNSUPPORTED_EXTENSION');
    expectRejected('photo.', 'image/jpeg', 1024, JPEG_HEADER, 'UNSUPPORTED_EXTENSION');
    expectRejected('extensionless_only', '', 1024, PNG_HEADER, 'UNSUPPORTED_EXTENSION');

    // Extension disagrees with actual bytes / MIME
    expectRejected('photo.jpg', 'image/png', 1024, PNG_HEADER, 'FORMAT_MISMATCH');
    expectRejected('photo.png', 'image/jpeg', 1024, JPEG_HEADER, 'FORMAT_MISMATCH');
    expectRejected('image.webp', 'image/webp', 1024, PNG_HEADER, 'FORMAT_MISMATCH');

    // MIME unsupported or contradicts magic bytes
    expectRejected(
      'image.svg',
      'image/svg+xml',
      500,
      new Uint8Array([0x3c, 0x73, 0x76, 0x67]),
      'UNSUPPORTED_EXTENSION',
    );
    expectRejected('image.jpg', 'text/plain', 1024, JPEG_HEADER, 'UNSUPPORTED_MIME');
    expectRejected('photo.jpg', 'image/png', 1024, JPEG_HEADER, 'UNSUPPORTED_MIME');
    expectRejected('image.png', 'image/png', 1024, JPEG_HEADER, 'FORMAT_MISMATCH');

    // Valid extension/MIME with bad magic bytes
    expectRejected(
      'fake.png',
      'image/png',
      256,
      new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f]),
      'INVALID_MAGIC_BYTES',
    );
    expectRejected(
      'trunc.jpg',
      'image/jpeg',
      256,
      new Uint8Array([0xff, 0xd8]),
      'INVALID_MAGIC_BYTES',
    );
    expectRejected(
      'trunc.png',
      'image/png',
      256,
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a]),
      'INVALID_MAGIC_BYTES',
    );
    expectRejected(
      'bad.webp',
      'image/webp',
      256,
      new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x00]),
      'INVALID_MAGIC_BYTES',
    );
  });

  it('enforces exact 0-byte and 25 MiB file size limits', () => {
    expectRejected('empty.png', 'image/png', 0, PNG_HEADER, 'EMPTY_FILE');
    expect(
      validateImageCandidate({
        name: 'exact-max.png',
        type: 'image/png',
        size: MAX_IMAGE_FILE_BYTES,
        headerBytes: PNG_HEADER,
      }),
    ).toEqual({ ok: true, format: 'PNG' });
    expectRejected(
      'over-max.png',
      'image/png',
      MAX_IMAGE_FILE_BYTES + 1,
      PNG_HEADER,
      'FILE_TOO_LARGE',
    );
  });

  it('revokes temporary ObjectURL on decode failure or tiny dimensions', async () => {
    const blob = new Blob([PNG_HEADER], { type: 'image/png' });
    const file = new File([blob], 'corrupt.png', { type: 'image/png' });
    const revokeSpy = vi.fn();

    const failed = await validateAndDecodeLocalImage(file, {
      createObjectUrl: () => 'blob:numora-test-corrupt',
      revokeObjectUrl: revokeSpy,
      probeDimensions: async () => {
        throw new Error('corrupt stream');
      },
    });

    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.code).toBe('DECODE_FAILED');
    }
    expect(revokeSpy).toHaveBeenCalledWith('blob:numora-test-corrupt');

    const tiny = await validateAndDecodeLocalImage(file, {
      createObjectUrl: () => 'blob:numora-test-tiny',
      revokeObjectUrl: revokeSpy,
      probeDimensions: async () => ({ width: 8, height: 8 }),
    });
    expect(tiny.ok).toBe(false);
    if (!tiny.ok) {
      expect(tiny.code).toBe('INVALID_DIMENSIONS');
    }
    expect(revokeSpy).toHaveBeenCalledWith('blob:numora-test-tiny');
  });
});
