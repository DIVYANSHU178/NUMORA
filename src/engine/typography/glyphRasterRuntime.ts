import type { GlyphPreflightMetric } from '../../types/contracts';
import { ensureWorkerFontsLoaded } from './fontLoader';
import type { FontAssetFace } from './fontPresets';

export const FALLBACK_NOTDEF_CHAR = '\uFFFD';

export interface RasterizedGlyphCellData {
  readonly maskAlpha: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly inkMinX: number;
  readonly inkMinY: number;
  readonly inkWidth: number;
  readonly inkHeight: number;
}

export interface TransferredGlyphCell {
  readonly char: string;
  readonly width: number;
  readonly height: number;
  readonly inkMinX: number;
  readonly inkMinY: number;
  readonly inkWidth: number;
  readonly inkHeight: number;
  readonly maskBuffer: ArrayBuffer;
}

export type GlyphRasterWorkerRequest =
  | {
      readonly type: 'RASTERIZE_ATLAS_CELLS';
      readonly jobId: number;
      readonly graphemes: readonly string[];
      readonly cellSizePx: number;
      readonly fontFamily: string;
      readonly fontWeight: 400 | 600 | 700;
      readonly fontFaces?: readonly FontAssetFace[] | undefined;
    }
  | {
      readonly type: 'MEASURE_PREFLIGHT';
      readonly jobId: number;
      readonly graphemes: readonly string[];
      readonly fontFamily: string;
      readonly fontWeight: 400 | 600 | 700;
      readonly measurementFontPx: number;
      readonly fontFaces?: readonly FontAssetFace[] | undefined;
    }
  | {
      readonly type: 'CANCEL';
      readonly jobId: number;
    };

export type GlyphRasterWorkerResponse =
  | {
      readonly type: 'ATLAS_CELLS_COMPLETE';
      readonly jobId: number;
      readonly cells: readonly TransferredGlyphCell[];
      readonly rasterMs: number;
    }
  | {
      readonly type: 'PREFLIGHT_COMPLETE';
      readonly jobId: number;
      readonly metrics: readonly GlyphPreflightMetric[];
      readonly measureMs: number;
    }
  | {
      readonly type: 'CANCELLED';
      readonly jobId: number;
    }
  | {
      readonly type: 'ERROR';
      readonly jobId: number;
      readonly code: 'CANVAS_2D_UNAVAILABLE' | 'WORKER_FAILED';
      readonly message: string;
    };

export type Canvas2DRasterContextLike =
  CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface RasterWorkSurface {
  readonly width: number;
  readonly height: number;
  resize: (width: number, height: number) => void;
  readonly ctx: Canvas2DRasterContextLike;
  release: () => void;
}

