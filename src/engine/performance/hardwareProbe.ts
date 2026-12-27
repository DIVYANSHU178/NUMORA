import type { QualityTier } from '../../types/contracts';

export interface HardwareCapabilityReport {
  readonly probedAtMs: number;
  readonly webgl2Supported: boolean;
  readonly vendor: string | null;
  readonly renderer: string | null;
  readonly unmaskedVendor: string | null;
  readonly unmaskedRenderer: string | null;
  readonly isSoftwareRenderer: boolean;
  readonly maxTextureSizePx: number | null;
  readonly maxViewportDims: readonly [number, number] | null;
  readonly maxVertexAttribs: number | null;
  readonly hardwareConcurrency: number | null;
  readonly deviceMemoryGb: number | null;
  readonly devicePixelRatio: number;
  readonly recommendedTier: QualityTier;
  readonly recommendationReason: string;
}

const SOFTWARE_RENDERER_PATTERN =
  /swiftshader|llvmpipe|software|microsoft basic render|subzero|mesa offscreen|angle.*null/i;

export function detectSoftwareRendererLabel(label: string | null | undefined): boolean {
  if (!label) {
    return false;
  }
  return SOFTWARE_RENDERER_PATTERN.test(label);
}

/**
 * Derives an empirical tier recommendation strictly as a hint — never silently mutating user tier selection.
 */
export function recommendQualityTierFromCapabilities(params: {
  readonly webgl2Supported: boolean;
  readonly isSoftwareRenderer: boolean;
  readonly maxTextureSizePx: number | null;
  readonly hardwareConcurrency: number | null;
  readonly deviceMemoryGb: number | null;
}): { readonly tier: QualityTier; readonly reason: string } {
  if (!params.webgl2Supported) {
    return {
      tier: 'LOW',
      reason: 'WebGL2 unavailable; LOW tier avoids Canvas2D fallback saturation.',
    };
  }
  if (params.isSoftwareRenderer) {
    return {
      tier: 'LOW',
      reason: 'Software GPU rasterizer detected; LOW tier maintains smooth responsive playback.',
    };
  }
  if (params.maxTextureSizePx !== null && params.maxTextureSizePx < 2048) {
    return {
      tier: 'LOW',
      reason: `GPU MAX_TEXTURE_SIZE (${params.maxTextureSizePx}px) constrains single-page atlas size.`,
    };
  }
  if (
    (params.hardwareConcurrency !== null && params.hardwareConcurrency <= 2) ||
    (params.deviceMemoryGb !== null && params.deviceMemoryGb <= 2)
  ) {
    return {
      tier: 'LOW',
      reason: 'Constrained CPU/memory budget detected; LOW tier recommended.',
    };
  }
  if (
    (params.hardwareConcurrency !== null && params.hardwareConcurrency <= 4) ||
    (params.deviceMemoryGb !== null && params.deviceMemoryGb <= 4)
  ) {
    return {
      tier: 'MEDIUM',
      reason: 'Mid-range CPU/memory budget detected; MEDIUM tier balances detail and frame rate.',
    };
  }
  return {
    tier: 'HIGH',
    reason: 'Hardware-accelerated WebGL2 GPU detected; HIGH tier recommended.',
  };
}

/**
 * Safely probes hardware/GPU and runtime capabilities from an existing WebGL2 context (or headless stub)
 * without allocating hidden canvases on cold startup.
 */
