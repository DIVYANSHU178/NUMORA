import {
  FINISHING_SWEEP_MIN_DIAG,
  clampAnimationTimeMs,
  computeFinishingIntensity,
  computeFinishingProgress,
  computeFinishingSweepOffset,
} from '../animation/animationTimeline';
import type { CompiledResidualProgram } from '../renderer/backgroundResidual';
import { computePortraitViewportTransform } from '../renderer/coordinates';
import type { GPUInstanceBufferManager } from '../renderer/gpuInstanceBuffer';
import {
  DEFAULT_PORTRAIT_CAMERA,
  parseHexBackgroundColor,
  type PortraitViewportTransform,
  type RGBAColorFloat,
} from '../renderer/rendererTypes';
import type { CompiledPortraitProgram } from '../renderer/shaders';
import { ExportError, type ExportBackgroundConfig } from './exportTypes';

export interface AtlasMipUploadInput {
  readonly level: number;
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface ExportWebGL2DrawState {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly clearRgba: RGBAColorFloat;
  readonly transform: PortraitViewportTransform;
  readonly programState: CompiledPortraitProgram;
  readonly bufferManager: GPUInstanceBufferManager;
  readonly atlasTexture: WebGLTexture;
  readonly sourceTexture: WebGLTexture | null;
  readonly residualProgram: CompiledResidualProgram | null;
  readonly residualTexture: WebGLTexture | null;
  readonly shouldRenderResidual: boolean;
  readonly residualStrength: number;
  readonly residualVibrance: number;
  readonly colorVibrance: number;
}

export interface ExportWebGL2ReadbackResult {
  readonly rgba: Uint8ClampedArray;
  readonly renderMs: number;
  readonly readbackMs: number;
}

/**
 * Per-export-job reusable bottom-to-top WebGL2 readback scratch buffer.
 *
 * Ownership contract (M7C-4A):
 * - Strictly owned by a single sequential export job; never shared across concurrent exports.
 * - Passed only to `gl.readPixels()` and immediately read by `flipRgbaRowsVertical()`, which
 *   always copies rows into a brand-new standalone transferable `Uint8ClampedArray`.
 * - NEVER returned or transferred over MessagePort/postMessage so its ArrayBuffer cannot be detached.
 */
export interface ExportReadbackScratchBuffer {
  buffer: Uint8Array | null;
  allocationCount: number;
}

export function createExportReadbackScratchBuffer(): ExportReadbackScratchBuffer {
  return { buffer: null, allocationCount: 0 };
}

function isArrayBufferDetached(buffer: ArrayBuffer): boolean {
  return 'detached' in buffer && (buffer as { readonly detached?: unknown }).detached === true;
}

export function acquireExportReadbackScratchBuffer(
  scratch: ExportReadbackScratchBuffer,
  requiredBytes: number,
): Uint8Array {
  if (!Number.isInteger(requiredBytes) || requiredBytes <= 0) {
    throw new ExportError(
      'RENDER_FAILED',
      `Invalid readback scratch buffer size: ${requiredBytes} bytes.`,
    );
  }
  const existing = scratch.buffer;
  if (existing) {
    if (!(existing.buffer instanceof ArrayBuffer) || isArrayBufferDetached(existing.buffer)) {
      throw new ExportError(
        'RENDER_FAILED',
        'Readback scratch buffer is detached and cannot be reused safely.',
      );
    }
    if (existing.byteLength === requiredBytes) {
      return existing;
    }
  }
  const allocated = new Uint8Array(requiredBytes);
  scratch.buffer = allocated;
  scratch.allocationCount += 1;
  return allocated;
}

export function releaseExportReadbackScratchBuffer(scratch: ExportReadbackScratchBuffer): void {
  scratch.buffer = null;
}

/**
 * Resolves background clear RGBA matching premultiplied WebGL2 export clearing.
 */
export function resolveExportClearRgba(background: ExportBackgroundConfig): RGBAColorFloat {
  if (background.mode === 'transparent') {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  return parseHexBackgroundColor(background.hexColor);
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
 * Uploads single-page GlyphAtlas mip levels onto TEXTURE0 with exact export filtering.
 */
export function uploadAtlasTextureToWebGL2(
  gl: WebGL2RenderingContext,
  maxMipLevel: number,
  mipLevels: readonly AtlasMipUploadInput[],
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) {
    throw new ExportError(
      'CONTEXT_INITIALIZATION_FAILED',
      'Failed to allocate export WebGL atlas texture.',
    );
  }

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, maxMipLevel);

  for (const mip of mipLevels) {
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
    maxMipLevel > 0 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

/**
 * Uploads a source or blurred residual TexImageSource (HTMLCanvasElement or ImageBitmap) onto TEXTURE1.
 */
export function uploadImageTextureToWebGL2(
  gl: WebGL2RenderingContext,
  source: TexImageSource,
  label: 'source' | 'residual',
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) {
    throw new ExportError(
      'CONTEXT_INITIALIZATION_FAILED',
      `Failed to allocate export ${label} WebGL texture.`,
    );
  }
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

/**
 * Draws a single export portrait frame onto the bound WebGL2 drawing buffer WITHOUT calling
 * `gl.readPixels()`. Reused by worker-side `OffscreenCanvas.convertToBlob()`, `new VideoFrame(canvas)`,
 * and `renderExportWebGL2FrameToRgba()` so shader/uniform/blend logic stays single-sourced.
 */
export function renderExportWebGL2FrameDraw(
  gl: WebGL2RenderingContext,
  state: ExportWebGL2DrawState,
  elapsedMs: number,
  options?: { readonly clearOverrideRgba?: RGBAColorFloat | undefined },
): number {
  const safeElapsed = clampAnimationTimeMs(elapsedMs);
  const finishingProgress = computeFinishingProgress(safeElapsed);
  const finishingIntensity = computeFinishingIntensity(safeElapsed);
  const finishingSweepOffset =
    finishingIntensity > 0
      ? computeFinishingSweepOffset(finishingProgress)
      : FINISHING_SWEEP_MIN_DIAG;

  const drawStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const clearRgba = options?.clearOverrideRgba ?? state.clearRgba;
  gl.viewport(0, 0, state.widthPx, state.heightPx);
  gl.clearColor(clearRgba.r, clearRgba.g, clearRgba.b, clearRgba.a);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const instanceCount = state.bufferManager.getInstanceCount();
  if (state.shouldRenderResidual && state.residualProgram && state.residualTexture) {
    gl.useProgram(state.residualProgram.program);
    gl.uniform2f(
      state.residualProgram.uniforms.uViewportScale,
      state.transform.scaleX,
      state.transform.scaleY,
    );
    gl.uniform2f(
      state.residualProgram.uniforms.uViewportOffset,
      state.transform.offsetX,
      state.transform.offsetY,
    );
    gl.uniform2f(state.residualProgram.uniforms.uPortraitSize, state.widthNorm, state.heightNorm);
    gl.uniform1i(state.residualProgram.uniforms.uResidualTexture, 1);
    gl.uniform1f(state.residualProgram.uniforms.uResidualStrength, state.residualStrength);
    if (state.residualProgram.uniforms.uResidualVibrance) {
      gl.uniform1f(state.residualProgram.uniforms.uResidualVibrance, state.residualVibrance);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, state.residualTexture);
    state.bufferManager.bindVao(gl);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  if (instanceCount > 0) {
    gl.useProgram(state.programState.program);
    gl.uniform2f(
      state.programState.uniforms.uViewportScale,
      state.transform.scaleX,
      state.transform.scaleY,
    );
    gl.uniform2f(
      state.programState.uniforms.uViewportOffset,
      state.transform.offsetX,
      state.transform.offsetY,
    );
    gl.uniform2f(state.programState.uniforms.uPortraitSize, state.widthNorm, state.heightNorm);
    gl.uniform1i(state.programState.uniforms.uGlyphAtlas, 0);
    gl.uniform1i(state.programState.uniforms.uSourceTexture, 1);
    gl.uniform1f(state.programState.uniforms.uUseSourceTexture, state.sourceTexture ? 1 : 0);
    if (state.programState.uniforms.uVibrance) {
      gl.uniform1f(state.programState.uniforms.uVibrance, state.colorVibrance);
    }
    gl.uniform1f(state.programState.uniforms.uElapsedMs, safeElapsed);
    gl.uniform1f(state.programState.uniforms.uFinishingIntensity, finishingIntensity);
    gl.uniform1f(state.programState.uniforms.uFinishingSweepOffset, finishingSweepOffset);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, state.atlasTexture);
    if (state.sourceTexture) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, state.sourceTexture);
    }
    state.bufferManager.bindVao(gl);
    gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, instanceCount);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  const drawDoneMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return Math.max(0, drawDoneMs - drawStartMs);
}

/**
 * Shared pure WebGL2 frame draw + synchronous readPixels + Y-flip + unpremultiply helper
 * reused verbatim by both main-thread `exportRenderer.ts` and `exportRenderWorkerRuntime.ts`.
 */
export function renderExportWebGL2FrameToRgba(
  gl: WebGL2RenderingContext,
  state: ExportWebGL2DrawState,
  elapsedMs: number,
  scratch?: ExportReadbackScratchBuffer,
): ExportWebGL2ReadbackResult {
  const renderMs = renderExportWebGL2FrameDraw(gl, state, elapsedMs);

  const readStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const requiredBytes = state.widthPx * state.heightPx * 4;
  const bottomToTop = scratch
    ? acquireExportReadbackScratchBuffer(scratch, requiredBytes)
    : new Uint8Array(requiredBytes);
  gl.readPixels(0, 0, state.widthPx, state.heightPx, gl.RGBA, gl.UNSIGNED_BYTE, bottomToTop);
  if (gl.isContextLost()) {
    throw new ExportError('CONTEXT_LOST', 'Export WebGL2 context lost during pixel readback.');
  }

  // Always copies into a brand-new standalone Uint8ClampedArray so `bottomToTop` stays owned here.
  const rgba = flipRgbaRowsVertical(bottomToTop, state.widthPx, state.heightPx);
  unpremultiplyRgbaInPlace(rgba);
  const doneMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    rgba,
    renderMs,
    readbackMs: Math.max(0, doneMs - readStartMs),
  };
}
