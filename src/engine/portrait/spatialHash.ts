import {
  assertFiniteNumber,
  assertPositiveFiniteNumber,
  normalizeEffectiveGlyphAspectRatio,
  validateSpacingFactor,
} from './validation';

/** Numerical geometric comparison tolerance in canonical isotropic units. */
export const COLLISION_EPSILON_TOL = 1e-7;

/**
 * Computes conservative effective bounding circle radius shared identically by
 * generator placement, SpatialHashGrid (`canPlace`, `insert`), and diagnostics.
 */
export function computeEffectiveRadius(
  glyphSize: number,
  maxGlyphAspectRatio: number,
  spacingFactor: number,
): number {
  const safeSize = assertPositiveFiniteNumber(glyphSize, 'glyphSize');
  const safeAspect = normalizeEffectiveGlyphAspectRatio(maxGlyphAspectRatio);
  const safeSpacing = validateSpacingFactor(spacingFactor);
  return safeSpacing * (safeSize * 0.5) * Math.sqrt(1 + safeAspect * safeAspect);
}

/**
 * Bounded tolerance that equals COLLISION_EPSILON_TOL (1e-7) at normal glyph scales
 * while scaling smoothly when rA + rB is smaller than 1e-4 so tiny positive radii never bypass collision checks.
 */
export function computePairwiseCollisionTolerance(rA: number, rB: number): number {
  return Math.min(COLLISION_EPSILON_TOL, (rA + rB) * 1e-3);
}

/**
 * Canonical strict non-overlap overlap predicate shared by placement and diagnostics.
 */
export function doCirclesCollide(dx: number, dy: number, rA: number, rB: number): boolean {
  if (dx === 0 && dy === 0) {
    return true;
  }
  const minAllowedDist = rA + rB - computePairwiseCollisionTolerance(rA, rB);
  return dx * dx + dy * dy < minAllowedDist * minAllowedDist;
}

export interface GlyphFootprint {
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly rotation: number;
  readonly broadRadius: number;
}

export function computeGlyphFootprint(
  glyphSize: number,
  glyphAspectRatio: number,
  rotation: number,
  spacingFactor: number,
): GlyphFootprint {
  const safeSize = assertPositiveFiniteNumber(glyphSize, 'glyphSize');
  const safeAspect = normalizeEffectiveGlyphAspectRatio(glyphAspectRatio);
  assertFiniteNumber(rotation, 'rotation');
  const safeSpacing = validateSpacingFactor(spacingFactor);
  const halfWidth = safeSize * safeAspect * 0.5 * safeSpacing;
  const halfHeight = safeSize * 0.5 * safeSpacing;
  return {
    halfWidth,
    halfHeight,
    rotation,
    broadRadius: Math.hypot(halfWidth, halfHeight),
  };
}

export function computeFootprintBroadRadius(
  glyphSize: number,
  glyphAspectRatio: number,
  spacingFactor: number,
): number {
  return computeGlyphFootprint(glyphSize, glyphAspectRatio, 0, spacingFactor).broadRadius;
}

function projectRect(
  cx: number,
  cy: number,
  footprint: GlyphFootprint,
  axisX: number,
  axisY: number,
): { readonly min: number; readonly max: number } {
  const cos = Math.cos(footprint.rotation);
  const sin = Math.sin(footprint.rotation);
  const ex = cos * footprint.halfWidth;
  const ey = sin * footprint.halfWidth;
  const fx = -sin * footprint.halfHeight;
  const fy = cos * footprint.halfHeight;
  const centerProjection = cx * axisX + cy * axisY;
  const radius = Math.abs(ex * axisX + ey * axisY) + Math.abs(fx * axisX + fy * axisY);
  return { min: centerProjection - radius, max: centerProjection + radius };
}

export function doRotatedRectsCollide(
  ax: number,
  ay: number,
  a: GlyphFootprint,
  bx: number,
  by: number,
  b: GlyphFootprint,
): boolean {
  const aCos = Math.cos(a.rotation);
  const aSin = Math.sin(a.rotation);
  const bCos = Math.cos(b.rotation);
  const bSin = Math.sin(b.rotation);
  const axes: readonly [number, number][] = [
    [aCos, aSin],
    [-aSin, aCos],
    [bCos, bSin],
    [-bSin, bCos],
  ];
  for (const [axisX, axisY] of axes) {
    const pa = projectRect(ax, ay, a, axisX, axisY);
    const pb = projectRect(bx, by, b, axisX, axisY);
    const tolerance = COLLISION_EPSILON_TOL;
    if (pa.max <= pb.min + tolerance || pb.max <= pa.min + tolerance) {
      return false;
    }
  }
  return true;
}

