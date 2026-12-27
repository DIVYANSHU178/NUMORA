import type { CharacterTarget, PortraitComposition, QualityTier } from '../../types/contracts';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  clampAnimationTimeMs,
} from '../animation/animationTimeline';
import type {
  AnimationControllerFramePayload,
  ParticleTrajectoryParams,
} from '../animation/animationTypes';
import { evaluateParticleStateAtTime } from '../animation/particleAnimation';
import type { BuiltGlyphAtlas } from '../typography/glyphAtlas';
import { formatAtlasCssFontDescriptor } from '../typography/glyphAtlas';
import {
  VIBRANCE_NEUTRAL,
  applyVibranceToRgbaInPlace,
  computeResidualVibrance,
  linearRgbToLuminance,
  normalizeVibrance,
  srgbNormToLinear,
} from '../image/colorMath';
import { applyDarkVisibilityToRgbaInPlace, computeDarkGlyphAlphaLift } from './darkGlyphVisibility';
import {
  BACKGROUND_RESIDUAL_DEFAULT,
  buildBlurredResidualCanvas,
  buildResidualDampedCanvas,
  normalizeBackgroundResidualStrength,
} from './backgroundResidual';
import {
  computeGlyphCanvasDrawGeometry,
  measureGlyphCanvasDrawMetrics,
} from './canvas2dGlyphMetrics';
import {
  buildCrispGlyphSamples,
  clampCameraZoom,
  computePortraitViewportTransform,
  type CrispGlyphSample,
} from './coordinates';
import {
  DEFAULT_PORTRAIT_CAMERA,
  DEFAULT_STUDIO_CANVAS_BACKGROUND,
  RendererError,
  parseHexBackgroundColor,
  type PortraitCameraState,
  type PortraitRendererMetrics,
  type PortraitViewportTransform,
  type RendererPipelineLifecycleStatus,
} from './rendererTypes';

export interface Canvas2DFallbackRendererOptions {
  readonly qualityTier?: QualityTier | undefined;
  readonly backgroundColor?: string | undefined;
  readonly backgroundResidualStrength?: number | undefined;
  readonly colorVibrance?: number | undefined;
  readonly fontFamily?: string | undefined;
  readonly fontWeight?: 400 | 600 | 700 | undefined;
  readonly camera?: PortraitCameraState | undefined;
  readonly attachResizeObserver?: boolean | undefined;
  readonly chunkSize?: number | undefined;
  readonly onMetricsChange?: ((metrics: PortraitRendererMetrics) => void) | undefined;
}

const DEFAULT_FALLBACK_CHUNK_SIZE = 3000;
export const MAX_CANVAS2D_ANIMATED_PARTICLES = 2500;
const SPATIAL_GRID_DIM = 16;

/**
 * Deterministically subsamples retained targets for live Canvas2D animation frames
 * to at most `maxParticles` (architectural 2,500 ceiling), preserving P0/P1/P2
 * priority order and stratifying across a 16x16 spatial grid.
 */
