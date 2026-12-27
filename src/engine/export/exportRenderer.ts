import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import {
  FINISHING_SWEEP_AMPLITUDE,
  FINISHING_SWEEP_MIN_DIAG,
  FINISHING_SWEEP_SIGMA,
  clampAnimationTimeMs,
  computeFinishingIntensity,
  computeFinishingProgress,
  computeFinishingSweepOffset,
} from '../animation/animationTimeline';
import { evaluateParticleStateAtTime } from '../animation/particleAnimation';
import {
  VIBRANCE_NEUTRAL,
  applyVibranceToRgbaInPlace,
  computeResidualVibrance,
  linearRgbToLuminance,
  normalizeVibrance,
  srgbNormToLinear,
} from '../image/colorMath';
import {
  applyDarkVisibilityToRgbaInPlace,
  computeDarkGlyphAlphaLift,
} from '../renderer/darkGlyphVisibility';
import {
  BACKGROUND_RESIDUAL_DEFAULT,
  buildBlurredResidualCanvas,
  buildResidualDampedCanvas,
  createResidualShaderProgram,
  normalizeBackgroundResidualStrength,
  type CompiledResidualProgram,
} from '../renderer/backgroundResidual';
import {
  computeGlyphCanvasDrawGeometry,
  measureGlyphCanvasDrawMetrics,
} from '../renderer/canvas2dGlyphMetrics';
import { buildContractCBuffer, type BuiltContractCBuffer } from '../renderer/contractC';
import { computePortraitViewportTransform } from '../renderer/coordinates';
import { GPUInstanceBufferManager } from '../renderer/gpuInstanceBuffer';
import {
  DEFAULT_PORTRAIT_CAMERA,
  parseHexBackgroundColor,
  type PortraitViewportTransform,
  type RGBAColorFloat,
} from '../renderer/rendererTypes';
import { createPortraitShaderProgram, type CompiledPortraitProgram } from '../renderer/shaders';
import {
  prepareCroppedSourceTexture,
  type PreparedSourceTexture,
} from '../renderer/sourceTextureResource';
import {
  GlyphAtlasError,
  buildSinglePageGlyphAtlas,
  formatAtlasCssFontDescriptor,
  type BuiltGlyphAtlas,
} from '../typography/glyphAtlas';
import { ExportResourceRegistry } from './exportResources';
import {
  ExportError,
  type ExportBackgroundConfig,
  type ExportCompositionInput,
  type ExportRenderSurface,
  type ExportResourceTracker,
} from './exportTypes';

export interface ExportRendererOptions {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly background: ExportBackgroundConfig;
  readonly preferOffscreen?: boolean | undefined;
  readonly forceBackend?: 'webgl2' | 'canvas2d' | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly resourceRegistry?: ExportResourceRegistry | undefined;
}

export interface IsolatedExportSurfaceResult {
  readonly surface: ExportRenderSurface;
  readonly backend: 'webgl2' | 'canvas2d';
  readonly renderFrameToRgba: (elapsedMs?: number) => Promise<Uint8ClampedArray>;
  readonly getSurface: () => ExportRenderSurface;
  readonly getBackendStats: () => {
    readonly backend: 'webgl2' | 'canvas2d';
    readonly instanceCount: number;
    readonly omittedTargetCount: number;
    readonly atlasWidthPx: number;
    readonly atlasHeightPx: number;
    readonly contextLost: boolean;
  };
  readonly dispose: () => void;
}

/**
 * Vertically flips an uncompressed RGBA buffer from bottom-to-top WebGL order
 * into standard top-to-bottom raster scanline order without mutating input.
 */
export function flipRgbaRowsVertical(
  bottomToTop: Uint8Array | Uint8ClampedArray,
  widthPx: number,
  heightPx: number,
): Uint8ClampedArray {
  const rowStride = widthPx * 4;
  const expectedBytes = rowStride * heightPx;
  if (bottomToTop.byteLength !== expectedBytes) {
    throw new ExportError(
      'RENDER_FAILED',
      `RGBA buffer size mismatch: expected ${expectedBytes} bytes, got ${bottomToTop.byteLength}.`,
    );
  }
  const topToBottom = new Uint8ClampedArray(expectedBytes);
  for (let y = 0; y < heightPx; y += 1) {
    const srcOffset = (heightPx - 1 - y) * rowStride;
    const dstOffset = y * rowStride;
    topToBottom.set(bottomToTop.subarray(srcOffset, srcOffset + rowStride), dstOffset);
  }
  return topToBottom;
}

