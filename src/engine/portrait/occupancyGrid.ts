import type { GlyphFootprint } from './spatialHash';

/**
 * Advisory occupancy grid over the canonical portrait canvas (Phase 6D).
 *
 * The grid estimates, per coarse cell, the fraction of cell area covered by already
 * accepted glyph footprints. It exists solely to *propose* better candidate locations
 * for Pass 2 (stratified sampling) and Pass 3 (gap filling). It is NEVER a collision
 * authority: it cannot approve a placement, and every candidate still passes the
 * existing SpatialHashGrid + SAT validation before acceptance. Occupancy values are
 * approximations (3×3 sub-point coverage tests per overlapped cell) and are not used
 * to reject any candidate outright.
 *
 * Coordinates: canonical portrait space (centre origin, +X right, +Y down, longest
 * dimension normalized to 1), matching the solver. Memory is bounded by construction:
 * `cols * rows` Float32 cells (≤ 16,384 cells ≈ 64 KiB at the resolutions used).
 */

export interface OccupancyGap {
  /** Canonical centre of the gap cell. */
  readonly cx: number;
  readonly cy: number;
  /** Estimated free radius in canonical units (proposal hint only). */
  readonly freeRadius: number;
  /** Mean occupancy fraction of the gap cell itself, [0, 1]. */
  readonly occupancy: number;
  readonly cellIndex: number;
}

export interface StratifiedProposal {
  readonly cx: number;
  readonly cy: number;
  readonly cellIndex: number;
}

export interface SeededRandomSource {
  next(): number;
}

const MAX_CELLS = 16384;
const SUBPOINT_FRACTIONS = [0.25, 0.5, 0.75] as const;

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

export class OccupancyGrid {
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly cols: number;
  readonly rows: number;
  readonly cellW: number;
  readonly cellH: number;
  readonly data: Float32Array;

  constructor(widthNorm: number, heightNorm: number, targetCellSize: number) {
    if (
      !Number.isFinite(widthNorm) ||
      widthNorm <= 0 ||
      !Number.isFinite(heightNorm) ||
      heightNorm <= 0
    ) {
      throw new RangeError(
        `OccupancyGrid dimensions must be positive finite; received ${String(widthNorm)}x${String(heightNorm)}.`,
      );
    }
    if (!Number.isFinite(targetCellSize) || targetCellSize <= 0) {
      throw new RangeError(
        `OccupancyGrid targetCellSize must be positive finite; received ${String(targetCellSize)}.`,
      );
    }
    this.widthNorm = widthNorm;
    this.heightNorm = heightNorm;
    let cols = Math.max(1, Math.ceil(widthNorm / targetCellSize));
    let rows = Math.max(1, Math.ceil(heightNorm / targetCellSize));
    // Hard memory bound: shrink resolution deterministically if the request is extreme.
    while (cols * rows > MAX_CELLS) {
      if (cols >= rows && cols > 1) cols -= 1;
      else if (rows > 1) rows -= 1;
      else break;
    }
    this.cols = cols;
    this.rows = rows;
    this.cellW = widthNorm / cols;
    this.cellH = heightNorm / rows;
    this.data = new Float32Array(cols * rows);
  }

  get byteLength(): number {
    return this.data.byteLength;
  }

