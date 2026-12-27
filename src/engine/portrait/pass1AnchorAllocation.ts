/**
 * Phase 12B-5 (P5): Pure O(N) structure-tensor orientation coherence for Pass 1 structural anchors.
 *
 * Distinguishes coherent directional boundaries (face contours, glasses frames, hair silhouettes,
 * clothing edges, architectural lines, tree-vs-sky outlines, horizons) from isotropic repetitive
 * texture clutter (dense leaf interiors, fine foliage noise).
 *
 * Properties:
 * - Rotation-invariant and contrast-invariant (values strictly in [0, 1]).
 * - Strictly deterministic, zero randomness, zero region/photo assumptions.
 * - Uses existing `edgeMagnitude` and `edgeAngle` grids only — never modifies `imageAnalysis.ts`,
 *   Pass 2 saliency/acceptance, Pass 3 gap refinement, or SAT/spatial-hash geometry.
 * - Suppressed clutter pixels are NOT deleted from the portrait: Pass 2 and Pass 3 naturally fill
 *   those areas with cleaner, better-spaced mid-tone typography.
 */

export const PASS1_COHERENCE_MIN = 0.62 as const;
export const PASS1_STRONG_EDGE_BYPASS = 0.8 as const;
export const PASS1_COHERENCE_WEIGHT_BASE = 0.4 as const;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/**
 * Resolution-adaptive structure-tensor window radius (pixels) over the analysis grid.
 * Standard 384–512px grids use radius 3 (7×7); small grids clamp to 2; large ULTRA grids use 4.
 */
export function computeCoherenceWindowRadius(width: number, height: number): number {
  const minDim = Math.max(1, Math.min(width, height));
  return Math.max(2, Math.min(4, Math.round(minDim / 128)));
}

/**
 * Computes exact O(N) local gradient orientation coherence via 2D `Float64Array` integral images
 * over structure-tensor components `(Jxx, Jyy, Jxy)`.
 *
 * - Coherent single-orientation boundary: ~0.72–1.00
 * - Isotropic repetitive texture clutter: ~0.00–0.55
 */
export function computeStructureTensorCoherence(
  edgeMagnitude: Float32Array,
  edgeAngle: Float32Array,
  width: number,
  height: number,
  radius: number = computeCoherenceWindowRadius(width, height),
): Float32Array {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(
      `Expected positive integer dimensions; received ${String(width)}x${String(height)}.`,
    );
  }
  const pixelCount = width * height;
  if (edgeMagnitude.length !== pixelCount || edgeAngle.length !== pixelCount) {
    throw new RangeError(
      `Edge grid length mismatch: expected ${pixelCount}, received ${edgeMagnitude.length} and ${edgeAngle.length}.`,
    );
  }

  const safeRadius = Math.max(1, Math.min(8, Math.floor(radius)));
  const stride = width + 1;
  const satLen = stride * (height + 1);
  const satXX = new Float64Array(satLen);
  const satYY = new Float64Array(satLen);
  const satXY = new Float64Array(satLen);

  // Build all three summed-area tables in a single pass with zero intermediate arrays.
  for (let y = 0; y < height; y += 1) {
    let rowXX = 0;
    let rowYY = 0;
    let rowXY = 0;
    const dataRow = y * width;
    const prevRow = y * stride;
    const currRow = (y + 1) * stride;
    for (let x = 0; x < width; x += 1) {
      const idx = dataRow + x;
      const m = edgeMagnitude[idx] ?? 0;
      if (Number.isFinite(m) && m > 1e-4) {
        const a = edgeAngle[idx] ?? 0;
        if (Number.isFinite(a)) {
          const gx = Math.cos(a) * m;
          const gy = Math.sin(a) * m;
          rowXX += gx * gx;
          rowYY += gy * gy;
          rowXY += gx * gy;
        }
      }
      const col = x + 1;
      satXX[currRow + col] = satXX[prevRow + col]! + rowXX;
      satYY[currRow + col] = satYY[prevRow + col]! + rowYY;
      satXY[currRow + col] = satXY[prevRow + col]! + rowXY;
    }
  }

  const coherence = new Float32Array(pixelCount);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - safeRadius);
    const y1 = Math.min(height - 1, y + safeRadius) + 1;
    const topOff = y0 * stride;
    const botOff = y1 * stride;
    const outRow = y * width;
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - safeRadius);
      const x1 = Math.min(width - 1, x + safeRadius) + 1;
      const br = botOff + x1;
      const bl = botOff + x0;
      const tr = topOff + x1;
      const tl = topOff + x0;

      const jxx = satXX[br]! - satXX[tr]! - satXX[bl]! + satXX[tl]!;
      const jyy = satYY[br]! - satYY[tr]! - satYY[bl]! + satYY[tl]!;
      const jxy = satXY[br]! - satXY[tr]! - satXY[bl]! + satXY[tl]!;
      const trace = jxx + jyy;
      if (trace <= 1e-6) {
        coherence[outRow + x] = 0;
      } else {
        const diff = jxx - jyy;
        coherence[outRow + x] = clamp01(Math.sqrt(diff * diff + 4 * jxy * jxy) / trace);
      }
    }
  }

  return coherence;
}

/**
 * Determines whether a high-saliency ridge pixel qualifies as a Pass 1 structural anchor.
 * Strong isolated edges (corners, bright specs, fine key features) bypass the coherence gate.
 */
export function isPass1AnchorEligible(coherence: number, edgeMagnitude: number): boolean {
  const c = clamp01(coherence);
  const e = clamp01(edgeMagnitude);
  return c >= PASS1_COHERENCE_MIN || e >= PASS1_STRONG_EDGE_BYPASS;
}

/**
 * Computes deterministic Pass 1 structural-anchor priority score favoring coherent boundaries
 * while preserving raw saliency ordering among equally coherent contours.
 */
export function computePass1AnchorScore(saliency: number, coherence: number): number {
  const s = clamp01(saliency);
  const c = clamp01(coherence);
  return s * (PASS1_COHERENCE_WEIGHT_BASE + (1 - PASS1_COHERENCE_WEIGHT_BASE) * c);
}