export function selectCanvas2DAnimatedTargetIndices(
  targets: readonly CharacterTarget[],
  maxParticles: number = MAX_CANVAS2D_ANIMATED_PARTICLES,
): Uint32Array {
  const count = targets.length;
  const limit = Math.max(0, Math.floor(maxParticles));
  if (count === 0 || limit === 0) {
    return new Uint32Array(0);
  }
  if (count <= limit) {
    const all = new Uint32Array(count);
    for (let i = 0; i < count; i += 1) {
      all[i] = i;
    }
    return all;
  }

  const buckets: [number[], number[], number[]] = [[], [], []];
  for (let i = 0; i < count; i += 1) {
    const p = targets[i]!.priority;
    const tier = p === 0 ? 0 : p === 1 ? 1 : 2;
    buckets[tier]!.push(i);
  }

  const selected: number[] = [];
  for (let tier = 0; tier < 3 && selected.length < limit; tier += 1) {
    const bucket = buckets[tier]!;
    if (bucket.length === 0) {
      continue;
    }
    const remaining = limit - selected.length;
    if (bucket.length <= remaining) {
      for (let i = 0; i < bucket.length; i += 1) {
        selected.push(bucket[i]!);
      }
      continue;
    }

    const totalBins = SPATIAL_GRID_DIM * SPATIAL_GRID_DIM;
    const bins: number[][] = Array.from({ length: totalBins }, () => []);
    for (let i = 0; i < bucket.length; i += 1) {
      const idx = bucket[i]!;
      const t = targets[idx]!;
      const bx = Math.max(
        0,
        Math.min(SPATIAL_GRID_DIM - 1, Math.floor((t.targetX + 1) * 0.5 * SPATIAL_GRID_DIM)),
      );
      const by = Math.max(
        0,
        Math.min(SPATIAL_GRID_DIM - 1, Math.floor((t.targetY + 1) * 0.5 * SPATIAL_GRID_DIM)),
      );
      bins[by * SPATIAL_GRID_DIM + bx]!.push(idx);
    }

    const activeBins = bins.filter((b) => b.length > 0);
    let offset = 0;
    while (selected.length < limit) {
      let progressed = false;
      for (let b = 0; b < activeBins.length && selected.length < limit; b += 1) {
        const bin = activeBins[b]!;
        if (offset < bin.length) {
          selected.push(bin[offset]!);
          progressed = true;
        }
      }
      if (!progressed) {
        break;
      }
      offset += 1;
    }
  }

  selected.sort((a, b) => a - b);
  return Uint32Array.from(selected);
}

/**
 * Honest CPU Canvas 2D fallback renderer engaged strictly when WebGL2 is unavailable
 * or cannot initialize cleanly. Never claims WebGL acceleration (`backend: 'canvas2d-fallback'`).
 */
