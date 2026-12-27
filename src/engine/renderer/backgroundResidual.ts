/**
 * CF-04B: Shared helpers, constants, and minimal WebGL2 quad shader for the
 * softly blurred, highlight-damped Background Residual layer (CF-04A approach E1).
 *
 * Strictly additive: never modifies `portraitGenerator.ts`, `colorMath.ts`,
 * `CharacterTarget`, Contract B, Contract C, or the crisp glyph shader pass.
 */
import {
  GLSL_VIBRANCE_HELPER_SOURCE,
  VIBRANCE_NEUTRAL,
  applyVibranceToRgbaInPlace,
  normalizeVibrance,
} from '../image/colorMath';
import { RendererError } from './rendererTypes';

export const BACKGROUND_RESIDUAL_MIN = 0 as const;
export const BACKGROUND_RESIDUAL_MAX = 0.25 as const;
export const BACKGROUND_RESIDUAL_STEP = 0.01 as const;
export const BACKGROUND_RESIDUAL_DEFAULT = 0.15 as const;

export const BACKGROUND_RESIDUAL_HIGHLIGHT_DAMP = 0.42 as const;
export const BACKGROUND_RESIDUAL_LUMA_LOW = 0.3 as const;
export const BACKGROUND_RESIDUAL_LUMA_HIGH = 0.9 as const;

export const BACKGROUND_RESIDUAL_MAX_EDGE_PX = 512 as const;
export const BACKGROUND_RESIDUAL_BLUR_PX = 4 as const;

const EDGE_PAD_PX = 8 as const;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

export function smoothstep01(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (!(denom > 0)) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / denom);
  return t * t * (3 - 2 * t);
}

/** Validates and clamps a residual strength into `[0, 0.25]`; non-finite falls back safely. */
export function normalizeBackgroundResidualStrength(
  value: unknown,
  fallback: number = BACKGROUND_RESIDUAL_DEFAULT,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return Math.min(BACKGROUND_RESIDUAL_MAX, Math.max(BACKGROUND_RESIDUAL_MIN, fallback));
  }
  return Math.min(BACKGROUND_RESIDUAL_MAX, Math.max(BACKGROUND_RESIDUAL_MIN, value));
}

/**
 * Exact CF-04A E1 highlight-damped residual alpha:
 * `effective = baseStrength * (1 - 0.42 * smoothstep(0.30, 0.90, luminance)) * sourceAlpha`
 */
export function computeResidualEffectiveStrength(
  baseStrength: number,
  luminance: number,
  sourceAlpha = 1,
): number {
  const strength = normalizeBackgroundResidualStrength(baseStrength, 0);
  if (strength <= 0) return 0;
  const a = clamp01(sourceAlpha);
  if (a <= 0) return 0;
  const luma = clamp01(luminance);
  const damp =
    1 -
    BACKGROUND_RESIDUAL_HIGHLIGHT_DAMP *
      smoothstep01(BACKGROUND_RESIDUAL_LUMA_LOW, BACKGROUND_RESIDUAL_LUMA_HIGH, luma);
  return Math.min(BACKGROUND_RESIDUAL_MAX, Math.max(0, strength * damp * a));
}

/** Computes aspect-preserving residual dimensions capped at `512px` longest edge. */
export function computeResidualSurfaceDimensions(
  sourceWidthPx: number,
  sourceHeightPx: number,
  maxEdgePx: number = BACKGROUND_RESIDUAL_MAX_EDGE_PX,
): { readonly widthPx: number; readonly heightPx: number } {
  const sw = Math.max(1, Math.round(Number.isFinite(sourceWidthPx) ? sourceWidthPx : 1));
  const sh = Math.max(1, Math.round(Number.isFinite(sourceHeightPx) ? sourceHeightPx : 1));
  const scale = Math.min(1, maxEdgePx / Math.max(sw, sh));
  return {
    widthPx: Math.max(1, Math.round(sw * scale)),
    heightPx: Math.max(1, Math.round(sh * scale)),
  };
}

/**
 * Builds an edge-clamped, softly blurred residual canvas (`<= 512px` longest edge, `4px` blur).
 * Edge cloning prevents dark/transparent haloing along the four portrait borders when blurring.
 */
