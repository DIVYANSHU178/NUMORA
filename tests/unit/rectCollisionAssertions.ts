import {
  computeGlyphFootprint,
  doRotatedRectsCollide,
} from '../../src/engine/portrait/spatialHash';

export interface RectCollisionTargetLike {
  readonly char: string;
  readonly targetX: number;
  readonly targetY: number;
  readonly targetSize: number;
  readonly targetRotation: number;
}

/**
 * Counts actual rotated-rectangle (SAT) footprint collisions among emitted targets,
 * using each final glyph's measured preflight aspect ratio (capped at the pool maximum,
 * mirroring solver placement geometry). Broad-phase circles are only a prefilter here;
 * overlapping circles with disjoint rectangles are legitimately collision-free.
 */
export function countRotatedRectCollisions(
  targets: readonly RectCollisionTargetLike[],
  aspectByChar: ReadonlyMap<string, number>,
  maxGlyphAspectRatio: number,
  spacingFactor: number,
): number {
  const footprints = targets.map((t) =>
    computeGlyphFootprint(
      t.targetSize,
      Math.min(maxGlyphAspectRatio, aspectByChar.get(t.char) ?? maxGlyphAspectRatio),
      t.targetRotation,
      spacingFactor,
    ),
  );
  let collisions = 0;
  for (let i = 0; i < footprints.length; i += 1) {
    const a = targets[i]!;
    const fa = footprints[i]!;
    for (let j = i + 1; j < footprints.length; j += 1) {
      const b = targets[j]!;
      const broadSum = fa.broadRadius + footprints[j]!.broadRadius;
      if (
        Math.abs(b.targetX - a.targetX) > broadSum ||
        Math.abs(b.targetY - a.targetY) > broadSum
      ) {
        continue;
      }
      if (doRotatedRectsCollide(a.targetX, a.targetY, fa, b.targetX, b.targetY, footprints[j]!)) {
        collisions += 1;
      }
    }
  }
  return collisions;
}

export function aspectMapFromMetrics(
  metrics: readonly { readonly char: string; readonly aspectRatio: number }[],
): Map<string, number> {
  return new Map(metrics.map((m) => [m.char, m.aspectRatio]));
}