export class Canvas2DFallbackPortraitRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private resizeObserver: ResizeObserver | null = null;
  private sourceCanvas: HTMLCanvasElement | null = null;
  private vibrancedSourceCanvas: HTMLCanvasElement | null = null;
  private vibrancedSourceValue = -1;
  private residualBlurredCanvas: HTMLCanvasElement | null = null;
  private residualDampedCanvas: HTMLCanvasElement | null = null;
  private residualDampedStrength = -1;
  private residualDampedVibrance = -1;
  private backgroundResidualStrength: number = BACKGROUND_RESIDUAL_DEFAULT;
  private colorVibrance: number = VIBRANCE_NEUTRAL;

  private qualityTier: QualityTier;
  private backgroundHex: string;
  private fontFamily: string;
  private fontWeight: 400 | 600 | 700;
  private camera: PortraitCameraState;
  private cssWidthPx = 640;
  private cssHeightPx = 640;
  private lastTransform: PortraitViewportTransform | null = null;

  private composition: PortraitComposition | null = null;
  private atlas: BuiltGlyphAtlas | null = null;
  private retainedTargets: readonly CharacterTarget[] = [];
  private retainedIndices: readonly number[] = [];
  private animatedSampleIndices: Uint32Array = new Uint32Array(0);
  private trajectories: readonly ParticleTrajectoryParams[] = [];
  private elapsedMs: number = CANONICAL_ANIMATION_DURATION_MS;
  private finishingIntensity = 0;
  private omittedTargetCount = 0;
  private crispGlyphSamples: readonly CrispGlyphSample[] = [];
  private maxGlyphSizeNorm = 0.026;

  private pipelineStatus: RendererPipelineLifecycleStatus = 'IDLE';
  private renderCount = 0;
  private lastRenderMs = 0;
  private errorMessage: string | null = null;
  private disposed = false;
  private renderToken = 0;
  private rafHandle: number | null = null;
  private readonly chunkSize: number;
  private readonly onMetricsChange: ((metrics: PortraitRendererMetrics) => void) | undefined;

  constructor(canvas: HTMLCanvasElement, options: Canvas2DFallbackRendererOptions = {}) {
    this.canvas = canvas;
    this.qualityTier = options.qualityTier ?? 'MEDIUM';
    this.backgroundHex = options.backgroundColor ?? '#07080B';
    this.backgroundResidualStrength = normalizeBackgroundResidualStrength(
      options.backgroundResidualStrength,
      BACKGROUND_RESIDUAL_DEFAULT,
    );
    this.colorVibrance = normalizeVibrance(options.colorVibrance, VIBRANCE_NEUTRAL);
    this.fontFamily =
      options.fontFamily ??
      'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    this.fontWeight = options.fontWeight ?? 600;
    this.camera = options.camera ?? DEFAULT_PORTRAIT_CAMERA;
    this.chunkSize = Math.max(250, options.chunkSize ?? DEFAULT_FALLBACK_CHUNK_SIZE);
    this.onMetricsChange = options.onMetricsChange;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new RendererError(
        'CANVAS_2D_UNAVAILABLE',
        'Canvas 2D fallback context is unavailable in this browser environment.',
      );
    }
    this.ctx = ctx;

    const rect = this.readCanvasCssDimensions();
    this.cssWidthPx = rect.width;
    this.cssHeightPx = rect.height;

    if (options.attachResizeObserver !== false && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        if (this.disposed) return;
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          this.resize(width, height);
        }
      });
      this.resizeObserver.observe(this.canvas);
    }

    this.resize(this.cssWidthPx, this.cssHeightPx);
  }

  private readCanvasCssDimensions(): { readonly width: number; readonly height: number } {
    const rect = this.canvas.getBoundingClientRect?.();
    const width =
      rect && rect.width > 0 ? rect.width : this.canvas.clientWidth || this.canvas.width || 640;
    const height =
      rect && rect.height > 0 ? rect.height : this.canvas.clientHeight || this.canvas.height || 640;
    return { width: Math.max(1, width), height: Math.max(1, height) };
  }

  setQualityTier(qualityTier: QualityTier): void {
    this.assertNotDisposed();
    if (this.qualityTier === qualityTier) return;
    this.qualityTier = qualityTier;
    this.resize(this.cssWidthPx, this.cssHeightPx);
  }

  setBackgroundColor(hexColor: string): void {
    this.assertNotDisposed();
    this.backgroundHex = hexColor;
    this.render();
  }

  setTypographyStyle(fontFamily: string, fontWeight: 400 | 600 | 700): void {
    this.assertNotDisposed();
    this.fontFamily = fontFamily;
    this.fontWeight = fontWeight;
    this.render();
  }

  setCamera(camera: Partial<PortraitCameraState>): void {
    this.assertNotDisposed();
    this.camera = {
      zoom: camera.zoom !== undefined ? clampCameraZoom(camera.zoom) : this.camera.zoom,
      panX:
        camera.panX !== undefined && Number.isFinite(camera.panX) ? camera.panX : this.camera.panX,
      panY:
        camera.panY !== undefined && Number.isFinite(camera.panY) ? camera.panY : this.camera.panY,
    };
    this.recomputeTransform();
    this.render();
  }

  setSourceTexture(sourceCanvas: HTMLCanvasElement | null): void {
    this.assertNotDisposed();
    if (this.sourceCanvas !== sourceCanvas) {
      this.releaseResidualCaches();
      this.releaseVibrancedSourceCache();
    }
    this.sourceCanvas = sourceCanvas;
    this.render();
  }

  /**
   * CF-05B: Updates live source-texture vibrance on cached CPU surfaces.
   * Neutral 1.0 reuses `sourceCanvas` directly with zero allocation.
   * Residual surface receives 50%-damped `1 + 0.5 * (v - 1)`.
   */
  setColorVibrance(vibrance: number): void {
    this.assertNotDisposed();
    const next = normalizeVibrance(vibrance, VIBRANCE_NEUTRAL);
    if (Math.abs(next - this.colorVibrance) < 1e-6) {
      return;
    }
    this.colorVibrance = next;
    this.releaseVibrancedSourceCache();
    this.releaseResidualDampedCache();
    this.render();
  }

  getColorVibrance(): number {
    return this.colorVibrance;
  }

  private releaseVibrancedSourceCache(): void {
    if (this.vibrancedSourceCanvas) {
      this.vibrancedSourceCanvas.width = 0;
      this.vibrancedSourceCanvas.height = 0;
      this.vibrancedSourceCanvas = null;
    }
    this.vibrancedSourceValue = -1;
  }

  private ensureVibrancedSourceCanvas(): HTMLCanvasElement | null {
    const src = this.sourceCanvas;
    if (!src || src.width <= 0 || src.height <= 0) {
      return null;
    }
    if (
      this.vibrancedSourceCanvas &&
      Math.abs(this.vibrancedSourceValue - this.colorVibrance) < 1e-6
    ) {
      return this.vibrancedSourceCanvas;
    }
    this.releaseVibrancedSourceCache();
    if (typeof document === 'undefined') {
      return src;
    }
    const copy = document.createElement('canvas');
    copy.width = src.width;
    copy.height = src.height;
    const copyCtx = copy.getContext('2d', { willReadFrequently: true });
    if (!copyCtx) {
      copy.width = 0;
      copy.height = 0;
      return src;
    }
    copyCtx.drawImage(src, 0, 0);
    const img = copyCtx.getImageData(0, 0, copy.width, copy.height);
    applyVibranceToRgbaInPlace(img.data, this.colorVibrance);
    // Phase 12B-4: apply bounded shadow-band RGB lift on the cached glyph source copy only
    // (runs even when vibrance === 1.0; original `this.sourceCanvas` for residual stays untouched).
    applyDarkVisibilityToRgbaInPlace(img.data);
    copyCtx.putImageData(img, 0, 0);
    this.vibrancedSourceCanvas = copy;
    this.vibrancedSourceValue = this.colorVibrance;
    return copy;
  }

  setBackgroundResidualStrength(strength: number): void {
    this.assertNotDisposed();
    const next = normalizeBackgroundResidualStrength(strength, BACKGROUND_RESIDUAL_DEFAULT);
    if (Math.abs(next - this.backgroundResidualStrength) < 1e-6) {
      return;
    }
    this.backgroundResidualStrength = next;
    this.releaseResidualDampedCache();
    this.render();
  }

  getBackgroundResidualStrength(): number {
    return this.backgroundResidualStrength;
  }

  private releaseResidualDampedCache(): void {
    if (this.residualDampedCanvas) {
      this.residualDampedCanvas.width = 0;
      this.residualDampedCanvas.height = 0;
      this.residualDampedCanvas = null;
    }
    this.residualDampedStrength = -1;
    this.residualDampedVibrance = -1;
  }

  private releaseResidualCaches(): void {
    this.releaseResidualDampedCache();
    if (this.residualBlurredCanvas) {
      this.residualBlurredCanvas.width = 0;
      this.residualBlurredCanvas.height = 0;
      this.residualBlurredCanvas = null;
    }
  }

  setCompositionAndAtlas(
    composition: PortraitComposition,
    builtAtlas: BuiltGlyphAtlas,
    options?: {
      readonly trajectories?: readonly ParticleTrajectoryParams[] | undefined;
      readonly elapsedMs?: number | undefined;
    },
  ): void {
    this.assertNotDisposed();
    this.composition = composition;
    this.atlas = builtAtlas;
    this.trajectories = options?.trajectories ?? [];
    this.elapsedMs =
      options?.elapsedMs !== undefined
        ? clampAnimationTimeMs(options.elapsedMs)
        : CANONICAL_ANIMATION_DURATION_MS;
    this.finishingIntensity = 0;
    this.fontFamily = builtAtlas.atlas.fontFamily;
    this.fontWeight =
      builtAtlas.atlas.fontWeight === 400 || builtAtlas.atlas.fontWeight === 700
        ? builtAtlas.atlas.fontWeight
        : 600;

    const omittedSet =
      builtAtlas.omittedGraphemes.length > 0 ? new Set(builtAtlas.omittedGraphemes) : null;
    const retained: CharacterTarget[] = [];
    const retainedIdx: number[] = [];
    let omittedCount = 0;
    let maxSize = 0;
    for (let i = 0; i < composition.targets.length; i += 1) {
      const target = composition.targets[i]!;
      if (!builtAtlas.atlas.entries.has(target.char)) {
        if (omittedSet?.has(target.char)) {
          omittedCount += 1;
          continue;
        }
        throw new RendererError(
          'INVALID_ATLAS',
          `Glyph "${target.char}" (index ${target.glyphIndex}) was missing from the compiled GlyphAtlas.`,
          { char: target.char, glyphIndex: target.glyphIndex },
        );
      }
      retained.push(target);
      retainedIdx.push(i);
      if (target.targetSize > maxSize) {
        maxSize = target.targetSize;
      }
    }
    this.retainedTargets = retained;
    this.retainedIndices = retainedIdx;
    this.animatedSampleIndices = selectCanvas2DAnimatedTargetIndices(
      retained,
      MAX_CANVAS2D_ANIMATED_PARTICLES,
    );
    this.omittedTargetCount = omittedCount;
    this.crispGlyphSamples = buildCrispGlyphSamples(retained, builtAtlas.atlas);
    this.maxGlyphSizeNorm = maxSize > 0 ? maxSize : 0.026;
    this.pipelineStatus = 'ACTIVE';
    this.errorMessage = null;
    this.recomputeTransform();
    this.render();
  }

  clearComposition(): void {
    this.assertNotDisposed();
    this.cancelPendingChunk();
    this.composition = null;
    this.atlas = null;
    this.retainedTargets = [];
    this.retainedIndices = [];
    this.animatedSampleIndices = new Uint32Array(0);
    this.trajectories = [];
    this.elapsedMs = CANONICAL_ANIMATION_DURATION_MS;
    this.finishingIntensity = 0;
    this.omittedTargetCount = 0;
    this.crispGlyphSamples = [];
    this.pipelineStatus = 'IDLE';
    this.errorMessage = null;
    this.recomputeTransform();
    this.render();
  }

  setAnimationFrame(
    frame: Pick<
      AnimationControllerFramePayload,
      'elapsedMs' | 'finishingIntensity' | 'finishingSweepOffset'
    >,
  ): void {
    if (this.disposed) {
      return;
    }
    this.elapsedMs = clampAnimationTimeMs(frame.elapsedMs);
    this.finishingIntensity = Number.isFinite(frame.finishingIntensity)
      ? Math.max(0, frame.finishingIntensity)
      : 0;
    this.render();
  }

  updateTrajectories(trajectories: readonly ParticleTrajectoryParams[]): void {
    this.assertNotDisposed();
    this.trajectories = trajectories;
    this.render();
  }

  resize(
    cssWidthPx: number,
    cssHeightPx: number,
    devicePixelRatio?: number,
  ): PortraitViewportTransform {
    this.assertNotDisposed();
    this.cssWidthPx = Math.max(1, Number.isFinite(cssWidthPx) ? cssWidthPx : 1);
    this.cssHeightPx = Math.max(1, Number.isFinite(cssHeightPx) ? cssHeightPx : 1);
    const transform = this.recomputeTransform(devicePixelRatio);

    if (
      this.canvas.width !== transform.backingWidthPx ||
      this.canvas.height !== transform.backingHeightPx
    ) {
      this.canvas.width = transform.backingWidthPx;
      this.canvas.height = transform.backingHeightPx;
    }
    this.render();
    return transform;
  }

  private recomputeTransform(overrideDpr?: number): PortraitViewportTransform {
    const rawDpr =
      overrideDpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const transform = computePortraitViewportTransform({
      widthNorm: this.composition?.widthNorm ?? 1,
      heightNorm: this.composition?.heightNorm ?? 1,
      cssWidthPx: this.cssWidthPx,
      cssHeightPx: this.cssHeightPx,
      rawDevicePixelRatio: rawDpr,
      qualityTier: this.qualityTier,
      camera: this.camera,
      atlasCellSizePx: this.atlas?.atlas.cellSizePx ?? 96,
      maxGlyphSizeNorm: this.maxGlyphSizeNorm,
      crispGlyphSamples: this.crispGlyphSamples,
    });
    this.lastTransform = transform;
    return transform;
  }

  private cancelPendingChunk(): void {
    if (this.rafHandle !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafHandle);
    }
    this.rafHandle = null;
  }

  render(): void {
    if (this.disposed) return;

    this.cancelPendingChunk();
    const token = ++this.renderToken;
    const startMs = performance.now();
    const transform = this.lastTransform ?? this.recomputeTransform();
    const ctx = this.ctx;

    const bg = parseHexBackgroundColor(this.backgroundHex) ?? DEFAULT_STUDIO_CANVAS_BACKGROUND;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgb(${Math.round(bg.r * 255)}, ${Math.round(bg.g * 255)}, ${Math.round(bg.b * 255)})`;
    ctx.fillRect(0, 0, transform.backingWidthPx, transform.backingHeightPx);

    // CF-04B: Draw cached softly blurred, highlight-damped residual beneath glyphs.
    if (
      this.backgroundResidualStrength > 0 &&
      this.sourceCanvas &&
      this.sourceCanvas.width > 0 &&
      this.sourceCanvas.height > 0
    ) {
      if (!this.residualBlurredCanvas) {
        this.residualBlurredCanvas = buildBlurredResidualCanvas(this.sourceCanvas);
      }
      const residualVibrance = computeResidualVibrance(this.colorVibrance);
      if (
        this.residualBlurredCanvas &&
        (!this.residualDampedCanvas ||
          Math.abs(this.residualDampedStrength - this.backgroundResidualStrength) >= 1e-6 ||
          Math.abs(this.residualDampedVibrance - residualVibrance) >= 1e-6)
      ) {
        this.releaseResidualDampedCache();
        this.residualDampedCanvas = buildResidualDampedCanvas(
          this.residualBlurredCanvas,
          this.backgroundResidualStrength,
          residualVibrance,
        );
        this.residualDampedStrength = this.backgroundResidualStrength;
        this.residualDampedVibrance = residualVibrance;
      }
      if (this.residualDampedCanvas) {
        const widthNorm = this.composition?.widthNorm ?? 1;
        const heightNorm = this.composition?.heightNorm ?? 1;
        const leftClip = -widthNorm * 0.5 * transform.scaleX + transform.offsetX;
        const rightClip = widthNorm * 0.5 * transform.scaleX + transform.offsetX;
        const topClip = heightNorm * 0.5 * transform.scaleY + transform.offsetY;
        const bottomClip = -heightNorm * 0.5 * transform.scaleY + transform.offsetY;
        const dstX = (leftClip * 0.5 + 0.5) * transform.backingWidthPx;
        const dstY = (0.5 - topClip * 0.5) * transform.backingHeightPx;
        const dstW = (rightClip * 0.5 + 0.5) * transform.backingWidthPx - dstX;
        const dstH = (0.5 - bottomClip * 0.5) * transform.backingHeightPx - dstY;
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.drawImage(this.residualDampedCanvas, dstX, dstY, dstW, dstH);
        ctx.restore();
      }
    }

    const targets = this.retainedTargets;
    if (targets.length === 0) {
      this.lastRenderMs = Math.max(0, performance.now() - startMs);
      this.renderCount += 1;
      this.emitMetrics();
      return;
    }

    const total = targets.length;
    const scalePx = transform.pixelsPerCanonical * transform.effectiveDpr;
    const hasTrajectories = this.trajectories.length > 0;
    const isAnimatedFrame = hasTrajectories && this.elapsedMs < CANONICAL_ANIMATION_DURATION_MS;
    const sampleIndices = isAnimatedFrame ? this.animatedSampleIndices : null;
    const drawCount = sampleIndices ? sampleIndices.length : total;
    let sourcePattern: CanvasPattern | null = null;
    let baseSourceMatrix: DOMMatrix | null = null;
    const glyphSourceCanvas = this.ensureVibrancedSourceCanvas();
    if (glyphSourceCanvas && glyphSourceCanvas.width > 0 && glyphSourceCanvas.height > 0) {
      sourcePattern = ctx.createPattern(glyphSourceCanvas, 'no-repeat');
      if (sourcePattern && typeof DOMMatrix !== 'undefined') {
        const widthNorm = this.composition?.widthNorm ?? 1;
        const heightNorm = this.composition?.heightNorm ?? 1;
        const leftClip = -widthNorm * 0.5 * transform.scaleX + transform.offsetX;
        const rightClip = widthNorm * 0.5 * transform.scaleX + transform.offsetX;
        const topClip = heightNorm * 0.5 * transform.scaleY + transform.offsetY;
        const bottomClip = -heightNorm * 0.5 * transform.scaleY + transform.offsetY;
        const sourceLeft = (leftClip * 0.5 + 0.5) * transform.backingWidthPx;
        const sourceRight = (rightClip * 0.5 + 0.5) * transform.backingWidthPx;
        const sourceTop = (0.5 - topClip * 0.5) * transform.backingHeightPx;
        const sourceBottom = (0.5 - bottomClip * 0.5) * transform.backingHeightPx;
        const sourceWidth = Math.max(1, glyphSourceCanvas.width);
        const sourceHeight = Math.max(1, glyphSourceCanvas.height);
        baseSourceMatrix = new DOMMatrix([
          (sourceRight - sourceLeft) / sourceWidth,
          0,
          0,
          (sourceBottom - sourceTop) / sourceHeight,
          sourceLeft,
          sourceTop,
        ]);
        sourcePattern.setTransform(baseSourceMatrix);
      }
    }
    const drawBatch = (startIndex: number, endIndex: number): void => {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let i = startIndex; i < endIndex; i += 1) {
        const retainedIdx = sampleIndices ? sampleIndices[i]! : i;
        const t = targets[retainedIdx]!;
        const sourceIdx = this.retainedIndices[retainedIdx] ?? retainedIdx;
        const traj =
          hasTrajectories && sourceIdx < this.trajectories.length
            ? this.trajectories[sourceIdx]
            : undefined;

        let x = t.targetX;
        let y = t.targetY;
        let size = t.targetSize;
        let rotation = t.targetRotation;
        let alpha = t.targetAlpha;
        let colorR = t.colorR;
        let colorG = t.colorG;
        let colorB = t.colorB;

        if (isAnimatedFrame && traj) {
          const evaluated = evaluateParticleStateAtTime(t, traj, this.elapsedMs, {
            enableFinishingGlow: this.finishingIntensity > 0,
          });
          x = evaluated.x;
          y = evaluated.y;
          size = evaluated.size;
          rotation = evaluated.rotation;
          alpha = evaluated.alpha;
          colorR = evaluated.colorR;
          colorG = evaluated.colorG;
          colorB = evaluated.colorB;
        }

        if (alpha <= 0.001 || size <= 0) {
          continue;
        }

        const clipX = x * transform.scaleX + transform.offsetX;
        const clipY = -y * transform.scaleY + transform.offsetY;
        const pxX = (clipX * 0.5 + 0.5) * transform.backingWidthPx;
        const pxY = (0.5 - clipY * 0.5) * transform.backingHeightPx;
        const drawMetrics = measureGlyphCanvasDrawMetrics(ctx, {
          char: t.char,
          fontFamily: this.fontFamily,
          fontWeight: this.fontWeight,
        });
        const { fontPx, yShiftPx } = computeGlyphCanvasDrawGeometry(drawMetrics, size * scalePx);

        if (sourcePattern) {
          ctx.save();
          ctx.translate(pxX, pxY);
          if (rotation !== 0) {
            ctx.rotate(rotation);
          }
          if (baseSourceMatrix && typeof DOMMatrix !== 'undefined') {
            const glyphInverse = new DOMMatrix()
              .rotate((-rotation * 180) / Math.PI)
              .translate(-pxX, -pxY);
            sourcePattern.setTransform(glyphInverse.multiply(baseSourceMatrix));
          }
          // Phase 12B-4: match WebGL2's pre-mask shadow-band alpha lift using Contract B linear luma
          // (avoids per-glyph canvas pixel readbacks while preserving antialiased text edges).
          const glyphLuma = linearRgbToLuminance(
            srgbNormToLinear(colorR),
            srgbNormToLinear(colorG),
            srgbNormToLinear(colorB),
          );
          const liftedAlpha = computeDarkGlyphAlphaLift(glyphLuma, alpha);
          ctx.globalAlpha = Math.max(0, Math.min(1, liftedAlpha));
          ctx.fillStyle = sourcePattern;
          ctx.font = formatAtlasCssFontDescriptor(this.fontFamily, this.fontWeight, fontPx);
          ctx.fillText(t.char, 0, yShiftPx);
          ctx.restore();
        } else {
          ctx.save();
          ctx.translate(pxX, pxY);
          if (rotation !== 0) {
            ctx.rotate(rotation);
          }
          ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
          ctx.fillStyle = `rgb(${Math.round(colorR * 255)}, ${Math.round(colorG * 255)}, ${Math.round(colorB * 255)})`;
          ctx.font = formatAtlasCssFontDescriptor(this.fontFamily, this.fontWeight, fontPx);
          ctx.fillText(t.char, 0, yShiftPx);
          ctx.restore();
        }
      }
    };

    const firstEnd = isAnimatedFrame ? drawCount : Math.min(drawCount, this.chunkSize);
    drawBatch(0, firstEnd);

    if (firstEnd >= drawCount || typeof requestAnimationFrame !== 'function') {
      if (firstEnd < drawCount) {
        drawBatch(firstEnd, drawCount);
      }
      this.lastRenderMs = Math.max(0, performance.now() - startMs);
      this.renderCount += 1;
      this.emitMetrics();
      return;
    }

    let cursor = firstEnd;
    const step = (): void => {
      if (this.disposed || token !== this.renderToken) {
        return;
      }
      const nextEnd = Math.min(drawCount, cursor + this.chunkSize);
      drawBatch(cursor, nextEnd);
      cursor = nextEnd;
      if (cursor < drawCount) {
        this.rafHandle = requestAnimationFrame(step);
      } else {
        this.rafHandle = null;
        this.lastRenderMs = Math.max(0, performance.now() - startMs);
        this.renderCount += 1;
        this.emitMetrics();
      }
    };

    this.rafHandle = requestAnimationFrame(step);
  }

  getMetrics(): PortraitRendererMetrics {
    const transform = this.lastTransform ?? this.recomputeTransform();
    const atlas = this.atlas?.atlas;
    return {
      backend: 'canvas2d-fallback',
      pipelineStatus: this.pipelineStatus,
      qualityTier: this.qualityTier,
      instanceCount: this.retainedTargets.length,
      omittedTargetCount: this.omittedTargetCount,
      omittedAtlasGraphemes: this.atlas?.omittedGraphemes ?? [],
      atlasCapacity: this.atlas?.maxSinglePageCapacity ?? 0,
      backingWidthPx: transform.backingWidthPx,
      backingHeightPx: transform.backingHeightPx,
      cssWidthPx: transform.cssWidthPx,
      cssHeightPx: transform.cssHeightPx,
      effectiveDpr: transform.effectiveDpr,
      crispZoomLimit: transform.crispZoomLimit,
      zoom: clampCameraZoom(this.camera.zoom),
      zoomExceedsCrispLimit: transform.zoomExceedsCrispLimit,
      atlasWidthPx: atlas?.textureWidth ?? 0,
      atlasHeightPx: atlas?.textureHeight ?? 0,
      atlasCellSizePx: atlas?.cellSizePx ?? 0,
      atlasMaxMipLevel: atlas?.maxMipLevel ?? 0,
      lastRenderMs: this.lastRenderMs,
      renderCount: this.renderCount,
      contextLossCount: 0,
      errorCode: null,
      errorMessage: this.errorMessage,
    };
  }

  private emitMetrics(): void {
    this.onMetricsChange?.(this.getMetrics());
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new RendererError(
        'DISPOSED',
        'Canvas2DFallbackPortraitRenderer method called after dispose().',
      );
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPendingChunk();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.composition = null;
    this.atlas = null;
    this.retainedTargets = [];
    this.crispGlyphSamples = [];
    this.releaseResidualCaches();
    this.releaseVibrancedSourceCache();
    this.sourceCanvas = null;
    this.pipelineStatus = 'DISPOSED';
  }
}
