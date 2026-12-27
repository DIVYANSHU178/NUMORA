import {
  clamp01,
  linearRgbToLuminance,
  linearToSrgbNorm,
  srgbByteToLinear,
} from '../image/colorMath';

/**
 * Phase 12B-4 (P4): Bounded shadow-band visibility lift for source-textured dark-neutral glyphs.
 *
 * Designed specifically for NUMORA's dark studio background (`#07080B`) so charcoal clothing,
 * dark foliage, and shadow glyphs remain subtly legible without brightening midtones/highlights,
 * lifting pure black, modifying upstream portrait analysis, or creating a grey veil.
 *
 * Strict monotonicity across luminance `[0, 1]` was verified analytically (min slope > +0.58,
 * zero inversions). Pure black (`luma === 0`), fully transparent glyphs (`alpha <= 0.001`),
 * and mid/bright pixels (`luma >= 0.16`) pass through identically.
 */

export const DARK_VISIBILITY_RGB_LIFT = 0.035 as const;
export const DARK_VISIBILITY_ALPHA_LIFT = 0.3 as const;

export const DARK_VISIBILITY_LUM_RISE_LOW = 0.0005 as const;
export const DARK_VISIBILITY_LUM_RISE_HIGH = 0.006 as const;
export const DARK_VISIBILITY_LUM_FADE_LOW = 0.025 as const;
export const DARK_VISIBILITY_LUM_FADE_HIGH = 0.15 as const;

export const DARK_VISIBILITY_ALPHA_RISE_LOW = 0.001 as const;
export const DARK_VISIBILITY_ALPHA_RISE_HIGH = 0.008 as const;
export const DARK_VISIBILITY_ALPHA_FADE_LOW = 0.03 as const;
export const DARK_VISIBILITY_ALPHA_FADE_HIGH = 0.16 as const;

