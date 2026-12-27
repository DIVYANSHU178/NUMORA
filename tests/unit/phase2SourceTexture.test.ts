import { describe, expect, it } from 'vitest';
import {
  canonicalPortraitToSourceUv,
  validateCropRect,
} from '../../src/engine/renderer/sourceTextureResource';

describe('Phase 2 source texture mapping', () => {
  it('maps portrait centres and boundaries deterministically', () => {
    expect(canonicalPortraitToSourceUv(0, 0, 0.75, 1)).toEqual({ u: 0.5, v: 0.5 });
    expect(canonicalPortraitToSourceUv(-0.375, -0.5, 0.75, 1)).toEqual({ u: 0, v: 0 });
    expect(canonicalPortraitToSourceUv(0.375, 0.5, 0.75, 1)).toEqual({ u: 1, v: 1 });
  });

  it('clamps out-of-bounds source coordinates', () => {
    expect(canonicalPortraitToSourceUv(-2, -2, 1, 1)).toEqual({ u: 0, v: 0 });
    expect(canonicalPortraitToSourceUv(2, 2, 1, 1)).toEqual({ u: 1, v: 1 });
  });

  it('rejects invalid canonical dimensions and crop regions', () => {
    expect(() => canonicalPortraitToSourceUv(0, 0, 0, 1)).toThrow(RangeError);
    expect(() => validateCropRect({ x: 0.2, y: 0.1, width: 0.9, height: 0.9 }, 768, 1024)).toThrow(
      RangeError,
    );
    expect(validateCropRect({ x: 0, y: 0, width: 1, height: 1 }, 768, 1024)).toEqual({
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    });
  });

  it('validates natural dimensions and rejects malformed crops', () => {
    expect(() => validateCropRect({ x: -0.1, y: 0, width: 0.5, height: 0.5 }, 768, 1024)).toThrow(
      RangeError,
    );
    expect(() => validateCropRect({ x: 0, y: 0, width: 0.5, height: 0.5 }, 768.5, 1024)).toThrow(
      RangeError,
    );
  });
});
