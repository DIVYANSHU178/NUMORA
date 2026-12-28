import { computeResidualVibrance, normalizeVibrance, VIBRANCE_NEUTRAL } from '../image/colorMath';
import {
  BACKGROUND_RESIDUAL_DEFAULT,
  createResidualShaderProgram,
  normalizeBackgroundResidualStrength,
  type CompiledResidualProgram,
} from '../renderer/backgroundResidual';
import { GPUInstanceBufferManager } from '../renderer/gpuInstanceBuffer';
import { createPortraitShaderProgram, type CompiledPortraitProgram } from '../renderer/shaders';
import {
  computeExportViewportTransform,
  renderExportWebGL2FrameToRgba,
  resolveExportClearRgba,
  uploadAtlasTextureToWebGL2,
  uploadImageTextureToWebGL2,
  type ExportWebGL2DrawState,
} from './exportWebglDraw';
import {
  validateExportRenderWorkerRequest,
  type ExportRenderCapabilitiesInfo,
  type ExportRenderWorkerErrorCode,
  type ExportRenderWorkerLifecycleState,
  type ExportRenderWorkerRequest,
  type ExportRenderWorkerResponse,
} from './exportRenderWorkerProtocol';

/** Minimal OffscreenCanvas-compatible interface allowing DOM-free testing in Node. */
export interface ExportOffscreenCanvasLike {
  width: number;
  height: number;
  getContext(contextId: 'webgl2', options?: WebGLContextAttributes): ExportWebGL2ContextLike | null;
  addEventListener?: ((type: string, listener: (event: Event) => void) => void) | undefined;
  removeEventListener?: ((type: string, listener: (event: Event) => void) => void) | undefined;
}

/** Minimal WebGL2 subset required by the runtime boundary (real browsers pass full WebGL2RenderingContext). */
export interface ExportWebGL2ContextLike {
  readonly MAX_TEXTURE_SIZE: number;
  readonly MAX_VIEWPORT_DIMS: number;
  getParameter(pname: number): unknown;
  isContextLost?: (() => boolean) | undefined;
  getExtension?: ((name: string) => unknown) | undefined;
}

export interface ExportRenderWorkerRuntimeDeps {
  readonly postResponse: (message: ExportRenderWorkerResponse, transfer?: Transferable[]) => void;
  readonly isOffscreenCanvasSupported?: (() => boolean) | undefined;
  readonly createOffscreenCanvas?:
    ((widthPx: number, heightPx: number) => ExportOffscreenCanvasLike) | undefined;
  /** Optional test hook overriding real WebGL2 frame rendering in DOM-free Node unit tests. */
  readonly mockRenderFrame?:
    | ((
        frameIndex: number,
        elapsedMs: number,
      ) => {
        readonly rgbaBuffer: ArrayBuffer;
        readonly renderMs?: number;
        readonly readbackMs?: number;
      })
    | undefined;
}

export interface ExportRenderWorkerRuntime {
  getState(): ExportRenderWorkerLifecycleState;
  getActiveJobId(): number | null;
  handleMessage(rawMessage: unknown): void;
  dispose(): void;
}

interface OwnedGpuResources {
  canvas: ExportOffscreenCanvasLike | null;
  gl: ExportWebGL2ContextLike | null;
  fullGl: WebGL2RenderingContext | null;
  contextLostListener: ((event: Event) => void) | null;
  bitmaps: ImageBitmap[];
  programState: CompiledPortraitProgram | null;
  residualProgram: CompiledResidualProgram | null;
  bufferManager: GPUInstanceBufferManager | null;
  atlasTexture: WebGLTexture | null;
  sourceTexture: WebGLTexture | null;
  residualTexture: WebGLTexture | null;
  drawState: ExportWebGL2DrawState | null;
}

function defaultIsOffscreenCanvasSupported(): boolean {
  return typeof OffscreenCanvas === 'function';
}

function defaultCreateOffscreenCanvas(
  widthPx: number,
  heightPx: number,
): ExportOffscreenCanvasLike {
  return new OffscreenCanvas(widthPx, heightPx) as unknown as ExportOffscreenCanvasLike;
}

