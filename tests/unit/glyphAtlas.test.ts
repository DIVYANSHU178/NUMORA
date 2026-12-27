import { describe, expect, it } from 'vitest';
import {
  GlyphAtlasError,
  MIN_ATLAS_CELL_SIZE_PX,
  MIN_ATLAS_GUTTER_PX,
  buildSinglePageGlyphAtlasWithRasterizer,
  buildSinglePageGlyphAtlasWithRasterizerCooperative,
  computeAtlasLayout,
  computeMaxSinglePageCapacity,
  convertRgbaToMaskAlpha,
  type PureGlyphRasterizer,
} from '../../src/engine/typography/glyphAtlas';

function makeRectRasterizer(
  specByChar?: Record<string, { wFrac: number; hFrac: number; alpha: number }>,
): PureGlyphRasterizer {
  return (char, cellSizePx) => {
    const spec = specByChar?.[char] ?? { wFrac: 0.5, hFrac: 0.75, alpha: 220 };
    const inkW = Math.max(2, Math.min(cellSizePx - 4, Math.round(cellSizePx * spec.wFrac)));
    const inkH = Math.max(2, Math.min(cellSizePx - 4, Math.round(cellSizePx * spec.hFrac)));
    const minX = Math.floor((cellSizePx - inkW) / 2);
    const minY = Math.floor((cellSizePx - inkH) / 2);
    const maskAlpha = new Uint8Array(cellSizePx * cellSizePx);
    for (let y = minY; y < minY + inkH; y += 1) {
      for (let x = minX; x < minX + inkW; x += 1) {
        maskAlpha[y * cellSizePx + x] = spec.alpha;
      }
    }
    return {
      maskAlpha,
      width: cellSizePx,
      height: cellSizePx,
      inkMinX: minX,
      inkMinY: minY,
      inkWidth: inkW,
      inkHeight: inkH,
    };
  };
}

