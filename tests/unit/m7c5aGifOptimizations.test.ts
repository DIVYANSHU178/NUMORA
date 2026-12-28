import { describe, expect, it } from 'vitest';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import {
  GIF_PALETTE_LUT_SIZE,
  MAX_GIF_STREAM_CAPACITY_BYTES,
  MIN_GIF_STREAM_CAPACITY_BYTES,
  applyPaletteFastExact,
  areRgbaFramesEqual,
  computeInitialGifStreamCapacity,
  createGifPaletteLutCache,
} from '../../src/engine/export/gifPaletteMap';
import {
  createGifWorkerRuntime,
  validateGifWorkerRequest,
  type GifWorkerResponse,
} from '../../src/engine/export/gifWorkerRuntime';
import { compositeRgbaOverSolidBackground } from '../../src/engine/export/rasterEncoder';

function makeSolidOrPatternFrame(
  w: number,
  h: number,
  seed: number,
  alphaByte = 255,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 4;
      out[o] = (x * 13 + seed * 37) & 0xff;
      out[o + 1] = (y * 17 + seed * 53) & 0xff;
      out[o + 2] = ((x ^ y) * 29 + seed * 71) & 0xff;
      out[o + 3] = alphaByte;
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
    const buf = new Uint8ClampedArray(f.rgba).buffer;
    rt.handleMessage({
      type: 'ENCODE_FRAME',
      jobId,
      frameIndex: i,
      delayMs: f.delayMs,
      stage: 'FORMATION',
      rgbaBuffer: buf,
      ...(f.guaranteedOpaque !== undefined ? { guaranteedOpaque: f.guaranteedOpaque } : {}),
    });
  }
  rt.handleMessage({ type: 'FINISH', jobId });
  const complete = responses.find((r) => r.type === 'COMPLETE');
  if (!complete || complete.type !== 'COMPLETE') {
    throw new Error(`Expected COMPLETE response, got ${JSON.stringify(responses.at(-1))}`);
  }
  return new Uint8Array(complete.gifBuffer);
}

describe('M7C-5A H1: Safe opaque-frame compositing bypass', () => {
  it('validates optional guaranteedOpaque field strictly in protocol validator', () => {
    expect(
      validateGifWorkerRequest({
        type: 'ENCODE_FRAME',
        jobId: 1,
        frameIndex: 0,
        delayMs: 60,
        stage: 'EMPTY',
        rgbaBuffer: new ArrayBuffer(16),
        guaranteedOpaque: true,
      }).ok,
    ).toBe(true);

    expect(
      validateGifWorkerRequest({
        type: 'ENCODE_FRAME',
        jobId: 1,
        frameIndex: 0,
        delayMs: 60,
        stage: 'EMPTY',
        rgbaBuffer: new ArrayBuffer(16),
        guaranteedOpaque: 'yes',
      }).ok,
    ).toBe(false);
  });

  it('produces bit-identical output with guaranteedOpaque=true vs omitted on opaque frames and ignores flag on transparent jobs', () => {
    const f0 = makeSolidOrPatternFrame(24, 24, 1, 255);
    const f1 = makeSolidOrPatternFrame(24, 24, 2, 255);

    const refOpaque = encodeRawGifencReference(
      [
        { rgba: f0, delayMs: 60 },
        { rgba: f1, delayMs: 70 },
      ],
      24,
      24,
    );
    const outBypass = encodeViaRuntime(
      [
        { rgba: f0, delayMs: 60, guaranteedOpaque: true },
        { rgba: f1, delayMs: 70, guaranteedOpaque: true },
      ],
      24,
      24,
    );
    expect(outBypass).toEqual(refOpaque);

    // Partially transparent frame WITHOUT guarantee MUST still composite identically
    const semi = makeSolidOrPatternFrame(24, 24, 3, 128);
    const refSemi = encodeRawGifencReference([{ rgba: semi, delayMs: 70 }], 24, 24, {
      backgroundHexColor: '#112233',
    });
    const outSemi = encodeViaRuntime([{ rgba: semi, delayMs: 70 }], 24, 24, {
      backgroundHexColor: '#112233',
    });
    expect(outSemi).toEqual(refSemi);

    // Transparent job MUST ignore guaranteedOpaque: true and preserve alpha transparency
    const alphaFrame = makeSolidOrPatternFrame(24, 24, 4, 0);
    for (let i = 0; i < 12 * 24 * 4; i += 4) alphaFrame[i + 3] = 255;
    const refTrans = encodeRawGifencReference([{ rgba: alphaFrame, delayMs: 70 }], 24, 24, {
      transparentBackground: true,
    });
    const outTrans = encodeViaRuntime(
      [{ rgba: alphaFrame, delayMs: 70, guaranteedOpaque: true }],
      24,
      24,
      { transparentBackground: true },
    );
    expect(outTrans).toEqual(refTrans);
  });
});