  /** Cell index for canonical coordinates (clamped to the canvas). */
  cellIndexAt(x: number, y: number): number {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError(
        `OccupancyGrid coordinates must be finite; received (${String(x)}, ${String(y)}).`,
      );
    }
    const col = Math.min(
      this.cols - 1,
      Math.max(0, Math.floor(((x + this.widthNorm / 2) / this.widthNorm) * this.cols)),
    );
    const row = Math.min(
      this.rows - 1,
      Math.max(0, Math.floor(((y + this.heightNorm / 2) / this.heightNorm) * this.rows)),
    );
    return row * this.cols + col;
  }

  cellCenter(cellIndex: number): { readonly cx: number; readonly cy: number } {
    const col = cellIndex % this.cols;
    const row = Math.floor(cellIndex / this.cols);
    return {
      cx: (col + 0.5) * this.cellW - this.widthNorm / 2,
      cy: (row + 0.5) * this.cellH - this.heightNorm / 2,
    };
  }

  occupancyAt(x: number, y: number): number {
    return this.data[this.cellIndexAt(x, y)] as number;
  }

  /**
   * Registers an accepted rotated footprint. Coverage per overlapped cell is estimated
   * by 3×3 sub-point containment tests in footprint-local space (deterministic).
   * Advisory only — callers must still validate collisions via SpatialHashGrid/SAT.
   */
  registerFootprint(cx: number, cy: number, footprint: GlyphFootprint): void {
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
      throw new RangeError(
        `registerFootprint centre must be finite; received (${String(cx)}, ${String(cy)}).`,
      );
    }
    const { halfWidth: hw, halfHeight: hh, rotation } = footprint;
    if (
      !Number.isFinite(hw) ||
      !Number.isFinite(hh) ||
      !Number.isFinite(rotation) ||
      hw < 0 ||
      hh < 0
    ) {
      throw new RangeError(
        'registerFootprint footprint dimensions must be finite and non-negative.',
      );
    }
    const cosR = Math.cos(rotation);
    const sinR = Math.sin(rotation);
    const extX = Math.abs(hw * cosR) + Math.abs(hh * sinR);
    const extY = Math.abs(hw * sinR) + Math.abs(hh * cosR);
    const col0 = Math.min(
      this.cols - 1,
      Math.max(0, Math.floor(((cx - extX + this.widthNorm / 2) / this.widthNorm) * this.cols)),
    );
    const col1 = Math.min(
      this.cols - 1,
      Math.max(0, Math.floor(((cx + extX + this.widthNorm / 2) / this.widthNorm) * this.cols)),
    );
    const row0 = Math.min(
      this.rows - 1,
      Math.max(0, Math.floor(((cy - extY + this.heightNorm / 2) / this.heightNorm) * this.rows)),
    );
    const row1 = Math.min(
      this.rows - 1,
      Math.max(0, Math.floor(((cy + extY + this.heightNorm / 2) / this.heightNorm) * this.rows)),
    );
    for (let row = row0; row <= row1; row += 1) {
      for (let col = col0; col <= col1; col += 1) {
        let inside = 0;
        for (const fy of SUBPOINT_FRACTIONS) {
          const py = (row + fy) * this.cellH - this.heightNorm / 2;
          for (const fx of SUBPOINT_FRACTIONS) {
            const px = (col + fx) * this.cellW - this.widthNorm / 2;
            const dx = px - cx;
            const dy = py - cy;
            const lx = dx * cosR + dy * sinR;
            const ly = -dx * sinR + dy * cosR;
            if (Math.abs(lx) <= hw && Math.abs(ly) <= hh) inside += 1;
          }
        }
        if (inside > 0) {
          const idx = row * this.cols + col;
          this.data[idx] = clamp01((this.data[idx] as number) + inside / 9);
        }
      }
    }
  }

  /** Mean occupancy over the square window of `radiusCells` around canonical (x, y). */
  localOccupancy(x: number, y: number, radiusCells: number): number {
    if (!Number.isInteger(radiusCells) || radiusCells < 0) {
      throw new RangeError(
        `radiusCells must be a non-negative integer; received ${String(radiusCells)}.`,
      );
    }
    const center = this.cellIndexAt(x, y);
    const cc = center % this.cols;
    const cr = Math.floor(center / this.cols);
    let sum = 0;
    let count = 0;
    for (
      let r = Math.max(0, cr - radiusCells);
      r <= Math.min(this.rows - 1, cr + radiusCells);
      r += 1
    ) {
      for (
        let c = Math.max(0, cc - radiusCells);
        c <= Math.min(this.cols - 1, cc + radiusCells);
        c += 1
      ) {
        sum += this.data[r * this.cols + c] as number;
        count += 1;
      }
    }
    return count === 0 ? 1 : sum / count;
  }

  /**
   * Finds up to `maxGaps` open regions, least-occupied first (ties broken by cell
   * index — fully deterministic). Accepted gap centres are non-maximum suppressed
   * within Chebyshev distance 1 cell so the same hole is not proposed repeatedly.
   * `freeRadius` is the largest verified open-window radius (proposal hint only).
   * The occupancy ceiling defaults to 0.55 (saturated canvases average ~0.5); callers
   * may raise it across rounds to progressively admit tighter gaps.
   */
  findGaps(
    maxGaps: number,
    options?: {
      readonly maxCellOccupancy?: number | undefined;
      readonly freeWindowThreshold?: number | undefined;
      readonly suppressWithinCells?: number | undefined;
    },
  ): OccupancyGap[] {
    if (!Number.isInteger(maxGaps) || maxGaps < 0) {
      throw new RangeError(`maxGaps must be a non-negative integer; received ${String(maxGaps)}.`);
    }
    if (maxGaps === 0) return [];
    const maxCellOccupancy = options?.maxCellOccupancy ?? 0.55;
    const freeWindowThreshold = options?.freeWindowThreshold ?? 0.6;
    const suppressWithinCells = options?.suppressWithinCells ?? 1;
    const candidates: number[] = [];
    for (let i = 0; i < this.data.length; i += 1) {
      if ((this.data[i] as number) < maxCellOccupancy) candidates.push(i);
    }
    candidates.sort((a, b) => {
      const d = (this.data[a] as number) - (this.data[b] as number);
      return d !== 0 ? d : a - b;
    });
    const gaps: OccupancyGap[] = [];
    const acceptedCells: { readonly col: number; readonly row: number }[] = [];
    const useSuppression = suppressWithinCells > 0;
    for (const idx of candidates) {
      if (gaps.length >= maxGaps) break;
      const col = idx % this.cols;
      const row = Math.floor(idx / this.cols);
      if (useSuppression) {
        let suppressed = false;
        for (const a of acceptedCells) {
          if (
            Math.abs(a.col - col) <= suppressWithinCells &&
            Math.abs(a.row - row) <= suppressWithinCells
          ) {
            suppressed = true;
            break;
          }
        }
        if (suppressed) continue;
        acceptedCells.push({ col, row });
      }
      const { cx, cy } = this.cellCenter(idx);
      // Largest Chebyshev radius (0..3 cells) whose window mean stays below the free threshold.
      let freeCells = 0;
      for (let r = 1; r <= 3; r += 1) {
        if (this.localOccupancy(cx, cy, r) < freeWindowThreshold) freeCells = r;
        else break;
      }
      gaps.push({
        cx,
        cy,
        freeRadius: (freeCells + 0.5) * this.cellW,
        occupancy: this.data[idx] as number,
        cellIndex: idx,
      });
    }
    return gaps;
  }
}

