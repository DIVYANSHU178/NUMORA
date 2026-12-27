import {
  QUALITY_TIER_PROFILES,
  type GlyphAtlas,
  type GlyphPreflightMetric,
  type GlyphUVEntry,
  type QualityTier,
  type TypographyMetricsPreflight,
} from '../../types/contracts';
import {
  GlyphRasterWorkerAbortedError,
  GlyphRasterWorkerUnavailableError,
  canUseOffscreenGlyphRasterWorker,
  rasterizeAtlasCellsOffscreen,
} from './glyphRasterClient';
import { ensureMainThreadFontsLoaded } from './fontLoader';
import { getFontAssetFacesForSelection } from './fontPresets';
import {
  convertRgbaToMaskAlpha,
  formatTypographyCssFont,
  rasterizeSingleGlyphCell,
  type RasterWorkSurface,
} from './glyphRasterRuntime';
import { segmentGraphemes } from './typographyPreflight';

export { convertRgbaToMaskAlpha };

export const MIN_ATLAS_CELL_SIZE_PX = 48 as const;
export const MIN_ATLAS_GUTTER_PX = 16 as const;
export const MAX_ATLAS_MIP_LEVEL = 3 as const;
export const DEFAULT_ATLAS_CHUNK_BUDGET_MS = 5 as const;

export type GlyphAtlasErrorCode =
  | 'ATLAS_CAPACITY_EXCEEDED'
  | 'CANVAS_2D_UNAVAILABLE'
  | 'INVALID_GLYPH_INPUT'
  | 'FONT_LOAD_FAILED'
  | 'ABORTED';

export class GlyphAtlasError extends Error {
  readonly code: GlyphAtlasErrorCode;
  readonly details: Readonly<Record<string, number | string | boolean>> | undefined;

  constructor(
    code: GlyphAtlasErrorCode,
    message: string,
    details?: Readonly<Record<string, number | string | boolean>>,
  ) {
    super(message);
    this.name = 'GlyphAtlasError';
    this.code = code;
    this.details = details;
  }
}

export interface AtlasLayoutSpec {
  readonly textureWidth: number;
  readonly textureHeight: number;
  readonly cellSizePx: number;
  readonly gutterPx: number;
  readonly stridePx: number;
  readonly columns: number;
  readonly capacity: number;
  readonly maxMipLevel: 0 | 1 | 2 | 3;
}

export interface AtlasMipLevel {
  readonly level: 0 | 1 | 2 | 3;
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface AtlasBuildPerformanceTelemetry {
  readonly yieldCount: number;
  readonly maxChunkMs: number;
  readonly totalMs: number;
  readonly workerRasterMs?: number | undefined;
  readonly usedOffscreenWorker?: boolean | undefined;
}

export interface BuiltGlyphAtlas {
  readonly atlas: GlyphAtlas;
  readonly mipLevels: readonly AtlasMipLevel[];
  readonly layout: AtlasLayoutSpec;
  readonly omittedGraphemes: readonly string[];
  readonly maxSinglePageCapacity: number;
  readonly telemetry?: AtlasBuildPerformanceTelemetry | undefined;
}

export interface RasterizedGlyphCell {
  readonly maskAlpha: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly inkMinX: number;
  readonly inkMinY: number;
  readonly inkWidth: number;
  readonly inkHeight: number;
}

export type PureGlyphRasterizer = (
  grapheme: string,
  cellSizePx: number,
  preflightMetric?: GlyphPreflightMetric,
) => RasterizedGlyphCell;

export interface BuildGlyphAtlasOptions {
  readonly fontFamily: string;
  readonly fontWeight: 400 | 600 | 700;
  readonly uniqueGraphemes: readonly string[];
  readonly qualityTier: QualityTier;
  readonly maxTextureSizePx?: number | undefined;
  readonly preferredCellSizePx?: number | undefined;
  readonly gutterPx?: number | undefined;
  readonly preflightMetrics?: TypographyMetricsPreflight | undefined;
  readonly strictCapacity?: boolean | undefined;
  readonly chunkBudgetMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

const IS_LITTLE_ENDIAN = (() => {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setUint32(0, 0x11223344, true);
  return new Uint8Array(buf)[0] === 0x44;
})();

function createWhiteTransparentRgba(pixelCount: number): Uint8Array {
  const bytes = new Uint8Array(pixelCount * 4);
  if (IS_LITTLE_ENDIAN && bytes.byteOffset % 4 === 0) {
    // R=255, G=255, B=255, A=0 in little-endian Uint32 => 0x00FFFFFF
    new Uint32Array(bytes.buffer, bytes.byteOffset, pixelCount).fill(0x00ffffff);
  } else {
    for (let i = 0; i < bytes.length; i += 4) {
      bytes[i] = 255;
      bytes[i + 1] = 255;
      bytes[i + 2] = 255;
      bytes[i + 3] = 0;
    }
  }
  return bytes;
}

function yieldMacroTask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new GlyphAtlasError('ABORTED', 'GlyphAtlas construction aborted.');
  }
}