export function formatTypographyCssFont(
  fontFamily: string,
  fontWeight: number,
  fontPx: number,
): string {
  const clean = fontFamily.trim();
  const safeWeight = Number.isFinite(fontWeight) ? Math.round(fontWeight) : 600;
  if (clean.includes(',') || clean.startsWith('"') || clean.startsWith("'")) {
    return `${safeWeight} ${fontPx}px ${clean}`;
  }
  return `${safeWeight} ${fontPx}px "${clean}", system-ui, sans-serif`;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

/**
 * Converts straight RGBA pixel data into a white monochrome alpha mask buffer (`cellWidth x cellHeight`).
 * Standard white glyphs retain exact straight alpha; colored pixels use perceptual luminance scaling.
 */
export function convertRgbaToMaskAlpha(rgba: Uint8ClampedArray | Uint8Array): Uint8Array {
  const pixelCount = Math.floor(rgba.length / 4);
  const mask = new Uint8Array(pixelCount);

  for (let i = 0; i < pixelCount; i += 1) {
    const base = i * 4;
    const r = rgba[base] ?? 0;
    const g = rgba[base + 1] ?? 0;
    const b = rgba[base + 2] ?? 0;
    const a = rgba[base + 3] ?? 0;
    if (a === 0) {
      mask[i] = 0;
      continue;
    }

    const isWhiteMask = Math.abs(r - g) <= 4 && Math.abs(g - b) <= 4 && r >= 250;
    if (isWhiteMask) {
      mask[i] = a;
    } else {
      const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      mask[i] = clampByte(luma * a);
    }
  }

  return mask;
}

export function scanMaskInkBounds(
  mask: Uint8Array,
  width: number,
  height: number,
  threshold = 0,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      if ((mask[rowOffset + x] ?? 0) > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Shared Canvas 2D cell rasterizer executing identically on either HTMLCanvasElement
 * (main-thread fallback) or OffscreenCanvas (dedicated worker).
 */
export function rasterizeSingleGlyphCell(params: {
  readonly surface: RasterWorkSurface;
  readonly char: string;
  readonly cellSizePx: number;
  readonly fontFamily: string;
  readonly fontWeight: 400 | 600 | 700;
}): RasterizedGlyphCellData {
  const { surface, char, cellSizePx, fontFamily, fontWeight } = params;
  const workSize = Math.max(64, cellSizePx * 2);
  surface.resize(workSize, workSize);
  const ctx = surface.ctx;

  const fitBoxSize = Math.max(8, cellSizePx - 4);
  const drawWithFontPx = (fontPx: number): Uint8Array => {
    ctx.clearRect(0, 0, workSize, workSize);
    ctx.font = formatTypographyCssFont(fontFamily, fontWeight, fontPx);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(char, workSize * 0.5, workSize * 0.5);
    const imageData = ctx.getImageData(0, 0, workSize, workSize);
    return convertRgbaToMaskAlpha(imageData.data);
  };

  const initialPx = Math.max(12, Math.round(cellSizePx * 0.84));
  let mask = drawWithFontPx(initialPx);
  let bounds = scanMaskInkBounds(mask, workSize, workSize, 0);

  if (bounds) {
    const inkW = bounds.maxX - bounds.minX + 1;
    const inkH = bounds.maxY - bounds.minY + 1;
    const maxDim = Math.max(inkW, inkH);
    if (maxDim > fitBoxSize || maxDim < fitBoxSize * 0.72) {
      const scaleFactor = fitBoxSize / Math.max(1, maxDim);
      const tunedPx = Math.max(8, Math.min(cellSizePx * 1.4, Math.floor(initialPx * scaleFactor)));
      if (Math.abs(tunedPx - initialPx) >= 2) {
        const tunedMask = drawWithFontPx(tunedPx);
        const tunedBounds = scanMaskInkBounds(tunedMask, workSize, workSize, 0);
        if (tunedBounds) {
          const tunedW = tunedBounds.maxX - tunedBounds.minX + 1;
          const tunedH = tunedBounds.maxY - tunedBounds.minY + 1;
          if (tunedW <= cellSizePx - 2 && tunedH <= cellSizePx - 2) {
            mask = tunedMask;
            bounds = tunedBounds;
          } else if (Math.max(tunedW, tunedH) > cellSizePx - 2) {
            const safetyPx = Math.max(
              6,
              Math.floor(tunedPx * ((fitBoxSize - 2) / Math.max(tunedW, tunedH))),
            );
            const safeMask = drawWithFontPx(safetyPx);
            const safeBounds = scanMaskInkBounds(safeMask, workSize, workSize, 0);
            if (safeBounds) {
              mask = safeMask;
              bounds = safeBounds;
            }
          }
        }
      }
    }
  }

  const cellMask = new Uint8Array(cellSizePx * cellSizePx);
  if (!bounds) {
    const fallbackMargin = Math.max(1, Math.floor(cellSizePx * 0.25));
    return {
      maskAlpha: cellMask,
      width: cellSizePx,
      height: cellSizePx,
      inkMinX: fallbackMargin,
      inkMinY: fallbackMargin,
      inkWidth: Math.max(1, cellSizePx - fallbackMargin * 2),
      inkHeight: Math.max(1, cellSizePx - fallbackMargin * 2),
    };
  }

  const rawInkW = bounds.maxX - bounds.minX + 1;
  const rawInkH = bounds.maxY - bounds.minY + 1;
  const copyW = Math.min(cellSizePx, rawInkW);
  const copyH = Math.min(cellSizePx, rawInkH);
  const srcStartX = bounds.minX + Math.floor((rawInkW - copyW) * 0.5);
  const srcStartY = bounds.minY + Math.floor((rawInkH - copyH) * 0.5);
  const dstStartX = Math.floor((cellSizePx - copyW) * 0.5);
  const dstStartY = Math.floor((cellSizePx - copyH) * 0.5);

  for (let y = 0; y < copyH; y += 1) {
    const srcY = srcStartY + y;
    const dstY = dstStartY + y;
    for (let x = 0; x < copyW; x += 1) {
      const srcX = srcStartX + x;
      const dstX = dstStartX + x;
      cellMask[dstY * cellSizePx + dstX] = mask[srcY * workSize + srcX] ?? 0;
    }
  }

  return {
    maskAlpha: cellMask,
    width: cellSizePx,
    height: cellSizePx,
    inkMinX: dstStartX,
    inkMinY: dstStartY,
    inkWidth: copyW,
    inkHeight: copyH,
  };
}

export function getInkSignatureWithContext(
  ctx: Canvas2DRasterContextLike,
  char: string,
  boxSize: number,
  fontDescriptor: string,
): { readonly hasInk: boolean; readonly signature: string; readonly inkPixelCount: number } {
  ctx.clearRect(0, 0, boxSize, boxSize);
  ctx.font = fontDescriptor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(char, boxSize * 0.5, boxSize * 0.5);

  const data = ctx.getImageData(0, 0, boxSize, boxSize).data;
  let inkPixels = 0;
  let sumX = 0;
  let sumY = 0;
  let hash = 2166136261;

  for (let y = 0; y < boxSize; y += 1) {
    for (let x = 0; x < boxSize; x += 1) {
      const a = data[(y * boxSize + x) * 4 + 3] ?? 0;
      if (a > 8) {
        inkPixels += 1;
        sumX += x;
        sumY += y;
      }
      hash ^= a;
      hash = Math.imul(hash, 16777619);
    }
  }

  return {
    hasInk: inkPixels > 0,
    signature: `${inkPixels}:${sumX}:${sumY}:${hash >>> 0}`,
    inkPixelCount: inkPixels,
  };
}

export function measureSinglePreflightGraphemeWithContext(params: {
  readonly ctx: Canvas2DRasterContextLike;
  readonly grapheme: string;
  readonly boxSize: number;
  readonly fontDescriptor: string;
  readonly measurementFontPx: number;
  readonly notdefSignature: string;
}): GlyphPreflightMetric {
  const { ctx, grapheme, boxSize, fontDescriptor, measurementFontPx, notdefSignature } = params;
  ctx.font = fontDescriptor;
  const metrics = ctx.measureText(grapheme);

  const bboxW =
    typeof metrics.actualBoundingBoxLeft === 'number' &&
    typeof metrics.actualBoundingBoxRight === 'number'
      ? metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
      : 0;
  const bboxH =
    typeof metrics.actualBoundingBoxAscent === 'number' &&
    typeof metrics.actualBoundingBoxDescent === 'number'
      ? metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent
      : 0;

  const ink = getInkSignatureWithContext(ctx, grapheme, boxSize, fontDescriptor);
  const matchesNotdef = grapheme !== FALLBACK_NOTDEF_CHAR && ink.signature === notdefSignature;

  if (!ink.hasInk || matchesNotdef) {
    return {
      char: grapheme,
      visualWidthPx: 0,
      visualHeightPx: 0,
      aspectRatio: 0,
      supported: false,
      inkMass: undefined,
    };
  }

  const fallbackAdvance = metrics.width > 0 ? metrics.width : measurementFontPx * 0.62;
  const visualWidthPx = bboxW > 0 ? bboxW : fallbackAdvance;
  const visualHeightPx = bboxH > 0 ? bboxH : measurementFontPx * 0.8;
  const aspectRatio =
    visualWidthPx > 0 && visualHeightPx > 0
      ? Math.min(3.5, Math.max(0.15, visualWidthPx / visualHeightPx))
      : 1.0;
  const tightBoxArea = visualWidthPx * visualHeightPx;
  const inkMass =
    Number.isFinite(visualWidthPx) &&
    Number.isFinite(visualHeightPx) &&
    Number.isFinite(tightBoxArea) &&
    Number.isFinite(ink.inkPixelCount) &&
    visualWidthPx > 0 &&
    visualHeightPx > 0 &&
    tightBoxArea > 0 &&
    ink.inkPixelCount >= 0
      ? Math.min(1, Math.max(0, ink.inkPixelCount / tightBoxArea))
      : undefined;

  return {
    char: grapheme,
    visualWidthPx,
    visualHeightPx,
    aspectRatio,
    supported: true,
    inkMass,
  };
}

export interface GlyphRasterWorkerRuntimeDeps {
  readonly postResponse: (message: GlyphRasterWorkerResponse, transfer?: Transferable[]) => void;
  readonly createSurface?: (width: number, height: number) => RasterWorkSurface | null;
  readonly yieldToEventLoop?: () => Promise<void>;
}

const defaultWorkerYield = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

function createDefaultOffscreenSurface(width: number, height: number): RasterWorkSurface | null {
  if (typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  return {
    get width() {
      return canvas.width;
    },
    get height() {
      return canvas.height;
    },
    resize(nextW: number, nextH: number) {
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
    },
    ctx,
    release() {
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

/**
 * Cooperative worker runtime executing OffscreenCanvas glyph rasterization and preflight
 * off the main thread so cold browser emoji/script initialization cannot trigger main-thread Long Tasks.
 */
export function createGlyphRasterWorkerRuntime(deps: GlyphRasterWorkerRuntimeDeps) {
  const createSurface = deps.createSurface ?? createDefaultOffscreenSurface;
  const yieldToEventLoop = deps.yieldToEventLoop ?? defaultWorkerYield;
  const cancelledJobs = new Set<number>();

  async function runAtlasJob(
    req: Extract<GlyphRasterWorkerRequest, { type: 'RASTERIZE_ATLAS_CELLS' }>,
  ): Promise<void> {
    const startMs = performance.now();
    await ensureWorkerFontsLoaded(req.fontFaces);
    if (cancelledJobs.has(req.jobId)) {
      deps.postResponse({ type: 'CANCELLED', jobId: req.jobId });
      cancelledJobs.delete(req.jobId);
      return;
    }
    const initialSize = Math.max(64, req.cellSizePx * 2);
    const surface = createSurface(initialSize, initialSize);
    if (!surface) {
      deps.postResponse({
        type: 'ERROR',
        jobId: req.jobId,
        code: 'CANVAS_2D_UNAVAILABLE',
        message: 'OffscreenCanvas 2D context is unavailable in GlyphRasterWorker.',
      });
      return;
    }

    const cells: TransferredGlyphCell[] = [];
    const transfers: Transferable[] = [];
    let chunkStart = performance.now();

    try {
      for (let i = 0; i < req.graphemes.length; i += 1) {
        if (cancelledJobs.has(req.jobId)) {
          deps.postResponse({ type: 'CANCELLED', jobId: req.jobId });
          return;
        }
        const char = req.graphemes[i]!;
        const cell = rasterizeSingleGlyphCell({
          surface,
          char,
          cellSizePx: req.cellSizePx,
          fontFamily: req.fontFamily,
          fontWeight: req.fontWeight,
        });
        const buffer = new ArrayBuffer(cell.maskAlpha.byteLength);
        new Uint8Array(buffer).set(cell.maskAlpha);
        cells.push({
          char,
          width: cell.width,
          height: cell.height,
          inkMinX: cell.inkMinX,
          inkMinY: cell.inkMinY,
          inkWidth: cell.inkWidth,
          inkHeight: cell.inkHeight,
          maskBuffer: buffer,
        });
        transfers.push(buffer);

        if (i + 1 < req.graphemes.length && performance.now() - chunkStart >= 5) {
          await yieldToEventLoop();
          chunkStart = performance.now();
        }
      }

      if (cancelledJobs.has(req.jobId)) {
        deps.postResponse({ type: 'CANCELLED', jobId: req.jobId });
        return;
      }

      deps.postResponse(
        {
          type: 'ATLAS_CELLS_COMPLETE',
          jobId: req.jobId,
          cells,
          rasterMs: Math.max(0, performance.now() - startMs),
        },
        transfers,
      );
    } catch (error) {
      deps.postResponse({
        type: 'ERROR',
        jobId: req.jobId,
        code: 'WORKER_FAILED',
        message: error instanceof Error ? error.message : 'Worker glyph rasterization failed.',
      });
    } finally {
      surface.release();
      cancelledJobs.delete(req.jobId);
    }
  }

  async function runPreflightJob(
    req: Extract<GlyphRasterWorkerRequest, { type: 'MEASURE_PREFLIGHT' }>,
  ): Promise<void> {
    const startMs = performance.now();
    await ensureWorkerFontsLoaded(req.fontFaces);
    if (cancelledJobs.has(req.jobId)) {
      deps.postResponse({ type: 'CANCELLED', jobId: req.jobId });
      cancelledJobs.delete(req.jobId);
      return;
    }
    const boxSize = Math.ceil(req.measurementFontPx * 2);
    const surface = createSurface(boxSize, boxSize);
    if (!surface) {
      deps.postResponse({
        type: 'ERROR',
        jobId: req.jobId,
        code: 'CANVAS_2D_UNAVAILABLE',
        message: 'OffscreenCanvas 2D context is unavailable for typography preflight.',
      });
      return;
    }

    const fontDescriptor = formatTypographyCssFont(
      req.fontFamily,
      req.fontWeight,
      req.measurementFontPx,
    );
    const metrics: GlyphPreflightMetric[] = [];
    let chunkStart = performance.now();

    try {
      const notdefSig = getInkSignatureWithContext(
        surface.ctx,
        FALLBACK_NOTDEF_CHAR,
        boxSize,
        fontDescriptor,
      ).signature;

      for (let i = 0; i < req.graphemes.length; i += 1) {
        if (cancelledJobs.has(req.jobId)) {
          deps.postResponse({ type: 'CANCELLED', jobId: req.jobId });
          return;
        }
        metrics.push(
          measureSinglePreflightGraphemeWithContext({
            ctx: surface.ctx,
            grapheme: req.graphemes[i]!,
            boxSize,
            fontDescriptor,
            measurementFontPx: req.measurementFontPx,
            notdefSignature: notdefSig,
          }),
        );
        if (i + 1 < req.graphemes.length && performance.now() - chunkStart >= 5) {
          await yieldToEventLoop();
          chunkStart = performance.now();
        }
      }

      if (cancelledJobs.has(req.jobId)) {
        deps.postResponse({ type: 'CANCELLED', jobId: req.jobId });
        return;
      }

      deps.postResponse({
        type: 'PREFLIGHT_COMPLETE',
        jobId: req.jobId,
        metrics,
        measureMs: Math.max(0, performance.now() - startMs),
      });
    } catch (error) {
      deps.postResponse({
        type: 'ERROR',
        jobId: req.jobId,
        code: 'WORKER_FAILED',
        message: error instanceof Error ? error.message : 'Worker typography preflight failed.',
      });
    } finally {
      surface.release();
      cancelledJobs.delete(req.jobId);
    }
  }

  return {
    handleMessage(request: GlyphRasterWorkerRequest): void {
      if (request.type === 'CANCEL') {
        cancelledJobs.add(request.jobId);
        return;
      }
      cancelledJobs.delete(request.jobId);
      if (request.type === 'RASTERIZE_ATLAS_CELLS') {
        void runAtlasJob(request);
      } else {
        void runPreflightJob(request);
      }
    },
  };
}
