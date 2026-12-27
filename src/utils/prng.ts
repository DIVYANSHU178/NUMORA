/**
 * Deterministic 32-bit PRNG (Mulberry32).
 * Identical seed values produce identical pseudo-random sequences in Node and browser Workers.
 */
export interface SeededPrng {
  /** Returns deterministic uniform float in [0, 1). */
  next(): number;
  /** Returns deterministic integer in [0, maxExclusive). */
  nextInt(maxExclusive: number): number;
}

export function normalizeSeed(seed: number): number {
  if (!Number.isFinite(seed)) {
    return 104729;
  }
  return Math.trunc(seed) >>> 0;
}

export function createMulberry32(seed: number): SeededPrng {
  let state = normalizeSeed(seed);

  const next = (): number => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return {
    next,
    nextInt(maxExclusive: number): number {
      if (!Number.isFinite(maxExclusive) || maxExclusive <= 1) {
        return 0;
      }
      return Math.min(Math.floor(maxExclusive) - 1, Math.floor(next() * Math.floor(maxExclusive)));
    },
  };
}
