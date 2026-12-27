import type { PortraitComposition, QualityTier } from '../../types/contracts';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  FINISHING_SWEEP_MIN_DIAG,
  clampAnimationTimeMs,
} from '../animation/animationTimeline';
import type {
  AnimationControllerFramePayload,
  ParticleTrajectoryParams,
} from '../animation/animationTypes';
import {
  probeHardwareCapabilitiesFromContext,
  type HardwareCapabilityReport,
} from '../performance/hardwareProbe';
import { MIN_ADAPTIVE_DPR_SCALE } from '../performance/adaptiveQuality';
import type { BuiltGlyphAtlas } from '../typography/glyphAtlas';
import type { PreparedSourceTexture } from './sourceTextureResource';
import {
  applyContractCTrajectories,
  buildContractCBuffer,
  buildContractCBufferCooperative,
  validateContractCBuffer,
  validateContractCBufferCooperative,
  type BuiltContractCBuffer,
} from './contractC';
import {
  buildCrispGlyphSamples,
  clampCameraZoom,
  computePortraitViewportTransform,
  type CrispGlyphSample,
} from './coordinates';
import { GPUInstanceBufferManager } from './gpuInstanceBuffer';
import {
  DEFAULT_PORTRAIT_CAMERA,
  DEFAULT_STUDIO_CANVAS_BACKGROUND,
  RendererError,
  parseHexBackgroundColor,
  type PortraitCameraState,
  type PortraitRendererMetrics,
  type PortraitViewportTransform,
  type RGBAColorFloat,
  type RendererErrorCode,
  type RendererPipelineLifecycleStatus,
} from './rendererTypes';
import { VIBRANCE_NEUTRAL, computeResidualVibrance, normalizeVibrance } from '../image/colorMath';
import {
  BACKGROUND_RESIDUAL_DEFAULT,
  buildBlurredResidualCanvas,
  createResidualShaderProgram,
  normalizeBackgroundResidualStrength,
  type CompiledResidualProgram,
} from './backgroundResidual';
import {
  createPortraitShaderProgram,
  createPortraitShaderProgramCooperative,
  type CompiledPortraitProgram,
} from './shaders';

export interface WebGL2PortraitRendererOptions {
  readonly qualityTier?: QualityTier | undefined;
  readonly backgroundColor?: string | undefined;
  readonly backgroundResidualStrength?: number | undefined;
  readonly colorVibrance?: number | undefined;
  readonly camera?: PortraitCameraState | undefined;
  readonly contextAttributes?: WebGLContextAttributes | undefined;
  readonly attachResizeObserver?: boolean | undefined;
  readonly deferPipelineInit?: boolean | undefined;
  readonly onMetricsChange?: ((metrics: PortraitRendererMetrics) => void) | undefined;
  readonly onError?: ((error: RendererError) => void) | undefined;
  readonly onContextLost?: (() => void) | undefined;
  readonly onContextRestored?: (() => void) | undefined;
}

export interface SetCompositionOptions {
  readonly trajectories?: readonly ParticleTrajectoryParams[] | undefined;
  readonly elapsedMs?: number | undefined;
  readonly camera?: Partial<PortraitCameraState> | undefined;
}

interface RetainedRenderPayload {
  readonly builtAtlas: BuiltGlyphAtlas;
  readonly contractC: BuiltContractCBuffer;
  readonly crispGlyphSamples: readonly CrispGlyphSample[];
  readonly widthNorm: number;
  readonly heightNorm: number;
}

/**
 * Stateful WebGL2 instanced portrait renderer implementing frozen Contract C (`96B/instance`),
 * single-page per-cell mipmapped GlyphAtlas upload (`RGBA8`, `UNPACK_PREMULTIPLY_ALPHA_WEBGL=false`),
 * premultiplied alpha blending (`ONE, ONE_MINUS_SRC_ALPHA`), DPR/ResizeObserver management, and
 * full `webglcontextlost` / `webglcontextrestored` recovery.
 */
