export type GifPaletteFormat = 'rgb565' | 'rgb444' | 'rgba4444';

export type GifPaletteEntry = readonly number[];

export const MIN_GIF_STREAM_CAPACITY_BYTES = 256 * 1024; // 256 KiB
export const MAX_GIF_STREAM_CAPACITY_BYTES = 16 * 1024 * 1024; // 16 MiB
export const GIF_PALETTE_LUT_SIZE = 65_536;

/**
 * Allocates a per-job reusable palette lookup table (`256 KiB`).
 * Cleared with `-1` before every frame inside `applyPaletteFastExact()` so stale entries
 * can never leak across palette changes or independent export sessions.
 */
export function createGifPaletteLutCache(): Int32Array {
  return new Int32Array(GIF_PALETTE_LUT_SIZE);
}

/**
 * Computes a conservative, overflow-safe initial capacity for `GIFEncoder({ initialCapacity })`
 * so `gifenc`'s `stream.js` (which drops growth from 2.0× to 1.125× above 1 MiB) avoids
 * repeated buffer reallocations and copies on multi-frame exports while staying lean for
 * 1-frame exports and strictly capped at 16 MiB.
 *
 * Calibrated from M7C-5 measurements:
 * - Opaque `classic-studio.gif` (360×480, 98f): 4.07 MB (~0.24 B/px/frame)
 * - Opaque `768×1024`, 98f: 15.4 MB (~0.20 B/px/frame)
 * - Transparent `360×480`, 98f: 0.61–2.25 MB (~0.04–0.13 B/px/frame)
 */
export function computeInitialGifStreamCapacity(
  widthPx: number,
  heightPx: number,
  totalFrames: number,
  transparentBackground = false,
): number {
  if (
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    !Number.isFinite(totalFrames) ||
    widthPx <= 0 ||
    heightPx <= 0 ||
    totalFrames <= 0
  ) {
    return MIN_GIF_STREAM_CAPACITY_BYTES;
  }

  const bytesPerPixelFrameDivisor = transparentBackground ? 8 : 4;
  const maxRaw = MAX_GIF_STREAM_CAPACITY_BYTES * bytesPerPixelFrameDivisor;
  const safeW = Math.floor(widthPx);
  const safeH = Math.floor(heightPx);
  const safeFrames = Math.floor(totalFrames);

  if (safeW > maxRaw || safeH > maxRaw) {
    return MAX_GIF_STREAM_CAPACITY_BYTES;
  }
  const pixelCount = safeW * safeH;
  if (!Number.isSafeInteger(pixelCount) || pixelCount > maxRaw) {
    return MAX_GIF_STREAM_CAPACITY_BYTES;
  }
  const totalPixels = pixelCount * safeFrames;
  if (!Number.isSafeInteger(totalPixels) || totalPixels >= maxRaw) {
    return MAX_GIF_STREAM_CAPACITY_BYTES;
  }

  const estimate = Math.floor(totalPixels / bytesPerPixelFrameDivisor);
  return Math.max(MIN_GIF_STREAM_CAPACITY_BYTES, Math.min(MAX_GIF_STREAM_CAPACITY_BYTES, estimate));
}

function isArrayBufferDetached(buffer: ArrayBuffer): boolean {
  return 'detached' in buffer && (buffer as { readonly detached?: unknown }).detached === true;
}

/**
 * Exact byte-for-byte compatible replacement for `gifenc@1.0.3`'s `applyPalette()`.
 *
 * Replaces `gifenc`'s per-frame sparse `new Array(65536)` + `key in cache` lookups with a
 * reused `Int32Array(65536)` LUT and flat typed palette channel arrays.
 *
 * CRITICAL: Intentionally preserves `gifenc@1.0.3`'s exact RGB565 packing mask `0x03e0`
 * (`((r << 8) & 0xf800) | ((g << 2) & 0x03e0) | (b >> 3)`) and strict `>` tie-breaking so
 * indexed pixel output matches `gifenc` bit-for-bit.
 */