function isFullWebGL2Context(gl: ExportWebGL2ContextLike): gl is WebGL2RenderingContext {
  const candidate = gl as Partial<WebGL2RenderingContext>;
  return (
    typeof candidate.createProgram === 'function' &&
    typeof candidate.createTexture === 'function' &&
    typeof candidate.createVertexArray === 'function' &&
    typeof candidate.drawElementsInstanced === 'function' &&
    typeof candidate.readPixels === 'function'
  );
}

function closeOwnedBitmaps(bitmaps: ImageBitmap[]): void {
  while (bitmaps.length > 0) {
    const bm = bitmaps.pop();
    if (!bm) {
      continue;
    }
    try {
      bm.close();
    } catch {
      // Ignore secondary bitmap close failures during teardown
    }
  }
}

function releaseOwnedSurface(resources: OwnedGpuResources): void {
  const {
    canvas,
    gl,
    fullGl,
    contextLostListener,
    programState,
    residualProgram,
    bufferManager,
    atlasTexture,
    sourceTexture,
    residualTexture,
  } = resources;

  resources.canvas = null;
  resources.gl = null;
  resources.fullGl = null;
  resources.contextLostListener = null;
  resources.programState = null;
  resources.residualProgram = null;
  resources.bufferManager = null;
  resources.atlasTexture = null;
  resources.sourceTexture = null;
  resources.residualTexture = null;
  resources.drawState = null;

  if (canvas && contextLostListener && typeof canvas.removeEventListener === 'function') {
    try {
      canvas.removeEventListener('webglcontextlost', contextLostListener);
    } catch {
      // Ignore listener teardown failures
    }
  }

  const isLost = gl && typeof gl.isContextLost === 'function' ? gl.isContextLost() : false;

  if (fullGl && !isLost) {
    try {
      if (atlasTexture) fullGl.deleteTexture(atlasTexture);
      if (sourceTexture) fullGl.deleteTexture(sourceTexture);
      if (residualTexture) fullGl.deleteTexture(residualTexture);
      if (programState) fullGl.deleteProgram(programState.program);
      if (residualProgram) fullGl.deleteProgram(residualProgram.program);
    } catch {
      // Ignore partial WebGL deletion failures during teardown
    }
  }

  if (bufferManager) {
    try {
      bufferManager.dispose(fullGl && !isLost ? fullGl : null);
    } catch {
      // Ignore buffer manager disposal errors
    }
  }

  if (gl && !isLost && typeof gl.getExtension === 'function') {
    try {
      const loseExt = gl.getExtension('WEBGL_lose_context') as
        { loseContext?: () => void } | null | undefined;
      loseExt?.loseContext?.();
    } catch {
      // Ignore loseContext failures during teardown
    }
  }

  if (canvas) {
    try {
      canvas.width = 0;
      canvas.height = 0;
    } catch {
      // Ignore canvas shrink errors
    }
  }

  closeOwnedBitmaps(resources.bitmaps);
}

function queryCapabilities(
  gl: ExportWebGL2ContextLike,
  widthPx: number,
  heightPx: number,
): ExportRenderCapabilitiesInfo {
  const maxTexRaw = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const maxTextureSizePx =
    typeof maxTexRaw === 'number' && Number.isFinite(maxTexRaw) && maxTexRaw > 0
      ? Math.floor(maxTexRaw)
      : 2048;

  const maxVpRaw = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  let maxViewportWidthPx = maxTextureSizePx;
  let maxViewportHeightPx = maxTextureSizePx;
  if (
    Array.isArray(maxVpRaw) ||
    (typeof maxVpRaw === 'object' && maxVpRaw !== null && 0 in maxVpRaw && 1 in maxVpRaw)
  ) {
    const vp = maxVpRaw as ArrayLike<unknown>;
    if (typeof vp[0] === 'number' && Number.isFinite(vp[0]) && vp[0] > 0) {
      maxViewportWidthPx = Math.floor(vp[0]);
    }
    if (typeof vp[1] === 'number' && Number.isFinite(vp[1]) && vp[1] > 0) {
      maxViewportHeightPx = Math.floor(vp[1]);
    }
  }

  return {
    backend: 'webgl2',
    canvasWidthPx: widthPx,
    canvasHeightPx: heightPx,
    maxTextureSizePx,
    maxViewportWidthPx,
    maxViewportHeightPx,
  };
}