export interface SpatialHashEntryCheck {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly halfWidth?: number;
  readonly halfHeight?: number;
  readonly rotation?: number;
}

/**
 * Flat typed-array spatial hash using cellSize = 2 * R_max and 3x3 neighbor inspection.
 * Guarantees 100% detection of geometric overlaps under strict non-overlap rules
 * with zero per-candidate heap object allocations during hot placement passes.
 */
export class SpatialHashGrid {
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;

  private readonly cellHead: Int32Array;
  private xs: Float64Array;
  private ys: Float64Array;
  private radii: Float64Array;
  private halfWidths: Float64Array;
  private halfHeights: Float64Array;
  private rotations: Float64Array;
  private footprintFlags: Uint8Array;
  private nextIndex: Int32Array;
  private count = 0;
  /** Reusable cell-cursor scratch — no per-candidate heap object allocation. */
  private cellCursorX = 0;
  private cellCursorY = 0;

  constructor(
    widthNorm: number,
    heightNorm: number,
    maxEffectiveRadius: number,
    capacityHint = 1024,
  ) {
    assertPositiveFiniteNumber(widthNorm, 'widthNorm');
    assertPositiveFiniteNumber(heightNorm, 'heightNorm');
    assertPositiveFiniteNumber(maxEffectiveRadius, 'maxEffectiveRadius');

    this.widthNorm = widthNorm;
    this.heightNorm = heightNorm;
    this.halfWidth = widthNorm * 0.5;
    this.halfHeight = heightNorm * 0.5;

    const minSafeCellSize = 2.0 * maxEffectiveRadius;
    const maxGridDim = 2048;
    // Keeping cellSize >= 2 * R_max preserves 100% 3x3 neighbor completeness even if grid dimension caps trigger
    this.cellSize = Math.max(minSafeCellSize, widthNorm / maxGridDim, heightNorm / maxGridDim);

    this.cols = Math.max(1, Math.ceil(widthNorm / this.cellSize));
    this.rows = Math.max(1, Math.ceil(heightNorm / this.cellSize));

    this.cellHead = new Int32Array(this.cols * this.rows);
    this.cellHead.fill(-1);

    const cap = Math.max(64, Math.round(capacityHint));
    this.xs = new Float64Array(cap);
    this.ys = new Float64Array(cap);
    this.radii = new Float64Array(cap);
    this.halfWidths = new Float64Array(cap);
    this.halfHeights = new Float64Array(cap);
    this.rotations = new Float64Array(cap);
    this.footprintFlags = new Uint8Array(cap);
    this.nextIndex = new Int32Array(cap);
    this.nextIndex.fill(-1);
  }

  get size(): number {
    return this.count;
  }

  /** Computes clamped cell coordinates into reusable scratch fields (no object allocation). */
  private computeCellCoords(x: number, y: number): void {
    const relX = (x + this.halfWidth) / this.cellSize;
    const relY = (y + this.halfHeight) / this.cellSize;
    this.cellCursorX = Math.min(this.cols - 1, Math.max(0, Math.floor(relX)));
    this.cellCursorY = Math.min(this.rows - 1, Math.max(0, Math.floor(relY)));
  }

  private ensureCapacity(required: number): void {
    if (required <= this.xs.length) {
      return;
    }
    const nextCap = Math.max(required, this.xs.length * 2);
    const nextXs = new Float64Array(nextCap);
    const nextYs = new Float64Array(nextCap);
    const nextRadii = new Float64Array(nextCap);
    const nextHalfWidths = new Float64Array(nextCap);
    const nextHalfHeights = new Float64Array(nextCap);
    const nextRotations = new Float64Array(nextCap);
    const nextFootprintFlags = new Uint8Array(nextCap);
    const nextLinks = new Int32Array(nextCap);

    nextXs.set(this.xs);
    nextYs.set(this.ys);
    nextRadii.set(this.radii);
    nextHalfWidths.set(this.halfWidths);
    nextHalfHeights.set(this.halfHeights);
    nextRotations.set(this.rotations);
    nextFootprintFlags.set(this.footprintFlags);
    nextLinks.fill(-1);
    nextLinks.set(this.nextIndex);

    this.xs = nextXs;
    this.ys = nextYs;
    this.radii = nextRadii;
    this.halfWidths = nextHalfWidths;
    this.halfHeights = nextHalfHeights;
    this.rotations = nextRotations;
    this.footprintFlags = nextFootprintFlags;
    this.nextIndex = nextLinks;
  }

  isWithinBounds(x: number, y: number): boolean {
    return (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      x >= -this.halfWidth &&
      x <= this.halfWidth &&
      y >= -this.halfHeight &&
      y <= this.halfHeight
    );
  }