export function formatAtlasCssFontDescriptor(
  fontFamily: string,
  fontWeight: number,
  fontPx: number,
): string {
  return formatTypographyCssFont(fontFamily, fontWeight, fontPx);
}

export function computeMaxSafeMipLevel(cellSizePx: number, gutterPx: number): 0 | 1 | 2 | 3 {
  let maxLevel: 0 | 1 | 2 | 3 = 0;
  for (let m = 1 as 1 | 2 | 3; m <= MAX_ATLAS_MIP_LEVEL; m = (m + 1) as 1 | 2 | 3) {
    const divisor = 1 << m;
    const mipGutter = Math.floor(gutterPx / divisor);
    const mipCell = Math.floor(cellSizePx / divisor);
    if (mipGutter < 2 || mipCell < 1) {
      break;
    }
    if (cellSizePx % divisor !== 0 || gutterPx % divisor !== 0) {
      break;
    }
    maxLevel = m;
  }
  return maxLevel;
}

export function computeMaxSinglePageCapacity(params: {
  readonly qualityTier: QualityTier;
  readonly maxTextureSizePx?: number | undefined;
  readonly gutterPx?: number | undefined;
}): {
  readonly textureSize: number;
  readonly gutterPx: number;
  readonly maxCapacity: number;
} {
  const profile = QUALITY_TIER_PROFILES[params.qualityTier];
  const deviceMax =
    params.maxTextureSizePx !== undefined && Number.isFinite(params.maxTextureSizePx)
      ? Math.max(0, Math.floor(params.maxTextureSizePx))
      : profile.atlasMaxSizePx;
  const textureSize = Math.min(profile.atlasMaxSizePx, deviceMax);
  const gutterPx = Math.max(
    MIN_ATLAS_GUTTER_PX,
    Math.floor(params.gutterPx ?? profile.atlasGutterPx),
  );
  const minStride = MIN_ATLAS_CELL_SIZE_PX + 2 * gutterPx;
  const minColumns = Math.floor(textureSize / minStride);
  return {
    textureSize,
    gutterPx,
    maxCapacity: Math.max(0, minColumns * minColumns),
  };
}