function initializeFullWebGL2Scene(
  gl: WebGL2RenderingContext,
  req: Extract<ExportRenderWorkerRequest, { type: 'INIT_EXPORT_SCENE' }>,
  caps: ExportRenderCapabilitiesInfo,
  owned: OwnedGpuResources,
): void {
  if (
    req.atlas.textureWidth > caps.maxTextureSizePx ||
    req.atlas.textureHeight > caps.maxTextureSizePx
  ) {
    throw new Error(
      `Atlas dimensions (${req.atlas.textureWidth}x${req.atlas.textureHeight}) exceed MAX_TEXTURE_SIZE (${caps.maxTextureSizePx}).`,
    );
  }

  const transform = computeExportViewportTransform({
    widthNorm: req.widthNorm,
    heightNorm: req.heightNorm,
    widthPx: req.widthPx,
    heightPx: req.heightPx,
    atlasCellSizePx: req.atlas.cellSizePx,
    maxGlyphSizeNorm: req.contractC.maxGlyphSizeNorm,
    maxViewportDims: [caps.maxViewportWidthPx, caps.maxViewportHeightPx],
  });

  if (transform.backingWidthPx !== req.widthPx || transform.backingHeightPx !== req.heightPx) {
    throw new Error(
      `Requested ${req.widthPx}x${req.heightPx} exceeds GPU viewport limit (${transform.backingWidthPx}x${transform.backingHeightPx}).`,
    );
  }

  // Exact same WebGL2 state as main-thread exportRenderer.ts
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const programState = createPortraitShaderProgram(gl);
  owned.programState = programState;

  const bufferManager = new GPUInstanceBufferManager();
  bufferManager.initialize(gl);
  owned.bufferManager = bufferManager;

  const instanceFloats = new Float32Array(req.contractC.buffer);
  bufferManager.uploadInstances(gl, instanceFloats, req.contractC.instanceCount);

  const mipUploads = req.atlas.mipLevels.map((mip) => ({
    level: mip.level,
    width: mip.width,
    height: mip.height,
    data: new Uint8Array(mip.buffer),
  }));
  const atlasTexture = uploadAtlasTextureToWebGL2(gl, req.atlas.maxMipLevel, mipUploads);
  owned.atlasTexture = atlasTexture;

  let sourceTexture: WebGLTexture | null = null;
  if (req.sourceBitmap) {
    sourceTexture = uploadImageTextureToWebGL2(gl, req.sourceBitmap, 'source');
    owned.sourceTexture = sourceTexture;
  }

  const colorVibrance = normalizeVibrance(req.colorVibrance, VIBRANCE_NEUTRAL);
  const residualVibrance = computeResidualVibrance(colorVibrance);
  const residualStrength = normalizeBackgroundResidualStrength(
    req.backgroundResidualStrength,
    BACKGROUND_RESIDUAL_DEFAULT,
  );
  const shouldRenderResidual = req.background.mode === 'solid' && residualStrength > 0;

  let residualProgram: CompiledResidualProgram | null = null;
  let residualTexture: WebGLTexture | null = null;
  if (shouldRenderResidual && req.residualBitmap) {
    residualProgram = createResidualShaderProgram(gl);
    owned.residualProgram = residualProgram;
    residualTexture = uploadImageTextureToWebGL2(gl, req.residualBitmap, 'residual');
    owned.residualTexture = residualTexture;
  }

  // Source and residual bitmaps are already uploaded to GPU textures; close them immediately to free RAM.
  closeOwnedBitmaps(owned.bitmaps);

  owned.drawState = {
    widthPx: req.widthPx,
    heightPx: req.heightPx,
    widthNorm: req.widthNorm,
    heightNorm: req.heightNorm,
    clearRgba: resolveExportClearRgba(req.background),
    transform,
    programState,
    bufferManager,
    atlasTexture,
    sourceTexture,
    residualProgram,
    residualTexture,
    shouldRenderResidual,
    residualStrength,
    residualVibrance,
    colorVibrance,
  };
}