export interface DarkGlyphVisibilityResult {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly alpha: number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Applies the bounded hue-preserving linear-light luminance lift to a single linear RGB triplet.
 * Pure black (`luma <= 0`) and mid/bright pixels (`luma >= 0.15`) remain exact.
 */
export function computeDarkGlyphRgbLift(
  rLin: number,
  gLin: number,
  bLin: number,
): { readonly r: number; readonly g: number; readonly b: number } {
  const r = clamp01(rLin);
  const g = clamp01(gLin);
  const b = clamp01(bLin);
  const luma = linearRgbToLuminance(r, g, b);
  if (luma <= 0) {
    return { r: 0, g: 0, b: 0 };
  }
  const rgbGate =
    smoothstep(DARK_VISIBILITY_LUM_RISE_LOW, DARK_VISIBILITY_LUM_RISE_HIGH, luma) *
    (1 - smoothstep(DARK_VISIBILITY_LUM_FADE_LOW, DARK_VISIBILITY_LUM_FADE_HIGH, luma));
  if (rgbGate <= 0) {
    return { r, g, b };
  }
  const targetLuma = luma + DARK_VISIBILITY_RGB_LIFT * rgbGate;
  const scale = luma > 1e-6 ? targetLuma / luma : 1;
  const maxChannel = Math.max(r, g, b) * scale;
  const safeScale = maxChannel > 1 ? scale / maxChannel : scale;
  return {
    r: clamp01(r * safeScale),
    g: clamp01(g * safeScale),
    b: clamp01(b * safeScale),
  };
}

/**
 * Applies the bounded shadow-band glyph opacity lift.
 * MUST be applied to the glyph target alpha BEFORE multiplying by the glyph atlas/text mask
 * alpha so antialiased glyph stroke edges are never artificially fattened.
 */
export function computeDarkGlyphAlphaLift(sourceLinearLuminance: number, alpha: number): number {
  const safeAlpha = clamp01(alpha);
  if (safeAlpha <= 0.001) {
    return safeAlpha;
  }
  const luma = clamp01(sourceLinearLuminance);
  if (luma <= 0) {
    return safeAlpha;
  }
  const alphaGate =
    smoothstep(DARK_VISIBILITY_ALPHA_RISE_LOW, DARK_VISIBILITY_ALPHA_RISE_HIGH, luma) *
    (1 - smoothstep(DARK_VISIBILITY_ALPHA_FADE_LOW, DARK_VISIBILITY_ALPHA_FADE_HIGH, luma));
  if (alphaGate <= 0) {
    return safeAlpha;
  }
  return clamp01(safeAlpha + DARK_VISIBILITY_ALPHA_LIFT * alphaGate * (1 - safeAlpha));
}

/**
 * Authoritative CPU counterpart to `numoraApplyDarkGlyphVisibilitySrgb` in GLSL ES 3.00.
 */
export function computeDarkGlyphVisibility(
  rLin: number,
  gLin: number,
  bLin: number,
  alpha: number,
): DarkGlyphVisibilityResult {
  const safeAlpha = clamp01(alpha);
  if (safeAlpha <= 0.001) {
    return {
      r: clamp01(rLin),
      g: clamp01(gLin),
      b: clamp01(bLin),
      alpha: safeAlpha,
    };
  }
  const rgb = computeDarkGlyphRgbLift(rLin, gLin, bLin);
  const luma = linearRgbToLuminance(clamp01(rLin), clamp01(gLin), clamp01(bLin));
  return {
    r: rgb.r,
    g: rgb.g,
    b: rgb.b,
    alpha: computeDarkGlyphAlphaLift(luma, safeAlpha),
  };
}

/**
 * Applies the bounded dark-glyph RGB lift to a straight-alpha sRGB RGBA byte buffer in place
 * (caller's cached copy only — never mutate an original source canvas). Alpha bytes at `i + 3`
 * are untouched.
 */
export function applyDarkVisibilityToRgbaInPlace(rgba: Uint8ClampedArray): void {
  if (rgba.length % 4 !== 0) {
    throw new RangeError(`RGBA buffer length must be a multiple of 4; received ${rgba.length}.`);
  }
  for (let i = 0; i < rgba.length; i += 4) {
    const rLin = srgbByteToLinear(rgba[i] ?? 0);
    const gLin = srgbByteToLinear(rgba[i + 1] ?? 0);
    const bLin = srgbByteToLinear(rgba[i + 2] ?? 0);
    const lifted = computeDarkGlyphRgbLift(rLin, gLin, bLin);
    if (lifted.r !== rLin || lifted.g !== gLin || lifted.b !== bLin) {
      rgba[i] = Math.round(linearToSrgbNorm(lifted.r) * 255);
      rgba[i + 1] = Math.round(linearToSrgbNorm(lifted.g) * 255);
      rgba[i + 2] = Math.round(linearToSrgbNorm(lifted.b) * 255);
    }
    // Alpha byte at i+3 intentionally untouched.
  }
}

/**
 * Single authoritative GLSL ES 3.00 helper matching `computeDarkGlyphVisibility`.
 * Requires `numoraSrgbToLinear` and `numoraLinearToSrgb` from `GLSL_VIBRANCE_HELPER_SOURCE`.
 * Embedded in `PORTRAIT_FRAGMENT_SHADER_SOURCE` ONLY (never in the residual shader).
 */
export const GLSL_DARK_VISIBILITY_HELPER_SOURCE = `
vec4 numoraApplyDarkGlyphVisibilitySrgb(vec3 srgb, float alpha) {
  float safeAlpha = clamp(alpha, 0.0, 1.0);
  vec3 clampedSrgb = clamp(srgb, 0.0, 1.0);
  if (safeAlpha <= 0.001) {
    return vec4(clampedSrgb, safeAlpha);
  }
  vec3 lin = numoraSrgbToLinear(clampedSrgb);
  float luma = clamp(dot(lin, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
  if (luma <= 0.0) {
    return vec4(0.0, 0.0, 0.0, safeAlpha);
  }
  float rgbGate =
    smoothstep(${DARK_VISIBILITY_LUM_RISE_LOW}, ${DARK_VISIBILITY_LUM_RISE_HIGH}, luma) *
    (1.0 - smoothstep(${DARK_VISIBILITY_LUM_FADE_LOW}, ${DARK_VISIBILITY_LUM_FADE_HIGH}, luma));
  float alphaGate =
    smoothstep(${DARK_VISIBILITY_ALPHA_RISE_LOW}, ${DARK_VISIBILITY_ALPHA_RISE_HIGH}, luma) *
    (1.0 - smoothstep(${DARK_VISIBILITY_ALPHA_FADE_LOW}, ${DARK_VISIBILITY_ALPHA_FADE_HIGH}, luma));
  if (rgbGate <= 0.0 && alphaGate <= 0.0) {
    return vec4(clampedSrgb, safeAlpha);
  }
  float targetLuma = luma + ${DARK_VISIBILITY_RGB_LIFT} * rgbGate;
  float scale = luma > 1e-6 ? targetLuma / luma : 1.0;
  float maxChannel = max(max(lin.r, lin.g), lin.b) * scale;
  float safeScale = maxChannel > 1.0 ? scale / maxChannel : scale;
  vec3 liftedLin = clamp(lin * safeScale, 0.0, 1.0);
  float liftedAlpha = clamp(safeAlpha + ${DARK_VISIBILITY_ALPHA_LIFT.toFixed(2)} * alphaGate * (1.0 - safeAlpha), 0.0, 1.0);
  return vec4(rgbGate > 0.0 ? numoraLinearToSrgb(liftedLin) : clampedSrgb, liftedAlpha);
}
`;
