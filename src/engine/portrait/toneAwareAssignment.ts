import type { GlyphPreflightMetric } from '../../types/contracts';
import { segmentGraphemes } from '../typography/typographyPreflight';

export interface ToneGlyphWeight {
  readonly char: string;
  readonly glyphIndex: number;
  readonly inkMass: number;
  readonly reliable: boolean;
}

export interface ToneAssignmentPool {
  readonly weighted: readonly ToneGlyphWeight[];
  readonly readingFallback: readonly string[];
  readonly singleCharacter: boolean;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

export function buildToneAssignmentPool(
  activeTokens: readonly string[],
  uniqueGraphemes: readonly string[],
  metricsByGlyph: readonly GlyphPreflightMetric[],
  graphemeIndexMap: ReadonlyMap<string, number>,
): ToneAssignmentPool {
  const stableUnique: string[] = [];
  const seen = new Set<string>();
  for (const token of activeTokens) {
    if (token === ' ') continue;
    if (!seen.has(token)) {
      seen.add(token);
      stableUnique.push(token);
    }
  }
  if (stableUnique.length === 0) {
    for (const token of uniqueGraphemes) {
      if (token !== ' ' && !seen.has(token)) {
        seen.add(token);
        stableUnique.push(token);
      }
    }
  }

  const metricByChar = new Map(metricsByGlyph.map((metric) => [metric.char, metric]));
  const weighted: ToneGlyphWeight[] = [];
  for (const char of stableUnique) {
    const glyphIndex = graphemeIndexMap.get(char);
    const metric = metricByChar.get(char);
    if (glyphIndex === undefined || !metric?.supported) continue;
    if (segmentGraphemes(char).length !== 1) continue;
    const inkMass = metric.inkMass ?? null;
    if (inkMass === null || !Number.isFinite(inkMass) || inkMass <= 0) continue;
    weighted.push({ char, glyphIndex, inkMass, reliable: true });
  }

  return {
    weighted: weighted.sort((a, b) => {
      const massDiff = a.inkMass - b.inkMass;
      if (Math.abs(massDiff) > 1e-12) return massDiff;
      return a.char < b.char ? -1 : a.char > b.char ? 1 : 0;
    }),
    readingFallback: [...stableUnique],
    singleCharacter: stableUnique.length === 1,
  };
}

export function selectToneAwareGlyph(
  pool: ToneAssignmentPool,
  localLuminance: number,
  seedCursor: number,
  avoidChar?: string,
): ToneGlyphWeight | null {
  if (pool.weighted.length === 0) return null;
  if (pool.singleCharacter) return pool.weighted[0]!;
  const lum = clamp01(localLuminance);
  const minMass = pool.weighted[0]!.inkMass;
  const maxMass = pool.weighted[pool.weighted.length - 1]!.inkMass;
  // Dark-background polarity: darker source regions select lower inkMass,
  // brighter source regions select higher inkMass.
  const desiredMass = minMass + (maxMass - minMass) * lum;
  let best = pool.weighted[0]!;
  let bestDistance = Infinity;
  for (let i = 0; i < pool.weighted.length; i += 1) {
    const candidate = pool.weighted[i]!;
    if (candidate.char === avoidChar) continue;
    const distance = Math.abs(candidate.inkMass - desiredMass);
    if (
      distance < bestDistance ||
      (distance === bestDistance &&
        (candidate.char < best.char ||
          (candidate.char === best.char && candidate.glyphIndex < best.glyphIndex)))
    ) {
      best = candidate;
      bestDistance = distance;
    }
  }
  void seedCursor;
  return best;
}