/**
 * Pure, DOM-independent Export Render Worker runtime (M7C-2).
 * Reuses `exportWebglDraw.ts` verbatim for shaders, uploads, blending, synchronous
 * `gl.readPixels()`, vertical row flip, and alpha unpremultiplication inside an
 * isolated OffscreenCanvas WebGL2 context.
 */
export function createExportRenderWorkerRuntime(
  deps: ExportRenderWorkerRuntimeDeps,
): ExportRenderWorkerRuntime {
  const isOffscreenSupported = deps.isOffscreenCanvasSupported ?? defaultIsOffscreenCanvasSupported;
  const createOffscreenCanvas = deps.createOffscreenCanvas ?? defaultCreateOffscreenCanvas;

  let state: ExportRenderWorkerLifecycleState = 'IDLE';
  let activeJobId: number | null = null;
  let expectedFrameIndex = 0;
  let terminalDisposed = false;
  const cancelledJobIds = new Set<number>();

  const owned: OwnedGpuResources = {
    canvas: null,
    gl: null,
    fullGl: null,
    contextLostListener: null,
    bitmaps: [],
    programState: null,
    residualProgram: null,
    bufferManager: null,
    atlasTexture: null,
    sourceTexture: null,
    residualTexture: null,
    drawState: null,
  };

  const safeEmit = (message: ExportRenderWorkerResponse, transfer?: Transferable[]): void => {
    if (terminalDisposed) {
      return;
    }
    deps.postResponse(message, transfer);
  };

  const emitError = (
    jobId: number,
    code: ExportRenderWorkerErrorCode,
    message: string,
    requestId?: number,
  ): void => {
    safeEmit({
      type: 'ERROR',
      jobId,
      code,
      message,
      ...(requestId !== undefined ? { requestId } : {}),
    });
  };

  const failJob = (
    jobId: number,
    code: ExportRenderWorkerErrorCode,
    message: string,
    requestId?: number,
  ): void => {
    releaseOwnedSurface(owned);
    state = 'FAILED';
    emitError(jobId, code, message, requestId);
  };

  const transitionToCancelled = (jobId: number): void => {
    cancelledJobIds.add(jobId);
    if (activeJobId === null || activeJobId === jobId) {
      releaseOwnedSurface(owned);
      activeJobId = jobId;
      state = 'CANCELLED';
    }
    safeEmit({ type: 'CANCELLED', jobId });
  };

  const transitionToDisposed = (jobId?: number): void => {
    if (terminalDisposed) {
      return;
    }
    const responseJobId = jobId ?? activeJobId;
    releaseOwnedSurface(owned);
    cancelledJobIds.clear();
    state = 'DISPOSED';
    if (responseJobId !== null && responseJobId > 0) {
      safeEmit({ type: 'DISPOSED', jobId: responseJobId });
    }
    terminalDisposed = true;
  };

  return {
    getState() {
      return state;
    },

    getActiveJobId() {
      return activeJobId;
    },

    dispose() {
      transitionToDisposed();
    },

    handleMessage(rawMessage: unknown) {
      if (terminalDisposed || state === 'DISPOSED') {
        return;
      }

      const validated = validateExportRenderWorkerRequest(rawMessage);
      if (!validated.ok) {
        emitError(validated.jobId, validated.code, validated.message);
        return;
      }

      const req = validated.value;

      if (req.type === 'DISPOSE') {
        if (activeJobId !== null && req.jobId !== activeJobId) {
          emitError(
            req.jobId,
            'INVALID_JOB',
            `DISPOSE jobId ${req.jobId} does not match active jobId ${activeJobId}.`,
          );
          return;
        }
        transitionToDisposed(req.jobId);
        return;
      }

      if (req.type === 'CANCEL') {
        if (activeJobId !== null && req.jobId !== activeJobId) {
          emitError(
            req.jobId,
            'INVALID_JOB',
            `CANCEL jobId ${req.jobId} does not match active jobId ${activeJobId}.`,
          );
          return;
        }
        if (state === 'CANCELLED') {
          safeEmit({ type: 'CANCELLED', jobId: req.jobId });
          return;
        }
        transitionToCancelled(req.jobId);
        return;
      }

      if (cancelledJobIds.has(req.jobId) || state === 'CANCELLED') {
        return;
      }

      if (req.type === 'INIT_EXPORT_SCENE') {
        const initBitmaps: ImageBitmap[] = [];
        if (req.sourceBitmap) initBitmaps.push(req.sourceBitmap);
        if (req.residualBitmap) initBitmaps.push(req.residualBitmap);

        if (state !== 'IDLE') {
          closeOwnedBitmaps(initBitmaps);
          emitError(
            req.jobId,
            'INVALID_MESSAGE',
            `Cannot initialize export scene while worker is in state "${state}".`,
          );
          return;
        }

        activeJobId = req.jobId;
        expectedFrameIndex = 0;
        state = 'INITIALIZING';
        owned.bitmaps = initBitmaps;

        if (!isOffscreenSupported()) {
          failJob(
            req.jobId,
            'OFFSCREEN_CANVAS_UNAVAILABLE',
            'OffscreenCanvas is unavailable inside the export render worker.',
          );
          return;
        }

        let canvas: ExportOffscreenCanvasLike;
        try {
          canvas = createOffscreenCanvas(req.widthPx, req.heightPx);
        } catch (err) {
          failJob(
            req.jobId,
            'RESOURCE_INITIALIZATION_FAILED',
            err instanceof Error
              ? err.message
              : 'Failed to allocate OffscreenCanvas for export rendering.',
          );
          return;
        }
        owned.canvas = canvas;

        let gl: ExportWebGL2ContextLike | null;
        try {
          gl = canvas.getContext('webgl2', {
            alpha: true,
            antialias: false,
            depth: false,
            stencil: false,
            premultipliedAlpha: true,
            preserveDrawingBuffer: true,
            powerPreference: 'high-performance',
          });
        } catch (err) {
          failJob(
            req.jobId,
            'WEBGL2_UNAVAILABLE',
            err instanceof Error
              ? err.message
              : 'WebGL2 context creation threw inside OffscreenCanvas worker.',
          );
          return;
        }

        if (!gl) {
          failJob(
            req.jobId,
            'WEBGL2_UNAVAILABLE',
            'OffscreenCanvas did not return a WebGL2RenderingContext.',
          );
          return;
        }
        owned.gl = gl;

        if (typeof canvas.addEventListener === 'function') {
          const onLost = (event: Event) => {
            if (typeof event.preventDefault === 'function') {
              event.preventDefault();
            }
            if (terminalDisposed || state === 'CANCELLED' || state === 'DISPOSED') {
              return;
            }
            failJob(req.jobId, 'CONTEXT_LOST', 'Export OffscreenCanvas WebGL2 context was lost.');
          };
          owned.contextLostListener = onLost;
          canvas.addEventListener('webglcontextlost', onLost);
        }

        let capabilities: ExportRenderCapabilitiesInfo;
        try {
          capabilities = queryCapabilities(gl, req.widthPx, req.heightPx);
        } catch (err) {
          failJob(
            req.jobId,
            'RESOURCE_INITIALIZATION_FAILED',
            err instanceof Error
              ? err.message
              : 'Failed to query WebGL2 capabilities in export render worker.',
          );
          return;
        }

        if (isFullWebGL2Context(gl)) {
          owned.fullGl = gl;
          try {
            initializeFullWebGL2Scene(gl, req, capabilities, owned);
          } catch (err) {
            const msg =
              err instanceof Error
                ? err.message
                : 'Failed to initialize WebGL2 export scene resources.';
            const code: ExportRenderWorkerErrorCode = msg.toLowerCase().includes('viewport limit')
              ? 'INVALID_DIMENSIONS'
              : 'RESOURCE_INITIALIZATION_FAILED';
            failJob(req.jobId, code, msg);
            return;
          }
        } else if (!deps.mockRenderFrame) {
          failJob(
            req.jobId,
            'WEBGL2_UNAVAILABLE',
            'WebGL2 context is missing required rendering methods for export.',
          );
          return;
        }

        if (terminalDisposed || cancelledJobIds.has(req.jobId)) {
          releaseOwnedSurface(owned);
          return;
        }

        state = 'READY';
        safeEmit({ type: 'SCENE_READY', jobId: req.jobId, capabilities });
        return;
      }

      // req.type === 'RENDER_FRAME'
      if (activeJobId !== req.jobId) {
        emitError(
          req.jobId,
          'INVALID_JOB',
          `RENDER_FRAME jobId ${req.jobId} does not match active jobId ${String(activeJobId)}.`,
          req.requestId,
        );
        return;
      }
      if (state !== 'READY') {
        emitError(
          req.jobId,
          'INVALID_MESSAGE',
          `Cannot render frame while export render worker is in state "${state}".`,
          req.requestId,
        );
        return;
      }
      if (req.frameIndex !== expectedFrameIndex) {
        failJob(
          req.jobId,
          'INVALID_MESSAGE',
          `Out-of-order frameIndex ${req.frameIndex}; expected ${expectedFrameIndex}.`,
          req.requestId,
        );
        return;
      }
      if (req.outputMode === 'blob') {
        emitError(
          req.jobId,
          'RENDER_FAILED',
          'Direct blob encoding inside the export render worker is deferred to M7C-3.',
          req.requestId,
        );
        return;
      }

      if (deps.mockRenderFrame && !owned.fullGl) {
        try {
          const mockOut = deps.mockRenderFrame(req.frameIndex, req.elapsedMs);
          expectedFrameIndex += 1;
          safeEmit(
            {
              type: 'FRAME_RGBA',
              jobId: req.jobId,
              requestId: req.requestId,
              frameIndex: req.frameIndex,
              rgbaBuffer: mockOut.rgbaBuffer,
              ...(mockOut.renderMs !== undefined ? { renderMs: mockOut.renderMs } : {}),
              ...(mockOut.readbackMs !== undefined ? { readbackMs: mockOut.readbackMs } : {}),
            },
            [mockOut.rgbaBuffer],
          );
        } catch (err) {
          failJob(
            req.jobId,
            'RENDER_FAILED',
            err instanceof Error ? err.message : 'Mock export frame render failed.',
            req.requestId,
          );
        }
        return;
      }

      const gl = owned.fullGl;
      const drawState = owned.drawState;
      if (!gl || !drawState) {
        failJob(
          req.jobId,
          'RENDER_FAILED',
          'Export WebGL2 draw pipeline is not initialized.',
          req.requestId,
        );
        return;
      }
      if (gl.isContextLost()) {
        failJob(
          req.jobId,
          'CONTEXT_LOST',
          'Export OffscreenCanvas WebGL2 context was lost prior to frame render.',
          req.requestId,
        );
        return;
      }

      try {
        const result = renderExportWebGL2FrameToRgba(gl, drawState, req.elapsedMs);
        expectedFrameIndex += 1;
        const ownedBuffer = result.rgba.buffer as ArrayBuffer;
        safeEmit(
          {
            type: 'FRAME_RGBA',
            jobId: req.jobId,
            requestId: req.requestId,
            frameIndex: req.frameIndex,
            rgbaBuffer: ownedBuffer,
            renderMs: result.renderMs,
            readbackMs: result.readbackMs,
          },
          [ownedBuffer],
        );
      } catch (err) {
        const isLost =
          (err instanceof Error && err.message.toLowerCase().includes('context lost')) ||
          gl.isContextLost();
        failJob(
          req.jobId,
          isLost ? 'CONTEXT_LOST' : 'RENDER_FAILED',
          err instanceof Error ? err.message : 'Export render worker failed to render frame.',
          req.requestId,
        );
      }
    },
  };
}