export function applyPaletteFastExact(
  rgba: Uint8Array | Uint8ClampedArray,
  palette: readonly GifPaletteEntry[],
  format: GifPaletteFormat = 'rgb565',
  cache: Int32Array = createGifPaletteLutCache(),
): Uint8Array {
  if (!rgba || !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray)) {
    throw new Error('applyPaletteFastExact() expected RGBA Uint8Array data.');
  }
  if (!(rgba.buffer instanceof ArrayBuffer) || isArrayBufferDetached(rgba.buffer)) {
    throw new Error('applyPaletteFastExact() received a detached or invalid RGBA ArrayBuffer.');
  }
  if (rgba.byteLength % 4 !== 0) {
    throw new Error('applyPaletteFastExact() expected RGBA byteLength to be a multiple of 4.');
  }
  if (palette.length > 256) {
    throw new Error('applyPaletteFastExact() only works with 256 colors or less.');
  }
  if (cache.length < GIF_PALETTE_LUT_SIZE) {
    throw new Error(
      `applyPaletteFastExact() requires a LUT cache of at least ${GIF_PALETTE_LUT_SIZE} Int32 entries.`,
    );
  }

  const pixelCount = rgba.byteLength >>> 2;
  const output = new Uint8Array(pixelCount);
  const paletteLength = palette.length;
  if (pixelCount === 0 || paletteLength === 0) {
    return output;
  }

  // Safely handle rare unaligned subarrays without mutating caller memory
  const data =
    rgba.byteOffset % 4 === 0
      ? new Uint32Array(rgba.buffer, rgba.byteOffset, pixelCount)
      : new Uint32Array(rgba.slice().buffer);

  cache.fill(-1);

  const pR = new Int32Array(paletteLength);
  const pG = new Int32Array(paletteLength);
  const pB = new Int32Array(paletteLength);
  for (let j = 0; j < paletteLength; j += 1) {
    const entry = palette[j]!;
    pR[j] = entry[0] ?? 0;
    pG[j] = entry[1] ?? 0;
    pB[j] = entry[2] ?? 0;
  }

  if (format === 'rgba4444') {
    const pA = new Int32Array(paletteLength);
    for (let j = 0; j < paletteLength; j += 1) {
      pA[j] = palette[j]![3] ?? 255;
    }
    for (let i = 0; i < pixelCount; i += 1) {
      const color = data[i]!;
      const a = (color >>> 24) & 0xff;
      const b = (color >>> 16) & 0xff;
      const g = (color >>> 8) & 0xff;
      const r = color & 0xff;
      // Exact gifenc@1.0.3 rgba8888_to_rgba4444 packing
      const key = (r >> 4) | (g & 0xf0) | ((b & 0xf0) << 4) | ((a & 0xf0) << 8);
      let idx = cache[key]!;
      if (idx < 0) {
        let best = 0;
        let minDist = 1e100;
        for (let j = 0; j < paletteLength; j += 1) {
          const da = pA[j]! - a;
          let curDist = da * da;
          if (curDist > minDist) continue;
          const dr = pR[j]! - r;
          curDist += dr * dr;
          if (curDist > minDist) continue;
          const dg = pG[j]! - g;
          curDist += dg * dg;
          if (curDist > minDist) continue;
          const db = pB[j]! - b;
          curDist += db * db;
          if (curDist > minDist) continue;
          minDist = curDist;
          best = j;
        }
        idx = best;
        cache[key] = idx;
      }
      output[i] = idx;
    }
    return output;
  }

  if (format === 'rgb444') {
    for (let i = 0; i < pixelCount; i += 1) {
      const color = data[i]!;
      const b = (color >>> 16) & 0xff;
      const g = (color >>> 8) & 0xff;
      const r = color & 0xff;
      // Exact gifenc@1.0.3 rgb888_to_rgb444 packing
      const key = ((r >> 4) << 8) | (g & 0xf0) | (b >> 4);
      let idx = cache[key]!;
      if (idx < 0) {
        let best = 0;
        let minDist = 1e100;
        for (let j = 0; j < paletteLength; j += 1) {
          const dr = pR[j]! - r;
          let curDist = dr * dr;
          if (curDist > minDist) continue;
          const dg = pG[j]! - g;
          curDist += dg * dg;
          if (curDist > minDist) continue;
          const db = pB[j]! - b;
          curDist += db * db;
          if (curDist > minDist) continue;
          minDist = curDist;
          best = j;
        }
        idx = best;
        cache[key] = idx;
      }
      output[i] = idx;
    }
    return output;
  }

  // format === 'rgb565' (exact gifenc@1.0.3 packing mask 0x03e0 preserved intentionally)
  for (let i = 0; i < pixelCount; i += 1) {
    const color = data[i]!;
    const b = (color >>> 16) & 0xff;
    const g = (color >>> 8) & 0xff;
    const r = color & 0xff;
    const key = ((r << 8) & 0xf800) | ((g << 2) & 0x03e0) | (b >> 3);
    let idx = cache[key]!;
    if (idx < 0) {
      let best = 0;
      let minDist = 1e100;
      for (let j = 0; j < paletteLength; j += 1) {
        const dr = pR[j]! - r;
        let curDist = dr * dr;
        if (curDist > minDist) continue;
        const dg = pG[j]! - g;
        curDist += dg * dg;
        if (curDist > minDist) continue;
        const db = pB[j]! - b;
        curDist += db * db;
        if (curDist > minDist) continue;
        minDist = curDist;
        best = j;
      }
      idx = best;
      cache[key] = idx;
    }
    output[i] = idx;
  }
  return output;
}

/**
 * Exact byte-for-byte comparison of two equal-length RGBA frames using 32-bit word loads.
 */
export function areRgbaFramesEqual(prev: Uint8ClampedArray, next: Uint8ClampedArray): boolean {
  if (prev.byteLength !== next.byteLength) {
    return false;
  }
  if (
    !(prev.buffer instanceof ArrayBuffer) ||
    !(next.buffer instanceof ArrayBuffer) ||
    isArrayBufferDetached(prev.buffer) ||
    isArrayBufferDetached(next.buffer)
  ) {
    return false;
  }
  if (prev.byteLength % 4 === 0 && prev.byteOffset % 4 === 0 && next.byteOffset % 4 === 0) {
    const a = new Uint32Array(prev.buffer, prev.byteOffset, prev.byteLength >>> 2);
    const b = new Uint32Array(next.buffer, next.byteOffset, next.byteLength >>> 2);
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  }
  for (let i = 0; i < prev.byteLength; i += 1) {
    if (prev[i] !== next[i]) {
      return false;
    }
  }
  return true;
}