export function computeAtlasLayout(params: {
  readonly glyphCount: number;
  readonly qualityTier: QualityTier;
  readonly maxTextureSizePx?: number | undefined;
  readonly preferredCellSizePx?: number | undefined;
  readonly gutterPx?: number | undefined;
}): AtlasLayoutSpec {
  const profile = QUALITY_TIER_PROFILES[params.qualityTier];
  const { textureSize, gutterPx, maxCapacity } = computeMaxSinglePageCapacity(params);
  const preferredCell = Math.max(
    MIN_ATLAS_CELL_SIZE_PX,
    Math.floor(params.preferredCellSizePx ?? profile.glyphCellSizePx),
  );

  const candidatesSet = new Set<number>([preferredCell, 96, 80, 64, MIN_ATLAS_CELL_SIZE_PX]);
  const candidates = Array.from(candidatesSet)
    .filter((c) => c >= MIN_ATLAS_CELL_SIZE_PX && c <= preferredCell)
    .sort((a, b) => b - a);

  const requiredGlyphs = Math.max(1, params.glyphCount);

  for (const cellSizePx of candidates) {
    const stridePx = cellSizePx + 2 * gutterPx;
    const columns = Math.floor(textureSize / stridePx);
    const capacity = columns * columns;
    if (columns >= 1 && capacity >= requiredGlyphs) {
      return {
        textureWidth: textureSize,
        textureHeight: textureSize,
        cellSizePx,
        gutterPx,
        stridePx,
        columns,
        capacity,
        maxMipLevel: computeMaxSafeMipLevel(cellSizePx, gutterPx),
      };
    }
  }

  throw new GlyphAtlasError(
    'ATLAS_CAPACITY_EXCEEDED',
    `Single-page glyph atlas capacity (${maxCapacity}) exceeded by ${requiredGlyphs} unique graphemes at max texture ${textureSize}px (min cell ${MIN_ATLAS_CELL_SIZE_PX}px, gutter ${gutterPx}px).`,
    {
      requestedGlyphs: requiredGlyphs,
      maxCapacity,
      textureSize,
      minCellSizePx: MIN_ATLAS_CELL_SIZE_PX,
      gutterPx,
    },
  );
}

function extrudeCellGutter(
  rgba: Uint8Array,
  atlasWidth: number,
  cellOriginX: number,
  cellOriginY: number,
  innerSize: number,
  gutterSize: number,
): void {
  const stride = innerSize + 2 * gutterSize;
  const maxInner = innerSize - 1;

  for (let localY = 0; localY < stride; localY += 1) {
    const innerY = localY - gutterSize;
    const clampedInnerY = innerY < 0 ? 0 : innerY > maxInner ? maxInner : innerY;
    const srcY = cellOriginY + gutterSize + clampedInnerY;
    const dstY = cellOriginY + localY;

    for (let localX = 0; localX < stride; localX += 1) {
      const innerX = localX - gutterSize;
      if (innerX >= 0 && innerX < innerSize && innerY >= 0 && innerY < innerSize) {
        continue;
      }
      const clampedInnerX = innerX < 0 ? 0 : innerX > maxInner ? maxInner : innerX;
      const srcX = cellOriginX + gutterSize + clampedInnerX;
      const dstX = cellOriginX + localX;

      const srcIdx = (srcY * atlasWidth + srcX) * 4;
      const dstIdx = (dstY * atlasWidth + dstX) * 4;
      rgba[dstIdx] = 255;
      rgba[dstIdx + 1] = 255;
      rgba[dstIdx + 2] = 255;
      rgba[dstIdx + 3] = rgba[srcIdx + 3] ?? 0;
    }
  }
}