export function buildBlurredResidualCanvas(
  sourceCanvas: HTMLCanvasElement,
  blurPx: number = BACKGROUND_RESIDUAL_BLUR_PX,
  maxEdgePx: number = BACKGROUND_RESIDUAL_MAX_EDGE_PX,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || sourceCanvas.width <= 0 || sourceCanvas.height <= 0) {
    return null;
  }
  const { widthPx, heightPx } = computeResidualSurfaceDimensions(
    sourceCanvas.width,
    sourceCanvas.height,
    maxEdgePx,
  );
  const pad = Math.max(0, Math.ceil(blurPx) * 2 || EDGE_PAD_PX);
  const padded = document.createElement('canvas');
  padded.width = widthPx + pad * 2;
  padded.height = heightPx + pad * 2;
  const pCtx = padded.getContext('2d');
  if (!pCtx) {
    padded.width = 0;
    padded.height = 0;
    return null;
  }

  // Draw interior + clamped 1px border extensions so Gaussian blur never leaks alpha at edges.
  pCtx.drawImage(sourceCanvas, pad, pad, widthPx, heightPx);
  pCtx.drawImage(sourceCanvas, 0, 0, sourceCanvas.width, 1, pad, 0, widthPx, pad);
  pCtx.drawImage(
    sourceCanvas,
    0,
    sourceCanvas.height - 1,
    sourceCanvas.width,
    1,
    pad,
    pad + heightPx,
    widthPx,
    pad,
  );
  pCtx.drawImage(sourceCanvas, 0, 0, 1, sourceCanvas.height, 0, pad, pad, heightPx);
  pCtx.drawImage(
    sourceCanvas,
    sourceCanvas.width - 1,
    0,
    1,
    sourceCanvas.height,
    pad + widthPx,
    pad,
    pad,
    heightPx,
  );
  pCtx.drawImage(sourceCanvas, 0, 0, 1, 1, 0, 0, pad, pad);
  pCtx.drawImage(sourceCanvas, sourceCanvas.width - 1, 0, 1, 1, pad + widthPx, 0, pad, pad);
  pCtx.drawImage(sourceCanvas, 0, sourceCanvas.height - 1, 1, 1, 0, pad + heightPx, pad, pad);
  pCtx.drawImage(
    sourceCanvas,
    sourceCanvas.width - 1,
    sourceCanvas.height - 1,
    1,
    1,
    pad + widthPx,
    pad + heightPx,
    pad,
    pad,
  );

  const blurredPadded = document.createElement('canvas');
  blurredPadded.width = padded.width;
  blurredPadded.height = padded.height;
  const bCtx = blurredPadded.getContext('2d');
  if (!bCtx) {
    padded.width = 0;
    padded.height = 0;
    blurredPadded.width = 0;
    blurredPadded.height = 0;
    return null;
  }
  const safeBlur = Math.max(0, Number.isFinite(blurPx) ? blurPx : BACKGROUND_RESIDUAL_BLUR_PX);
  if (safeBlur > 0 && 'filter' in bCtx) {
    bCtx.filter = `blur(${safeBlur}px)`;
  }
  bCtx.drawImage(padded, 0, 0);
  if ('filter' in bCtx) {
    bCtx.filter = 'none';
  }
  padded.width = 0;
  padded.height = 0;

  const out = document.createElement('canvas');
  out.width = widthPx;
  out.height = heightPx;
  const oCtx = out.getContext('2d');
  if (!oCtx) {
    blurredPadded.width = 0;
    blurredPadded.height = 0;
    out.width = 0;
    out.height = 0;
    return null;
  }
  oCtx.drawImage(blurredPadded, pad, pad, widthPx, heightPx, 0, 0, widthPx, heightPx);
  blurredPadded.width = 0;
  blurredPadded.height = 0;
  return out;
}

/**
 * Produces a Canvas2D-ready straight-RGBA residual canvas with E1 highlight damping
 * baked directly into the alpha channel. Reused across animation frames so Canvas2D
 * performs a single `drawImage` per frame with zero per-frame blur or pixel loops.
 */
