/**
 * Phase 12B-6: User-defined focus-region prioritization model.
 *
 * Pure, deterministic, local-first spatial priority weighting operating in active-crop
 * normalized coordinates `[0, 1] x [0, 1]`. No face detection, no segmentation, no network calls,
 * and zero changes to Contract B (40 B) or Contract C (96 B).
 *
 * Weighting model:
 * - Each region is a smooth feathered ellipse centered at `(x, y)` with half-axes `(rx, ry)`.
 * - Inner core (`d <= 1 - feather`) receives full priority boost `b_i`.
 * - Outer feather band (`1 - feather < d < 1`) decays C1-smoothly via cubic smoothstep to `0`.
 * - Outside (`d >= 1`) contributes exact `0`.
 * - Multiple/overlapping regions combine via `max` (never multiply/stack uncontrollably) and
 *   clamp strictly within `[0, FOCUS_REGION_MAX_BOOST]`.
 * - Empty/absent focus regions return `null` (zero allocation, bit-identical baseline behavior).
 */

export type FocusRegionPriority = 'low' | 'medium' | 'high';

export interface FocusRegion {
  readonly id: string;
  /** Normalized center X in [0, 1] relative to the active cropped image. */
  readonly x: number;
  /** Normalized center Y in [0, 1] relative to the active cropped image. */
  readonly y: number;
  /** Normalized horizontal half-axis in [FOCUS_REGION_MIN_RADIUS, FOCUS_REGION_MAX_RADIUS]. */
  readonly rx: number;
  /** Normalized vertical half-axis in [FOCUS_REGION_MIN_RADIUS, FOCUS_REGION_MAX_RADIUS]. */
  readonly ry: number;
  readonly priority: FocusRegionPriority;
}

export const MAX_FOCUS_REGIONS = 8 as const;
export const FOCUS_REGION_MIN_RADIUS = 0.04 as const;
export const FOCUS_REGION_MAX_RADIUS = 0.5 as const;
export const FOCUS_REGION_DEFAULT_RADIUS = 0.16 as const;
export const FOCUS_REGION_FEATHER = 0.35 as const;
export const FOCUS_REGION_MAX_BOOST = 0.65 as const;
export const FOCUS_REGION_NONFOCUS_MAX_REDUCTION = 0.15 as const;

export const FOCUS_REGION_PRIORITY_BOOST: Readonly<Record<FocusRegionPriority, number>> = {
  low: 0.2,
  medium: 0.4,
  high: FOCUS_REGION_MAX_BOOST,
} as const;

export const FOCUS_REGION_PRIORITIES: readonly FocusRegionPriority[] = [
  'low',
  'medium',
  'high',
] as const;