/**
 * Converts premultiplied WebGL RGBA channels back to straight RGBA cleanly in place.
 * Fully opaque pixels (alpha === 255) remain identical; zero-alpha pixels are zeroed.
 */
export function unpremultiplyRgbaInPlace(rgba: Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const alphaByte = rgba[i + 3] ?? 0;
    if (alphaByte === 0) {
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      continue;
    }
    if (alphaByte === 255) {
      continue;
    }
    const invAlpha = 255 / alphaByte;
    rgba[i] = Math.min(255, Math.round((rgba[i] ?? 0) * invAlpha));
    rgba[i + 1] = Math.min(255, Math.round((rgba[i + 1] ?? 0) * invAlpha));
    rgba[i + 2] = Math.min(255, Math.round((rgba[i + 2] ?? 0) * invAlpha));
  }
}

/**
 * Computes canonical export viewport transform using `fitCoverage = 1.0`
 * and zero studio camera pan/zoom distortion.
 */
export function computeExportViewportTransform(input: {
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly atlasCellSizePx?: number | undefined;
  readonly maxGlyphSizeNorm?: number | undefined;
  readonly maxViewportDims?: readonly [number, number] | undefined;
}): PortraitViewportTransform {
  return computePortraitViewportTransform({
    widthNorm: input.widthNorm,
    heightNorm: input.heightNorm,
    cssWidthPx: input.widthPx,
    cssHeightPx: input.heightPx,
    rawDevicePixelRatio: 1,
    qualityTier: 'HIGH',
    fitCoverage: 1,
    camera: DEFAULT_PORTRAIT_CAMERA,
    atlasCellSizePx: input.atlasCellSizePx ?? 96,
    maxGlyphSizeNorm: input.maxGlyphSizeNorm ?? 0.026,
    maxViewportDims: input.maxViewportDims,
  });
}

function resolveClearRgba(background: ExportBackgroundConfig): RGBAColorFloat {
  if (background.mode === 'transparent') {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  return parseHexBackgroundColor(background.hexColor);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ExportError('CANCELLED', 'Export rendering cancelled.');
  }
}

function createIsolatedSurfaceCanvas(
  widthPx: number,
  heightPx: number,
  preferOffscreen: boolean,
  tracker: ExportResourceTracker,
): {
  readonly surfaceType: 'html-canvas' | 'offscreen-canvas';
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
} {
  if (preferOffscreen && typeof OffscreenCanvas === 'function') {
    const offscreen = new OffscreenCanvas(widthPx, heightPx);
    tracker.registerCanvas(offscreen);
    return { surfaceType: 'offscreen-canvas', canvas: offscreen };
  }

  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const htmlCanvas = document.createElement('canvas');
    htmlCanvas.width = widthPx;
    htmlCanvas.height = heightPx;
    tracker.registerCanvas(htmlCanvas);
    return { surfaceType: 'html-canvas', canvas: htmlCanvas };
  }

  if (typeof OffscreenCanvas === 'function') {
    const offscreen = new OffscreenCanvas(widthPx, heightPx);
    tracker.registerCanvas(offscreen);
    return { surfaceType: 'offscreen-canvas', canvas: offscreen };
  }

  throw new ExportError(
    'CANVAS_CREATION_FAILED',
    'Neither DOM Canvas nor OffscreenCanvas is available for isolated export rendering.',
  );
}

function acquireIsolatedWebGL2Context(
  canvas: HTMLCanvasElement | OffscreenCanvas,
): WebGL2RenderingContext | null {
  const attrs: WebGLContextAttributes = {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  };
  try {
    const ctx = canvas.getContext('webgl2', attrs);
    if (!ctx) {
      return null;
    }
    return ctx as WebGL2RenderingContext;
  } catch {
    return null;
  }
}