function downsampleSingleCellForMipLevel(params: {
  readonly idx: number;
  readonly prevLevel: AtlasMipLevel;
  readonly currData: Uint8Array;
  readonly currWidth: number;
  readonly layout: AtlasLayoutSpec;
  readonly targetLevel: 1 | 2 | 3;
}): void {
  const { idx, prevLevel, currData, currWidth, layout, targetLevel } = params;
  const prevDivisor = 1 << (targetLevel - 1);
  const currDivisor = 1 << targetLevel;

  const prevStride = Math.max(1, Math.floor(layout.stridePx / prevDivisor));
  const currStride = Math.max(1, Math.floor(layout.stridePx / currDivisor));
  const currInner = Math.max(1, Math.floor(layout.cellSizePx / currDivisor));
  const currGutter = Math.max(1, Math.floor(layout.gutterPx / currDivisor));
  const prevGutter = Math.max(1, Math.floor(layout.gutterPx / prevDivisor));
  const prevInner = Math.max(1, Math.floor(layout.cellSizePx / prevDivisor));

  const col = idx % layout.columns;
  const row = Math.floor(idx / layout.columns);

  const prevCellX = col * prevStride;
  const prevCellY = row * prevStride;
  const currCellX = col * currStride;
  const currCellY = row * currStride;

  for (let y = 0; y < currInner; y += 1) {
    const py0 = prevCellY + prevGutter + Math.min(prevInner - 1, y * 2);
    const py1 = prevCellY + prevGutter + Math.min(prevInner - 1, y * 2 + 1);
    const dstY = currCellY + currGutter + y;

    for (let x = 0; x < currInner; x += 1) {
      const px0 = prevCellX + prevGutter + Math.min(prevInner - 1, x * 2);
      const px1 = prevCellX + prevGutter + Math.min(prevInner - 1, x * 2 + 1);
      const dstX = currCellX + currGutter + x;

      const a00 = prevLevel.data[(py0 * prevLevel.width + px0) * 4 + 3] ?? 0;
      const a10 = prevLevel.data[(py0 * prevLevel.width + px1) * 4 + 3] ?? 0;
      const a01 = prevLevel.data[(py1 * prevLevel.width + px0) * 4 + 3] ?? 0;
      const a11 = prevLevel.data[(py1 * prevLevel.width + px1) * 4 + 3] ?? 0;

      const avgAlpha = (a00 + a10 + a01 + a11 + 2) >> 2;
      const dstIdx = (dstY * currWidth + dstX) * 4;
      currData[dstIdx] = 255;
      currData[dstIdx + 1] = 255;
      currData[dstIdx + 2] = 255;
      currData[dstIdx + 3] = avgAlpha;
    }
  }

  extrudeCellGutter(currData, currWidth, currCellX, currCellY, currInner, currGutter);
}

function downsampleAtlasLevelPerCell(
  prevLevel: AtlasMipLevel,
  layout: AtlasLayoutSpec,
  targetLevel: 1 | 2 | 3,
  glyphCount: number,
): AtlasMipLevel {
  const currWidth = Math.max(1, layout.textureWidth >> targetLevel);
  const currHeight = Math.max(1, layout.textureHeight >> targetLevel);
  const currData = createWhiteTransparentRgba(currWidth * currHeight);

  for (let idx = 0; idx < glyphCount; idx += 1) {
    downsampleSingleCellForMipLevel({
      idx,
      prevLevel,
      currData,
      currWidth,
      layout,
      targetLevel,
    });
  }

  return {
    level: targetLevel,
    width: currWidth,
    height: currHeight,
    data: currData,
  };
}

function prepareDeduplicatedAtlasPlan(options: BuildGlyphAtlasOptions): {
  readonly retainedList: readonly string[];
  readonly omittedGraphemes: readonly string[];
  readonly maxCapacity: number;
  readonly layout: AtlasLayoutSpec;
  readonly preflightMap: ReadonlyMap<string, GlyphPreflightMetric>;
} {
  const uniqueList: string[] = [];
  const seen = new Set<string>();
  for (const raw of options.uniqueGraphemes) {
    const segmented = segmentGraphemes(raw);
    const grapheme = segmented.length === 1 ? segmented[0]! : raw;
    if (!grapheme || seen.has(grapheme)) {
      continue;
    }
    seen.add(grapheme);
    uniqueList.push(grapheme);
  }

  if (uniqueList.length === 0) {
    throw new GlyphAtlasError(
      'INVALID_GLYPH_INPUT',
      'Cannot build GlyphAtlas from empty uniqueGraphemes list.',
    );
  }

  const { maxCapacity } = computeMaxSinglePageCapacity({
    qualityTier: options.qualityTier,
    maxTextureSizePx: options.maxTextureSizePx,
    gutterPx: options.gutterPx,
  });

  let retainedList = uniqueList;
  let omittedGraphemes: readonly string[] = [];
  if (uniqueList.length > maxCapacity && !options.strictCapacity && maxCapacity > 0) {
    retainedList = uniqueList.slice(0, maxCapacity);
    omittedGraphemes = uniqueList.slice(maxCapacity);
  }

  const layout = computeAtlasLayout({
    glyphCount: retainedList.length,
    qualityTier: options.qualityTier,
    maxTextureSizePx: options.maxTextureSizePx,
    preferredCellSizePx: options.preferredCellSizePx,
    gutterPx: options.gutterPx,
  });

  const preflightMap = new Map<string, GlyphPreflightMetric>();
  if (options.preflightMetrics) {
    for (const metric of options.preflightMetrics.metricsByGlyph) {
      preflightMap.set(metric.char, metric);
    }
  }

  return {
    retainedList,
    omittedGraphemes,
    maxCapacity,
    layout,
    preflightMap,
  };
}