describe('M7C-5A H2: Bounded GIF encoder stream initial capacity', () => {
  it('clamps to [256 KiB, 16 MiB], stays lean for 1-frame exports, and guards overflow/invalid inputs', () => {
    expect(computeInitialGifStreamCapacity(0, 100, 10)).toBe(MIN_GIF_STREAM_CAPACITY_BYTES);
    expect(computeInitialGifStreamCapacity(-10, 100, 10)).toBe(MIN_GIF_STREAM_CAPACITY_BYTES);
    expect(computeInitialGifStreamCapacity(Number.NaN, 100, 10)).toBe(
      MIN_GIF_STREAM_CAPACITY_BYTES,
    );
    expect(computeInitialGifStreamCapacity(16, 16, 1)).toBe(MIN_GIF_STREAM_CAPACITY_BYTES);
    expect(computeInitialGifStreamCapacity(1024, 1024, 1)).toBe(MIN_GIF_STREAM_CAPACITY_BYTES);

    // Real measured multi-frame sizes
    const cap360 = computeInitialGifStreamCapacity(360, 480, 98, false);
    expect(cap360).toBeGreaterThanOrEqual(4_072_964);
    expect(cap360).toBeLessThanOrEqual(MAX_GIF_STREAM_CAPACITY_BYTES);

    const cap360Trans = computeInitialGifStreamCapacity(360, 480, 98, true);
    expect(cap360Trans).toBeLessThan(cap360);
    expect(cap360Trans).toBeGreaterThanOrEqual(MIN_GIF_STREAM_CAPACITY_BYTES);

    expect(computeInitialGifStreamCapacity(768, 1024, 98, false)).toBe(
      MAX_GIF_STREAM_CAPACITY_BYTES,
    );
    expect(computeInitialGifStreamCapacity(1024, 1024, 98, false)).toBe(
      MAX_GIF_STREAM_CAPACITY_BYTES,
    );
    expect(computeInitialGifStreamCapacity(32_768, 32_768, 98, false)).toBe(
      MAX_GIF_STREAM_CAPACITY_BYTES,
    );
    expect(computeInitialGifStreamCapacity(Number.MAX_SAFE_INTEGER, 2, 2)).toBe(
      MAX_GIF_STREAM_CAPACITY_BYTES,
    );
  });
});

describe('M7C-5A H3: Exact reusable Int32Array palette lookup table', () => {
  it('matches gifenc@1.0.3 applyPalette bit-for-bit across rgb565 (0x03e0 mask), rgba4444, rgb444, and reused LUT palette swaps', () => {
    const lut = createGifPaletteLutCache();
    expect(lut.length).toBe(GIF_PALETTE_LUT_SIZE);

    // Craft green values that differ specifically between 0x03e0 (gifenc@1.0.3) and 0x07e0 masks!
    const fGreen = new Uint8ClampedArray(64 * 4);
    for (let i = 0; i < 64; i += 1) {
      fGreen[i * 4] = (i * 4) & 0xff;
      fGreen[i * 4 + 1] = (i * 4 + 32) & 0xff;
      fGreen[i * 4 + 2] = (255 - i * 4) & 0xff;
      fGreen[i * 4 + 3] = i % 3 === 0 ? 0 : i % 3 === 1 ? 140 : 255;
    }

    for (const format of ['rgb565', 'rgba4444', 'rgb444'] as const) {
      const pal1 = quantize(fGreen, 256, { format });
      expect(applyPaletteFastExact(fGreen, pal1, format, lut)).toEqual(
        applyPalette(fGreen, pal1, format),
      );

      // Reuse SAME LUT on a completely different frame & palette (verifies zero stale entries)
      const f2 = makeSolidOrPatternFrame(48, 32, 99, format === 'rgba4444' ? 180 : 255);
      const pal2 = quantize(f2, 32, { format });
      expect(applyPaletteFastExact(f2, pal2, format, lut)).toEqual(applyPalette(f2, pal2, format));
    }

    // Empty palette & max 256 palette checks
    expect(applyPaletteFastExact(fGreen, [], 'rgb565', lut)).toEqual(new Uint8Array(64));
    expect(() =>
      applyPaletteFastExact(
        fGreen,
        Array.from({ length: 257 }, () => [0, 0, 0] as const),
        'rgb565',
        lut,
      ),
    ).toThrow(/256/);

    // Detached buffer protection
    const detached = new Uint8ClampedArray(16);
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    expect(() => applyPaletteFastExact(detached, [[0, 0, 0]], 'rgb565', lut)).toThrow(/detached/i);

    // Unaligned subarray safety
    const backing = new Uint8Array(1 + 16 * 4);
    backing.fill(123);
    const unaligned = new Uint8ClampedArray(backing.buffer, 1, 16 * 4);
    const palU = quantize(new Uint8ClampedArray(unaligned), 8, { format: 'rgb565' });
    expect(applyPaletteFastExact(unaligned, palU, 'rgb565', lut)).toEqual(
      applyPalette(new Uint8ClampedArray(unaligned), palU, 'rgb565'),
    );
  });
});

