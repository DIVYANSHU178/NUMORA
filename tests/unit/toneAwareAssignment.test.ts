import { describe, expect, it } from 'vitest';
import {
  buildToneAssignmentPool,
  selectToneAwareGlyph,
} from '../../src/engine/portrait/toneAwareAssignment';
import type { GlyphPreflightMetric } from '../../src/types/contracts';

function metric(char: string, inkMass: number): GlyphPreflightMetric {
  return {
    char,
    visualWidthPx: 40,
    visualHeightPx: 50,
    aspectRatio: 0.8,
    supported: true,
    inkMass,
  };
}

describe('Phase 4B deterministic tone-aware glyph assignment', () => {
  it('assigns lower-ink glyphs to dark luminance and higher-ink glyphs to bright luminance', () => {
    const chars = ['I', 'A', 'N'];
    const map = new Map([
      ['I', 0],
      ['A', 1],
      ['N', 2],
    ]);
    const pool = buildToneAssignmentPool(
      chars,
      chars,
      [metric('I', 0.18), metric('A', 0.42), metric('N', 0.52)],
      map,
    );
    expect(selectToneAwareGlyph(pool, 0, 0)?.char).toBe('I');
    expect(selectToneAwareGlyph(pool, 0.5, 0)?.char).toBe('A');
    expect(selectToneAwareGlyph(pool, 1, 0)?.char).toBe('N');
  });

  it('preserves a single-character pool', () => {
    const pool = buildToneAssignmentPool(['X'], ['X'], [metric('X', 0.4)], new Map([['X', 0]]));
    expect(pool.singleCharacter).toBe(true);
    expect(selectToneAwareGlyph(pool, 0, 0)?.char).toBe('X');
    expect(selectToneAwareGlyph(pool, 1, 999)?.char).toBe('X');
  });

  it('falls back safely for unmeasured or unsupported graphemes', () => {
    const mixed = buildToneAssignmentPool(
      ['A', '👨‍👩‍👧‍👦'],
      ['A', '👨‍👩‍👧‍👦'],
      [
        metric('A', 0.42),
        { char: '👨‍👩‍👧‍👦', visualWidthPx: 0, visualHeightPx: 0, aspectRatio: 1, supported: false },
      ],
      new Map([
        ['A', 0],
        ['👨‍👩‍👧‍👦', 1],
      ]),
    );
    expect(mixed.weighted).toHaveLength(1);
    expect(selectToneAwareGlyph(mixed, 0.2, 0)?.char).toBe('A');
  });

  it('avoids immediate repeated character selection deterministically', () => {
    const chars = ['I', 'A', 'N'];
    const pool = buildToneAssignmentPool(
      chars,
      chars,
      [metric('I', 0.18), metric('A', 0.42), metric('N', 0.52)],
      new Map([
        ['I', 0],
        ['A', 1],
        ['N', 2],
      ]),
    );
    expect(selectToneAwareGlyph(pool, 0, 0)?.char).toBe('I');
    expect(selectToneAwareGlyph(pool, 0, 1, 'I')?.char).not.toBe('I');
  });
});