  private scanNeighborhoodOverlaps(
    x: number,
    y: number,
    effectiveRadius: number,
    stopOnFirst: boolean,
  ): number {
    this.computeCellCoords(x, y);
    const cx = this.cellCursorX;
    const cy = this.cellCursorY;
    const minX = Math.max(0, cx - 1);
    const maxX = Math.min(this.cols - 1, cx + 1);
    const minY = Math.max(0, cy - 1);
    const maxY = Math.min(this.rows - 1, cy + 1);

    let overlaps = 0;
    for (let ny = minY; ny <= maxY; ny += 1) {
      const rowOffset = ny * this.cols;
      for (let nx = minX; nx <= maxX; nx += 1) {
        let entryIdx = this.cellHead[rowOffset + nx] ?? -1;
        while (entryIdx !== -1) {
          const dx = x - (this.xs[entryIdx] ?? 0);
          const dy = y - (this.ys[entryIdx] ?? 0);
          const rOther = this.radii[entryIdx] ?? 0;
          if (doCirclesCollide(dx, dy, effectiveRadius, rOther)) {
            overlaps += 1;
            if (stopOnFirst) {
              return overlaps;
            }
          }
          entryIdx = this.nextIndex[entryIdx] ?? -1;
        }
      }
    }

    return overlaps;
  }

  /**
   * Checks strict non-overlap against all placed targets inside the 3x3 cell neighborhood.
   */
  canPlace(x: number, y: number, effectiveRadius: number): boolean {
    assertFiniteNumber(x, 'x');
    assertFiniteNumber(y, 'y');
    assertPositiveFiniteNumber(effectiveRadius, 'effectiveRadius');
    if (!this.isWithinBounds(x, y)) {
      return false;
    }
    return this.scanNeighborhoodOverlaps(x, y, effectiveRadius, true) === 0;
  }

  canPlaceFootprint(x: number, y: number, footprint: GlyphFootprint, excludeIndex = -1): boolean {
    assertFiniteNumber(x, 'x');
    assertFiniteNumber(y, 'y');
    if (!this.isWithinBounds(x, y)) {
      return false;
    }
    this.computeCellCoords(x, y);
    const cx = this.cellCursorX;
    const cy = this.cellCursorY;
    const minX = Math.max(0, cx - 1);
    const maxX = Math.min(this.cols - 1, cx + 1);
    const minY = Math.max(0, cy - 1);
    const maxY = Math.min(this.rows - 1, cy + 1);
    for (let ny = minY; ny <= maxY; ny += 1) {
      const rowOffset = ny * this.cols;
      for (let nx = minX; nx <= maxX; nx += 1) {
        let entryIdx = this.cellHead[rowOffset + nx] ?? -1;
        while (entryIdx !== -1) {
          if (entryIdx === excludeIndex) {
            entryIdx = this.nextIndex[entryIdx] ?? -1;
            continue;
          }
          const ox = this.xs[entryIdx] ?? 0;
          const oy = this.ys[entryIdx] ?? 0;
          const otherRadius = this.radii[entryIdx] ?? 0;
          // Broad-phase conservative circle filter: only execute narrow-phase SAT when circles overlap.
          if (!doCirclesCollide(x - ox, y - oy, footprint.broadRadius, otherRadius)) {
            entryIdx = this.nextIndex[entryIdx] ?? -1;
            continue;
          }
          if (this.footprintFlags[entryIdx] === 1) {
            const other: GlyphFootprint = {
              halfWidth: this.halfWidths[entryIdx] ?? 0,
              halfHeight: this.halfHeights[entryIdx] ?? 0,
              rotation: this.rotations[entryIdx] ?? 0,
              broadRadius: otherRadius,
            };
            if (doRotatedRectsCollide(x, y, footprint, ox, oy, other)) {
              return false;
            }
          } else {
            return false;
          }
          entryIdx = this.nextIndex[entryIdx] ?? -1;
        }
      }
    }
    return true;
  }

  /**
   * Updates an existing footprint entry's geometry in place (same cell, same center)
   * when Pass 4 swaps a glyph identity after collision re-validation.
   */
  updateFootprint(index: number, footprint: GlyphFootprint): void {
    if (index < 0 || index >= this.count) {
      throw new RangeError(`Invalid footprint index ${index} (count=${this.count}).`);
    }
    this.radii[index] = footprint.broadRadius;
    this.halfWidths[index] = footprint.halfWidth;
    this.halfHeights[index] = footprint.halfHeight;
    this.rotations[index] = footprint.rotation;
    this.footprintFlags[index] = 1;
  }