function packGlyphCellIntoLevel0(params: {
  readonly idx: number;
  readonly char: string;
  readonly cellRaster: RasterizedGlyphCell;
  readonly layout: AtlasLayoutSpec;
  readonly level0Data: Uint8Array;
}): GlyphUVEntry {
  const { idx, char, cellRaster, layout, level0Data } = params;

  if (
    cellRaster.width !== layout.cellSizePx ||
    cellRaster.height !== layout.cellSizePx ||
    cellRaster.maskAlpha.length !== layout.cellSizePx * layout.cellSizePx
  ) {
    throw new GlyphAtlasError(
      'INVALID_GLYPH_INPUT',
      `Rasterized cell for "${char}" had dimensions ${cellRaster.width}x${cellRaster.height}; expected ${layout.cellSizePx}x${layout.cellSizePx}.`,
    );
  }

  const col = idx % layout.columns;
  const row = Math.floor(idx / layout.columns);
  const cellOriginX = col * layout.stridePx;
  const cellOriginY = row * layout.stridePx;

  for (let y = 0; y < layout.cellSizePx; y += 1) {
    const dstY = cellOriginY + layout.gutterPx + y;
    const srcRow = y * layout.cellSizePx;
    for (let x = 0; x < layout.cellSizePx; x += 1) {
      const dstX = cellOriginX + layout.gutterPx + x;
      const dstIdx = (dstY * layout.textureWidth + dstX) * 4;
      level0Data[dstIdx] = 255;
      level0Data[dstIdx + 1] = 255;
      level0Data[dstIdx + 2] = 255;
      level0Data[dstIdx + 3] = cellRaster.maskAlpha[srcRow + x] ?? 0;
    }
  }

  extrudeCellGutter(
    level0Data,
    layout.textureWidth,
    cellOriginX,
    cellOriginY,
    layout.cellSizePx,
    layout.gutterPx,
  );

  const bakedWidthPx = Math.max(1, Math.min(layout.cellSizePx, cellRaster.inkWidth));
  const bakedHeightPx = Math.max(1, Math.min(layout.cellSizePx, cellRaster.inkHeight));
  const inkOriginX = Math.max(0, Math.min(layout.cellSizePx - bakedWidthPx, cellRaster.inkMinX));
  const inkOriginY = Math.max(0, Math.min(layout.cellSizePx - bakedHeightPx, cellRaster.inkMinY));

  const texelX0 = cellOriginX + layout.gutterPx + inkOriginX;
  const texelY0 = cellOriginY + layout.gutterPx + inkOriginY;
  const texelX1 = texelX0 + bakedWidthPx;
  const texelY1 = texelY0 + bakedHeightPx;

  const aspectRatio = bakedWidthPx / bakedHeightPx;

  return {
    char,
    u0: texelX0 / layout.textureWidth,
    v0: texelY0 / layout.textureHeight,
    u1: texelX1 / layout.textureWidth,
    v1: texelY1 / layout.textureHeight,
    aspectRatio,
    bakedWidthPx,
    bakedHeightPx,
    offsetX: 0,
    offsetY: 0,
  };
}