export interface PrecomputedFocusWeightField {
  readonly width: number;
  readonly height: number;
  /** Per-pixel bounded smooth boost in `[0, FOCUS_REGION_MAX_BOOST]`. */
  readonly boostMap: Float32Array;
  /** Maximum active priority boost across all regions (`> 0`). */
  readonly maxBoost: number;
  /** Active region count after normalization/deduplication. */
  readonly regionCount: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value <= min ? min : value >= max ? max : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function isValidFocusRegionPriority(value: unknown): value is FocusRegionPriority {
  return value === 'low' || value === 'medium' || value === 'high';
}

/**
 * Normalizes a single focus region safely into documented bounds, returning `null` if malformed.
 */
export function normalizeFocusRegion(region: FocusRegion): FocusRegion | null {
  if (!region || typeof region !== 'object') {
    return null;
  }
  const id = typeof region.id === 'string' ? region.id.trim() : '';
  if (!id || !Number.isFinite(region.x) || !Number.isFinite(region.y)) {
    return null;
  }
  if (!Number.isFinite(region.rx) || !Number.isFinite(region.ry)) {
    return null;
  }
  if (region.rx <= 0 || region.ry <= 0) {
    return null;
  }
  const priority: FocusRegionPriority = isValidFocusRegionPriority(region.priority)
    ? region.priority
    : 'medium';
  return {
    id: id.slice(0, 64),
    x: Number(clamp(region.x, 0, 1).toFixed(4)),
    y: Number(clamp(region.y, 0, 1).toFixed(4)),
    rx: Number(clamp(region.rx, FOCUS_REGION_MIN_RADIUS, FOCUS_REGION_MAX_RADIUS).toFixed(4)),
    ry: Number(clamp(region.ry, FOCUS_REGION_MIN_RADIUS, FOCUS_REGION_MAX_RADIUS).toFixed(4)),
    priority,
  };
}

/**
 * Sanitizes, deduplicates by ID, and caps an arbitrary focus-region array at `MAX_FOCUS_REGIONS`.
 */
export function normalizeFocusRegions(
  regions: readonly FocusRegion[] | undefined | null,
): readonly FocusRegion[] {
  if (!Array.isArray(regions) || regions.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const out: FocusRegion[] = [];
  for (let i = 0; i < regions.length && out.length < MAX_FOCUS_REGIONS; i += 1) {
    const normalized = normalizeFocusRegion(regions[i]!);
    if (!normalized || seen.has(normalized.id)) {
      continue;
    }
    seen.add(normalized.id);
    out.push(normalized);
  }
  return out;
}

/**
 * Evaluates the smooth radial elliptical falloff weight in `[0, 1]` for a single region.
 */
export function evaluateFocusRegionFalloff(u: number, v: number, region: FocusRegion): number {
  const dx = (u - region.x) / region.rx;
  const dy = (v - region.y) / region.ry;
  const dist = Math.hypot(dx, dy);
  if (dist >= 1) {
    return 0;
  }
  const innerEdge = 1 - FOCUS_REGION_FEATHER;
  if (dist <= innerEdge) {
    return 1;
  }
  return 1 - smoothstep(innerEdge, 1, dist);
}

/**
 * Evaluates the combined bounded boost in `[0, FOCUS_REGION_MAX_BOOST]` at normalized `(u, v)`.
 * Overlapping regions combine with `max` (idempotent, order-independent, strictly bounded).
 */
export function sampleFocusRegionBoost(
  u: number,
  v: number,
  regions: readonly FocusRegion[],
): number {
  if (!Number.isFinite(u) || !Number.isFinite(v) || regions.length === 0) {
    return 0;
  }
  let maxBoost = 0;
  for (let i = 0; i < regions.length; i += 1) {
    const r = regions[i]!;
    const falloff = evaluateFocusRegionFalloff(u, v, r);
    if (falloff <= 0) {
      continue;
    }
    const candidate = FOCUS_REGION_PRIORITY_BOOST[r.priority] * falloff;
    if (candidate > maxBoost) {
      maxBoost = candidate;
    }
  }
  return clamp(maxBoost, 0, FOCUS_REGION_MAX_BOOST);
}

/**
 * Precomputes the O(W*H*K) smooth spatial boost field once before Pass 1 so every placement
 * probe reads a single `Float32Array` slot in O(1) time.
 *
 * Returns `null` when there are no valid active regions (zero memory & exact baseline path).
 */
export function buildFocusRegionWeightField(
  width: number,
  height: number,
  regions: readonly FocusRegion[] | undefined | null,
): PrecomputedFocusWeightField | null {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(
      `Expected positive integer focus-field dimensions; received ${String(width)}x${String(height)}.`,
    );
  }
  const normalized = normalizeFocusRegions(regions);
  if (normalized.length === 0) {
    return null;
  }

  let maxBoost = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const b = FOCUS_REGION_PRIORITY_BOOST[normalized[i]!.priority];
    if (b > maxBoost) maxBoost = b;
  }

  const boostMap = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const v = (y + 0.5) / height;
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      const u = (x + 0.5) / width;
      let cellMax = 0;
      for (let i = 0; i < normalized.length; i += 1) {
        const r = normalized[i]!;
        const dx = (u - r.x) / r.rx;
        const dy = (v - r.y) / r.ry;
        const distSq = dx * dx + dy * dy;
        if (distSq >= 1) {
          continue;
        }
        const dist = Math.sqrt(distSq);
        const innerEdge = 1 - FOCUS_REGION_FEATHER;
        const falloff = dist <= innerEdge ? 1 : 1 - smoothstep(innerEdge, 1, dist);
        const b = FOCUS_REGION_PRIORITY_BOOST[r.priority] * falloff;
        if (b > cellMax) cellMax = b;
      }
      boostMap[rowOff + x] = cellMax;
    }
  }

  return {
    width,
    height,
    boostMap,
    maxBoost,
    regionCount: normalized.length,
  };
}

/**
 * Returns the Pass 2 acceptance probability multiplier for a pixel's local focus boost.
 * - Inside focus: `1 + boost` in `[1.0, 1.65]`.
 * - Strictly outside focus when focus regions are active: gentle bounded reduction down to
 *   `1 - 0.15 = 0.85` so non-focus regions stay well-represented and never disappear.
 */
export function computeFocusAcceptanceMultiplier(
  localBoost: number,
  maxActiveBoost: number,
): number {
  const safeMax = clamp(maxActiveBoost, 0, FOCUS_REGION_MAX_BOOST);
  if (safeMax <= 0) {
    return 1;
  }
  const safeBoost = clamp(localBoost, 0, FOCUS_REGION_MAX_BOOST);
  if (safeBoost > 0) {
    return 1 + safeBoost;
  }
  return 1 - FOCUS_REGION_NONFOCUS_MAX_REDUCTION * (safeMax / FOCUS_REGION_MAX_BOOST);
}

/**
 * Returns the gentle glyph-size scale factor inside a focus region (`[0.74, 1.0]` for Pass 2,
 * `[0.82, 1.0]` for Pass 1/3) so focused areas capture crisper structural detail smoothly.
 */
export function computeFocusSizeScale(localBoost: number, minScale: number = 0.74): number {
  const safeBoost = clamp(localBoost, 0, FOCUS_REGION_MAX_BOOST);
  if (safeBoost <= 0) {
    return 1;
  }
  const t = safeBoost / FOCUS_REGION_MAX_BOOST;
  return 1 - (1 - clamp(minScale, 0.5, 1)) * t;
}