export function probeHardwareCapabilitiesFromContext(
  gl: WebGL2RenderingContext | null,
  overrides?: {
    readonly hardwareConcurrency?: number | null | undefined;
    readonly deviceMemoryGb?: number | null | undefined;
    readonly devicePixelRatio?: number | undefined;
  },
): HardwareCapabilityReport {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { readonly deviceMemory?: number })
      : null;

  const hardwareConcurrency =
    overrides?.hardwareConcurrency !== undefined
      ? overrides.hardwareConcurrency
      : nav &&
          typeof nav.hardwareConcurrency === 'number' &&
          Number.isFinite(nav.hardwareConcurrency)
        ? nav.hardwareConcurrency
        : null;

  const deviceMemoryGb =
    overrides?.deviceMemoryGb !== undefined
      ? overrides.deviceMemoryGb
      : nav && typeof nav.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
        ? nav.deviceMemory
        : null;

  const devicePixelRatio =
    overrides?.devicePixelRatio !== undefined &&
    Number.isFinite(overrides.devicePixelRatio) &&
    overrides.devicePixelRatio > 0
      ? overrides.devicePixelRatio
      : typeof window !== 'undefined' &&
          typeof window.devicePixelRatio === 'number' &&
          Number.isFinite(window.devicePixelRatio) &&
          window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;

  if (!gl || (typeof gl.isContextLost === 'function' && gl.isContextLost())) {
    const rec = recommendQualityTierFromCapabilities({
      webgl2Supported: false,
      isSoftwareRenderer: false,
      maxTextureSizePx: null,
      hardwareConcurrency,
      deviceMemoryGb,
    });
    return {
      probedAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      webgl2Supported: false,
      vendor: null,
      renderer: null,
      unmaskedVendor: null,
      unmaskedRenderer: null,
      isSoftwareRenderer: false,
      maxTextureSizePx: null,
      maxViewportDims: null,
      maxVertexAttribs: null,
      hardwareConcurrency,
      deviceMemoryGb,
      devicePixelRatio,
      recommendedTier: rec.tier,
      recommendationReason: rec.reason,
    };
  }

  let vendor: string | null = null;
  let renderer: string | null = null;
  let unmaskedVendor: string | null = null;
  let unmaskedRenderer: string | null = null;
  let maxTextureSizePx: number | null = null;
  let maxViewportDims: readonly [number, number] | null = null;
  let maxVertexAttribs: number | null = null;

  try {
    const rawVendor = gl.getParameter(gl.VENDOR);
    vendor = typeof rawVendor === 'string' ? rawVendor : null;
    const rawRenderer = gl.getParameter(gl.RENDERER);
    renderer = typeof rawRenderer === 'string' ? rawRenderer : null;

    const rawMaxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (typeof rawMaxTex === 'number' && Number.isFinite(rawMaxTex) && rawMaxTex > 0) {
      maxTextureSizePx = rawMaxTex;
    }

    const rawVp = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    if (rawVp && typeof rawVp[0] === 'number' && typeof rawVp[1] === 'number') {
      maxViewportDims = [Math.max(1, rawVp[0]), Math.max(1, rawVp[1])];
    }

    if (typeof gl.MAX_VERTEX_ATTRIBS === 'number') {
      const rawAttrs = gl.getParameter(gl.MAX_VERTEX_ATTRIBS);
      if (typeof rawAttrs === 'number' && Number.isFinite(rawAttrs) && rawAttrs > 0) {
        maxVertexAttribs = rawAttrs;
      }
    }

    const dbgExt =
      typeof gl.getExtension === 'function' ? gl.getExtension('WEBGL_debug_renderer_info') : null;
    if (dbgExt) {
      const uVendor = gl.getParameter(dbgExt.UNMASKED_VENDOR_WEBGL);
      const uRenderer = gl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL);
      unmaskedVendor = typeof uVendor === 'string' ? uVendor : null;
      unmaskedRenderer = typeof uRenderer === 'string' ? uRenderer : null;
    }
  } catch {
    // Keep gracefully partial probe report if driver blocks parameter query
  }

  const isSoftwareRenderer =
    detectSoftwareRendererLabel(unmaskedRenderer) || detectSoftwareRendererLabel(renderer);

  const rec = recommendQualityTierFromCapabilities({
    webgl2Supported: true,
    isSoftwareRenderer,
    maxTextureSizePx,
    hardwareConcurrency,
    deviceMemoryGb,
  });

  return {
    probedAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    webgl2Supported: true,
    vendor,
    renderer,
    unmaskedVendor,
    unmaskedRenderer,
    isSoftwareRenderer,
    maxTextureSizePx,
    maxViewportDims,
    maxVertexAttribs,
    hardwareConcurrency,
    deviceMemoryGb,
    devicePixelRatio,
    recommendedTier: rec.tier,
    recommendationReason: rec.reason,
  };
}