describe('GlyphAtlas layout and pure single-page builder', () => {
  it('computes single-page layouts respecting tier max sizes, min cell 48px, gutter >= 16px, and mip level 3', () => {
    const low = computeAtlasLayout({ glyphCount: 60, qualityTier: 'LOW' });
    expect(low.textureWidth).toBe(1024);
    expect(low.textureHeight).toBe(1024);
    expect(low.cellSizePx).toBe(64);
    expect(low.gutterPx).toBe(MIN_ATLAS_GUTTER_PX);
    expect(low.maxMipLevel).toBe(3);
    expect(Math.floor(low.gutterPx / (1 << low.maxMipLevel))).toBeGreaterThanOrEqual(2);

    const highCompact = computeAtlasLayout({ glyphCount: 120, qualityTier: 'HIGH' });
    expect(highCompact.textureWidth).toBe(2048);
    expect(highCompact.cellSizePx).toBe(128);
    expect(highCompact.capacity).toBe(144);

    // 200 glyphs triggers controlled cell shrink on HIGH (2048px -> 96px -> 256 capacity)
    const highMediumDensity = computeAtlasLayout({ glyphCount: 200, qualityTier: 'HIGH' });
    expect(highMediumDensity.textureWidth).toBe(2048);
    expect(highMediumDensity.cellSizePx).toBe(96);
    expect(highMediumDensity.capacity).toBe(256);

    // 500 glyphs triggers minimum 48px cell on 2048px -> 25*25 = 625 capacity
    const highMaxDensity = computeAtlasLayout({ glyphCount: 500, qualityTier: 'HIGH' });
    expect(highMaxDensity.cellSizePx).toBe(MIN_ATLAS_CELL_SIZE_PX);
    expect(highMaxDensity.capacity).toBe(625);
  });

  it('throws typed ATLAS_CAPACITY_EXCEEDED when single-page capacity cannot fit unique graphemes', () => {
    expect(() =>
      computeAtlasLayout({ glyphCount: 700, qualityTier: 'HIGH', maxTextureSizePx: 2048 }),
    ).toThrowError(GlyphAtlasError);

    try {
      computeAtlasLayout({ glyphCount: 150, qualityTier: 'LOW', maxTextureSizePx: 1024 });
    } catch (error) {
      expect(error).toBeInstanceOf(GlyphAtlasError);
      expect((error as GlyphAtlasError).code).toBe('ATLAS_CAPACITY_EXCEEDED');
    }
  });

  it('throws INVALID_GLYPH_INPUT for empty uniqueGraphemes', () => {
    expect(() =>
      buildSinglePageGlyphAtlasWithRasterizer(
        {
          fontFamily: 'Inter',
          fontWeight: 600,
          uniqueGraphemes: [],
          qualityTier: 'MEDIUM',
        },
        makeRectRasterizer(),
      ),
    ).toThrowError(GlyphAtlasError);
  });

  it('converts standard white alpha and color emoji RGBA pixels into straight monochrome mask alphas', () => {
    const rgba = new Uint8ClampedArray([
      255,
      255,
      255,
      200, // white glyph pixel -> alpha 200
      255,
      0,
      0,
      255, // pure red emoji pixel -> luma 0.2126 -> round(54.2) = 54
      0,
      255,
      0,
      255, // pure green emoji pixel -> luma 0.7152 -> round(182.4) = 182
      0,
      0,
      0,
      0, // transparent -> 0
    ]);

    const mask = convertRgbaToMaskAlpha(rgba);
    expect(Array.from(mask)).toEqual([200, 54, 182, 0]);
  });

  it('builds isolated per-cell mipmaps 0..3 with gutter extrusion and zero cross-cell bleed', () => {
    // Cell 0 ('A') has full-bleed edge alpha 240; Cell 1 ('B') is sparse/low alpha 0 at border
    const fullBleedVsEmptyRasterizer: PureGlyphRasterizer = (char, cellSizePx) => {
      const maskAlpha = new Uint8Array(cellSizePx * cellSizePx);
      if (char === 'A') {
        maskAlpha.fill(240);
        return {
          maskAlpha,
          width: cellSizePx,
          height: cellSizePx,
          inkMinX: 0,
          inkMinY: 0,
          inkWidth: cellSizePx,
          inkHeight: cellSizePx,
        };
      }
      // 'B' has zero alpha everywhere at boundary, 180 only in tiny 4x4 center
      const mid = Math.floor(cellSizePx / 2);
      for (let y = mid - 2; y < mid + 2; y += 1) {
        for (let x = mid - 2; x < mid + 2; x += 1) {
          maskAlpha[y * cellSizePx + x] = 180;
        }
      }
      return {
        maskAlpha,
        width: cellSizePx,
        height: cellSizePx,
        inkMinX: mid - 2,
        inkMinY: mid - 2,
        inkWidth: 4,
        inkHeight: 4,
      };
    };

    const built = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Space Grotesk',
        fontWeight: 700,
        uniqueGraphemes: ['A', 'B'],
        qualityTier: 'LOW',
      },
      fullBleedVsEmptyRasterizer,
    );

    expect(built.atlas.maxMipLevel).toBe(3);
    expect(built.mipLevels).toHaveLength(4);
    expect(built.atlas.indexedEntries.map((e) => e.char)).toEqual(['A', 'B']);

    // Check every mip level 0..3:
    // 1) White RGB storage (255, 255, 255, a)
    // 2) Cell A's gutter extrudes alpha 240; Cell B's outer gutter and left-edge inner pixels remain 0 (NO bleed from A!)
    for (const mip of built.mipLevels) {
      const div = 1 << mip.level;
      const cellStride = built.layout.stridePx / div;
      const cellGutter = built.layout.gutterPx / div;

      // Cell A left gutter center pixel (row y = cellGutter + 1, col x = 0)
      const cellAGutterIdx = ((cellGutter + 1) * mip.width + 0) * 4;
      expect(mip.data[cellAGutterIdx]).toBe(255);
      expect(mip.data[cellAGutterIdx + 1]).toBe(255);
      expect(mip.data[cellAGutterIdx + 2]).toBe(255);
      expect(mip.data[cellAGutterIdx + 3]).toBe(240);

      // Cell B left gutter boundary (x = cellStride, y = cellGutter + 1) MUST be 0 (not bled from Cell A's right gutter of 240)
      const cellBLeftGutterIdx = ((cellGutter + 1) * mip.width + cellStride) * 4;
      expect(mip.data[cellBLeftGutterIdx + 3]).toBe(0);

      // Cell B left inner edge (x = cellStride + cellGutter, y = cellGutter + 1) MUST be 0
      const cellBLeftInnerIdx = ((cellGutter + 1) * mip.width + (cellStride + cellGutter)) * 4;
      expect(mip.data[cellBLeftInnerIdx + 3]).toBe(0);
    }
  });

  it('produces disjoint UVs, offsetX/offsetY=0, preserved grapheme clusters, and exact aspect parity', () => {
    const built = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: ['i', 'W', 'e\u0301', 'i'],
        qualityTier: 'MEDIUM',
      },
      makeRectRasterizer({
        i: { wFrac: 0.2, hFrac: 0.8, alpha: 255 },
        W: { wFrac: 0.85, hFrac: 0.75, alpha: 255 },
        'e\u0301': { wFrac: 0.55, hFrac: 0.85, alpha: 255 },
      }),
    );

    // Duplicate 'i' is deduplicated preserving index order
    expect(built.atlas.indexedEntries.map((e) => e.char)).toEqual(['i', 'W', 'e\u0301']);
    expect(built.atlas.entries.size).toBe(3);

    const iEntry = built.atlas.entries.get('i')!;
    const wEntry = built.atlas.entries.get('W')!;
    const eEntry = built.atlas.entries.get('e\u0301')!;

    expect(iEntry.offsetX).toBe(0);
    expect(iEntry.offsetY).toBe(0);
    expect(iEntry.aspectRatio).toBeCloseTo(iEntry.bakedWidthPx / iEntry.bakedHeightPx, 6);
    expect(wEntry.aspectRatio).toBeGreaterThan(iEntry.aspectRatio * 2);
    expect(eEntry.u0).toBeGreaterThan(wEntry.u1);

    for (const entry of built.atlas.indexedEntries) {
      expect(entry.u0).toBeGreaterThanOrEqual(0);
      expect(entry.v0).toBeGreaterThanOrEqual(0);
      expect(entry.u1).toBeLessThanOrEqual(1);
      expect(entry.v1).toBeLessThanOrEqual(1);
      expect(entry.u1).toBeGreaterThan(entry.u0);
      expect(entry.v1).toBeGreaterThan(entry.v0);
    }
  });

  it('F4-02: cooperative builder matches sync output deterministically, yields chunks, and aborts cleanly', async () => {
    const chars = Array.from({ length: 48 }, (_, i) => String.fromCodePoint(0x0041 + i));
    const syncBuilt = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: chars,
        qualityTier: 'MEDIUM',
      },
      makeRectRasterizer(),
    );

    const coopBuilt = await buildSinglePageGlyphAtlasWithRasterizerCooperative(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: chars,
        qualityTier: 'MEDIUM',
        chunkBudgetMs: 1,
      },
      makeRectRasterizer(),
    );

    expect(coopBuilt.atlas.indexedEntries).toEqual(syncBuilt.atlas.indexedEntries);
    expect(coopBuilt.mipLevels.length).toBe(syncBuilt.mipLevels.length);
    for (let m = 0; m < syncBuilt.mipLevels.length; m += 1) {
      expect(coopBuilt.mipLevels[m]!.data).toEqual(syncBuilt.mipLevels[m]!.data);
    }
    expect(coopBuilt.telemetry?.yieldCount).toBeGreaterThanOrEqual(1);

    const ac = new AbortController();
    ac.abort();
    await expect(
      buildSinglePageGlyphAtlasWithRasterizerCooperative(
        {
          fontFamily: 'Inter',
          fontWeight: 600,
          uniqueGraphemes: chars,
          qualityTier: 'MEDIUM',
          signal: ac.signal,
        },
        makeRectRasterizer(),
      ),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('F4-04: deterministically retains first capacity graphemes across overflow, repeats, combining marks, emoji, and tier upgrade', () => {
    const capLow = computeMaxSinglePageCapacity({ qualityTier: 'LOW' });
    expect(capLow.maxCapacity).toBe(144);

    // Exact capacity -> 0 omitted
    const chars144 = Array.from({ length: 144 }, (_, i) => String.fromCodePoint(0x0100 + i));
    const atCap = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: chars144,
        qualityTier: 'LOW',
      },
      makeRectRasterizer(),
    );
    expect(atCap.atlas.indexedEntries).toHaveLength(144);
    expect(atCap.omittedGraphemes).toEqual([]);

    // Capacity + 1 (145) -> retains first 144 deterministically and identifies omitted 1
    const chars145 = [...chars144, 'Ω'];
    const plusOne = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: chars145,
        qualityTier: 'LOW',
      },
      makeRectRasterizer(),
    );
    expect(plusOne.atlas.indexedEntries).toHaveLength(144);
    expect(plusOne.omittedGraphemes).toEqual(['Ω']);

    // 157 unique graphemes + repeats + combining marks + emoji (up to 500 chars total) on LOW -> HIGH rebuild
    const chars157 = [
      'e\u0301',
      '👨‍👩‍👧',
      ...Array.from({ length: 155 }, (_, i) => String.fromCodePoint(0x0200 + i)),
    ];
    const withRepeats = [...chars157, ...chars157.slice(0, 100)];
    const lowRun1 = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: withRepeats,
        qualityTier: 'LOW',
      },
      makeRectRasterizer(),
    );
    const lowRun2 = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: withRepeats,
        qualityTier: 'LOW',
      },
      makeRectRasterizer(),
    );
    expect(lowRun1.atlas.indexedEntries).toHaveLength(144);
    expect(lowRun1.omittedGraphemes).toHaveLength(13);
    expect(lowRun1.omittedGraphemes).toEqual(lowRun2.omittedGraphemes);
    expect(lowRun1.atlas.entries.has('e\u0301')).toBe(true);
    expect(lowRun1.atlas.entries.has('👨‍👩‍👧')).toBe(true);

    // Tier upgrade LOW -> HIGH retains all 157 without omission
    const highRun = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: chars157,
        qualityTier: 'HIGH',
      },
      makeRectRasterizer(),
    );
    expect(highRun.atlas.indexedEntries).toHaveLength(157);
    expect(highRun.omittedGraphemes).toEqual([]);
  });
});
