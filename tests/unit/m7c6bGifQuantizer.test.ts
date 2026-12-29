import { describe, expect, it } from 'vitest';
import { GIFEncoder, applyPalette, quantize, type GifQuantizeOptions } from 'gifenc';
import {
  applyPaletteFastExact,
  createGifPaletteLutCache,
} from '../../src/engine/export/gifPaletteMap';
import { createSoaPnnQuantizer } from '../../src/engine/export/gifQuantizer';
import {
  createGifWorkerRuntime,
  type GifWorkerResponse,
} from '../../src/engine/export/gifWorkerRuntime';
import { compositeRgbaOverSolidBackground } from '../../src/engine/export/rasterEncoder';

/** Deterministic xorshift32 PRNG for reproducible synthetic high-color imagery. */
function makePrng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function makePatternRgba(
  width: number,
  height: number,
  seed: number,
  alphaMode: 'opaque' | 'mixed' | 'zero' = 'opaque',
): Uint8ClampedArray {
  const rng = makePrng(seed);
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const o = i * 4;
    const v = rng();
    out[o] = v & 0xff;
    out[o + 1] = (v >>> 8) & 0xff;
    out[o + 2] = (v >>> 16) & 0xff;
    out[o + 3] = alphaMode === 'opaque' ? 255 : alphaMode === 'zero' ? 0 : (v >>> 24) & 0xff;
  }
  return out;
}

function makeHighBinFrame(width: number, height: number, seed: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const rng = makePrng(seed);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 4;
      const n = rng();
      out[o] = ((x * 5 + (n & 0x1f)) * 2) & 0xff;
      out[o + 1] = ((y * 7 + ((n >>> 5) & 0x1f)) * 2) & 0xff;
      out[o + 2] = (((x + y) * 3 + ((n >>> 10) & 0x3f)) * 2) & 0xff;
      out[o + 3] = 255;
    }
  }
  return out;
}

function makeSolidRgba(
  pixelCount: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i += 1) {
    const o = i * 4;
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = a;
  }
  return out;
}

function makeColorListRgba(
  colors: readonly (readonly [number, number, number, number])[],
  repeats = 1,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(colors.length * repeats * 4);
  let offset = 0;
  for (const [r, g, b, a] of colors) {
    for (let i = 0; i < repeats; i += 1) {
      out[offset] = r;
      out[offset + 1] = g;
      out[offset + 2] = b;
      out[offset + 3] = a;
      offset += 4;
    }
  }
  return out;
}

function encodeRawGifencReference(
  frames: readonly { readonly rgba: Uint8ClampedArray; readonly delayMs: number }[],
  widthPx: number,
  heightPx: number,
  options: {
    readonly maxColors?: number;
    readonly transparentBackground?: boolean;
    readonly backgroundHexColor?: string;
    readonly loopRepeatCount?: number;
  } = {},
): Uint8Array {
  const maxColors = options.maxColors ?? 256;
  const transparentBackground = options.transparentBackground ?? false;
  const bgHex = options.backgroundHexColor ?? '#07080B';
  const loopRepeatCount = options.loopRepeatCount ?? 0;

  const gif = GIFEncoder({ initialCapacity: 4096 });
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i]!;
    const copy = new Uint8ClampedArray(f.rgba);
    if (transparentBackground) {
      const palette = quantize(copy, maxColors, {
        format: 'rgba4444',
        oneBitAlpha: 127,
        clearAlpha: true,
        clearAlphaThreshold: 127,
        clearAlphaColor: 0,
      });
      const indexed = applyPalette(copy, palette, 'rgba4444');
      const transparentIndex = palette.findIndex((e) => e.length >= 4 && e[3] === 0);
      const hasTransparent = transparentIndex >= 0;
      gif.writeFrame(indexed, widthPx, heightPx, {
        palette,
        delay: f.delayMs,
        repeat: loopRepeatCount,
        transparent: hasTransparent,
        transparentIndex: hasTransparent ? transparentIndex : 0,
        dispose: 2,
        first: i === 0,
      });
    } else {
      const opaque = compositeRgbaOverSolidBackground(copy, bgHex, { inPlace: true });
      const palette = quantize(opaque, maxColors, { format: 'rgb565' });
      const indexed = applyPalette(opaque, palette, 'rgb565');
      gif.writeFrame(indexed, widthPx, heightPx, {
        palette,
        delay: f.delayMs,
        repeat: loopRepeatCount,
        transparent: false,
        dispose: 2,
        first: i === 0,
      });
    }
  }
  gif.finish();
  return gif.bytes();
}