export class WebGL2PortraitRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private programState: CompiledPortraitProgram | null = null;
  private readonly bufferManager = new GPUInstanceBufferManager();
  private atlasTexture: WebGLTexture | null = null;
  private sourceTexture: WebGLTexture | null = null;
  private sourceTextureResource: PreparedSourceTexture | null = null;
  private residualProgram: CompiledResidualProgram | null = null;
  private residualTexture: WebGLTexture | null = null;
  private residualCanvas: HTMLCanvasElement | null = null;
  private backgroundResidualStrength: number = BACKGROUND_RESIDUAL_DEFAULT;
  private colorVibrance: number = VIBRANCE_NEUTRAL;
  private resizeObserver: ResizeObserver | null = null;

  private qualityTier: QualityTier;
  private backgroundColor: RGBAColorFloat;
  private camera: PortraitCameraState;
  private cssWidthPx = 640;
  private cssHeightPx = 640;
  private adaptiveDprScale = 1.0;
  private lastTransform: PortraitViewportTransform | null = null;

  private maxTextureSizePx = 2048;
  private maxViewportDims: readonly [number, number] = [4096, 4096];
  private hardwareCapabilities: HardwareCapabilityReport | null = null;

  private retainedPayload: RetainedRenderPayload | null = null;
  private elapsedMs: number = CANONICAL_ANIMATION_DURATION_MS;
  private finishingIntensity = 0;
  private finishingSweepOffset: number = FINISHING_SWEEP_MIN_DIAG;
  private pipelineStatus: RendererPipelineLifecycleStatus = 'IDLE';
  private contextLossCount = 0;
  private atlasReplacementCount = 0;
  private renderCount = 0;
  private lastRenderMs = 0;
  private errorCode: RendererErrorCode | null = null;
  private errorMessage: string | null = null;
  private disposed = false;
  private readonly deferredInitMode: boolean;
  private readonly attachResizeObserverEnabled: boolean;

  private readonly onMetricsChange: ((metrics: PortraitRendererMetrics) => void) | undefined;
  private readonly onError: ((error: RendererError) => void) | undefined;
  private readonly onContextLostCallback: (() => void) | undefined;
  private readonly onContextRestoredCallback: (() => void) | undefined;

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    if (this.disposed) {
      return;
    }
    this.contextLossCount += 1;
    this.pipelineStatus = 'CONTEXT_LOST';
    this.errorCode = 'CONTEXT_LOST';
    this.errorMessage = 'WebGL2 context was lost by the browser GPU process.';
    this.onContextLostCallback?.();
    this.emitMetrics();
  };

  private readonly handleContextRestored = (): void => {
    if (this.disposed) {
      return;
    }
    try {
      this.initializeGpuPipeline();
      this.attachCanvasResizeObserver();
      if (this.retainedPayload) {
        this.uploadAtlasTexture(this.retainedPayload.builtAtlas);
        this.bufferManager.uploadInstances(
          this.gl,
          this.retainedPayload.contractC.data,
          this.retainedPayload.contractC.metadata.instanceCount,
        );
        if (this.sourceTextureResource) {
          this.uploadSourceTexture(this.sourceTextureResource);
          this.rebuildAndUploadResidualTexture(this.sourceTextureResource.canvas);
        }
        this.pipelineStatus = 'ACTIVE';
      } else {
        this.pipelineStatus = 'IDLE';
      }
      this.errorCode = null;
      this.errorMessage = null;
      this.render();
      this.onContextRestoredCallback?.();
    } catch (error) {
      const wrapped =
        error instanceof RendererError
          ? error
          : new RendererError(
              'CONTEXT_RESTORE_FAILED',
              error instanceof Error ? error.message : 'Failed to restore WebGL2 resources.',
              undefined,
              error,
            );
      this.pipelineStatus = 'ERROR';
      this.errorCode = wrapped.code;
      this.errorMessage = wrapped.message;
      this.onError?.(wrapped);
      this.emitMetrics();
    }
  };

  constructor(canvas: HTMLCanvasElement, options: WebGL2PortraitRendererOptions = {}) {
    this.canvas = canvas;
    this.qualityTier = options.qualityTier ?? 'MEDIUM';
    this.backgroundColor = options.backgroundColor
      ? parseHexBackgroundColor(options.backgroundColor)
      : DEFAULT_STUDIO_CANVAS_BACKGROUND;
    this.backgroundResidualStrength = normalizeBackgroundResidualStrength(
      options.backgroundResidualStrength,
      BACKGROUND_RESIDUAL_DEFAULT,
    );
    this.colorVibrance = normalizeVibrance(options.colorVibrance, VIBRANCE_NEUTRAL);
    this.camera = options.camera ?? DEFAULT_PORTRAIT_CAMERA;
    this.onMetricsChange = options.onMetricsChange;
    this.onError = options.onError;
    this.onContextLostCallback = options.onContextLost;
    this.onContextRestoredCallback = options.onContextRestored;

    const attrs: WebGLContextAttributes = {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
      ...options.contextAttributes,
    };

    const gl = canvas.getContext('webgl2', attrs);
    if (!gl) {
      throw new RendererError(
        'WEBGL2_UNAVAILABLE',
        'Browser did not return a WebGL2RenderingContext for portrait rendering.',
      );
    }
    this.gl = gl;
    this.deferredInitMode = Boolean(options.deferPipelineInit);
    this.attachResizeObserverEnabled = options.attachResizeObserver !== false;

    this.canvas.addEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    if (!this.deferredInitMode) {
      const initialRect = this.readCanvasCssDimensions();
      this.cssWidthPx = initialRect.width;
      this.cssHeightPx = initialRect.height;
      this.initializeGpuPipeline();
      this.attachCanvasResizeObserver();
      this.resize(this.cssWidthPx, this.cssHeightPx);
    }
  }

  private attachCanvasResizeObserver(): void {
    if (
      !this.attachResizeObserverEnabled ||
      this.resizeObserver ||
      typeof ResizeObserver === 'undefined'
    ) {
      return;
    }
    this.resizeObserver = new ResizeObserver((entries) => {
      if (this.disposed) {
        return;
      }
      const entry = entries[entries.length - 1];
      if (!entry) {
        return;
      }
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        this.resize(width, height);
      }
    });
    this.resizeObserver.observe(this.canvas);
  }

  /**
   * Cooperatively queries context capabilities, compiles shaders, allocates VAO/VBO/texture,
   * and configures initial viewport across macro-task yields (`setTimeout(0)`) so cold WebGL2
   * initialization avoids main-thread long tasks.
   */
  async initializePipelineCooperative(signal?: AbortSignal): Promise<void> {
    this.assertNotDisposed();
    if (signal?.aborted || this.isContextLost()) {
      return;
    }

    const gl = this.gl;
    const maxTexParam = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.maxTextureSizePx =
      typeof maxTexParam === 'number' && Number.isFinite(maxTexParam) && maxTexParam > 0
        ? maxTexParam
        : 2048;

    const maxVpParam = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    if (maxVpParam && typeof maxVpParam[0] === 'number' && typeof maxVpParam[1] === 'number') {
      this.maxViewportDims = [Math.max(1, maxVpParam[0]), Math.max(1, maxVpParam[1])];
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    if (this.disposed || signal?.aborted || this.isContextLost()) {
      return;
    }

    if (!this.programState) {
      this.programState = await createPortraitShaderProgramCooperative(this.gl, signal);
      if (!this.programState || this.disposed || signal?.aborted || this.isContextLost()) {
        return;
      }
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    if (this.disposed || signal?.aborted || this.isContextLost()) {
      return;
    }

    this.bufferManager.initialize(gl);

    if (this.atlasTexture) {
      gl.deleteTexture(this.atlasTexture);
      this.atlasTexture = null;
    }
    if (this.sourceTexture) {
      gl.deleteTexture(this.sourceTexture);
      this.sourceTexture = null;
    }
    if (this.residualTexture) {
      gl.deleteTexture(this.residualTexture);
      this.residualTexture = null;
    }
    if (this.residualProgram) {
      gl.deleteProgram(this.residualProgram.program);
      this.residualProgram = null;
    }
    const tex = gl.createTexture();
    if (!tex) {
      throw new RendererError(
        'RESOURCE_ALLOCATION_FAILED',
        'WebGL2 failed to allocate glyph atlas texture.',
      );
    }
    this.atlasTexture = tex;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    if (this.disposed || signal?.aborted || this.isContextLost()) {
      return;
    }

    const initialRect = this.readCanvasCssDimensions();
    this.cssWidthPx = initialRect.width;
    this.cssHeightPx = initialRect.height;

    const transform = this.recomputeTransform();
    if (
      this.canvas.width !== transform.backingWidthPx ||
      this.canvas.height !== transform.backingHeightPx
    ) {
      this.canvas.width = transform.backingWidthPx;
      this.canvas.height = transform.backingHeightPx;
    }
    if (!this.isContextLost()) {
      gl.viewport(0, 0, transform.backingWidthPx, transform.backingHeightPx);
      this.hardwareCapabilities = probeHardwareCapabilitiesFromContext(gl);
    }
    this.attachCanvasResizeObserver();
    this.emitMetrics();
  }

  private readCanvasCssDimensions(): { readonly width: number; readonly height: number } {
    if (this.canvas.clientWidth > 0 && this.canvas.clientHeight > 0) {
      return {
        width: Math.max(1, this.canvas.clientWidth),
        height: Math.max(1, this.canvas.clientHeight),
      };
    }
    const rect = this.canvas.getBoundingClientRect?.();
    const width =
      rect && rect.width > 0 ? rect.width : this.canvas.clientWidth || this.canvas.width || 640;
    const height =
      rect && rect.height > 0 ? rect.height : this.canvas.clientHeight || this.canvas.height || 640;
    return {
      width: Math.max(1, width),
      height: Math.max(1, height),
    };
  }

  private initializeGpuPipeline(): void {
    const gl = this.gl;
    const maxTexParam = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.maxTextureSizePx =
      typeof maxTexParam === 'number' && Number.isFinite(maxTexParam) && maxTexParam > 0
        ? maxTexParam
        : 2048;

    const maxVpParam = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    if (maxVpParam && typeof maxVpParam[0] === 'number' && typeof maxVpParam[1] === 'number') {
      this.maxViewportDims = [Math.max(1, maxVpParam[0]), Math.max(1, maxVpParam[1])];
    }

    if (this.programState) {
      gl.deleteProgram(this.programState.program);
      this.programState = null;
    }
    if (this.residualProgram) {
      gl.deleteProgram(this.residualProgram.program);
      this.residualProgram = null;
    }
    if (this.residualTexture) {
      gl.deleteTexture(this.residualTexture);
      this.residualTexture = null;
    }
    this.programState = createPortraitShaderProgram(gl);
    this.bufferManager.initialize(gl);

    if (this.atlasTexture) {
      gl.deleteTexture(this.atlasTexture);
      this.atlasTexture = null;
    }
    const tex = gl.createTexture();
    if (!tex) {
      throw new RendererError(
        'RESOURCE_ALLOCATION_FAILED',
        'WebGL2 failed to allocate glyph atlas texture.',
      );
    }
    this.atlasTexture = tex;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (!this.hardwareCapabilities) {
      this.hardwareCapabilities = probeHardwareCapabilitiesFromContext(gl);
    }
    if (this.sourceTextureResource) {
      this.sourceTexture = null;
      this.uploadSourceTexture(this.sourceTextureResource);
    }
  }

  setSourceTexture(resource: PreparedSourceTexture | null): void {
    this.assertNotDisposed();
    const hasValidCanvas =
      resource !== null && resource.canvas.width > 0 && resource.canvas.height > 0;
    if (!hasValidCanvas) {
      this.sourceTextureResource = null;
      this.releaseResidualCanvas();
      if (this.isContextLost()) {
        this.sourceTexture = null;
        this.residualTexture = null;
        return;
      }
      if (this.sourceTexture) {
        this.gl.deleteTexture(this.sourceTexture);
        this.sourceTexture = null;
      }
      if (this.residualTexture) {
        this.gl.deleteTexture(this.residualTexture);
        this.residualTexture = null;
      }
      this.render();
      return;
    }
    if (resource === this.sourceTextureResource && this.sourceTexture !== null) {
      return;
    }
    this.sourceTextureResource = resource;
    this.releaseResidualCanvas();
    if (this.residualTexture && !this.isContextLost()) {
      this.gl.deleteTexture(this.residualTexture);
      this.residualTexture = null;
    }
    if (this.isContextLost()) {
      return;
    }
    this.uploadSourceTexture(resource);
    if (this.backgroundResidualStrength > 0) {
      this.ensureResidualReady();
    }
    this.render();
  }

  setBackgroundResidualStrength(strength: number): void {
    this.assertNotDisposed();
    const next = normalizeBackgroundResidualStrength(strength, BACKGROUND_RESIDUAL_DEFAULT);
    if (Math.abs(next - this.backgroundResidualStrength) < 1e-6) {
      return;
    }
    this.backgroundResidualStrength = next;
    if (next > 0 && this.sourceTextureResource && !this.isContextLost()) {
      this.ensureResidualReady();
    }
    this.render();
  }

  getBackgroundResidualStrength(): number {
    return this.backgroundResidualStrength;
  }

  /**
   * CF-05B: Updates live source-texture vibrance without regenerating targets,
   * rebuilding the atlas, re-uploading textures, or restarting animation.
   * Residual pass automatically receives 50%-damped `1 + 0.5 * (v - 1)`.
   */
  setColorVibrance(vibrance: number): void {
    this.assertNotDisposed();
    const next = normalizeVibrance(vibrance, VIBRANCE_NEUTRAL);
    if (Math.abs(next - this.colorVibrance) < 1e-6) {
      return;
    }
    this.colorVibrance = next;
    if (this.deferredInitMode && this.retainedPayload === null) {
      return;
    }
    this.render();
  }

  getColorVibrance(): number {
    return this.colorVibrance;
  }

  private releaseResidualCanvas(): void {
    if (this.residualCanvas) {
      this.residualCanvas.width = 0;
      this.residualCanvas.height = 0;
      this.residualCanvas = null;
    }
  }

  private ensureResidualReady(): void {
    if (
      !this.sourceTextureResource ||
      this.backgroundResidualStrength <= 0 ||
      this.isContextLost()
    ) {
      return;
    }
    if (!this.residualProgram) {
      this.residualProgram = createResidualShaderProgram(this.gl);
    }
    if (!this.residualTexture) {
      this.rebuildAndUploadResidualTexture(this.sourceTextureResource.canvas);
    }
  }

  private rebuildAndUploadResidualTexture(sourceCanvas: HTMLCanvasElement): void {
    if (sourceCanvas.width <= 0 || sourceCanvas.height <= 0 || this.isContextLost()) {
      return;
    }
    if (!this.residualCanvas) {
      this.residualCanvas = buildBlurredResidualCanvas(sourceCanvas);
    }
    if (!this.residualCanvas) {
      return;
    }
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) {
      return;
    }
    try {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.residualCanvas);
      gl.bindTexture(gl.TEXTURE_2D, null);
    } catch (error) {
      if (!this.isContextLost()) {
        gl.deleteTexture(tex);
      }
      throw error;
    }
    const prev = this.residualTexture;
    this.residualTexture = tex;
    if (prev && prev !== tex && !this.isContextLost()) {
      gl.deleteTexture(prev);
    }
  }

  private uploadSourceTexture(resource: PreparedSourceTexture): void {
    const gl = this.gl;
    if (resource.canvas.width <= 0 || resource.canvas.height <= 0) {
      return;
    }
    const nextTexture = gl.createTexture();
    if (!nextTexture) {
      throw new RendererError(
        'RESOURCE_ALLOCATION_FAILED',
        'WebGL2 failed to allocate source texture.',
      );
    }
    try {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, nextTexture);
      // Canonical portrait space uses +Y downward (v=0 at top, v=1 at bottom), matching unflipped canvas rows.
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, resource.canvas);
      gl.bindTexture(gl.TEXTURE_2D, null);
    } catch (error) {
      if (!this.isContextLost()) {
        gl.deleteTexture(nextTexture);
      }
      throw error;
    }
    const previous = this.sourceTexture;
    this.sourceTexture = nextTexture;
    if (previous && previous !== nextTexture && !this.isContextLost()) {
      gl.deleteTexture(previous);
    }
  }

  private uploadAtlasTexture(builtAtlas: BuiltGlyphAtlas): void {
    const gl = this.gl;
    const nextTexture = gl.createTexture();
    if (!nextTexture) {
      throw new RendererError(
        'RESOURCE_ALLOCATION_FAILED',
        'WebGL2 failed to allocate replacement glyph atlas texture.',
      );
    }
    try {
      this.beginAtlasUploadTo(nextTexture, builtAtlas);
      for (const mip of builtAtlas.mipLevels) {
        this.uploadAtlasMipLevelTo(nextTexture, mip);
      }
      this.finishAtlasUploadTo(nextTexture, builtAtlas);
    } catch (err) {
      if (!this.isContextLost()) {
        gl.deleteTexture(nextTexture);
      }
      throw err;
    }
    const previousTexture = this.atlasTexture;
    this.atlasTexture = nextTexture;
    if (previousTexture && previousTexture !== nextTexture) {
      if (!this.isContextLost()) {
        gl.deleteTexture(previousTexture);
      }
      this.atlasReplacementCount += 1;
    }
  }

  private beginAtlasUploadTo(texture: WebGLTexture, builtAtlas: BuiltGlyphAtlas): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, builtAtlas.atlas.maxMipLevel);
  }

  private uploadAtlasMipLevelTo(
    texture: WebGLTexture,
    mip: BuiltGlyphAtlas['mipLevels'][number],
  ): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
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

  private finishAtlasUploadTo(texture: WebGLTexture, builtAtlas: BuiltGlyphAtlas): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      builtAtlas.atlas.maxMipLevel > 0 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  getMaxTextureSizePx(): number {
    return this.maxTextureSizePx;
  }

  isContextLost(): boolean {
    return this.pipelineStatus === 'CONTEXT_LOST' || this.gl.isContextLost();
  }

  setQualityTier(qualityTier: QualityTier): void {
    this.assertNotDisposed();
    if (this.qualityTier === qualityTier) {
      return;
    }
    this.qualityTier = qualityTier;
    this.resize(this.cssWidthPx, this.cssHeightPx);
  }

  setAdaptiveDprScale(scale: number): void {
    this.assertNotDisposed();
    const clamped = Number.isFinite(scale)
      ? Math.max(MIN_ADAPTIVE_DPR_SCALE, Math.min(1.0, scale))
      : 1.0;
    if (Math.abs(clamped - this.adaptiveDprScale) < 1e-3) {
      return;
    }
    this.adaptiveDprScale = clamped;
    const prevWidth = this.canvas.width;
    const prevHeight = this.canvas.height;
    const transform = this.recomputeTransform();
    if (prevWidth !== transform.backingWidthPx || prevHeight !== transform.backingHeightPx) {
      this.canvas.width = transform.backingWidthPx;
      this.canvas.height = transform.backingHeightPx;
      if (!this.isContextLost()) {
        this.gl.viewport(0, 0, transform.backingWidthPx, transform.backingHeightPx);
      }
    }
    if (!this.deferredInitMode || this.retainedPayload !== null) {
      this.render();
    }
  }

  setBackgroundColor(hexColor: string): void {
    this.assertNotDisposed();
    const nextColor = parseHexBackgroundColor(hexColor);
    if (
      nextColor.r === this.backgroundColor.r &&
      nextColor.g === this.backgroundColor.g &&
      nextColor.b === this.backgroundColor.b &&
      nextColor.a === this.backgroundColor.a &&
      this.renderCount > 0
    ) {
      return;
    }
    this.backgroundColor = nextColor;
    if (this.deferredInitMode && this.retainedPayload === null) {
      return;
    }
    this.render();
  }

  setCamera(camera: Partial<PortraitCameraState>): void {
    this.assertNotDisposed();
    const nextZoom = camera.zoom !== undefined ? clampCameraZoom(camera.zoom) : this.camera.zoom;
    const nextPanX =
      camera.panX !== undefined && Number.isFinite(camera.panX) ? camera.panX : this.camera.panX;
    const nextPanY =
      camera.panY !== undefined && Number.isFinite(camera.panY) ? camera.panY : this.camera.panY;
    if (
      nextZoom === this.camera.zoom &&
      nextPanX === this.camera.panX &&
      nextPanY === this.camera.panY &&
      this.lastTransform !== null &&
      this.renderCount > 0
    ) {
      return;
    }
    this.camera = { zoom: nextZoom, panX: nextPanX, panY: nextPanY };
    this.recomputeTransform();
    if (this.deferredInitMode && this.retainedPayload === null) {
      return;
    }
    this.render();
  }

  setCompositionAndAtlas(
    composition: PortraitComposition,
    builtAtlas: BuiltGlyphAtlas,
    options?: SetCompositionOptions,
  ): BuiltContractCBuffer {
    this.assertNotDisposed();

    if (options?.elapsedMs !== undefined) {
      this.elapsedMs = clampAnimationTimeMs(options.elapsedMs);
      this.finishingIntensity = 0;
    }
    if (options?.camera) {
      this.camera = {
        zoom:
          options.camera.zoom !== undefined
            ? clampCameraZoom(options.camera.zoom)
            : this.camera.zoom,
        panX:
          options.camera.panX !== undefined && Number.isFinite(options.camera.panX)
            ? options.camera.panX
            : this.camera.panX,
        panY:
          options.camera.panY !== undefined && Number.isFinite(options.camera.panY)
            ? options.camera.panY
            : this.camera.panY,
      };
    }

    const contractC = buildContractCBuffer(composition, builtAtlas.atlas, {
      omittedGraphemes: builtAtlas.omittedGraphemes,
      trajectories: options?.trajectories,
    });
    validateContractCBuffer(contractC.data, contractC.metadata.instanceCount);

    const crispGlyphSamples = buildCrispGlyphSamples(contractC.retainedTargets, builtAtlas.atlas);

    this.retainedPayload = {
      builtAtlas,
      contractC,
      crispGlyphSamples,
      widthNorm: composition.widthNorm,
      heightNorm: composition.heightNorm,
    };

    if (!this.isContextLost()) {
      this.uploadAtlasTexture(builtAtlas);
      this.bufferManager.uploadInstances(this.gl, contractC.data, contractC.metadata.instanceCount);
      this.pipelineStatus = 'ACTIVE';
      this.errorCode = null;
      this.errorMessage = null;
    }

    this.recomputeTransform();
    this.render();
    return contractC;
  }

  /**
   * Cooperatively stages Contract C packing, per-mip texture uploads, and initial draw across
   * macro-task yields (`setTimeout(0)`) so large 2048x2048 atlases do not stall the main thread.
   */
  async setCompositionAndAtlasCooperative(
    composition: PortraitComposition,
    builtAtlas: BuiltGlyphAtlas,
    signal?: AbortSignal,
    options?: SetCompositionOptions,
  ): Promise<BuiltContractCBuffer | null> {
    this.assertNotDisposed();
    if (signal?.aborted) {
      return null;
    }

    if (options?.elapsedMs !== undefined) {
      this.elapsedMs = clampAnimationTimeMs(options.elapsedMs);
      this.finishingIntensity = 0;
    }
    if (options?.camera) {
      this.camera = {
        zoom:
          options.camera.zoom !== undefined
            ? clampCameraZoom(options.camera.zoom)
            : this.camera.zoom,
        panX:
          options.camera.panX !== undefined && Number.isFinite(options.camera.panX)
            ? options.camera.panX
            : this.camera.panX,
        panY:
          options.camera.panY !== undefined && Number.isFinite(options.camera.panY)
            ? options.camera.panY
            : this.camera.panY,
      };
    }

    const contractC = await buildContractCBufferCooperative(composition, builtAtlas.atlas, {
      omittedGraphemes: builtAtlas.omittedGraphemes,
      trajectories: options?.trajectories,
      signal,
    });
    if (!contractC || this.disposed || signal?.aborted) {
      return null;
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    if (this.disposed || signal?.aborted) {
      return null;
    }

    const validatedMeta = await validateContractCBufferCooperative(
      contractC.data,
      contractC.metadata.instanceCount,
      { signal },
    );
    if (!validatedMeta || this.disposed || signal?.aborted) {
      return null;
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    if (this.disposed || signal?.aborted) {
      return null;
    }

    const crispGlyphSamples = buildCrispGlyphSamples(contractC.retainedTargets, builtAtlas.atlas);

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    if (this.disposed || signal?.aborted) {
      return null;
    }

    const nextPayload: RetainedRenderPayload = {
      builtAtlas,
      contractC,
      crispGlyphSamples,
      widthNorm: composition.widthNorm,
      heightNorm: composition.heightNorm,
    };

    // Retain CPU payload immediately so context loss/restore mid-upload always recovers full artwork
    this.retainedPayload = nextPayload;
    const startContextLossCount = this.contextLossCount;

    if (!this.isContextLost()) {
      const gl = this.gl;
      let stagingTexture: WebGLTexture | null = gl.createTexture();
      if (!stagingTexture) {
        throw new RendererError(
          'RESOURCE_ALLOCATION_FAILED',
          'WebGL2 failed to allocate replacement glyph atlas texture.',
        );
      }

      const cleanupStagingTexture = () => {
        if (stagingTexture && !this.isContextLost()) {
          gl.deleteTexture(stagingTexture);
        }
        stagingTexture = null;
      };

      try {
        this.beginAtlasUploadTo(stagingTexture, builtAtlas);

        for (let i = 0; i < builtAtlas.mipLevels.length; i += 1) {
          const mip = builtAtlas.mipLevels[i]!;
          if (mip.height >= 512 && typeof gl.texSubImage2D === 'function') {
            gl.texImage2D(
              gl.TEXTURE_2D,
              mip.level,
              gl.RGBA8,
              mip.width,
              mip.height,
              0,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              null,
            );
            const stripRows = mip.width >= 2048 ? 128 : 256;
            for (let y0 = 0; y0 < mip.height; y0 += stripRows) {
              const rows = Math.min(stripRows, mip.height - y0);
              const rowBytes = mip.width * 4;
              const view = mip.data.subarray(y0 * rowBytes, (y0 + rows) * rowBytes);
              gl.texSubImage2D(
                gl.TEXTURE_2D,
                mip.level,
                0,
                y0,
                mip.width,
                rows,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                view,
              );
              if (y0 + rows < mip.height) {
                await new Promise<void>((resolve) => {
                  setTimeout(resolve, 0);
                });
                if (this.disposed || signal?.aborted) {
                  cleanupStagingTexture();
                  return null;
                }
                if (this.isContextLost() || this.contextLossCount !== startContextLossCount) {
                  break;
                }
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, stagingTexture);
              }
            }
          } else {
            this.uploadAtlasMipLevelTo(stagingTexture, mip);
          }

          if (this.isContextLost() || this.contextLossCount !== startContextLossCount) {
            break;
          }

          if (i + 1 < builtAtlas.mipLevels.length) {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 0);
            });
            if (this.disposed || signal?.aborted) {
              cleanupStagingTexture();
              return null;
            }
            if (this.isContextLost() || this.contextLossCount !== startContextLossCount) {
              break;
            }
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, stagingTexture);
          }
        }

        if (
          !this.isContextLost() &&
          this.contextLossCount === startContextLossCount &&
          stagingTexture
        ) {
          this.finishAtlasUploadTo(stagingTexture, builtAtlas);
          const previousTexture = this.atlasTexture;
          this.atlasTexture = stagingTexture;
          stagingTexture = null;
          if (previousTexture) {
            gl.deleteTexture(previousTexture);
            this.atlasReplacementCount += 1;
          }
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
          });
          if (this.disposed || signal?.aborted) {
            return null;
          }
        } else {
          cleanupStagingTexture();
        }
      } catch (err) {
        cleanupStagingTexture();
        throw err;
      }

      if (!this.isContextLost() && this.contextLossCount === startContextLossCount) {
        this.bufferManager.uploadInstances(
          this.gl,
          contractC.data,
          contractC.metadata.instanceCount,
        );
        this.pipelineStatus = 'IDLE';
        this.errorCode = null;
        this.errorMessage = null;
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        if (this.disposed || signal?.aborted) {
          return null;
        }
      }
    }

    if (this.isContextLost()) {
      return contractC;
    }

    this.recomputeTransform();
    this.render();
    await this.waitForGpuDrawCompletion(signal);
    if (this.disposed || signal?.aborted) {
      return null;
    }
    if (!this.isContextLost()) {
      this.pipelineStatus = 'ACTIVE';
      this.errorCode = null;
      this.errorMessage = null;
      this.emitMetrics();
    }
    return contractC;
  }

  private async waitForGpuDrawCompletion(signal?: AbortSignal): Promise<void> {
    if (this.disposed || this.isContextLost() || signal?.aborted) {
      return;
    }
    const gl = this.gl;
    if (
      typeof gl.fenceSync !== 'function' ||
      typeof gl.getSyncParameter !== 'function' ||
      typeof gl.deleteSync !== 'function' ||
      typeof gl.flush !== 'function' ||
      gl.SYNC_GPU_COMMANDS_COMPLETE === undefined ||
      gl.SYNC_STATUS === undefined ||
      gl.SIGNALED === undefined
    ) {
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      return;
    }
    gl.flush();
    try {
      for (let attempt = 0; attempt < 125; attempt += 1) {
        if (this.disposed || this.isContextLost() || signal?.aborted) {
          break;
        }
        if (gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.SIGNALED) {
          break;
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 4);
        });
      }
    } finally {
      gl.deleteSync(sync);
    }
  }

  clearComposition(): void {
    this.assertNotDisposed();
    this.retainedPayload = null;
    this.elapsedMs = CANONICAL_ANIMATION_DURATION_MS;
    this.finishingIntensity = 0;
    this.finishingSweepOffset = FINISHING_SWEEP_MIN_DIAG;
    this.bufferManager.uploadInstances(this.gl, new Float32Array(0), 0);
    if (!this.isContextLost()) {
      if (this.atlasTexture) {
        const gl = this.gl;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 0);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA8,
          1,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array([0, 0, 0, 0]),
        );
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
      this.pipelineStatus = 'IDLE';
      this.errorCode = null;
      this.errorMessage = null;
    }
    this.recomputeTransform();
    this.render();
  }

  getHardwareCapabilities(): HardwareCapabilityReport | null {
    return this.hardwareCapabilities;
  }

  getLastRenderMs(): number {
    return this.lastRenderMs;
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
    this.finishingSweepOffset = Number.isFinite(frame.finishingSweepOffset)
      ? frame.finishingSweepOffset
      : FINISHING_SWEEP_MIN_DIAG;
    // Skip redundant metrics object allocation on 60-120Hz rAF ticks; React metrics remain decoupled
    this.render(false);
  }

  updateTrajectories(trajectories: readonly ParticleTrajectoryParams[]): void {
    this.assertNotDisposed();
    if (!this.retainedPayload) {
      return;
    }
    applyContractCTrajectories(this.retainedPayload.contractC, trajectories);
    if (!this.isContextLost()) {
      this.bufferManager.uploadInstances(
        this.gl,
        this.retainedPayload.contractC.data,
        this.retainedPayload.contractC.metadata.instanceCount,
      );
    }
    this.render();
  }

  resize(
    cssWidthPx: number,
    cssHeightPx: number,
    devicePixelRatio?: number,
  ): PortraitViewportTransform {
    this.assertNotDisposed();
    const prevCssWidth = this.cssWidthPx;
    const prevCssHeight = this.cssHeightPx;
    this.cssWidthPx = Math.max(1, Number.isFinite(cssWidthPx) ? cssWidthPx : 1);
    this.cssHeightPx = Math.max(1, Number.isFinite(cssHeightPx) ? cssHeightPx : 1);
    const transform = this.recomputeTransform(devicePixelRatio);

    const backingUnchanged =
      this.canvas.width === transform.backingWidthPx &&
      this.canvas.height === transform.backingHeightPx;
    if (!backingUnchanged) {
      this.canvas.width = transform.backingWidthPx;
      this.canvas.height = transform.backingHeightPx;
    } else if (
      Math.abs(this.cssWidthPx - prevCssWidth) < 0.5 &&
      Math.abs(this.cssHeightPx - prevCssHeight) < 0.5
    ) {
      return transform;
    }

    if (!this.isContextLost()) {
      this.gl.viewport(0, 0, transform.backingWidthPx, transform.backingHeightPx);
    }

    if (this.deferredInitMode && this.retainedPayload === null) {
      return transform;
    }
    this.render();
    return transform;
  }

  private recomputeTransform(overrideDpr?: number): PortraitViewportTransform {
    const rawDpr =
      overrideDpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const transform = computePortraitViewportTransform({
      widthNorm: this.retainedPayload?.widthNorm ?? 1,
      heightNorm: this.retainedPayload?.heightNorm ?? 1,
      cssWidthPx: this.cssWidthPx,
      cssHeightPx: this.cssHeightPx,
      rawDevicePixelRatio: rawDpr,
      qualityTier: this.qualityTier,
      camera: this.camera,
      atlasCellSizePx: this.retainedPayload?.builtAtlas.atlas.cellSizePx ?? 96,
      maxGlyphSizeNorm: this.retainedPayload?.contractC.maxGlyphSizeNorm ?? 0.026,
      crispGlyphSamples: this.retainedPayload?.crispGlyphSamples,
      maxViewportDims: this.maxViewportDims,
      adaptiveDprScale: this.adaptiveDprScale,
    });
    this.lastTransform = transform;
    return transform;
  }

  render(emitMetrics = true): void {
    if (this.disposed) {
      return;
    }
    if (this.isContextLost()) {
      if (emitMetrics) {
        this.emitMetrics();
      }
      return;
    }

    const startMs = performance.now();
    const gl = this.gl;
    const transform = this.lastTransform ?? this.recomputeTransform();

    gl.viewport(0, 0, transform.backingWidthPx, transform.backingHeightPx);
    gl.clearColor(
      this.backgroundColor.r,
      this.backgroundColor.g,
      this.backgroundColor.b,
      this.backgroundColor.a,
    );
    gl.clear(gl.COLOR_BUFFER_BIT);

    const instanceCount = this.bufferManager.getInstanceCount();
    // CF-04B: Render softly blurred, highlight-damped source residual beneath crisp glyphs.
    if (this.backgroundResidualStrength > 0 && this.sourceTextureResource && this.retainedPayload) {
      this.ensureResidualReady();
      if (this.residualProgram && this.residualTexture) {
        gl.useProgram(this.residualProgram.program);
        gl.uniform2f(
          this.residualProgram.uniforms.uViewportScale,
          transform.scaleX,
          transform.scaleY,
        );
        gl.uniform2f(
          this.residualProgram.uniforms.uViewportOffset,
          transform.offsetX,
          transform.offsetY,
        );
        gl.uniform2f(
          this.residualProgram.uniforms.uPortraitSize,
          this.retainedPayload.widthNorm,
          this.retainedPayload.heightNorm,
        );
        gl.uniform1i(this.residualProgram.uniforms.uResidualTexture, 1);
        gl.uniform1f(
          this.residualProgram.uniforms.uResidualStrength,
          this.backgroundResidualStrength,
        );
        if (this.residualProgram.uniforms.uResidualVibrance) {
          gl.uniform1f(
            this.residualProgram.uniforms.uResidualVibrance,
            computeResidualVibrance(this.colorVibrance),
          );
        }
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.residualTexture);
        this.bufferManager.bindVao(gl);
        gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
        gl.bindVertexArray(null);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
    }
    if (instanceCount > 0 && this.programState && this.atlasTexture) {
      gl.useProgram(this.programState.program);
      gl.uniform2f(this.programState.uniforms.uViewportScale, transform.scaleX, transform.scaleY);
      gl.uniform2f(
        this.programState.uniforms.uViewportOffset,
        transform.offsetX,
        transform.offsetY,
      );
      gl.uniform2f(
        this.programState.uniforms.uPortraitSize,
        this.retainedPayload?.widthNorm ?? 1,
        this.retainedPayload?.heightNorm ?? 1,
      );
      gl.uniform1i(this.programState.uniforms.uGlyphAtlas, 0);
      gl.uniform1i(this.programState.uniforms.uSourceTexture, 1);
      if (typeof gl.uniform1f === 'function') {
        gl.uniform1f(this.programState.uniforms.uUseSourceTexture, this.sourceTexture ? 1 : 0);
        if (this.programState.uniforms.uVibrance) {
          gl.uniform1f(this.programState.uniforms.uVibrance, this.colorVibrance);
        }
      }
      if (typeof gl.uniform1f === 'function') {
        if (this.programState.uniforms.uElapsedMs) {
          gl.uniform1f(this.programState.uniforms.uElapsedMs, this.elapsedMs);
        }
        if (this.programState.uniforms.uFinishingIntensity) {
          gl.uniform1f(this.programState.uniforms.uFinishingIntensity, this.finishingIntensity);
        }
        if (this.programState.uniforms.uFinishingSweepOffset) {
          gl.uniform1f(this.programState.uniforms.uFinishingSweepOffset, this.finishingSweepOffset);
        }
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
      if (this.sourceTexture) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
      }

      this.bufferManager.bindVao(gl);
      gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, instanceCount);
      gl.bindVertexArray(null);
      if (this.sourceTexture) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    this.lastRenderMs = Math.max(0, performance.now() - startMs);
    this.renderCount += 1;
    if (emitMetrics) {
      this.emitMetrics();
    }
  }

  getGpuResourceStats(): {
    readonly disposed: boolean;
    readonly contextLost: boolean;
    readonly hasProgram: boolean;
    readonly hasAtlasTexture: boolean;
    readonly instanceCount: number;
    readonly instanceBufferAllocatedBytes: number;
    readonly instanceBufferReallocations: number;
    readonly instanceBufferSubDataUpdates: number;
    readonly estimatedAtlasBytes: number;
    readonly adaptiveDprScale: number;
    readonly contextLossCount: number;
    readonly atlasReplacementCount: number;
    readonly activeContextObserverAttached: boolean;
  } {
    const uploadStats = this.bufferManager.getUploadStats();
    let estimatedAtlasBytes = 0;
    if (this.retainedPayload) {
      for (const mip of this.retainedPayload.builtAtlas.mipLevels) {
        estimatedAtlasBytes += mip.data.byteLength;
      }
    }
    return {
      disposed: this.disposed,
      contextLost: this.isContextLost(),
      hasProgram: this.programState !== null,
      hasAtlasTexture: this.atlasTexture !== null,
      instanceCount: this.bufferManager.getInstanceCount(),
      instanceBufferAllocatedBytes: uploadStats.allocatedByteCapacity,
      instanceBufferReallocations: uploadStats.reallocationCount,
      instanceBufferSubDataUpdates: uploadStats.subDataUpdateCount,
      estimatedAtlasBytes,
      adaptiveDprScale: this.adaptiveDprScale,
      contextLossCount: this.contextLossCount,
      atlasReplacementCount: this.atlasReplacementCount,
      activeContextObserverAttached: this.resizeObserver !== null,
    };
  }

  getMetrics(): PortraitRendererMetrics {
    const transform = this.lastTransform ?? this.recomputeTransform();
    const atlas = this.retainedPayload?.builtAtlas.atlas;
    return {
      backend: 'webgl2',
      pipelineStatus: this.pipelineStatus,
      qualityTier: this.qualityTier,
      instanceCount: this.bufferManager.getInstanceCount(),
      omittedTargetCount: this.retainedPayload?.contractC.omittedTargetCount ?? 0,
      omittedAtlasGraphemes: this.retainedPayload?.builtAtlas.omittedGraphemes ?? [],
      atlasCapacity: this.retainedPayload?.builtAtlas.maxSinglePageCapacity ?? 0,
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
      contextLossCount: this.contextLossCount,
      errorCode: this.errorCode,
      errorMessage: this.errorMessage,
    };
  }

  private emitMetrics(): void {
    this.onMetricsChange?.(this.getMetrics());
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new RendererError('DISPOSED', 'WebGL2PortraitRenderer method called after dispose().');
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    const gl = this.gl;
    const lost = gl.isContextLost();
    if (!lost) {
      this.bufferManager.dispose(gl);
      if (this.atlasTexture) {
        gl.deleteTexture(this.atlasTexture);
      }
      if (this.sourceTexture) {
        gl.deleteTexture(this.sourceTexture);
      }
      if (this.residualTexture) {
        gl.deleteTexture(this.residualTexture);
      }
      if (this.programState) {
        gl.deleteProgram(this.programState.program);
      }
      if (this.residualProgram) {
        gl.deleteProgram(this.residualProgram.program);
      }
    } else {
      this.bufferManager.dispose(null);
    }

    this.atlasTexture = null;
    this.sourceTexture = null;
    this.residualTexture = null;
    this.releaseResidualCanvas();
    this.sourceTextureResource = null;
    this.programState = null;
    this.residualProgram = null;
    this.retainedPayload = null;
    this.pipelineStatus = 'DISPOSED';
  }
}