/**
 * Synchronous pure single-page GlyphAtlas builder accepting any deterministic cell rasterizer.
 * Deterministically truncates overflow above single-page capacity unless `strictCapacity: true`.
 */
export function buildSinglePageGlyphAtlasWithRasterizer(
  options: BuildGlyphAtlasOptions,
  rasterizer: PureGlyphRasterizer,
): BuiltGlyphAtlas {
  const { retainedList, omittedGraphemes, maxCapacity, layout, preflightMap } =
    prepareDeduplicatedAtlasPlan(options);

  const level0Data = createWhiteTransparentRgba(layout.textureWidth * layout.textureHeight);
  const entries = new Map<string, GlyphUVEntry>();
  const indexedEntries: GlyphUVEntry[] = [];
  let maxGlyphAspectRatio = 0;

  for (let idx = 0; idx < retainedList.length; idx += 1) {
    const char = retainedList[idx]!;
    const cellRaster = rasterizer(char, layout.cellSizePx, preflightMap.get(char));
    const entry = packGlyphCellIntoLevel0({
      idx,
      char,
      cellRaster,
      layout,
      level0Data,
    });
    if (entry.aspectRatio > maxGlyphAspectRatio) {
      maxGlyphAspectRatio = entry.aspectRatio;
    }
    entries.set(char, entry);
    indexedEntries.push(entry);
  }

  const level0: AtlasMipLevel = {
    level: 0,
    width: layout.textureWidth,
    height: layout.textureHeight,
    data: level0Data,
  };

  const mipLevels: AtlasMipLevel[] = [level0];
  let prev = level0;
  for (let m = 1 as 1 | 2 | 3; m <= layout.maxMipLevel; m = (m + 1) as 1 | 2 | 3) {
    const next = downsampleAtlasLevelPerCell(prev, layout, m, retainedList.length);
    mipLevels.push(next);
    prev = next;
  }

  const atlas: GlyphAtlas = {
    fontFamily: options.fontFamily,
    fontWeight: options.fontWeight,
    textureWidth: layout.textureWidth,
    textureHeight: layout.textureHeight,
    cellSizePx: layout.cellSizePx,
    gutterPx: layout.gutterPx,
    maxMipLevel: layout.maxMipLevel,
    maxGlyphAspectRatio: maxGlyphAspectRatio > 0 ? maxGlyphAspectRatio : 1.0,
    entries,
    indexedEntries,
  };

  return {
    atlas,
    mipLevels,
    layout,
    omittedGraphemes,
    maxSinglePageCapacity: maxCapacity,
  };
}

/**
 * Cooperatively scheduled async single-page GlyphAtlas builder yielding across bounded
 * main-thread chunks (`setTimeout(0)`) to avoid >50ms long tasks while preserving determinism.
 */