function encodeViaRuntime(
  frames: readonly {
    readonly rgba: Uint8ClampedArray;
    readonly delayMs: number;
    readonly guaranteedOpaque?: boolean;
  }[],
  widthPx: number,
  heightPx: number,
  options: {
    readonly jobId?: number;
    readonly maxColors?: number;
    readonly transparentBackground?: boolean;
    readonly backgroundHexColor?: string;
    readonly loopRepeatCount?: number;
  } = {},
): Uint8Array {
  const jobId = options.jobId ?? 1;
  const responses: GifWorkerResponse[] = [];
  const rt = createGifWorkerRuntime({ postResponse: (m) => responses.push(m) });
  rt.handleMessage({
    type: 'INIT',
    jobId,
    widthPx,
    heightPx,
    totalFrames: frames.length,
    maxColors: options.maxColors ?? 256,
    transparentBackground: options.transparentBackground ?? false,
    backgroundHexColor: options.backgroundHexColor ?? '#07080B',
    loopRepeatCount: options.loopRepeatCount ?? 0,
  });
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i]!;
    rt.handleMessage({
      type: 'ENCODE_FRAME',
      jobId,
      frameIndex: i,
      delayMs: f.delayMs,
      stage: 'FORMATION',
      rgbaBuffer: new Uint8ClampedArray(f.rgba).buffer,
      ...(f.guaranteedOpaque !== undefined ? { guaranteedOpaque: f.guaranteedOpaque } : {}),
    });
  }
  rt.handleMessage({ type: 'FINISH', jobId });
  const complete = responses.find((r) => r.type === 'COMPLETE');
  if (!complete || complete.type !== 'COMPLETE') {
    throw new Error(`Expected COMPLETE response, got ${JSON.stringify(responses.at(-1))}`);
  }
  expect(rt.isActive()).toBe(false);
  return new Uint8Array(complete.gifBuffer);
}

