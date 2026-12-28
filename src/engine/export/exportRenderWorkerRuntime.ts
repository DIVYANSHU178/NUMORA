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
  createExportReadbackScratchBuffer,
  releaseExportReadbackScratchBuffer,
  renderExportWebGL2FrameDraw,
  renderExportWebGL2FrameToRgba,
  resolveExportClearRgba,
  uploadAtlasTextureToWebGL2,
  uploadImageTextureToWebGL2,
  type ExportReadbackScratchBuffer,
  type ExportWebGL2DrawState,
} from './exportWebglDraw';
import { parseHexBackgroundColor } from '../renderer/rendererTypes';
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
  convertToBlob?:
    | ((options?: { readonly type?: string; readonly quality?: number }) => Promise<Blob>)
    | undefined;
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
  /** Optional override for missing-ACK watchdog timeout in GIF relay (defaults to 60,000 ms). */
  readonly gifRelayAckTimeoutMs?: number | undefined;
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
  activeRelayPort: MessagePort | null;
  cancelRelayWaiters: (() => void) | null;
  activeVideoEncoder: VideoEncoder | null;
  readbackScratch: ExportReadbackScratchBuffer;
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

function closeRelayPort(resources: OwnedGpuResources): void {
  const cancelWaiters = resources.cancelRelayWaiters;
  resources.cancelRelayWaiters = null;
  if (cancelWaiters) {
    try {
      cancelWaiters();
    } catch {
      // Ignore waiter teardown failures
    }
  }
  const port = resources.activeRelayPort;
  if (!port) {
    return;
  }
  resources.activeRelayPort = null;
  try {
    port.onmessage = null;
    port.onmessageerror = null;
    port.close();
  } catch {
    // Ignore close errors during teardown
  }
}

function closeVideoEncoder(resources: OwnedGpuResources): void {
  const enc = resources.activeVideoEncoder;
  if (!enc) {
    return;
  }
  resources.activeVideoEncoder = null;
  try {
    if (enc.state !== 'closed') {
      enc.close();
    }
  } catch {
    // Ignore close errors during teardown
  }
}