export async function buildSinglePageGlyphAtlasWithRasterizerCooperative(
  options: BuildGlyphAtlasOptions,
  rasterizer: PureGlyphRasterizer,
  extraTelemetry?: { readonly workerRasterMs?: number; readonly usedOffscreenWorker?: boolean },
): Promise<BuiltGlyphAtlas> {
  const totalStart = performance.now();
  throwIfAborted(options.signal);

  const budgetMs =
    options.chunkBudgetMs !== undefined && Number.isFinite(options.chunkBudgetMs)
      ? Math.max(1, options.chunkBudgetMs)
      : DEFAULT_ATLAS_CHUNK_BUDGET_MS;

  const { retainedList, omittedGraphemes, maxCapacity, layout, preflightMap } =
    prepareDeduplicatedAtlasPlan(options);

  let yieldCount = 0;
  let maxChunkMs = 0;
  let chunkStart = performance.now();

  const maybeYield = async (): Promise<void> => {
    const elapsed = performance.now() - chunkStart;
    if (elapsed >= budgetMs) {
      if (elapsed > maxChunkMs) {
        maxChunkMs = elapsed;
      }
      yieldCount += 1;
      await yieldMacroTask();
      throwIfAborted(options.signal);
      chunkStart = performance.now();
    }
  };

  const level0Data = createWhiteTransparentRgba(layout.textureWidth * layout.textureHeight);
  await maybeYield();

  const entries = new Map<string, GlyphUVEntry>();
  const indexedEntries: GlyphUVEntry[] = [];
  let maxGlyphAspectRatio = 0;

  for (let idx = 0; idx < retainedList.length; idx += 1) {
    throwIfAborted(options.signal);
    const char = retainedList[idx]!;
    const cellRaster = rasterizer(char, layout.cellSizePx, preflightMap.get(char));
    const entry = packGlyphCellIntoLevel0({
      idx,
      char,
      cellRaster,
      layout,
      level0Data,
    });
    if (entry.aspectRatio > maxGlyphAspectRatio) {
      maxGlyphAspectRatio = entry.aspectRatio;
    }
    entries.set(char, entry);
    indexedEntries.push(entry);

    if (idx + 1 < retainedList.length) {
      await maybeYield();
    }
  }

  const level0: AtlasMipLevel = {
    level: 0,
    width: layout.textureWidth,
    height: layout.textureHeight,
    data: level0Data,
  };

  const mipLevels: AtlasMipLevel[] = [level0];
  let prev = level0;
  for (let m = 1 as 1 | 2 | 3; m <= layout.maxMipLevel; m = (m + 1) as 1 | 2 | 3) {
    throwIfAborted(options.signal);
    await maybeYield();
    const currWidth = Math.max(1, layout.textureWidth >> m);
    const currHeight = Math.max(1, layout.textureHeight >> m);
    const currData = createWhiteTransparentRgba(currWidth * currHeight);

    for (let idx = 0; idx < retainedList.length; idx += 1) {
      throwIfAborted(options.signal);
      downsampleSingleCellForMipLevel({
        idx,
        prevLevel: prev,
        currData,
        currWidth,
        layout,
        targetLevel: m,
      });
      if (idx + 1 < retainedList.length) {
        await maybeYield();
      }
    }

    const next: AtlasMipLevel = {
      level: m,
      width: currWidth,
      height: currHeight,
      data: currData,
    };
    mipLevels.push(next);
    prev = next;
  }

  const finalChunk = performance.now() - chunkStart;
  if (finalChunk > maxChunkMs) {
    maxChunkMs = finalChunk;
  }

  const atlas: GlyphAtlas = {
    fontFamily: options.fontFamily,
    fontWeight: options.fontWeight,
    textureWidth: layout.textureWidth,
    textureHeight: layout.textureHeight,
    cellSizePx: layout.cellSizePx,
    gutterPx: layout.gutterPx,
    maxMipLevel: layout.maxMipLevel,
    maxGlyphAspectRatio: maxGlyphAspectRatio > 0 ? maxGlyphAspectRatio : 1.0,
    entries,
    indexedEntries,
  };

  return {
    atlas,
    mipLevels,
    layout,
    omittedGraphemes,
    maxSinglePageCapacity: maxCapacity,
    telemetry: {
      yieldCount,
      maxChunkMs: Number(maxChunkMs.toFixed(2)),
      totalMs: Number((performance.now() - totalStart).toFixed(2)),
      ...(extraTelemetry?.workerRasterMs !== undefined
        ? { workerRasterMs: Number(extraTelemetry.workerRasterMs.toFixed(2)) }
        : {}),
      ...(extraTelemetry?.usedOffscreenWorker !== undefined
        ? { usedOffscreenWorker: extraTelemetry.usedOffscreenWorker }
        : {}),
    },
  };
}