/**
 * Deterministic stratified proposal sampler over an OccupancyGrid.
 *
 * Cells are visited in a seeded Fisher–Yates order, cycling continuously; each proposal
 * picks the least-occupied cell among the next 8 in the visitation order (deterministic
 * tie-break by visitation order) and jitters uniformly inside the cell via the seeded
 * PRNG. This steers proposals toward underfilled regions without imposing a visible
 * grid (intra-cell jitter + cycling order) and without ever declaring a cell unusable —
 * saturated cells are merely deprioritized while alternatives exist.
 */
export class StratifiedProposalSampler {
  private readonly grid: OccupancyGrid;
  private readonly prng: SeededRandomSource;
  private order: Uint32Array;
  private pointer = 0;

  constructor(grid: OccupancyGrid, prng: SeededRandomSource) {
    this.grid = grid;
    this.prng = prng;
    this.order = new Uint32Array(grid.cols * grid.rows);
    this.reshuffle();
  }

  private reshuffle(): void {
    const n = this.order.length;
    for (let i = 0; i < n; i += 1) this.order[i] = i;
    for (let i = n - 1; i > 0; i -= 1) {
      const j = Math.floor(this.prng.next() * (i + 1));
      const tmp = this.order[i] as number;
      this.order[i] = this.order[j] as number;
      this.order[j] = tmp;
    }
    this.pointer = 0;
  }

  nextCenter(): StratifiedProposal {
    const lookAhead = 8;
    let bestPos = this.pointer;
    let bestOcc = Infinity;
    for (let k = 0; k < lookAhead; k += 1) {
      const pos = (this.pointer + k) % this.order.length;
      const cell = this.order[pos] as number;
      const occ = this.grid.data[cell] as number;
      if (occ < bestOcc) {
        bestOcc = occ;
        bestPos = pos;
      }
    }
    const chosenCell = this.order[bestPos] as number;
    this.pointer = bestPos + 1;
    if (this.pointer >= this.order.length) {
      this.reshuffle();
    }
    const col = chosenCell % this.grid.cols;
    const row = Math.floor(chosenCell / this.grid.cols);
    const cx = Math.min(
      this.grid.widthNorm / 2,
      Math.max(
        -this.grid.widthNorm / 2,
        (col + this.prng.next()) * this.grid.cellW - this.grid.widthNorm / 2,
      ),
    );
    const cy = Math.min(
      this.grid.heightNorm / 2,
      Math.max(
        -this.grid.heightNorm / 2,
        (row + this.prng.next()) * this.grid.cellH - this.grid.heightNorm / 2,
      ),
    );
    return { cx, cy, cellIndex: chosenCell };
  }
}

/** Derives the occupancy cell size from canvas placement scale (documented heuristic). */
export function defaultOccupancyCellSize(widthNorm: number, heightNorm: number): number {
  if (
    !Number.isFinite(widthNorm) ||
    widthNorm <= 0 ||
    !Number.isFinite(heightNorm) ||
    heightNorm <= 0
  ) {
    throw new RangeError(
      `defaultOccupancyCellSize dimensions must be positive finite; received ${String(widthNorm)}x${String(heightNorm)}.`,
    );
  }
  const raw = Math.min(widthNorm, heightNorm) / 72;
  return raw < 0.004 ? 0.004 : raw > 0.025 ? 0.025 : raw;
}