describe('M7C-6B: Exact SoA TypedArray PNN quantizer equivalence vs gifenc@1.0.3', () => {
  it('handles empty buffers, single-color, two-color, boundary RGB, and maxColors 1..256', () => {
    const q = createSoaPnnQuantizer();
    try {
      expect(q.quantize(new Uint8ClampedArray(0), 256)).toEqual([]);
      expect(q.quantize(new Uint8Array(0), 16, { format: 'rgba4444' })).toEqual([]);

      // 1-color solid (black, white, mid-gray, max/min channel boundaries)
      for (const [r, g, b, a] of [
        [0, 0, 0, 255],
        [255, 255, 255, 255],
        [127, 128, 129, 255],
        [255, 0, 128, 255],
        [0, 255, 0, 0],
      ] as const) {
        const solid = makeSolidRgba(37, r, g, b, a);
        for (const format of ['rgb565', 'rgb444', 'rgba4444'] as const) {
          for (const maxColors of [1, 2, 16, 256] as const) {
            expect(q.quantize(solid, maxColors, { format })).toEqual(
              quantize(solid, maxColors, { format }),
            );
          }
        }
      }

      // 2-color & repeated color exact boundary cases
      const twoColor = makeColorListRgba(
        [
          [0, 0, 0, 255],
          [255, 255, 255, 255],
          [0, 0, 0, 255],
          [1, 1, 1, 255],
          [254, 254, 254, 255],
          [127, 127, 127, 255],
          [128, 128, 128, 255],
        ],
        5,
      );
      for (const maxColors of [1, 2, 3, 4, 8, 256] as const) {
        expect(q.quantize(twoColor, maxColors, { format: 'rgb565' })).toEqual(
          quantize(twoColor, maxColors, { format: 'rgb565' }),
        );
      }
    } finally {
      q.dispose();
    }
  });

  it('preserves gifenc@1.0.3 exact 0x03e0 green mask (distinct from 0x07e0)', () => {
    const q = createSoaPnnQuantizer();
    try {
      // Pairs differing specifically in green bit 2..4 vs bit 5..7 where 0x03e0 collapses differently from 0x07e0
      const colors: [number, number, number, number][] = [];
      for (let g = 0; g < 256; g += 4) {
        colors.push([120, g, 200, 255]);
      }
      const rgba = makeColorListRgba(colors, 3);
      for (const maxColors of [4, 8, 16, 32, 64, 256] as const) {
        expect(q.quantize(rgba, maxColors, { format: 'rgb565' })).toEqual(
          quantize(rgba, maxColors, { format: 'rgb565' }),
        );
      }
    } finally {
      q.dispose();
    }
  });

  it('matches gifenc@1.0.3 verbatim for rgba4444 options (oneBitAlpha, clearAlpha, RGB-only find_nn)', () => {
    const q = createSoaPnnQuantizer();
    try {
      // Include identical RGB with different alphas (exercises find_nn(..., false) quirk + palette dedupe)
      const rgba = makeColorListRgba(
        [
          [100, 150, 200, 0],
          [100, 150, 200, 64],
          [100, 150, 200, 127],
          [100, 150, 200, 128],
          [100, 150, 200, 255],
          [10, 20, 30, 10],
          [240, 220, 180, 120],
          [240, 220, 180, 250],
          [0, 0, 0, 0],
          [255, 255, 255, 255],
          ...Array.from(
            { length: 400 },
            (_, i) => [(i * 17) & 0xff, (i * 29) & 0xff, (i * 43) & 0xff, (i * 59) & 0xff] as const,
          ),
        ],
        2,
      );

      const optionCases: readonly GifQuantizeOptions[] = [
        { format: 'rgba4444' },
        {
          format: 'rgba4444',
          oneBitAlpha: 127,
          clearAlpha: true,
          clearAlphaThreshold: 127,
          clearAlphaColor: 0,
        },
        {
          format: 'rgba4444',
          oneBitAlpha: true,
          clearAlpha: true,
          clearAlphaThreshold: 0,
          clearAlphaColor: 17,
        },
        {
          format: 'rgba4444',
          oneBitAlpha: 0, // falsy in gifenc@1.0.3 — preserved intentionally
          clearAlpha: true,
          clearAlphaThreshold: 32,
          clearAlphaColor: 255,
        },
        {
          format: 'rgba4444',
          oneBitAlpha: 200,
          clearAlpha: false,
        },
        {
          format: 'rgba4444',
          oneBitAlpha: false,
          clearAlpha: true,
          clearAlphaThreshold: 100,
          clearAlphaColor: 42,
        },
      ];

      for (const opts of optionCases) {
        for (const maxColors of [2, 8, 32, 256] as const) {
          expect(q.quantize(rgba, maxColors, opts)).toEqual(quantize(rgba, maxColors, opts));
        }
      }
    } finally {
      q.dispose();
    }
  });

  it(
    'matches gifenc@1.0.3 on rgb444, high-color dense bins (useSqrt auto-off), explicit useSqrt, and equal-error ties',
    { timeout: 25_000 },
    () => {
      const q = createSoaPnnQuantizer();
      try {
        // High-color frame producing > 3,000 occupied bins so (256^2 / maxbins) is near/below 0.022
        const highColor = makeHighBinFrame(96, 96, 0x13579bdf);
        for (const format of ['rgb565', 'rgb444', 'rgba4444'] as const) {
          expect(q.quantize(highColor, 256, { format })).toEqual(
            quantize(highColor, 256, { format }),
          );
          expect(q.quantize(highColor, 16, { format })).toEqual(
            quantize(highColor, 16, { format }),
          );
        }

        // Explicit useSqrt: true vs false (cast because gifenc's .d.ts omits useSqrt)
        const pattern = makePatternRgba(48, 48, 42, 'opaque');
        for (const useSqrt of [true, false] as const) {
          const refOpts = { format: 'rgb565' as const, useSqrt } as GifQuantizeOptions;
          expect(q.quantize(pattern, 32, { format: 'rgb565', useSqrt })).toEqual(
            quantize(pattern, 32, refOpts),
          );
          expect(q.quantize(pattern, 256, { format: 'rgb565', useSqrt })).toEqual(
            quantize(pattern, 256, refOpts),
          );
        }

        // Equal-error merges & heap tie-breaking: evenly spaced grid with identical counts
        const grid: [number, number, number, number][] = [];
        for (let r = 0; r <= 255; r += 64) {
          for (let g = 0; g <= 255; g += 64) {
            for (let b = 0; b <= 255; b += 64) {
              grid.push([r, g, b, 255]);
            }
          }
        }
        const equalGrid = makeColorListRgba(grid, 4);
        for (const maxColors of [2, 5, 16, 32, 64] as const) {
          expect(q.quantize(equalGrid, maxColors, { format: 'rgb565' })).toEqual(
            quantize(equalGrid, maxColors, { format: 'rgb565' }),
          );
        }

        // Mixed alpha dense random noise triggers lazy deletion + deep heap churn
        const denseMixed = makePatternRgba(64, 64, 0xdeadbeef, 'mixed');
        expect(q.quantize(denseMixed, 64, { format: 'rgba4444' })).toEqual(
          quantize(denseMixed, 64, { format: 'rgba4444' }),
        );
        // Force (maxColors^2 / maxbins) < 0.022 explicitly (16^2 / 3500 = 0.073, 4^2 / 3500 = 0.0046)
        expect(q.quantize(denseMixed, 4, { format: 'rgb565' })).toEqual(
          quantize(denseMixed, 4, { format: 'rgb565' }),
        );
      } finally {
        q.dispose();
      }
    },
  );

  it(
    'DEFECT-M7C6B-01 regression: preserves exact IEEE-754 nerr2 * (d * d) evaluation order on 3,000-bin RGB565 grid',
    { timeout: 15_000 },
    () => {
      // Deterministic construction (no PRNG): index i = 0..2999 mapped onto a 5-5-5 RGB grid:
      //   r = ((i >>> 10) & 0x1f) << 3
      //   g = ((i >>> 5)  & 0x1f) << 3
      //   b = (i          & 0x1f) << 3
      // Produces exactly 3,000 unique rgb565 bins (exact 0x03e0 mask).
      // - maxColors = 256: (256^2 / 3000 = 21.845 >= 0.022 -> useSqrt stays true). This exact
      //   grid reproduces the 28-entry palette divergence under (nerr2 * d) * d.
      // - maxColors = 4: (4^2 / 3000 = 0.00533 < 0.022 -> automatic useSqrt cutoff to false).
      const binCount = 3000;
      const borderBins = new Uint8ClampedArray(binCount * 4);
      const uniqueKeys = new Set<number>();
      for (let i = 0; i < binCount; i += 1) {
        const r = ((i >>> 10) & 0x1f) << 3;
        const g = ((i >>> 5) & 0x1f) << 3;
        const b = (i & 0x1f) << 3;
        const o = i * 4;
        borderBins[o] = r;
        borderBins[o + 1] = g;
        borderBins[o + 2] = b;
        borderBins[o + 3] = 255;
        uniqueKeys.add(((r << 8) & 0xf800) | ((g << 2) & 0x03e0) | (b >> 3));
      }
      expect(uniqueKeys.size).toBe(3000);

      const q = createSoaPnnQuantizer();
      const lut = createGifPaletteLutCache();
      try {
        for (const maxColors of [256, 4] as const) {
          const expectedPalette = quantize(borderBins, maxColors, { format: 'rgb565' });
          const actualPalette = q.quantize(borderBins, maxColors, { format: 'rgb565' });

          // 1. Palette length, 2. ordering, 3. every RGB entry
          expect(actualPalette.length).toBe(expectedPalette.length);
          expect(actualPalette).toEqual(expectedPalette);

          // 4. Quantized pixel indices (exact match vs gifenc applyPalette)
          const expectedIndices = applyPalette(borderBins, expectedPalette, 'rgb565');
          const actualIndices = applyPaletteFastExact(borderBins, actualPalette, 'rgb565', lut);
          expect(actualIndices).toEqual(expectedIndices);
        }
      } finally {
        q.dispose();
      }
    },
  );

  it('supports Uint8Array and unaligned subarrays without mutating caller memory', () => {
    const q = createSoaPnnQuantizer();
    try {
      const src = makePatternRgba(24, 24, 9001, 'opaque');
      const u8 = new Uint8Array(src);
      expect(q.quantize(u8, 32, { format: 'rgb565' })).toEqual(
        quantize(u8, 32, { format: 'rgb565' }),
      );

      // Unaligned subarray at byteOffset = 1
      const backing = new Uint8Array(1 + src.byteLength);
      backing.fill(0xaa);
      backing.set(src, 1);
      const unaligned = new Uint8ClampedArray(backing.buffer, 1, src.byteLength);
      const snapshot = new Uint8Array(backing);
      expect(q.quantize(unaligned, 32, { format: 'rgb565' })).toEqual(
        quantize(src, 32, { format: 'rgb565' }),
      );
      expect(backing).toEqual(snapshot);
    } finally {
      q.dispose();
    }
  });
});