function createCanvas2DGlyphRasterizer(
  fontFamily: string,
  fontWeight: 400 | 600 | 700,
): { rasterizer: PureGlyphRasterizer; dispose: () => void } {
  if (typeof document === 'undefined') {
    throw new GlyphAtlasError(
      'CANVAS_2D_UNAVAILABLE',
      'Canvas 2D glyph rasterization requires a browser document context.',
    );
  }

  const workCanvas = document.createElement('canvas');
  const ctx = workCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    workCanvas.width = 0;
    workCanvas.height = 0;
    throw new GlyphAtlasError(
      'CANVAS_2D_UNAVAILABLE',
      'Failed to acquire 2D rendering context for GlyphAtlas rasterization.',
    );
  }

  const surface: RasterWorkSurface = {
    get width() {
      return workCanvas.width;
    },
    get height() {
      return workCanvas.height;
    },
    resize(nextW: number, nextH: number) {
      if (workCanvas.width !== nextW || workCanvas.height !== nextH) {
        workCanvas.width = nextW;
        workCanvas.height = nextH;
      }
    },
    ctx,
    release() {
      workCanvas.width = 0;
      workCanvas.height = 0;
    },
  };

  return {
    rasterizer: (char, cellSizePx) =>
      rasterizeSingleGlyphCell({
        surface,
        char,
        cellSizePx,
        fontFamily,
        fontWeight,
      }),
    dispose: () => {
      surface.release();
    },
  };
}

/**
 * Awaits browser font readiness cleanly, rasterizes cells off the main thread via an
 * OffscreenCanvas Worker when supported (eliminating >50ms cold emoji main-thread stalls),
 * and packs/mipmaps the single-page GPU-ready GlyphAtlas cooperatively across bounded chunks.
 */
export async function buildSinglePageGlyphAtlas(
  options: BuildGlyphAtlasOptions,
): Promise<BuiltGlyphAtlas> {
  throwIfAborted(options.signal);

  try {
    await ensureMainThreadFontsLoaded(
      options.fontFamily,
      options.fontWeight,
      options.uniqueGraphemes.join(''),
    );
  } catch (error) {
    throw new GlyphAtlasError(
      'FONT_LOAD_FAILED',
      error instanceof Error ? error.message : 'Document FontFaceSet readiness rejected.',
    );
  }

  throwIfAborted(options.signal);

  const plan = prepareDeduplicatedAtlasPlan(options);
  const fontFaces = getFontAssetFacesForSelection(
    options.fontFamily,
    options.fontWeight,
    plan.retainedList.join(''),
  );

  if (canUseOffscreenGlyphRasterWorker()) {
    try {
      const workerResult = await rasterizeAtlasCellsOffscreen({
        graphemes: plan.retainedList,
        cellSizePx: plan.layout.cellSizePx,
        fontFamily: options.fontFamily,
        fontWeight: options.fontWeight,
        fontFaces,
        signal: options.signal,
      });
      throwIfAborted(options.signal);
      const workerBackedRasterizer: PureGlyphRasterizer = (char, cellSizePx) => {
        const cell = workerResult.cells.get(char);
        if (!cell) {
          throw new GlyphAtlasError(
            'INVALID_GLYPH_INPUT',
            `Worker rasterizer did not return cell for "${char}" (${cellSizePx}px).`,
          );
        }
        return cell;
      };
      return await buildSinglePageGlyphAtlasWithRasterizerCooperative(
        options,
        workerBackedRasterizer,
        {
          workerRasterMs: workerResult.workerRasterMs,
          usedOffscreenWorker: true,
        },
      );
    } catch (error) {
      if (error instanceof GlyphRasterWorkerAbortedError || options.signal?.aborted) {
        throw new GlyphAtlasError('ABORTED', 'GlyphAtlas construction aborted.');
      }
      if (!(error instanceof GlyphRasterWorkerUnavailableError)) {
        throw error;
      }
      // Fall through cleanly to main-thread Canvas 2D rasterizer if OffscreenCanvas is unavailable
    }
  }

  const { rasterizer, dispose } = createCanvas2DGlyphRasterizer(
    options.fontFamily,
    options.fontWeight,
  );
  try {
    return await buildSinglePageGlyphAtlasWithRasterizerCooperative(options, rasterizer, {
      usedOffscreenWorker: false,
    });
  } finally {
    dispose();
  }
}