function uploadExportAtlasTexture(
  gl: WebGL2RenderingContext,
  builtAtlas: BuiltGlyphAtlas,
  tracker: ExportResourceTracker,
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) {
    throw new ExportError(
      'CONTEXT_INITIALIZATION_FAILED',
      'Failed to allocate export WebGL texture.',
    );
  }
  tracker.registerWebGLTexture(gl, tex);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, builtAtlas.atlas.maxMipLevel);

  for (const mip of builtAtlas.mipLevels) {
    gl.texImage2D(
      gl.TEXTURE_2D,
      mip.level,
      gl.RGBA8,
      mip.width,
      mip.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      mip.data,
    );
  }

  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    builtAtlas.atlas.maxMipLevel > 0 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

function uploadExportSourceTexture(
  gl: WebGL2RenderingContext,
  resource: PreparedSourceTexture,
  tracker: ExportResourceTracker,
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) {
    throw new ExportError(
      'CONTEXT_INITIALIZATION_FAILED',
      'Failed to allocate export source texture.',
    );
  }
  tracker.registerWebGLTexture(gl, tex);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // Canonical portrait space uses +Y downward (v=0 at top, v=1 at bottom), matching unflipped canvas rows.
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, resource.canvas);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

function drawCanvas2DExportFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  surfaceWidth: number,
  surfaceHeight: number,
  background: ExportBackgroundConfig,
  compositionInput: ExportCompositionInput,
  builtAtlas: BuiltGlyphAtlas,
  contractC: BuiltContractCBuffer,
  transform: PortraitViewportTransform,
  elapsedMs: number,
  sourceCanvas: HTMLCanvasElement | null,
  dampedResidualCanvas: HTMLCanvasElement | null,
): Uint8ClampedArray {
  ctx.clearRect(0, 0, surfaceWidth, surfaceHeight);
  if (background.mode === 'solid') {
    ctx.fillStyle = background.hexColor;
    ctx.fillRect(0, 0, surfaceWidth, surfaceHeight);
    if (dampedResidualCanvas) {
      const widthNorm = compositionInput.composition.widthNorm;
      const heightNorm = compositionInput.composition.heightNorm;
      const leftClip = -widthNorm * 0.5 * transform.scaleX + transform.offsetX;
      const rightClip = widthNorm * 0.5 * transform.scaleX + transform.offsetX;
      const topClip = heightNorm * 0.5 * transform.scaleY + transform.offsetY;
      const bottomClip = -heightNorm * 0.5 * transform.scaleY + transform.offsetY;
      const dstX = (leftClip * 0.5 + 0.5) * surfaceWidth;
      const dstY = (0.5 - topClip * 0.5) * surfaceHeight;
      const dstW = (rightClip * 0.5 + 0.5) * surfaceWidth - dstX;
      const dstH = (0.5 - bottomClip * 0.5) * surfaceHeight - dstY;
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.drawImage(dampedResidualCanvas, dstX, dstY, dstW, dstH);
      ctx.restore();
    }
  }

  const safeElapsed = clampAnimationTimeMs(elapsedMs);
  const finishingProgress = computeFinishingProgress(safeElapsed);
  const finishingIntensity = computeFinishingIntensity(safeElapsed);
  const finishingSweepOffset =
    finishingIntensity > 0
      ? computeFinishingSweepOffset(finishingProgress)
      : FINISHING_SWEEP_MIN_DIAG;
  const trajectories = compositionInput.trajectories ?? [];
  const hasTrajectories = trajectories.length > 0 && safeElapsed < CANONICAL_ANIMATION_DURATION_MS;
  const fontFamily = builtAtlas.atlas.fontFamily;
  const fontWeight: 400 | 600 | 700 =
    builtAtlas.atlas.fontWeight === 400 || builtAtlas.atlas.fontWeight === 700
      ? builtAtlas.atlas.fontWeight
      : 600;
  const scalePx = transform.pixelsPerCanonical * transform.effectiveDpr;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  let sourcePattern: CanvasPattern | null = null;
  let baseSourceMatrix: DOMMatrix | null = null;
  if (sourceCanvas && sourceCanvas.width > 0 && sourceCanvas.height > 0) {
    sourcePattern = ctx.createPattern(sourceCanvas, 'no-repeat');
    if (sourcePattern && typeof DOMMatrix !== 'undefined') {
      const widthNorm = compositionInput.composition.widthNorm;
      const heightNorm = compositionInput.composition.heightNorm;
      const leftClip = -widthNorm * 0.5 * transform.scaleX + transform.offsetX;
      const rightClip = widthNorm * 0.5 * transform.scaleX + transform.offsetX;
      const topClip = heightNorm * 0.5 * transform.scaleY + transform.offsetY;
      const bottomClip = -heightNorm * 0.5 * transform.scaleY + transform.offsetY;
      const sourceLeft = (leftClip * 0.5 + 0.5) * surfaceWidth;
      const sourceRight = (rightClip * 0.5 + 0.5) * surfaceWidth;
      const sourceTop = (0.5 - topClip * 0.5) * surfaceHeight;
      const sourceBottom = (0.5 - bottomClip * 0.5) * surfaceHeight;
      const sourceWidth = Math.max(1, sourceCanvas.width);
      const sourceHeight = Math.max(1, sourceCanvas.height);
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

  // Offline export renders 100% of retained targets without the live 2,500 preview ceiling.
  for (let i = 0; i < contractC.retainedTargets.length; i += 1) {
    const target = contractC.retainedTargets[i];
    if (!target) {
      continue;
    }
    const sourceIdx = contractC.retainedIndices[i] ?? i;
    const traj = sourceIdx < trajectories.length ? trajectories[sourceIdx] : undefined;

    let x = target.targetX;
    let y = target.targetY;
    let size = target.targetSize;
    let rotation = target.targetRotation;
    let alpha = target.targetAlpha;
    let colorR = target.colorR;
    let colorG = target.colorG;
    let colorB = target.colorB;

    if (hasTrajectories && traj) {
      const evaluated = evaluateParticleStateAtTime(target, traj, safeElapsed, {
        enableFinishingGlow: finishingIntensity > 0,
      });
      x = evaluated.x;
      y = evaluated.y;
      size = evaluated.size;
      rotation = evaluated.rotation;
      alpha = evaluated.alpha;
      colorR = evaluated.colorR;
      colorG = evaluated.colorG;
      colorB = evaluated.colorB;
    } else if (finishingIntensity > 0) {
      const dDiag = 0.7071 * (x + y);
      const diff = dDiag - finishingSweepOffset;
      const gaussian = Math.exp(
        -(diff * diff) / (2 * FINISHING_SWEEP_SIGMA * FINISHING_SWEEP_SIGMA),
      );
      const env = gaussian * finishingIntensity * FINISHING_SWEEP_AMPLITUDE;
      colorR = Math.min(1, colorR * (1 + env) + 0.2 * env);
      colorG = Math.min(1, colorG * (1 + env) + 0.2 * env);
      colorB = Math.min(1, colorB * (1 + env) + 0.2 * env);
    }

    if (alpha <= 0.001 || size <= 0) {
      continue;
    }

    const clipX = x * transform.scaleX + transform.offsetX;
    const clipY = -y * transform.scaleY + transform.offsetY;
    const pxX = (clipX * 0.5 + 0.5) * transform.backingWidthPx;
    const pxY = (0.5 - clipY * 0.5) * transform.backingHeightPx;
    const drawMetrics = measureGlyphCanvasDrawMetrics(ctx, {
      char: target.char,
      fontFamily,
      fontWeight,
    });
    const { fontPx, yShiftPx } = computeGlyphCanvasDrawGeometry(drawMetrics, size * scalePx);

    ctx.save();
    ctx.translate(pxX, pxY);
    if (rotation !== 0) {
      ctx.rotate(rotation);
    }
    if (sourcePattern) {
      if (baseSourceMatrix && typeof DOMMatrix !== 'undefined') {
        const glyphInverse = new DOMMatrix()
          .rotate((-rotation * 180) / Math.PI)
          .translate(-pxX, -pxY);
        sourcePattern.setTransform(glyphInverse.multiply(baseSourceMatrix));
      }
      // Phase 12B-9: Match live WebGL2 & Canvas2D P4 pre-mask shadow-band alpha lift.
      const glyphLuma = linearRgbToLuminance(
        srgbNormToLinear(colorR),
        srgbNormToLinear(colorG),
        srgbNormToLinear(colorB),
      );
      const liftedAlpha = computeDarkGlyphAlphaLift(glyphLuma, alpha);
      ctx.globalAlpha = Math.max(0, Math.min(1, liftedAlpha));
      ctx.fillStyle = sourcePattern;
      ctx.font = formatAtlasCssFontDescriptor(fontFamily, fontWeight, fontPx);
      ctx.fillText(target.char, 0, yShiftPx);
    } else {
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.fillStyle = `rgb(${Math.round(colorR * 255)}, ${Math.round(colorG * 255)}, ${Math.round(colorB * 255)})`;
      ctx.font = formatAtlasCssFontDescriptor(fontFamily, fontWeight, fontPx);
      ctx.fillText(target.char, 0, yShiftPx);
    }
    ctx.restore();
  }

  const imageData = ctx.getImageData(0, 0, surfaceWidth, surfaceHeight);
  return new Uint8ClampedArray(imageData.data);
}

/**
 * Creates a completely isolated export rendering session backed by either a fresh
 * WebGL2 context (with GPU resource ownership registered into ExportResourceRegistry)
 * or an isolated 100%-target Canvas2D fallback when WebGL2 is unavailable.
 * Never touches active Studio preview canvases, DOM layouts, or global caches.
 */
export async function createIsolatedExportSurface(
  compositionInput: ExportCompositionInput,
  options: ExportRendererOptions,
): Promise<IsolatedExportSurfaceResult> {
  const signal = options.signal;
  throwIfAborted(signal);

  const registry = options.resourceRegistry ?? new ExportResourceRegistry();
  const ownsRegistry = options.resourceRegistry === undefined;

  try {
    const surfaceCanvas = createIsolatedSurfaceCanvas(
      options.widthPx,
      options.heightPx,
      options.preferOffscreen === true,
      registry,
    );

    let backend: 'webgl2' | 'canvas2d' = 'canvas2d';
    let gl: WebGL2RenderingContext | null = null;
    let ctx2d: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;

    if (options.forceBackend !== 'canvas2d') {
      gl = acquireIsolatedWebGL2Context(surfaceCanvas.canvas);
      if (gl) {
        backend = 'webgl2';
        registry.registerWebGLContext(gl);
      } else if (options.forceBackend === 'webgl2') {
        throw new ExportError(
          'CONTEXT_INITIALIZATION_FAILED',
          'Isolated export WebGL2 context acquisition failed.',
        );
      }
    }

    if (!gl) {
      const candidate2d = surfaceCanvas.canvas.getContext('2d') as
        CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
      if (!candidate2d) {
        throw new ExportError(
          'CONTEXT_INITIALIZATION_FAILED',
          'Neither WebGL2 nor Canvas2D context could be initialized on export surface.',
        );
      }
      ctx2d = candidate2d;
      backend = 'canvas2d';
    }

    let maxTextureSizePx = 4096;
    let maxViewportDims: readonly [number, number] | undefined;
    let contextLost = false;
    let programState: CompiledPortraitProgram | null = null;
    let residualProgram: CompiledResidualProgram | null = null;
    let bufferManager: GPUInstanceBufferManager | null = null;
    let sourceResource: PreparedSourceTexture | null = null;
    let sourceTexture: WebGLTexture | null = null;
    let residualTexture: WebGLTexture | null = null;
    let residualBlurredCanvas: HTMLCanvasElement | null = null;
    let residualDampedCanvas: HTMLCanvasElement | null = null;
    let vibrancedGlyphCanvas: HTMLCanvasElement | null = null;
    const colorVibrance = normalizeVibrance(compositionInput.colorVibrance, VIBRANCE_NEUTRAL);
    const residualVibrance = computeResidualVibrance(colorVibrance);
    const residualStrength = normalizeBackgroundResidualStrength(
      compositionInput.backgroundResidualStrength,
      BACKGROUND_RESIDUAL_DEFAULT,
    );
    const shouldRenderResidual = options.background.mode === 'solid' && residualStrength > 0;

    if (gl) {
      const glRef = gl;
      const handleLost = (event: Event) => {
        if (typeof event.preventDefault === 'function') {
          event.preventDefault();
        }
        contextLost = true;
      };
      if (
        'addEventListener' in surfaceCanvas.canvas &&
        typeof surfaceCanvas.canvas.addEventListener === 'function'
      ) {
        surfaceCanvas.canvas.addEventListener('webglcontextlost', handleLost);
        registry.registerDisposer(() => {
          if (
            'removeEventListener' in surfaceCanvas.canvas &&
            typeof surfaceCanvas.canvas.removeEventListener === 'function'
          ) {
            surfaceCanvas.canvas.removeEventListener('webglcontextlost', handleLost);
          }
        });
      }

      const maxTex = glRef.getParameter(glRef.MAX_TEXTURE_SIZE);
      if (typeof maxTex === 'number' && Number.isFinite(maxTex) && maxTex > 0) {
        maxTextureSizePx = maxTex;
      }
      const maxVp = glRef.getParameter(glRef.MAX_VIEWPORT_DIMS);
      if (maxVp && typeof maxVp[0] === 'number' && typeof maxVp[1] === 'number') {
        maxViewportDims = [Math.max(1, maxVp[0]), Math.max(1, maxVp[1])];
      }

      programState = createPortraitShaderProgram(glRef);
      const program = programState.program;
      registry.registerWebGLProgram(glRef, program);

      const manager = new GPUInstanceBufferManager();
      manager.initialize(glRef);
      bufferManager = manager;
      registry.registerDisposer(() => {
        manager.dispose(glRef.isContextLost() ? null : glRef);
      });

      glRef.disable(glRef.DEPTH_TEST);
      glRef.disable(glRef.CULL_FACE);
      glRef.enable(glRef.BLEND);
      glRef.blendFunc(glRef.ONE, glRef.ONE_MINUS_SRC_ALPHA);
    }

    if (
      compositionInput.sourceObjectUrl &&
      compositionInput.sourceCrop &&
      compositionInput.sourceNaturalWidthPx &&
      compositionInput.sourceNaturalHeightPx
    ) {
      try {
        sourceResource = await prepareCroppedSourceTexture({
          objectUrl: compositionInput.sourceObjectUrl,
          crop: compositionInput.sourceCrop,
          naturalWidthPx: compositionInput.sourceNaturalWidthPx,
          naturalHeightPx: compositionInput.sourceNaturalHeightPx,
          maxTextureSizePx,
          exposureEV: compositionInput.exposureEV ?? 0,
          revision: compositionInput.composition.generationId,
          signal,
        });
        registry.registerDisposer(() => sourceResource?.close());
      } catch (error) {
        throwIfAborted(signal);
        throw new ExportError(
          'RENDER_FAILED',
          error instanceof Error ? error.message : 'Failed to prepare source texture.',
        );
      }
    }

    throwIfAborted(signal);

    let builtAtlas: BuiltGlyphAtlas;
    try {
      builtAtlas = await buildSinglePageGlyphAtlas({
        fontFamily: compositionInput.fontFamily,
        fontWeight: compositionInput.fontWeight,
        uniqueGraphemes: compositionInput.uniqueGraphemes,
        qualityTier: compositionInput.qualityTier,
        maxTextureSizePx,
        preflightMetrics: compositionInput.preflightMetrics,
        signal,
      });
    } catch (error) {
      throwIfAborted(signal);
      if (error instanceof GlyphAtlasError && error.code === 'ABORTED') {
        throw new ExportError('CANCELLED', 'Export rendering cancelled.');
      }
      if (error instanceof ExportError) {
        throw error;
      }
      throw new ExportError(
        'RENDER_FAILED',
        error instanceof Error ? error.message : 'Failed to build export glyph atlas.',
      );
    }

    throwIfAborted(signal);

    const contractC = buildContractCBuffer(compositionInput.composition, builtAtlas.atlas, {
      omittedGraphemes: builtAtlas.omittedGraphemes,
      trajectories: compositionInput.trajectories,
    });

    let atlasTexture: WebGLTexture | null = null;
    if (gl && bufferManager) {
      if (contextLost || gl.isContextLost()) {
        throw new ExportError('CONTEXT_LOST', 'Export WebGL2 context was lost during preparation.');
      }
      atlasTexture = uploadExportAtlasTexture(gl, builtAtlas, registry);
      if (sourceResource) {
        sourceTexture = uploadExportSourceTexture(gl, sourceResource, registry);
      }
      if (shouldRenderResidual && sourceResource) {
        residualBlurredCanvas = buildBlurredResidualCanvas(sourceResource.canvas);
        if (residualBlurredCanvas) {
          registry.registerDisposer(() => {
            if (residualBlurredCanvas) {
              residualBlurredCanvas.width = 0;
              residualBlurredCanvas.height = 0;
              residualBlurredCanvas = null;
            }
          });
          residualProgram = createResidualShaderProgram(gl);
          registry.registerWebGLProgram(gl, residualProgram.program);
          const rTex = gl.createTexture();
          if (rTex) {
            registry.registerWebGLTexture(gl, rTex);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, rTex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              residualBlurredCanvas,
            );
            gl.bindTexture(gl.TEXTURE_2D, null);
            residualTexture = rTex;
          }
        }
      }
      bufferManager.uploadInstances(gl, contractC.data, contractC.metadata.instanceCount);
    } else if (sourceResource) {
      // Phase 12B-9: Always prepare cached glyph copy so P4 dark-glyph RGB lift runs even
      // at neutral vibrance 1.0, keeping Canvas2D exports aligned with live WebGL2/Canvas2D.
      if (typeof document !== 'undefined') {
        const copy = document.createElement('canvas');
        copy.width = sourceResource.canvas.width;
        copy.height = sourceResource.canvas.height;
        const copyCtx = copy.getContext('2d', { willReadFrequently: true });
        if (copyCtx) {
          copyCtx.drawImage(sourceResource.canvas, 0, 0);
          const img = copyCtx.getImageData(0, 0, copy.width, copy.height);
          applyVibranceToRgbaInPlace(img.data, colorVibrance);
          applyDarkVisibilityToRgbaInPlace(img.data);
          copyCtx.putImageData(img, 0, 0);
          vibrancedGlyphCanvas = copy;
          registry.registerDisposer(() => {
            if (vibrancedGlyphCanvas) {
              vibrancedGlyphCanvas.width = 0;
              vibrancedGlyphCanvas.height = 0;
              vibrancedGlyphCanvas = null;
            }
          });
        } else {
          copy.width = 0;
          copy.height = 0;
        }
      }
      if (shouldRenderResidual) {
        residualBlurredCanvas = buildBlurredResidualCanvas(sourceResource.canvas);
        if (residualBlurredCanvas) {
          residualDampedCanvas = buildResidualDampedCanvas(
            residualBlurredCanvas,
            residualStrength,
            residualVibrance,
          );
          registry.registerDisposer(() => {
            if (residualDampedCanvas) {
              residualDampedCanvas.width = 0;
              residualDampedCanvas.height = 0;
              residualDampedCanvas = null;
            }
            if (residualBlurredCanvas) {
              residualBlurredCanvas.width = 0;
              residualBlurredCanvas.height = 0;
              residualBlurredCanvas = null;
            }
          });
        }
      }
    }

    const transform = computeExportViewportTransform({
      widthNorm: compositionInput.composition.widthNorm,
      heightNorm: compositionInput.composition.heightNorm,
      widthPx: options.widthPx,
      heightPx: options.heightPx,
      atlasCellSizePx: builtAtlas.atlas.cellSizePx,
      maxGlyphSizeNorm: contractC.maxGlyphSizeNorm,
      maxViewportDims,
    });

    if (
      transform.backingWidthPx !== options.widthPx ||
      transform.backingHeightPx !== options.heightPx
    ) {
      throw new ExportError(
        'DIMENSION_EXCEEDED',
        `Requested ${options.widthPx}x${options.heightPx} exceeds GPU viewport limit (${transform.backingWidthPx}x${transform.backingHeightPx}).`,
      );
    }

    const clearRgba = resolveClearRgba(options.background);
    const surface: ExportRenderSurface = {
      surfaceType: surfaceCanvas.surfaceType,
      canvas: surfaceCanvas.canvas,
      widthPx: options.widthPx,
      heightPx: options.heightPx,
      contextMode: backend,
    };

    const renderFrameToRgba = async (
      elapsedMs: number = CANONICAL_ANIMATION_DURATION_MS,
    ): Promise<Uint8ClampedArray> => {
      throwIfAborted(signal);
      const safeElapsed = clampAnimationTimeMs(elapsedMs);

      if (ctx2d) {
        return drawCanvas2DExportFrame(
          ctx2d,
          options.widthPx,
          options.heightPx,
          options.background,
          compositionInput,
          builtAtlas,
          contractC,
          transform,
          safeElapsed,
          vibrancedGlyphCanvas ?? sourceResource?.canvas ?? null,
          shouldRenderResidual ? residualDampedCanvas : null,
        );
      }

      if (!gl || !programState || !bufferManager || !atlasTexture) {
        throw new ExportError('RENDER_FAILED', 'Export WebGL2 pipeline is unavailable.');
      }
      if (contextLost || gl.isContextLost()) {
        throw new ExportError('CONTEXT_LOST', 'Export WebGL2 context lost prior to frame render.');
      }

      const finishingProgress = computeFinishingProgress(safeElapsed);
      const finishingIntensity = computeFinishingIntensity(safeElapsed);
      const finishingSweepOffset =
        finishingIntensity > 0
          ? computeFinishingSweepOffset(finishingProgress)
          : FINISHING_SWEEP_MIN_DIAG;

      gl.viewport(0, 0, options.widthPx, options.heightPx);
      gl.clearColor(clearRgba.r, clearRgba.g, clearRgba.b, clearRgba.a);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const instanceCount = bufferManager.getInstanceCount();
      if (shouldRenderResidual && residualProgram && residualTexture) {
        gl.useProgram(residualProgram.program);
        gl.uniform2f(residualProgram.uniforms.uViewportScale, transform.scaleX, transform.scaleY);
        gl.uniform2f(
          residualProgram.uniforms.uViewportOffset,
          transform.offsetX,
          transform.offsetY,
        );
        gl.uniform2f(
          residualProgram.uniforms.uPortraitSize,
          compositionInput.composition.widthNorm,
          compositionInput.composition.heightNorm,
        );
        gl.uniform1i(residualProgram.uniforms.uResidualTexture, 1);
        gl.uniform1f(residualProgram.uniforms.uResidualStrength, residualStrength);
        if (residualProgram.uniforms.uResidualVibrance) {
          gl.uniform1f(residualProgram.uniforms.uResidualVibrance, residualVibrance);
        }
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, residualTexture);
        bufferManager.bindVao(gl);
        gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
        gl.bindVertexArray(null);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
      if (instanceCount > 0) {
        gl.useProgram(programState.program);
        gl.uniform2f(programState.uniforms.uViewportScale, transform.scaleX, transform.scaleY);
        gl.uniform2f(programState.uniforms.uViewportOffset, transform.offsetX, transform.offsetY);
        gl.uniform2f(
          programState.uniforms.uPortraitSize,
          compositionInput.composition.widthNorm,
          compositionInput.composition.heightNorm,
        );
        gl.uniform1i(programState.uniforms.uGlyphAtlas, 0);
        gl.uniform1i(programState.uniforms.uSourceTexture, 1);
        gl.uniform1f(programState.uniforms.uUseSourceTexture, sourceTexture ? 1 : 0);
        if (programState.uniforms.uVibrance) {
          gl.uniform1f(programState.uniforms.uVibrance, colorVibrance);
        }
        gl.uniform1f(programState.uniforms.uElapsedMs, safeElapsed);
        gl.uniform1f(programState.uniforms.uFinishingIntensity, finishingIntensity);
        gl.uniform1f(programState.uniforms.uFinishingSweepOffset, finishingSweepOffset);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
        if (sourceTexture) {
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
        }
        bufferManager.bindVao(gl);
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, instanceCount);
        gl.bindVertexArray(null);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }

      const bottomToTop = new Uint8Array(options.widthPx * options.heightPx * 4);
      gl.readPixels(
        0,
        0,
        options.widthPx,
        options.heightPx,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        bottomToTop,
      );
      if (gl.isContextLost()) {
        contextLost = true;
        throw new ExportError('CONTEXT_LOST', 'Export WebGL2 context lost during pixel readback.');
      }

      const rgba = flipRgbaRowsVertical(bottomToTop, options.widthPx, options.heightPx);
      unpremultiplyRgbaInPlace(rgba);
      return rgba;
    };

    const dispose = (): void => {
      if (ownsRegistry) {
        registry.releaseAll();
      }
    };

    return {
      surface,
      backend,
      renderFrameToRgba,
      getSurface: () => surface,
      getBackendStats: () => ({
        backend,
        instanceCount: contractC.metadata.instanceCount,
        omittedTargetCount: contractC.omittedTargetCount,
        atlasWidthPx: builtAtlas.atlas.textureWidth,
        atlasHeightPx: builtAtlas.atlas.textureHeight,
        contextLost,
      }),
      dispose,
    };
  } catch (error) {
    if (ownsRegistry) {
      try {
        registry.releaseAll();
      } catch {
        // Preserve original failure cause cleanly
      }
    }
    throw error;
  }
}