describe('M7C-5A H7: Zero-loss exact consecutive duplicate frame reuse', () => {
  it('detects exact equality and rejects 1-pixel differences', () => {
    const a = makeSolidOrPatternFrame(16, 16, 5, 255);
    const b = new Uint8ClampedArray(a);
    expect(areRgbaFramesEqual(a, b)).toBe(true);
    b[b.length - 2] = (b[b.length - 2] ?? 0) ^ 1;
    expect(areRgbaFramesEqual(a, b)).toBe(false);
  });

  it('produces bit-identical GIF89a bytes across frame-0 dupes, static tails, non-consecutive dupes, 1-px diffs, transparency, and repeat=-1', () => {
    const fA = makeSolidOrPatternFrame(24, 24, 10, 255);
    const fB = makeSolidOrPatternFrame(24, 24, 20, 255);
    const fA1px = new Uint8ClampedArray(fA);
    fA1px[4] = (fA1px[4]! + 17) & 0xff; // 1-pixel change MUST NOT reuse!

    // Sequence exercises: frame 0->1 dupe, change to B, non-consecutive dupe A, 1px diff, long static tail
    const seq = [
      { rgba: fA, delayMs: 60 },
      { rgba: fA, delayMs: 70 },
      { rgba: fB, delayMs: 60 },
      { rgba: fA, delayMs: 70 },
      { rgba: fA1px, delayMs: 60 },
      { rgba: fA1px, delayMs: 70 },
      { rgba: fA1px, delayMs: 60 },
      { rgba: fA1px, delayMs: 70 },
      { rgba: fA1px, delayMs: 80 },
    ];

    // loopRepeatCount = 0 (with NETSCAPE2.0)
    expect(encodeViaRuntime(seq, 24, 24, { loopRepeatCount: 0 })).toEqual(
      encodeRawGifencReference(seq, 24, 24, { loopRepeatCount: 0 }),
    );
    // loopRepeatCount = -1 (without NETSCAPE2.0)
    expect(encodeViaRuntime(seq, 24, 24, { loopRepeatCount: -1 })).toEqual(
      encodeRawGifencReference(seq, 24, 24, { loopRepeatCount: -1 }),
    );

    // Transparent duplicate frames
    const tA = makeSolidOrPatternFrame(24, 24, 30, 0);
    for (let i = 0; i < 10 * 24 * 4; i += 4) tA[i + 3] = 255;
    const tB = makeSolidOrPatternFrame(24, 24, 40, 0);
    for (let i = 0; i < 14 * 24 * 4; i += 4) tB[i + 3] = 255;
    const tSeq = [
      { rgba: tA, delayMs: 60 },
      { rgba: tA, delayMs: 70 },
      { rgba: tB, delayMs: 60 },
      { rgba: tB, delayMs: 70 },
    ];
    expect(encodeViaRuntime(tSeq, 24, 24, { transparentBackground: true })).toEqual(
      encodeRawGifencReference(tSeq, 24, 24, { transparentBackground: true }),
    );
  });

  it('cancels cleanly mid-duplicate-run and restarts with exact parity', () => {
    const fA = makeSolidOrPatternFrame(16, 16, 77, 255);
    const responses: GifWorkerResponse[] = [];
    const rt = createGifWorkerRuntime({ postResponse: (m) => responses.push(m) });

    rt.handleMessage({
      type: 'INIT',
      jobId: 1,
      widthPx: 16,
      heightPx: 16,
      totalFrames: 4,
      maxColors: 32,
      transparentBackground: false,
      backgroundHexColor: '#07080B',
      loopRepeatCount: 0,
    });
    rt.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 1,
      frameIndex: 0,
      delayMs: 60,
      stage: 'EMERGENCE',
      rgbaBuffer: new Uint8ClampedArray(fA).buffer,
    });
    rt.handleMessage({
      type: 'ENCODE_FRAME',
      jobId: 1,
      frameIndex: 1,
      delayMs: 70,
      stage: 'EMERGENCE',
      rgbaBuffer: new Uint8ClampedArray(fA).buffer,
    });
    rt.handleMessage({ type: 'CANCEL', jobId: 1 });
    expect(rt.isActive()).toBe(false);
    expect(responses.at(-1)).toMatchObject({ type: 'CANCELLED', jobId: 1 });

    // Restart with new jobId must match reference cleanly
    const seq = [
      { rgba: fA, delayMs: 60 },
      { rgba: fA, delayMs: 70 },
    ];
    expect(encodeViaRuntime(seq, 16, 16, { jobId: 2 })).toEqual(
      encodeRawGifencReference(seq, 16, 16),
    );
  });
});