describe('M7C-6B: Memory lifecycle, reuse, concurrency, and input validation', () => {
  it('reuses internal buffers across frames and format switches with zero stale state', () => {
    const q = createSoaPnnQuantizer();
    try {
      const formats = ['rgb565', 'rgba4444', 'rgb444', 'rgb565'] as const;
      for (let i = 0; i < 20; i += 1) {
        const format = formats[i % formats.length]!;
        const frame = makePatternRgba(28, 20, 100 + i, format === 'rgba4444' ? 'mixed' : 'opaque');
        const maxColors = i % 3 === 0 ? 16 : i % 3 === 1 ? 64 : 256;
        expect(q.quantize(frame, maxColors, { format })).toEqual(
          quantize(frame, maxColors, { format }),
        );
      }

      // Immediately after a dense frame, a 1-color frame must yield only that single color
      const single = makeSolidRgba(12, 12, 34, 56, 255);
      expect(q.quantize(single, 256, { format: 'rgb565' })).toEqual([[12, 34, 56]]);
    } finally {
      q.dispose();
    }
  });

  it('keeps concurrent independent quantizer instances isolated and deterministic', () => {
    const q1 = createSoaPnnQuantizer();
    const q2 = createSoaPnnQuantizer();
    try {
      const f1 = makePatternRgba(32, 32, 11, 'opaque');
      const f2 = makePatternRgba(32, 32, 22, 'mixed');
      const p1a = q1.quantize(f1, 64, { format: 'rgb565' });
      const p2a = q2.quantize(f2, 32, { format: 'rgba4444' });
      const p1b = q1.quantize(f1, 64, { format: 'rgb565' });
      const p2b = q2.quantize(f2, 32, { format: 'rgba4444' });
      expect(p1a).toEqual(p1b);
      expect(p2a).toEqual(p2b);
      expect(p1a).toEqual(quantize(f1, 64, { format: 'rgb565' }));
      expect(p2a).toEqual(quantize(f2, 32, { format: 'rgba4444' }));
    } finally {
      q1.dispose();
      q2.dispose();
    }
  });

  it('enforces idempotent dispose() and rejects use-after-dispose', () => {
    const q = createSoaPnnQuantizer();
    expect(q.isDisposed()).toBe(false);
    const frame = makeSolidRgba(8, 10, 20, 30);
    expect(q.quantize(frame, 4)).toEqual([[10, 20, 30]]);

    q.dispose();
    expect(q.isDisposed()).toBe(true);
    expect(() => q.dispose()).not.toThrow();
    expect(() => q.quantize(frame, 4)).toThrow(/disposed/i);
  });

  it('validates invalid, detached, unaligned-length, and non-positive maxColors inputs', () => {
    const q = createSoaPnnQuantizer();
    try {
      expect(() => q.quantize(null as unknown as Uint8Array, 16)).toThrow(/expected RGBA/i);
      expect(() => q.quantize(new Uint16Array(8) as unknown as Uint8Array, 16)).toThrow(
        /expected RGBA/i,
      );
      expect(() => q.quantize(new Uint8ClampedArray(6), 16)).toThrow(/multiple of 4/i);
      expect(() => q.quantize(new Uint8ClampedArray(16), 0)).toThrow(/positive integer/i);
      expect(() => q.quantize(new Uint8ClampedArray(16), -4)).toThrow(/positive integer/i);
      expect(() => q.quantize(new Uint8ClampedArray(16), 12.5)).toThrow(/positive integer/i);
      expect(() =>
        q.quantize(new Uint8ClampedArray(16), 16, {
          format: 'hsv' as unknown as 'rgb565',
        }),
      ).toThrow(/unsupported format/i);

      const detached = new Uint8ClampedArray(16);
      structuredClone(detached.buffer, { transfer: [detached.buffer] });
      expect(() => q.quantize(detached, 16)).toThrow(/detached/i);
    } finally {
      q.dispose();
    }
  });
});