function releaseOwnedSurface(resources: OwnedGpuResources): void {
  closeRelayPort(resources);
  closeVideoEncoder(resources);
  releaseExportReadbackScratchBuffer(resources.readbackScratch);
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
  let asyncOperationActive = false;
  let terminalDisposed = false;
  const cancelledJobIds = new Set<number>();

  const owned: OwnedGpuResources = {
    canvas: null,
    gl: null,
    fullGl: null,
    contextLostListener: null,
    bitmaps: [],
    activeRelayPort: null,
    cancelRelayWaiters: null,
    activeVideoEncoder: null,
    readbackScratch: createExportReadbackScratchBuffer(),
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

      if (req.type === 'START_GIF_RELAY') {
        const closeIncomingPort = (): void => {
          try {
            req.port.onmessage = null;
            req.port.onmessageerror = null;
            req.port.close();
          } catch {
            // Ignore close failures
          }
        };
        if (activeJobId !== req.jobId) {
          closeIncomingPort();
          emitError(
            req.jobId,
            'INVALID_JOB',
            `START_GIF_RELAY jobId ${req.jobId} does not match active jobId ${String(activeJobId)}.`,
            req.requestId,
          );
          return;
        }
        if (state !== 'READY' || asyncOperationActive) {
          closeIncomingPort();
          emitError(
            req.jobId,
            'INVALID_MESSAGE',
            `Cannot start GIF relay while worker is in state "${state}" (busy=${asyncOperationActive}).`,
            req.requestId,
          );
          return;
        }
        if (expectedFrameIndex !== 0) {
          closeIncomingPort();
          failJob(
            req.jobId,
            'INVALID_MESSAGE',
            `START_GIF_RELAY must start at frame 0 (expected ${expectedFrameIndex}).`,
            req.requestId,
          );
          return;
        }

        asyncOperationActive = true;
        owned.activeRelayPort = req.port;
        const jobId = req.jobId;
        const requestId = req.requestId;
        const gifJobId = req.gifJobId;
        const frames = req.frames;
        const totalFrames = frames.length;
        const port = req.port;
        const RELAY_PROGRESS_THROTTLE_MS = 40;
        /**
         * M7C-4A bounded two-frame inter-worker pipeline:
         * - At most 1 frame actively being encoded by `gifEncoder.worker`.
         * - At most 1 additional frame buffered/in flight over the ordered MessagePort.
         * - Strictly zero unbounded pending frame queues.
         */
        const MAX_IN_FLIGHT_GIF_FRAMES = 2;
        const ackTimeoutMs =
          typeof deps.gifRelayAckTimeoutMs === 'number' &&
          Number.isFinite(deps.gifRelayAckTimeoutMs) &&
          deps.gifRelayAckTimeoutMs > 0
            ? deps.gifRelayAckTimeoutMs
            : 60_000;

        void (async () => {
          let totalRenderMs = 0;
          let totalReadbackMs = 0;
          let lastProgressEmitMs = 0;
          let inFlightCount = 0;
          let nextExpectedAckIndex = 0;
          let fatalError: Error | null = null;
          let cancelled = false;
          let ackTimer: ReturnType<typeof setTimeout> | null = null;
          let waiterWake: (() => void) | null = null;

          const clearAckTimer = (): void => {
            if (ackTimer !== null) {
              clearTimeout(ackTimer);
              ackTimer = null;
            }
          };

          const wakeWaiter = (): void => {
            const wake = waiterWake;
            waiterWake = null;
            if (wake) {
              wake();
            }
          };

          const recordFatal = (err: Error): void => {
            if (fatalError || cancelled) {
              return;
            }
            fatalError = err;
            clearAckTimer();
            wakeWaiter();
          };

          const scheduleAckTimer = (): void => {
            clearAckTimer();
            if (inFlightCount <= 0 || fatalError || cancelled) {
              return;
            }
            ackTimer = setTimeout(() => {
              ackTimer = null;
              if (inFlightCount > 0 && !fatalError && !cancelled) {
                recordFatal(
                  new Error(
                    `GIF relay timed out waiting for acknowledgement of frame ${nextExpectedAckIndex} after ${ackTimeoutMs}ms.`,
                  ),
                );
              }
            }, ackTimeoutMs);
          };

          const isAborted = (): boolean =>
            cancelled || terminalDisposed || cancelledJobIds.has(jobId) || state !== 'READY';
          const hasFatalError = (): boolean => fatalError !== null;

          const onMessage = (ev: MessageEvent<unknown>): void => {
            if (fatalError || isAborted()) {
              return;
            }
            const data = ev.data as {
              type?: unknown;
              jobId?: unknown;
              frameIndex?: unknown;
              encodeMs?: unknown;
              message?: unknown;
            } | null;
            if (!data || typeof data !== 'object' || data.jobId !== gifJobId) {
              return;
            }
            if (data.type === 'ERROR') {
              recordFatal(
                new Error(
                  typeof data.message === 'string'
                    ? data.message
                    : 'GIF encoder worker reported an error over relay port.',
                ),
              );
              return;
            }
            if (data.type === 'FRAME_ENCODED') {
              if (inFlightCount <= 0) {
                recordFatal(
                  new Error(
                    `Unexpected GIF relay ACK ${String(data.frameIndex)} with no frames in flight.`,
                  ),
                );
                return;
              }
              if (
                typeof data.frameIndex !== 'number' ||
                !Number.isInteger(data.frameIndex) ||
                data.frameIndex < 0
              ) {
                recordFatal(
                  new Error(`Invalid GIF relay ACK frameIndex: ${String(data.frameIndex)}.`),
                );
                return;
              }
              if (data.frameIndex < nextExpectedAckIndex) {
                recordFatal(
                  new Error(
                    `Duplicate GIF relay ACK ${data.frameIndex} (expected ${nextExpectedAckIndex}).`,
                  ),
                );
                return;
              }
              if (data.frameIndex !== nextExpectedAckIndex) {
                recordFatal(
                  new Error(
                    `GIF relay out-of-order ACK ${data.frameIndex} (expected ${nextExpectedAckIndex}).`,
                  ),
                );
                return;
              }

              const ackIndex = data.frameIndex;
              const ackDesc = frames[ackIndex]!;
              const encodeMs =
                typeof data.encodeMs === 'number' && Number.isFinite(data.encodeMs)
                  ? data.encodeMs
                  : 0;
              inFlightCount -= 1;
              nextExpectedAckIndex += 1;
              if (inFlightCount > 0) {
                scheduleAckTimer();
              } else {
                clearAckTimer();
              }

              const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
              if (
                ackIndex === 0 ||
                ackIndex === totalFrames - 1 ||
                now - lastProgressEmitMs >= RELAY_PROGRESS_THROTTLE_MS
              ) {
                safeEmit({
                  type: 'RELAY_PROGRESS',
                  jobId,
                  requestId,
                  frameIndex: ackDesc.frameIndex,
                  totalFrames,
                  stage: ackDesc.stage,
                  encodeMs,
                });
                lastProgressEmitMs = now;
              }
              wakeWaiter();
            }
          };

          const onMessageError = (): void => {
            recordFatal(new Error('GIF relay port failed to deserialize acknowledgement.'));
          };

          const onPortClose = (): void => {
            if (inFlightCount > 0 && !fatalError && !isAborted()) {
              recordFatal(
                new Error(
                  `GIF relay port closed unexpectedly with ${inFlightCount} unacknowledged frame(s) (next expected ${nextExpectedAckIndex}).`,
                ),
              );
            }
          };

          const waitUntil = async (predicate: () => boolean): Promise<void> => {
            while (!predicate() && !hasFatalError() && !isAborted()) {
              await new Promise<void>((resolve) => {
                waiterWake = resolve;
              });
            }
            if (fatalError) {
              throw fatalError;
            }
          };

          owned.cancelRelayWaiters = () => {
            cancelled = true;
            clearAckTimer();
            wakeWaiter();
          };
          port.onmessage = onMessage;
          port.onmessageerror = onMessageError;
          if (typeof port.addEventListener === 'function') {
            port.addEventListener('close', onPortClose);
          }

          try {
            for (let i = 0; i < totalFrames; i += 1) {
              // Strictly bounded: never hold more than MAX_IN_FLIGHT_GIF_FRAMES (2) outstanding.
              if (inFlightCount >= MAX_IN_FLIGHT_GIF_FRAMES) {
                await waitUntil(() => inFlightCount < MAX_IN_FLIGHT_GIF_FRAMES);
              }
              if (fatalError) {
                throw fatalError;
              }
              if (isAborted()) {
                return;
              }

              const desc = frames[i]!;
              let rgbaBuffer: ArrayBuffer;
              let renderMs = 0;
              let readbackMs = 0;

              if (deps.mockRenderFrame && !owned.fullGl) {
                const mockOut = deps.mockRenderFrame(desc.frameIndex, desc.renderElapsedMs);
                rgbaBuffer = mockOut.rgbaBuffer;
                renderMs = mockOut.renderMs ?? 0;
                readbackMs = mockOut.readbackMs ?? 0;
              } else {
                const gl = owned.fullGl;
                const drawState = owned.drawState;
                if (!gl || !drawState) {
                  throw new Error('Export WebGL2 draw pipeline is not initialized.');
                }
                if (gl.isContextLost()) {
                  throw new Error('Export OffscreenCanvas WebGL2 context lost during GIF relay.');
                }
                const rendered = renderExportWebGL2FrameToRgba(
                  gl,
                  drawState,
                  desc.renderElapsedMs,
                  owned.readbackScratch,
                );
                rgbaBuffer = rendered.rgba.buffer as ArrayBuffer;
                renderMs = rendered.renderMs;
                readbackMs = rendered.readbackMs;
              }

              totalRenderMs += renderMs;
              totalReadbackMs += readbackMs;
              expectedFrameIndex = i + 1;

              if (fatalError) {
                throw fatalError;
              }
              if (isAborted()) {
                return;
              }

              // Increment before postMessage so synchronous mock ports never see inFlightCount === 0.
              inFlightCount += 1;
              if (inFlightCount === 1) {
                scheduleAckTimer();
              }
              const isGuaranteedOpaque =
                owned.fullGl !== null &&
                owned.drawState !== null &&
                owned.drawState.clearRgba.a >= 1;
              try {
                port.postMessage(
                  {
                    type: 'ENCODE_FRAME',
                    jobId: gifJobId,
                    frameIndex: desc.frameIndex,
                    delayMs: desc.delayMs,
                    stage: desc.stage,
                    rgbaBuffer,
                    ...(isGuaranteedOpaque ? { guaranteedOpaque: true } : {}),
                  },
                  [rgbaBuffer],
                );
              } catch (err) {
                inFlightCount = Math.max(0, inFlightCount - 1);
                if (inFlightCount === 0) {
                  clearAckTimer();
                }
                throw err;
              }
            }

            // Drain all remaining in-flight acknowledgements before emitting RELAY_COMPLETE.
            if (inFlightCount > 0) {
              await waitUntil(() => inFlightCount === 0);
            }
            if (fatalError) {
              throw fatalError;
            }
            if (isAborted()) {
              return;
            }
            if (nextExpectedAckIndex !== totalFrames) {
              throw new Error(
                `GIF relay ended with ${nextExpectedAckIndex} of ${totalFrames} frames acknowledged.`,
              );
            }

            clearAckTimer();
            if (typeof port.removeEventListener === 'function') {
              port.removeEventListener('close', onPortClose);
            }
            owned.cancelRelayWaiters = null;
            releaseExportReadbackScratchBuffer(owned.readbackScratch);
            closeRelayPort(owned);
            asyncOperationActive = false;
            safeEmit({
              type: 'RELAY_COMPLETE',
              jobId,
              requestId,
              totalFrames,
              renderMs: totalRenderMs,
              readbackMs: totalReadbackMs,
            });
          } catch (err) {
            clearAckTimer();
            if (typeof port.removeEventListener === 'function') {
              port.removeEventListener('close', onPortClose);
            }
            owned.cancelRelayWaiters = null;
            releaseExportReadbackScratchBuffer(owned.readbackScratch);
            asyncOperationActive = false;
            if (isAborted()) {
              closeRelayPort(owned);
              return;
            }
            const msg = err instanceof Error ? err.message : 'GIF worker relay failed.';
            const isLost = msg.toLowerCase().includes('context lost');
            failJob(jobId, isLost ? 'CONTEXT_LOST' : 'RENDER_FAILED', msg, requestId);
          } finally {
            clearAckTimer();
            if (typeof port.removeEventListener === 'function') {
              port.removeEventListener('close', onPortClose);
            }
            if (owned.cancelRelayWaiters) {
              owned.cancelRelayWaiters = null;
            }
            releaseExportReadbackScratchBuffer(owned.readbackScratch);
            asyncOperationActive = false;
            if (isAborted()) {
              closeRelayPort(owned);
            }
          }
        })();
        return;
      }

      if (req.type === 'RUN_VIDEO_EXPORT') {
        if (activeJobId !== req.jobId) {
          emitError(
            req.jobId,
            'INVALID_JOB',
            `RUN_VIDEO_EXPORT jobId ${req.jobId} does not match active jobId ${String(activeJobId)}.`,
            req.requestId,
          );
          return;
        }
        if (state !== 'READY' || asyncOperationActive) {
          emitError(
            req.jobId,
            'INVALID_MESSAGE',
            `Cannot start video export while worker is in state "${state}" (busy=${asyncOperationActive}).`,
            req.requestId,
          );
          return;
        }
        const gl = owned.fullGl;
        const drawState = owned.drawState;
        const canvas = owned.canvas;
        if (
          !gl ||
          !drawState ||
          !canvas ||
          typeof OffscreenCanvas === 'undefined' ||
          !(canvas instanceof OffscreenCanvas) ||
          typeof VideoEncoder !== 'function' ||
          typeof VideoFrame !== 'function'
        ) {
          emitError(
            req.jobId,
            'RENDER_FAILED',
            'Worker WebCodecs video encoding APIs are unavailable.',
            req.requestId,
          );
          return;
        }

        asyncOperationActive = true;
        const jobId = req.jobId;
        const requestId = req.requestId;
        const frames = req.frames;
        const totalFrames = frames.length;
        const keyFrameInterval = Math.max(1, Math.round(req.fps));
        const MAX_ENCODE_QUEUE = 4;
        const clearOverrideRgba =
          drawState.clearRgba.a < 1 ? parseHexBackgroundColor(req.fallbackOpaqueHex) : undefined;

        void (async () => {
          let totalRenderMs = 0;
          const encodeStartedMs =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
          let encoderFailure: Error | null = null;
          let lastProgressEmitMs = 0;

          try {
            let addVideoChunk: (chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata) => void;
            let finalizeMuxer: () => ArrayBuffer;

            if (req.format === 'WEBM') {
              const { ArrayBufferTarget, Muxer } = await import('webm-muxer');
              const target = new ArrayBufferTarget();
              const muxer = new Muxer({
                target,
                type: 'webm',
                firstTimestampBehavior: 'strict',
                video: {
                  codec: req.muxerCodec === 'V_VP8' ? 'V_VP8' : 'V_VP9',
                  width: drawState.widthPx,
                  height: drawState.heightPx,
                  frameRate: req.fps,
                },
              });
              addVideoChunk = (chunk, meta) => muxer.addVideoChunk(chunk, meta);
              finalizeMuxer = () => {
                muxer.finalize();
                return target.buffer;
              };
            } else {
              const { ArrayBufferTarget, Muxer } = await import('mp4-muxer');
              const target = new ArrayBufferTarget();
              const muxer = new Muxer({
                target,
                fastStart: 'in-memory',
                firstTimestampBehavior: 'strict',
                video: {
                  codec: 'avc',
                  width: drawState.widthPx,
                  height: drawState.heightPx,
                  frameRate: req.fps,
                },
              });
              addVideoChunk = (chunk, meta) => muxer.addVideoChunk(chunk, meta);
              finalizeMuxer = () => {
                muxer.finalize();
                return target.buffer;
              };
            }

            if (terminalDisposed || cancelledJobIds.has(jobId) || state !== 'READY') {
              return;
            }

            const encoder = new VideoEncoder({
              output: (chunk, meta) => {
                try {
                  addVideoChunk(chunk, meta);
                } catch (err) {
                  encoderFailure = err instanceof Error ? err : new Error(String(err));
                }
              },
              error: (err) => {
                encoderFailure = err instanceof Error ? err : new Error(String(err));
              },
            });
            owned.activeVideoEncoder = encoder;

            encoder.configure({
              codec: req.codec,
              width: drawState.widthPx,
              height: drawState.heightPx,
              bitrate: req.bitrateBps,
              framerate: req.fps,
              latencyMode: 'quality',
            });

            const waitForQueue = async (): Promise<void> => {
              while (encoder.encodeQueueSize >= MAX_ENCODE_QUEUE) {
                if (
                  terminalDisposed ||
                  cancelledJobIds.has(jobId) ||
                  state !== 'READY' ||
                  encoderFailure ||
                  encoder.state === 'closed'
                ) {
                  return;
                }
                await new Promise<void>((resolve) => {
                  let done = false;
                  const finish = (): void => {
                    if (done) return;
                    done = true;
                    encoder.removeEventListener?.('dequeue', onDequeue);
                    clearTimeout(tid);
                    resolve();
                  };
                  const onDequeue = (): void => {
                    if (encoder.encodeQueueSize < MAX_ENCODE_QUEUE) finish();
                  };
                  encoder.addEventListener?.('dequeue', onDequeue);
                  const tid = setTimeout(finish, 32);
                });
              }
            };

            for (let i = 0; i < totalFrames; i += 1) {
              if (terminalDisposed || cancelledJobIds.has(jobId) || state !== 'READY') {
                return;
              }
              if (encoderFailure) {
                throw encoderFailure;
              }
              if (gl.isContextLost()) {
                throw new Error('Export OffscreenCanvas WebGL2 context lost during video export.');
              }
              await waitForQueue();
              if (terminalDisposed || cancelledJobIds.has(jobId) || state !== 'READY') {
                return;
              }
              if (encoderFailure) {
                throw encoderFailure;
              }

              const desc = frames[i]!;
              totalRenderMs += renderExportWebGL2FrameDraw(gl, drawState, desc.renderElapsedMs, {
                clearOverrideRgba,
              });
              expectedFrameIndex = i + 1;

              const videoFrame = new VideoFrame(canvas, {
                timestamp: desc.timestampUs,
                duration: desc.durationUs,
              });
              try {
                const isKeyFrame = i === 0 || i % keyFrameInterval === 0;
                encoder.encode(videoFrame, { keyFrame: isKeyFrame });
              } finally {
                videoFrame.close();
              }

              const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
              if (i === 0 || i === totalFrames - 1 || now - lastProgressEmitMs >= 40) {
                safeEmit({
                  type: 'VIDEO_PROGRESS',
                  jobId,
                  requestId,
                  frameIndex: desc.frameIndex,
                  totalFrames,
                  stage: desc.stage,
                });
                lastProgressEmitMs = now;
              }
            }

            if (encoderFailure) {
              throw encoderFailure;
            }
            await encoder.flush();
            if (encoderFailure) {
              throw encoderFailure;
            }
            closeVideoEncoder(owned);

            if (terminalDisposed || cancelledJobIds.has(jobId) || state !== 'READY') {
              return;
            }

            const containerBuffer = finalizeMuxer();
            if (!(containerBuffer instanceof ArrayBuffer) || containerBuffer.byteLength === 0) {
              throw new Error(`${req.format} muxer produced an empty container buffer.`);
            }
            const encodeMs = Math.max(
              0,
              (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
                encodeStartedMs,
            );
            asyncOperationActive = false;
            safeEmit(
              {
                type: 'VIDEO_COMPLETE',
                jobId,
                requestId,
                containerBuffer,
                mimeType: req.outputMimeType,
                totalFrames,
                renderMs: totalRenderMs,
                encodeMs,
              },
              [containerBuffer],
            );
          } catch (err) {
            closeVideoEncoder(owned);
            asyncOperationActive = false;
            if (terminalDisposed || cancelledJobIds.has(jobId) || state !== 'READY') {
              return;
            }
            const msg =
              err instanceof Error ? err.message : `${req.format} worker encoding failed.`;
            const isLost = msg.toLowerCase().includes('context lost');
            failJob(jobId, isLost ? 'CONTEXT_LOST' : 'RENDER_FAILED', msg, requestId);
          }
        })();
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
      if (state !== 'READY' || asyncOperationActive) {
        emitError(
          req.jobId,
          'INVALID_MESSAGE',
          `Cannot render frame while export render worker is in state "${state}" (busy=${asyncOperationActive}).`,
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
        const canvas = owned.canvas;
        const mimeType = req.mimeType ?? 'image/png';
        if (!canvas || typeof canvas.convertToBlob !== 'function') {
          emitError(
            req.jobId,
            'RENDER_FAILED',
            'OffscreenCanvas.convertToBlob() is unavailable in this worker environment.',
            req.requestId,
          );
          return;
        }
        const gl = owned.fullGl;
        const drawState = owned.drawState;
        let renderMs = 0;
        if (gl && drawState) {
          if (gl.isContextLost()) {
            failJob(
              req.jobId,
              'CONTEXT_LOST',
              'Export OffscreenCanvas WebGL2 context was lost prior to Blob render.',
              req.requestId,
            );
            return;
          }
          try {
            renderMs = renderExportWebGL2FrameDraw(gl, drawState, req.elapsedMs);
          } catch (err) {
            failJob(
              req.jobId,
              'RENDER_FAILED',
              err instanceof Error ? err.message : 'Export render worker draw failed.',
              req.requestId,
            );
            return;
          }
        } else if (!deps.mockRenderFrame) {
          failJob(
            req.jobId,
            'RENDER_FAILED',
            'Export WebGL2 draw pipeline is not initialized.',
            req.requestId,
          );
          return;
        }

        asyncOperationActive = true;
        expectedFrameIndex += 1;
        const jobId = req.jobId;
        const requestId = req.requestId;
        const frameIndex = req.frameIndex;
        const blobOptions: { type: string; quality?: number } =
          mimeType === 'image/jpeg' && req.quality !== undefined
            ? { type: mimeType, quality: req.quality }
            : { type: mimeType };

        void canvas
          .convertToBlob(blobOptions)
          .then((blob) => {
            asyncOperationActive = false;
            if (terminalDisposed || cancelledJobIds.has(jobId) || state !== 'READY') {
              return;
            }
            if (!(blob instanceof Blob) || blob.size <= 0) {
              failJob(
                jobId,
                'RENDER_FAILED',
                'OffscreenCanvas.convertToBlob() returned an empty or invalid Blob.',
                requestId,
              );
              return;
            }
            if (blob.type !== mimeType) {
              failJob(
                jobId,
                'RENDER_FAILED',
                `OffscreenCanvas.convertToBlob() returned incompatible MIME "${blob.type}" (expected "${mimeType}").`,
                requestId,
              );
              return;
            }
            safeEmit({
              type: 'FRAME_BLOB',
              jobId,
              requestId,
              frameIndex,
              blob,
              mimeType,
              renderMs,
            });
          })
          .catch((err: unknown) => {
            asyncOperationActive = false;
            if (terminalDisposed || cancelledJobIds.has(jobId) || state !== 'READY') {
              return;
            }
            failJob(
              jobId,
              'RENDER_FAILED',
              err instanceof Error ? err.message : 'OffscreenCanvas.convertToBlob() failed.',
              requestId,
            );
          });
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