  /**
   * Counts all currently placed targets inside the 3x3 neighborhood that overlap `(x, y, effectiveRadius)`.
   */
  countOverlappingNeighbors(x: number, y: number, effectiveRadius: number): number {
    assertFiniteNumber(x, 'x');
    assertFiniteNumber(y, 'y');
    assertPositiveFiniteNumber(effectiveRadius, 'effectiveRadius');
    return this.scanNeighborhoodOverlaps(x, y, effectiveRadius, false);
  }

  /**
   * Inserts an accepted glyph center and its identical effective collision radius.
   */
  insert(x: number, y: number, effectiveRadius: number): number {
    assertFiniteNumber(x, 'x');
    assertFiniteNumber(y, 'y');
    assertPositiveFiniteNumber(effectiveRadius, 'effectiveRadius');
    if (!this.isWithinBounds(x, y)) {
      throw new RangeError(`Cannot insert out-of-bounds target (${x}, ${y}) into SpatialHashGrid.`);
    }

    const idx = this.count;
    this.ensureCapacity(idx + 1);

    this.computeCellCoords(x, y);
    const cellIdx = this.cellCursorY * this.cols + this.cellCursorX;

    this.xs[idx] = x;
    this.ys[idx] = y;
    this.radii[idx] = effectiveRadius;
    this.halfWidths[idx] = 0;
    this.halfHeights[idx] = 0;
    this.rotations[idx] = 0;
    this.footprintFlags[idx] = 0;
    this.nextIndex[idx] = this.cellHead[cellIdx] ?? -1;
    this.cellHead[cellIdx] = idx;
    this.count += 1;

    return idx;
  }

  insertFootprint(x: number, y: number, footprint: GlyphFootprint): number {
    assertFiniteNumber(x, 'x');
    assertFiniteNumber(y, 'y');
    if (!this.isWithinBounds(x, y)) {
      throw new RangeError(`Cannot insert out-of-bounds footprint (${x}, ${y}).`);
    }
    const idx = this.count;
    this.ensureCapacity(idx + 1);
    this.computeCellCoords(x, y);
    const cellIdx = this.cellCursorY * this.cols + this.cellCursorX;
    this.xs[idx] = x;
    this.ys[idx] = y;
    this.radii[idx] = footprint.broadRadius;
    this.halfWidths[idx] = footprint.halfWidth;
    this.halfHeights[idx] = footprint.halfHeight;
    this.rotations[idx] = footprint.rotation;
    this.footprintFlags[idx] = 1;
    this.nextIndex[idx] = this.cellHead[cellIdx] ?? -1;
    this.cellHead[cellIdx] = idx;
    this.count += 1;
    return idx;
  }

  getEntry(index: number): SpatialHashEntryCheck {
    const footprint = this.footprintFlags[index] === 1;
    return {
      x: this.xs[index] ?? 0,
      y: this.ys[index] ?? 0,
      radius: this.radii[index] ?? 0,
      ...(footprint
        ? {
            halfWidth: this.halfWidths[index] ?? 0,
            halfHeight: this.halfHeights[index] ?? 0,
            rotation: this.rotations[index] ?? 0,
          }
        : {}),
    };
  }
}

/**
 * Exhaustive collision verification utility (for tests and invariant diagnostics).
 */
export function findFirstCollisionPair(entries: readonly SpatialHashEntryCheck[]): {
  readonly indexA: number;
  readonly indexB: number;
  readonly distance: number;
  readonly required: number;
} | null {
  for (let i = 0; i < entries.length; i += 1) {
    const a = entries[i]!;
    for (let j = i + 1; j < entries.length; j += 1) {
      const b = entries[j]!;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const dist = Math.hypot(dx, dy);
      const required = a.radius + b.radius - computePairwiseCollisionTolerance(a.radius, b.radius);
      if (
        a.halfWidth !== undefined &&
        a.halfHeight !== undefined &&
        b.halfWidth !== undefined &&
        b.halfHeight !== undefined
      ) {
        if (
          doRotatedRectsCollide(
            a.x,
            a.y,
            {
              halfWidth: a.halfWidth,
              halfHeight: a.halfHeight,
              rotation: a.rotation ?? 0,
              broadRadius: a.radius,
            },
            b.x,
            b.y,
            {
              halfWidth: b.halfWidth,
              halfHeight: b.halfHeight,
              rotation: b.rotation ?? 0,
              broadRadius: b.radius,
            },
          )
        ) {
          return { indexA: i, indexB: j, distance: dist, required };
        }
        continue;
      }
      if (doCirclesCollide(dx, dy, a.radius, b.radius)) {
        return { indexA: i, indexB: j, distance: dist, required };
      }
    }
  }
  return null;
}