describe('M7C-6B: GIF worker runtime integration & H1/H2/H3/H7 parity regressions', () => {
  it('produces byte-identical GIF89a output vs raw gifenc@1.0.3 across opaque, guaranteedOpaque, transparent, high-color, and duplicate runs', () => {
    const fA = makeHighBinFrame(48, 48, 1001);
    const fB = makeHighBinFrame(48, 48, 2002);
    const fA1px = new Uint8ClampedArray(fA);
    fA1px[8] = (fA1px[8]! + 19) & 0xff;

    const opaqueSeq = [
      { rgba: fA, delayMs: 60 },
      { rgba: fA, delayMs: 70 }, // H7 consecutive duplicate
      { rgba: fB, delayMs: 60 },
      { rgba: fA1px, delayMs: 70 }, // 1-px diff must not reuse
      { rgba: fA1px, delayMs: 80 },
    ];

    const refOpaque = encodeRawGifencReference(opaqueSeq, 48, 48, { loopRepeatCount: 0 });
    expect(encodeViaRuntime(opaqueSeq, 48, 48, { loopRepeatCount: 0 })).toEqual(refOpaque);
    expect(
      encodeViaRuntime(
        opaqueSeq.map((f) => ({ ...f, guaranteedOpaque: true })),
        48,
        48,
        { loopRepeatCount: 0 },
      ),
    ).toEqual(refOpaque);

    // repeat = -1 (no NETSCAPE2.0)
    expect(encodeViaRuntime(opaqueSeq, 48, 48, { loopRepeatCount: -1 })).toEqual(
      encodeRawGifencReference(opaqueSeq, 48, 48, { loopRepeatCount: -1 }),
    );

    // Transparent RGBA4444 job with mixed alpha + duplicate frame
    const tA = makePatternRgba(32, 32, 555, 'mixed');
    const tB = makePatternRgba(32, 32, 666, 'mixed');
    const tSeq = [
      { rgba: tA, delayMs: 60 },
      { rgba: tA, delayMs: 70 },
      { rgba: tB, delayMs: 60 },
    ];
    expect(
      encodeViaRuntime(
        tSeq.map((f) => ({ ...f, guaranteedOpaque: true })),
        32,
        32,
        { transparentBackground: true },
      ),
    ).toEqual(encodeRawGifencReference(tSeq, 32, 32, { transparentBackground: true }));
  });

  it('releases quantizer cleanly across CANCEL, ERROR, reset(), and subsequent restarted jobs', () => {
    const f = makePatternRgba(16, 16, 777, 'opaque');
    const responses: GifWorkerResponse[] = [];
    const rt = createGifWorkerRuntime({ postResponse: (m) => responses.push(m) });

    // 1. Out-of-order frame error triggers cleanup
    rt.handleMessage({
      type: 'INIT',
      jobId: 1,
      widthPx: 16,
      heightPx: 16,
      totalFrames: 2,
      maxColors: 32,
      transparentBackground: false,
      backgroundHexColor: '#07080B',
      loopRepeatCount: 0,
    });
    expect(rt.isActive()).toBe(true);
    rt.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 1,
      frameIndex: 1,
      delayMs: 60,
      stage: 'EMPTY',
      rgbaBuffer: new Uint8ClampedArray(f).buffer,
    });
    expect(rt.isActive()).toBe(false);
    expect(responses.at(-1)).toMatchObject({ type: 'ERROR', jobId: 1, code: 'INVALID_MESSAGE' });

    // 2. byteLength mismatch error triggers cleanup
    rt.handleMessage({
      type: 'INIT',
      jobId: 2,
      widthPx: 16,
      heightPx: 16,
      totalFrames: 1,
      maxColors: 32,
      transparentBackground: false,
      backgroundHexColor: '#07080B',
      loopRepeatCount: 0,
    });
    rt.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 2,
      frameIndex: 0,
      delayMs: 60,
      stage: 'EMPTY',
      rgbaBuffer: new ArrayBuffer(16),
    });
    expect(rt.isActive()).toBe(false);
    expect(responses.at(-1)).toMatchObject({ type: 'ERROR', jobId: 2, code: 'INVALID_MESSAGE' });

    // 3. Premature FINISH triggers cleanup
    rt.handleMessage({
      type: 'INIT',
      jobId: 3,
      widthPx: 16,
      heightPx: 16,
      totalFrames: 2,
      maxColors: 32,
      transparentBackground: false,
      backgroundHexColor: '#07080B',
      loopRepeatCount: 0,
    });
    rt.handleMessage({ type: 'FINISH', jobId: 3 });
    expect(rt.isActive()).toBe(false);
    expect(responses.at(-1)).toMatchObject({ type: 'ERROR', jobId: 3, code: 'ENCODING_FAILED' });

    // 4. CANCEL mid-job triggers cleanup
    rt.handleMessage({
      type: 'INIT',
      jobId: 4,
      widthPx: 16,
      heightPx: 16,
      totalFrames: 2,
      maxColors: 32,
      transparentBackground: false,
      backgroundHexColor: '#07080B',
      loopRepeatCount: 0,
    });
    rt.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 4,
      frameIndex: 0,
      delayMs: 60,
      stage: 'EMERGENCE',
      rgbaBuffer: new Uint8ClampedArray(f).buffer,
    });
    rt.handleMessage({ type: 'CANCEL', jobId: 4 });
    expect(rt.isActive()).toBe(false);
    expect(responses.at(-1)).toMatchObject({ type: 'CANCELLED', jobId: 4 });

    // 5. reset() clears active job and cancelledJobs cleanly
    rt.handleMessage({
      type: 'INIT',
      jobId: 5,
      widthPx: 16,
      heightPx: 16,
      totalFrames: 1,
      maxColors: 32,
      transparentBackground: false,
      backgroundHexColor: '#07080B',
      loopRepeatCount: 0,
    });
    expect(rt.isActive()).toBe(true);
    rt.reset();
    expect(rt.isActive()).toBe(false);

    // 6. Restarted jobId 6 completes with exact parity
    const out = encodeViaRuntime([{ rgba: f, delayMs: 60 }], 16, 16, { jobId: 6 });
    expect(out).toEqual(encodeRawGifencReference([{ rgba: f, delayMs: 60 }], 16, 16));
  });
});
