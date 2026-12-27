import { describe, expect, it } from 'vitest';
import {
  applyCropHandleDelta,
  clampCropRect,
  computeAspectPresetCrop,
  FULL_CROP_RECT,
  getCroppedPixelDimensions,
  getPresetTargetAspect,
  MIN_CROP_SPAN,
  type CropAspectPreset,
  type CropHandle,
} from '../../src/utils/cropMath';

function createDeterministicPrng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Phase 2 crop bounds and aspect ratio math (F-05)', () => {
  it('defaults to full normalized [0..1] bounds', () => {
    expect(FULL_CROP_RECT).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    expect(computeAspectPresetCrop(1200, 800, 'free')).toEqual(FULL_CROP_RECT);
  });

  it('computes exact centered presets across standard and extreme image dimensions', () => {
    const cases: readonly {
      readonly w: number;
      readonly h: number;
      readonly preset: Exclude<CropAspectPreset, 'free'>;
    }[] = [
      { w: 1600, h: 900, preset: 'square' },
      { w: 1600, h: 900, preset: 'portrait' },
      { w: 1000, h: 1500, preset: 'landscape' },
      { w: 1000, h: 1000, preset: 'portrait' },
      // Extreme aspect examples identified in Phase 2 audit
      { w: 3230, h: 254, preset: 'portrait' },
      { w: 106, h: 2426, preset: 'landscape' },
      { w: 3060, h: 273, preset: 'portrait' },
    ];

    for (const c of cases) {
      const targetAspect = getPresetTargetAspect(c.preset)!;
      const rect = computeAspectPresetCrop(c.w, c.h, c.preset);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(1 + 1e-12);
      expect(rect.y + rect.height).toBeLessThanOrEqual(1 + 1e-12);

      const cropAspect = (rect.width * c.w) / (rect.height * c.h);
      expect(Math.abs(cropAspect - targetAspect)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('preserves locked pixel aspect ratio across all 8 resize handles including n/s/e/w', () => {
    const handles: readonly CropHandle[] = ['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w', 'move'];
    const presets: readonly CropAspectPreset[] = ['square', 'portrait', 'landscape'];
    const dims: readonly [number, number][] = [
      [1600, 900],
      [900, 1600],
      [1000, 1000],
      [3230, 254],
      [106, 2426],
      [3060, 273],
    ];

    for (const [w, h] of dims) {
      for (const preset of presets) {
        const target = getPresetTargetAspect(preset)!;
        const start = computeAspectPresetCrop(w, h, preset);
        for (const handle of handles) {
          for (const [dx, dy] of [
            [0.12, -0.08],
            [-0.15, 0.14],
            [0.95, 0.95],
            [-0.95, -0.95],
          ] as const) {
            const next = applyCropHandleDelta(start, handle, dx, dy, preset, w, h);
            expect(next.x).toBeGreaterThanOrEqual(0);
            expect(next.y).toBeGreaterThanOrEqual(0);
            expect(next.width).toBeGreaterThan(0);
            expect(next.height).toBeGreaterThan(0);
            expect(next.x + next.width).toBeLessThanOrEqual(1 + 1e-9);
            expect(next.y + next.height).toBeLessThanOrEqual(1 + 1e-9);

            const actualAspect = (next.width * w) / (next.height * h);
            expect(
              Math.abs(actualAspect - target),
              `${w}x${h} ${preset} handle=${handle} dx=${dx} dy=${dy} -> ${actualAspect}`,
            ).toBeLessThanOrEqual(1e-6);
          }
        }
      }
    }
  });

  it('clamps negative, overflowing, NaN, and degenerate free crop bounds safely', () => {
    expect(clampCropRect({ x: -0.5, y: 0.9, width: 0.4, height: 0.5 })).toEqual({
      x: 0,
      y: 0.5,
      width: 0.4,
      height: 0.5,
    });

    const tiny = clampCropRect({ x: 0.2, y: 0.2, width: 0.001, height: 0.002 });
    expect(tiny.width).toBeGreaterThanOrEqual(MIN_CROP_SPAN);
    expect(tiny.height).toBeGreaterThanOrEqual(MIN_CROP_SPAN);

    expect(clampCropRect({ x: Number.NaN, y: 0, width: 1, height: 1 })).toEqual(FULL_CROP_RECT);

    const dims = getCroppedPixelDimensions(1000, 500, { x: 0.1, y: 0.1, width: 0.5, height: 0.5 });
    expect(dims).toEqual({ width: 500, height: 250 });
  });

  it('passes 5,500 deterministic seeded random property-based geometry tests (seed 20261201)', () => {
    const rng = createDeterministicPrng(20261201);
    const presets: readonly CropAspectPreset[] = ['free', 'square', 'portrait', 'landscape'];
    const handles: readonly CropHandle[] = ['move', 'nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'];

    let maxAspectError = 0;

    for (let i = 0; i < 5500; i += 1) {
      // Include standard, square, very small (32px), and extreme panoramic/tall images
      let wSrc = 32 + Math.floor(rng() * 3968);
      let hSrc = 32 + Math.floor(rng() * 3968);
      if (i % 15 === 0) {
        wSrc = 3200 + Math.floor(rng() * 800);
        hSrc = 60 + Math.floor(rng() * 220);
      } else if (i % 15 === 7) {
        wSrc = 60 + Math.floor(rng() * 220);
        hSrc = 2200 + Math.floor(rng() * 1400);
      }

      const preset = presets[i % presets.length]!;
      const targetAspect = getPresetTargetAspect(preset);

      const clampedFree = clampCropRect({
        x: rng() * 1.8 - 0.4,
        y: rng() * 1.8 - 0.4,
        width: rng() * 1.6 - 0.2,
        height: rng() * 1.6 - 0.2,
      });
      if (
        clampedFree.x < 0 ||
        clampedFree.y < 0 ||
        clampedFree.width < MIN_CROP_SPAN ||
        clampedFree.height < MIN_CROP_SPAN ||
        clampedFree.x + clampedFree.width > 1 + 1e-9 ||
        clampedFree.y + clampedFree.height > 1 + 1e-9
      ) {
        throw new Error(
          `Free clamp invariant failed on iteration ${i}: ${JSON.stringify(clampedFree)}`,
        );
      }

      let current = computeAspectPresetCrop(wSrc, hSrc, preset);
      // Apply 3 chained operations to ensure no cumulative numerical drift
      for (let step = 0; step < 3; step += 1) {
        const handle = handles[(i + step) % handles.length]!;
        const dx = step === 2 && i % 5 === 0 ? 0 : rng() * 1.6 - 0.8;
        const dy = step === 2 && i % 5 === 0 ? 0 : rng() * 1.6 - 0.8;

        current = applyCropHandleDelta(current, handle, dx, dy, preset, wSrc, hSrc);

        const isBounded =
          Number.isFinite(current.x) &&
          Number.isFinite(current.y) &&
          Number.isFinite(current.width) &&
          Number.isFinite(current.height) &&
          current.x >= 0 &&
          current.y >= 0 &&
          current.width > 0 &&
          current.height > 0 &&
          current.x + current.width <= 1 + 1e-9 &&
          current.y + current.height <= 1 + 1e-9;

        if (!isBounded) {
          throw new Error(
            `Bounds invariant failed on iteration ${i} step ${step}: ${JSON.stringify(current)}`,
          );
        }

        if (targetAspect !== null) {
          const actualAspect = (current.width * wSrc) / (current.height * hSrc);
          const err = Math.abs(actualAspect - targetAspect);
          maxAspectError = Math.max(maxAspectError, err);
          if (err > 1e-6) {
            throw new Error(
              `Seed iteration ${i} step ${step} (${wSrc}x${hSrc}, ${preset}, ${handle}) drifted to ${actualAspect}`,
            );
          }
        } else if (current.width < MIN_CROP_SPAN || current.height < MIN_CROP_SPAN) {
          throw new Error(
            `Free min span invariant failed on iteration ${i} step ${step}: ${JSON.stringify(current)}`,
          );
        }
      }
    }

    expect(maxAspectError).toBeLessThanOrEqual(1e-6);
  });
});