export function buildResidualDampedCanvas(
  blurredCanvas: HTMLCanvasElement,
  strength: number,
  residualVibrance: number = VIBRANCE_NEUTRAL,
): HTMLCanvasElement | null {
  const safeStrength = normalizeBackgroundResidualStrength(strength, 0);
  if (safeStrength <= 0 || typeof document === 'undefined') {
    return null;
  }
  const w = blurredCanvas.width;
  const h = blurredCanvas.height;
  if (w <= 0 || h <= 0) {
    return null;
  }
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    out.width = 0;
    out.height = 0;
    return null;
  }
  ctx.drawImage(blurredCanvas, 0, 0);
  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;
  const safeResVib = normalizeVibrance(residualVibrance, VIBRANCE_NEUTRAL);
  if (Math.abs(safeResVib - 1) > 0.0005) {
    applyVibranceToRgbaInPlace(data, safeResVib);
  }
  for (let i = 0; i < data.length; i += 4) {
    const r = (data[i] ?? 0) / 255;
    const g = (data[i + 1] ?? 0) / 255;
    const b = (data[i + 2] ?? 0) / 255;
    const a = (data[i + 3] ?? 255) / 255;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const eff = computeResidualEffectiveStrength(safeStrength, luma, a);
    data[i + 3] = Math.round(eff * 255);
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

export const RESIDUAL_VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aQuadCorner;

uniform vec2 uViewportScale;
uniform vec2 uViewportOffset;
uniform vec2 uPortraitSize;

out vec2 vSourceUV;

void main() {
  vec2 portraitPos = aQuadCorner * uPortraitSize;
  gl_Position = vec4(
    portraitPos.x * uViewportScale.x + uViewportOffset.x,
    -portraitPos.y * uViewportScale.y + uViewportOffset.y,
    0.0,
    1.0
  );
  vSourceUV = aQuadCorner + vec2(0.5);
}
`;

export const RESIDUAL_FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

uniform sampler2D uResidualTexture;
uniform float uResidualStrength;
uniform float uResidualVibrance;

in vec2 vSourceUV;

out vec4 fragColor;
${GLSL_VIBRANCE_HELPER_SOURCE}
void main() {
  vec4 source = texture(uResidualTexture, vSourceUV);
  vec3 rgb = numoraApplyVibranceSrgb(source.rgb, uResidualVibrance);
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float damp = 1.0 - 0.42 * smoothstep(0.30, 0.90, luma);
  float eff = clamp(uResidualStrength * damp * source.a, 0.0, 0.25);
  if (eff <= 0.0005) {
    discard;
  }
  // Premultiplied output matching gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  fragColor = vec4(rgb * eff, eff);
}
`;

export interface CompiledResidualProgram {
  readonly program: WebGLProgram;
  readonly uniforms: {
    readonly uViewportScale: WebGLUniformLocation;
    readonly uViewportOffset: WebGLUniformLocation;
    readonly uPortraitSize: WebGLUniformLocation;
    readonly uResidualTexture: WebGLUniformLocation;
    readonly uResidualStrength: WebGLUniformLocation;
    readonly uResidualVibrance: WebGLUniformLocation | null;
  };
}

function compileResidualShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
  label: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new RendererError(
      'SHADER_COMPILE_FAILED',
      `WebGL2 failed to allocate residual ${label} shader.`,
    );
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'No shader log.';
    gl.deleteShader(shader);
    throw new RendererError(
      'SHADER_COMPILE_FAILED',
      `Failed to compile residual ${label} shader: ${info}`,
    );
  }
  return shader;
}

export function createResidualShaderProgram(gl: WebGL2RenderingContext): CompiledResidualProgram {
  const vs = compileResidualShader(gl, gl.VERTEX_SHADER, RESIDUAL_VERTEX_SHADER_SOURCE, 'vertex');
  const fs = compileResidualShader(
    gl,
    gl.FRAGMENT_SHADER,
    RESIDUAL_FRAGMENT_SHADER_SOURCE,
    'fragment',
  );
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new RendererError('PROGRAM_LINK_FAILED', 'Failed to allocate residual shader program.');
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? 'No link log.';
    gl.deleteProgram(program);
    throw new RendererError(
      'PROGRAM_LINK_FAILED',
      `Failed to link residual shader program: ${info}`,
    );
  }
  const uViewportScale = gl.getUniformLocation(program, 'uViewportScale');
  const uViewportOffset = gl.getUniformLocation(program, 'uViewportOffset');
  const uPortraitSize = gl.getUniformLocation(program, 'uPortraitSize');
  const uResidualTexture = gl.getUniformLocation(program, 'uResidualTexture');
  const uResidualStrength = gl.getUniformLocation(program, 'uResidualStrength');
  const uResidualVibrance = gl.getUniformLocation(program, 'uResidualVibrance');
  if (
    !uViewportScale ||
    !uViewportOffset ||
    !uPortraitSize ||
    !uResidualTexture ||
    !uResidualStrength
  ) {
    gl.deleteProgram(program);
    throw new RendererError('PROGRAM_LINK_FAILED', 'Residual shader uniforms missing.');
  }
  return {
    program,
    uniforms: {
      uViewportScale,
      uViewportOffset,
      uPortraitSize,
      uResidualTexture,
      uResidualStrength,
      uResidualVibrance,
    },
  };
}
