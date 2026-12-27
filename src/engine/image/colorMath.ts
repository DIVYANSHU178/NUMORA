/**
 * Exact IEC 61966-2-1 sRGB <-> linear RGB conversions and Rec. 709 luminance calculations.
 * All intermediate CV luminance and spatial area averaging occurs strictly in linear light,
 * then re-encodes back to normalized sRGB [0, 1] for Contracts A and B.
 */

export interface LinearRgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const SRGB_BYTE_TO_LINEAR_LUT = new Float32Array(256);

for (let i = 0; i < 256; i += 1) {
  const cs = i / 255;
  SRGB_BYTE_TO_LINEAR_LUT[i] = cs <= 0.04045 ? cs / 12.92 : Math.pow((cs + 0.055) / 1.055, 2.4);
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

export function srgbNormToLinear(csRaw: number): number {
  const cs = clamp01(csRaw);
  return cs <= 0.04045 ? cs / 12.92 : Math.pow((cs + 0.055) / 1.055, 2.4);
}

export function srgbByteToLinear(byteVal: number): number {
  const clamped = Math.min(255, Math.max(0, Math.round(byteVal)));
  return SRGB_BYTE_TO_LINEAR_LUT[clamped] ?? 0;
}

export function linearToSrgbNorm(clRaw: number): number {
  const cl = clamp01(clRaw);
  return cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055;
}

export function linearRgbToLuminance(rLin: number, gLin: number, bLin: number): number {
  return clamp01(0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin);
}

/**
 * CF-05B authoritative vibrance constants matching `PHASE7_LIMITS.colorVibrance`.
 */
export const VIBRANCE_MIN = 0.8 as const;
export const VIBRANCE_MAX = 1.5 as const;
export const VIBRANCE_NEUTRAL = 1.0 as const;
export const VIBRANCE_DEFAULT = 1.1 as const;
export const RESIDUAL_VIBRANCE_DAMPING = 0.5 as const;

/** Validates a finite vibrance value and clamps it into the supported `[0, 1.5]` processing range. */
export function validateVibrance(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Vibrance must be finite; received ${String(value)}.`);
  }
  return Math.min(VIBRANCE_MAX, Math.max(0, value));
}

/**
 * Normalizes a potentially untrusted vibrance setting into `[VIBRANCE_MIN, VIBRANCE_MAX]`.
 * Non-finite inputs fall back safely (matching `normalizeBackgroundResidualStrength`).
 */
export function normalizeVibrance(value: unknown, fallback: number = VIBRANCE_NEUTRAL): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return Math.min(VIBRANCE_MAX, Math.max(VIBRANCE_MIN, fallback));
  }
  return Math.min(VIBRANCE_MAX, Math.max(VIBRANCE_MIN, value));
}

/**
 * CF-05B approved Option 2 residual vibrance formula (50% damped around neutral 1.0):
 * `residualVibrance = 1 + 0.5 * (colorVibrance - 1)`
 * Examples: 0.8 -> 0.9, 1.0 -> 1.0, 1.1 -> 1.05, 1.3 -> 1.15, 1.5 -> 1.25.
 */
export function computeResidualVibrance(colorVibrance: number): number {
  const safe = normalizeVibrance(colorVibrance, VIBRANCE_NEUTRAL);
  return 1 + RESIDUAL_VIBRANCE_DAMPING * (safe - 1);
}

/**
 * Apply controlled linear-light chroma change around Rec.709 luminance.
 *
 * Vibrance values below 1 reduce chroma; values above 1 increase it up to `VIBRANCE_MAX` (1.5).
 * The returned channels are gamut-compressed by a luminance-preserving common scale only when
 * the candidate would leave [0, 1]. This keeps grayscale exact, avoids hue shifts from per-channel
 * clipping, and prevents the vibrance control from multiplying global brightness.
 *
 * Authoritative CPU counterpart to `GLSL_VIBRANCE_HELPER_SOURCE`.
 */
export function applyLuminancePreservingVibrance(
  rLin: number,
  gLin: number,
  bLin: number,
  vibrance: number,
): LinearRgb {
  if (!Number.isFinite(rLin) || !Number.isFinite(gLin) || !Number.isFinite(bLin)) {
    throw new RangeError('Linear RGB channels must be finite.');
  }
  const safeVibrance = validateVibrance(vibrance);

  const r = clamp01(rLin);
  const g = clamp01(gLin);
  const b = clamp01(bLin);
  if (safeVibrance === 1) {
    return { r, g, b };
  }
  const luma = linearRgbToLuminance(r, g, b);

  const rr = luma + (r - luma) * safeVibrance;
  const rg = luma + (g - luma) * safeVibrance;
  const rb = luma + (b - luma) * safeVibrance;

  let gamutScale = 1;
  for (const candidate of [rr, rg, rb]) {
    const deviation = candidate - luma;
    if (deviation > 0) {
      const allowed = luma < 1 ? (1 - luma) / deviation : 0;
      if (allowed < gamutScale) gamutScale = allowed;
    } else if (deviation < 0) {
      const allowed = luma > 0 ? luma / -deviation : 0;
      if (allowed < gamutScale) gamutScale = allowed;
    }
  }
  if (!Number.isFinite(gamutScale) || gamutScale < 0) gamutScale = 0;
  gamutScale = Math.min(1, gamutScale);

  return {
    r: clamp01(luma + (rr - luma) * gamutScale),
    g: clamp01(luma + (rg - luma) * gamutScale),
    b: clamp01(luma + (rb - luma) * gamutScale),
  };
}

/**
 * Applies the authoritative linear-light Rec.709 luminance-preserving vibrance transform
 * to a straight-alpha sRGB RGBA byte buffer in place (caller's copy only — never an original
 * source buffer). Throws RangeError on non-finite vibrance. At vibrance 1.0 the buffer is
 * returned byte-identical. Alpha bytes at `i + 3` are never touched.
 */
export function applyVibranceToRgbaInPlace(rgba: Uint8ClampedArray, vibrance: number): void {
  const safeVibrance = validateVibrance(vibrance);
  if (safeVibrance === 1) {
    return;
  }
  if (rgba.length % 4 !== 0) {
    throw new RangeError(`RGBA buffer length must be a multiple of 4; received ${rgba.length}.`);
  }
  for (let i = 0; i < rgba.length; i += 4) {
    const rLin = srgbByteToLinear(rgba[i] ?? 0);
    const gLin = srgbByteToLinear(rgba[i + 1] ?? 0);
    const bLin = srgbByteToLinear(rgba[i + 2] ?? 0);
    const adjusted = applyLuminancePreservingVibrance(rLin, gLin, bLin, safeVibrance);
    rgba[i] = Math.round(linearToSrgbNorm(adjusted.r) * 255);
    rgba[i + 1] = Math.round(linearToSrgbNorm(adjusted.g) * 255);
    rgba[i + 2] = Math.round(linearToSrgbNorm(adjusted.b) * 255);
    // Alpha byte at i+3 intentionally untouched.
  }
}

/**
 * Single authoritative GLSL ES 3.00 vibrance helper matching `applyLuminancePreservingVibrance`.
 * Embedded into both portrait glyph and CF-04B residual fragment shaders so WebGL2 uses one
 * exact IEC 61966-2-1 sRGB <-> linear light + Rec.709 gamut-compressed implementation.
 */
export const GLSL_VIBRANCE_HELPER_SOURCE = `
vec3 numoraSrgbToLinear(vec3 c) {
  vec3 cl = clamp(c, 0.0, 1.0);
  return mix(cl / 12.92, pow((cl + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), cl));
}
vec3 numoraLinearToSrgb(vec3 c) {
  vec3 cl = clamp(c, 0.0, 1.0);
  return mix(12.92 * cl, 1.055 * pow(cl, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), cl));
}
vec3 numoraApplyVibranceSrgb(vec3 srgb, float vibrance) {
  float safeVib = clamp(vibrance, 0.0, 1.5);
  if (abs(safeVib - 1.0) <= 0.0005) {
    return clamp(srgb, 0.0, 1.0);
  }
  vec3 lin = numoraSrgbToLinear(srgb);
  float luma = clamp(dot(lin, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
  vec3 dev = (lin - vec3(luma)) * safeVib;
  float gamutScale = 1.0;
  if (dev.r > 0.0) {
    gamutScale = min(gamutScale, luma < 1.0 ? (1.0 - luma) / dev.r : 0.0);
  } else if (dev.r < 0.0) {
    gamutScale = min(gamutScale, luma > 0.0 ? luma / -dev.r : 0.0);
  }
  if (dev.g > 0.0) {
    gamutScale = min(gamutScale, luma < 1.0 ? (1.0 - luma) / dev.g : 0.0);
  } else if (dev.g < 0.0) {
    gamutScale = min(gamutScale, luma > 0.0 ? luma / -dev.g : 0.0);
  }
  if (dev.b > 0.0) {
    gamutScale = min(gamutScale, luma < 1.0 ? (1.0 - luma) / dev.b : 0.0);
  } else if (dev.b < 0.0) {
    gamutScale = min(gamutScale, luma > 0.0 ? luma / -dev.b : 0.0);
  }
  gamutScale = clamp(gamutScale, 0.0, 1.0);
  return numoraLinearToSrgb(clamp(vec3(luma) + dev * gamutScale, 0.0, 1.0));
}
`;

/**
 * Monotonic target-alpha mapping for source linear luminance (Phase 6B reform).
 *
 * Curve: a gentler smoothstep over `[(luma - 0.01) / 0.5]` plus a controlled shadow
 * contribution scaled by `shadowInkFloor`. The pre-6B curve `smoothstep((luma -
 * 0.02) / 0.7)` crushed shadow/mid-tone alpha toward zero (17–78% of placed targets
 * at or below the renderer's 0.001 discard threshold; Phase 6A measurements). The
 * shadow term `floor * 2.6 * clamp01(luma / 0.08) * (1 - smoothTone)` fades out as
 * luminance rises and is exactly zero at `luma = 0`, so pure-black and fully
 * transparent source pixels (alpha multiplier below) can never become visible.
 *
 * `shadowInkFloor` semantics (range [0, 0.25], default 0.08): higher values raise
 * shadow-region alpha; 0 disables the boost entirely (gentler curve only); the small
 * legacy `luma * 0.2 * floor` term is retained. Old configuration values remain valid;
 * at the default the shadow boost contributes up to ~+0.21 alpha at low luminance.
 *
 * Pure black maps to zero and pure white maps to one. Source alpha is always the
 * final multiplier, so transparency remains authoritative.
 */
export function computePortraitTargetAlpha(
  sourceLinearLuminance: number,
  sourceAlphaMean: number,
  shadowInkFloor: number,
): number {
  if (!Number.isFinite(sourceLinearLuminance) || !Number.isFinite(sourceAlphaMean)) {
    throw new RangeError('Source luminance and alpha must be finite.');
  }
  if (!Number.isFinite(shadowInkFloor)) {
    throw new RangeError('Shadow ink floor must be finite.');
  }
  const luma = clamp01(sourceLinearLuminance);
  const alpha = clamp01(sourceAlphaMean);
  const floor = clamp01(shadowInkFloor);
  const normalized = clamp01((luma - 0.01) / 0.5);
  const smoothTone = normalized * normalized * (3 - 2 * normalized);
  const shadowBoost = floor * 2.6 * clamp01(luma / 0.08) * (1 - smoothTone);
  const controlledFloor = luma * 0.2 * floor;
  const toneAlpha = smoothTone * (1 - 0.2 * floor) + shadowBoost + controlledFloor;
  return clamp01(toneAlpha * alpha);
}

/**
 * CF-03 calibrated constants for chroma-aware dark-region glyph visibility.
 *
 * Calibrated across the five real-world demo photographs against Phase 6B and
 * CF-02 unrefined Model B:
 * - `satGate = smoothstep(0.20, 0.45, sat)` suppresses slightly tinted near-black
 *   neutral leakage by ~91% (`dnLeak: 0.0419 -> 0.0039`) while leaving genuine
 *   chromatic shadows (foliage, flowers, ochre, dusk sky) fully eligible.
 * - `intensityGate = smoothstep(0.08, 0.24, maxChannel)` prevents near-black
 *   sensor noise (~20/255 and below) from receiving a chroma visibility lift.
 * - `strength = 0.55` scales the residual `(1 - baseAlpha)` gap so shadows gain
 *   meaningful chromatic visibility while bright highlights remain virtually
 *   unchanged.
 */
export const CHROMA_ALPHA_STRENGTH = 0.55 as const;
export const CHROMA_ALPHA_SAT_LOW = 0.2 as const;
export const CHROMA_ALPHA_SAT_HIGH = 0.45 as const;
export const CHROMA_ALPHA_INTENSITY_LOW = 0.08 as const;
export const CHROMA_ALPHA_INTENSITY_HIGH = 0.24 as const;

function smoothstepRange(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * CF-03 chroma-aware extension layered on top of the unchanged Phase 6B
 * `computePortraitTargetAlpha` curve.
 *
 * Accepts original sampled **linear** RGB alongside Rec. 709 linear luminance
 * so saturation is computed cleanly in sRGB space without double conversion or
 * coupling to the user's vibrance adjustment. When `shadowInkFloor <= 0`, both
 * the shadow-floor boost and chroma lift are disabled and the result matches
 * `computePortraitTargetAlpha(luma, alpha, 0)` exactly.
 */
export function computeChromaAwarePortraitTargetAlpha(
  sourceLinearLuminance: number,
  sourceLinearR: number,
  sourceLinearG: number,
  sourceLinearB: number,
  sourceAlphaMean: number,
  shadowInkFloor: number,
): number {
  if (
    !Number.isFinite(sourceLinearLuminance) ||
    !Number.isFinite(sourceLinearR) ||
    !Number.isFinite(sourceLinearG) ||
    !Number.isFinite(sourceLinearB) ||
    !Number.isFinite(sourceAlphaMean) ||
    !Number.isFinite(shadowInkFloor)
  ) {
    throw new RangeError(
      'Source luminance, linear RGB, alpha, and shadow ink floor must be finite.',
    );
  }
  const luma = clamp01(sourceLinearLuminance);
  const alpha = clamp01(sourceAlphaMean);
  const floor = clamp01(shadowInkFloor);
  if (luma <= 0 || alpha <= 0) {
    return 0;
  }
  if (floor <= 0) {
    return computePortraitTargetAlpha(luma, alpha, 0);
  }
  const baseAlpha = computePortraitTargetAlpha(luma, 1, floor);
  const rSrgb = linearToSrgbNorm(sourceLinearR);
  const gSrgb = linearToSrgbNorm(sourceLinearG);
  const bSrgb = linearToSrgbNorm(sourceLinearB);
  const maxChannel = Math.max(rSrgb, gSrgb, bSrgb);
  const minChannel = Math.min(rSrgb, gSrgb, bSrgb);
  const saturation = maxChannel > 1e-6 ? (maxChannel - minChannel) / maxChannel : 0;
  const satGate = smoothstepRange(CHROMA_ALPHA_SAT_LOW, CHROMA_ALPHA_SAT_HIGH, saturation);
  const intensityGate = smoothstepRange(
    CHROMA_ALPHA_INTENSITY_LOW,
    CHROMA_ALPHA_INTENSITY_HIGH,
    maxChannel,
  );
  const chromaSignal = clamp01(satGate * intensityGate);
  const adjustedAlpha = baseAlpha + CHROMA_ALPHA_STRENGTH * chromaSignal * (1 - baseAlpha);
  return clamp01(adjustedAlpha * alpha);
}

/**
 * Phase 6F-B: user-controlled exposure compensation in EV stops.
 *
 * Pipeline (documented, deterministic): encoded sRGB byte -> linear light
 * (IEC sRGB EOTF) -> multiply by `2 ** EV` (same factor every channel, so no
 * hue shift by construction) -> soft highlight shoulder above linear 0.8
 * (`0.8 + 0.2 * tanh((x - 0.8) / 0.2)`, continuous and monotonic, asymptote 1.0,
 * preserving tonal distinctions in highlights far longer than hard clipping)
 * -> encode back to sRGB byte. Alpha bytes are never touched. `EV = 0` is an
 * exact identity (early return, buffer byte-identical), which is what makes
 * neutral exposure provably equivalent to the pre-6F-B pipeline.
 */
export const EXPOSURE_EV_MIN = -1 as const;
export const EXPOSURE_EV_MAX = 2 as const;
export const EXPOSURE_EV_DEFAULT = 0 as const;

/** Validates a finite EV value and clamps it into the supported range. */
export function validateExposureEV(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`exposureEV must be finite; received ${String(value)}.`);
  }
  return Math.min(EXPOSURE_EV_MAX, Math.max(EXPOSURE_EV_MIN, value));
}

function softHighlightShoulder(linear: number): number {
  return linear <= 0.8 ? linear : 0.8 + 0.2 * Math.tanh((linear - 0.8) / 0.2);
}

/**
 * Applies exposure compensation to an RGBA byte buffer in place (the caller's
 * freshly decoded/cropped copy — never an original source buffer). Throws
 * RangeError on non-finite EV. At EV 0 the buffer is returned untouched.
 */
export function applyExposureToRgbaInPlace(rgba: Uint8ClampedArray, exposureEV: number): void {
  const ev = validateExposureEV(exposureEV);
  if (ev === 0) {
    return;
  }
  if (rgba.length % 4 !== 0) {
    throw new RangeError(`RGBA buffer length must be a multiple of 4; received ${rgba.length}.`);
  }
  const multiplier = 2 ** ev;
  for (let i = 0; i < rgba.length; i += 4) {
    for (let ch = 0; ch < 3; ch += 1) {
      const linear = srgbByteToLinear(rgba[i + ch] ?? 0) * multiplier;
      const encoded = linearToSrgbNorm(softHighlightShoulder(linear));
      rgba[i + ch] = Math.round(encoded * 255);
    }
    // Alpha byte at i+3 intentionally untouched.
  }
}

export function parseHexToLinearRgb(hexColor: string): LinearRgb {
  const clean = hexColor.trim().replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return {
      r: srgbByteToLinear(7),
      g: srgbByteToLinear(8),
      b: srgbByteToLinear(11),
    };
  }
  const rByte = Number.parseInt(clean.slice(0, 2), 16);
  const gByte = Number.parseInt(clean.slice(2, 4), 16);
  const bByte = Number.parseInt(clean.slice(4, 6), 16);
  return {
    r: srgbByteToLinear(rByte),
    g: srgbByteToLinear(gByte),
    b: srgbByteToLinear(bByte),
  };
}
