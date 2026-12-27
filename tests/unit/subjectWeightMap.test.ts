import { describe, expect, it } from 'vitest';
import {
  computeSubjectWeightMapStats,
  createSubjectWeightMap,
  sampleSubjectWeight,
  validateSubjectWeightMap,
  type SubjectWeightMap,
} from '../../src/engine/portrait/subjectWeightMap';

describe('SubjectWeightMap construction & validation', () => {
  it('creates a neutral-filled map with explicit dimensions and typed-array storage', () => {
    const map = createSubjectWeightMap(4, 3);
    expect(map.width).toBe(4);
    expect(map.height).toBe(3);
    expect(map.data).toBeInstanceOf(Float32Array);
    expect(map.data.length).toBe(12);
    expect(map.data.byteLength).toBe(48);
    expect([...map.data]).toEqual(new Array(12).fill(0.5));
    expect(() => validateSubjectWeightMap(map)).not.toThrow();
  });

  it('clamps provided out-of-range values and rejects non-finite or mismatched values', () => {
    const map = createSubjectWeightMap(2, 2, { values: [-1, 0.25, 1.5, 2] });
    expect([...map.data]).toEqual([0, 0.25, 1, 1]);
    expect(() => createSubjectWeightMap(2, 2, { values: [0, Number.NaN, 0, 0] })).toThrow(
      RangeError,
    );
    expect(() => createSubjectWeightMap(2, 2, { values: [0, Infinity, 0, 0] })).toThrow(RangeError);
    expect(() => createSubjectWeightMap(2, 2, { values: [0, 0, 0] })).toThrow(RangeError);
  });

  it('rejects invalid dimensions', () => {
    for (const [w, h] of [
      [0, 4],
      [4, 0],
      [-1, 4],
      [2.5, 4],
      [Number.NaN, 4],
      [8192, 4],
    ] as const) {
      expect(() => createSubjectWeightMap(w, h)).toThrow(RangeError);
    }
    expect(() => createSubjectWeightMap(2, 2, { fill: Number.NaN })).toThrow(RangeError);
  });

  it('validateSubjectWeightMap rejects hand-built invalid maps', () => {
    const badLength = { width: 2, height: 2, data: new Float32Array(3) } as SubjectWeightMap;
    expect(() => validateSubjectWeightMap(badLength)).toThrow(RangeError);
    const nanMap = {
      width: 2,
      height: 1,
      data: new Float32Array([0, Number.NaN]),
    } as SubjectWeightMap;
    expect(() => validateSubjectWeightMap(nanMap)).toThrow(RangeError);
    const outOfRange = {
      width: 2,
      height: 1,
      data: new Float32Array([0, 1.5]),
    } as SubjectWeightMap;
    expect(() => validateSubjectWeightMap(outOfRange)).toThrow(RangeError);
  });

  it('computes deterministic stats including near-zero / near-max fractions', () => {
    const map = createSubjectWeightMap(2, 2, { values: [0, 0.5, 1, 1] });
    const stats = computeSubjectWeightMapStats(map);
    expect(stats.mean).toBeCloseTo(0.625, 6);
    expect(stats.min).toBe(0);
    expect(stats.max).toBe(1);
    expect(stats.fractionNearZero).toBe(0.25);
    expect(stats.fractionNearMax).toBe(0.5);
    expect(stats.byteLength).toBe(16);
    const again = computeSubjectWeightMapStats(
      createSubjectWeightMap(2, 2, { values: [0, 0.5, 1, 1] }),
    );
    expect(again).toEqual(stats);
  });
});

describe('SubjectWeightMap bilinear sampling', () => {
  // Row-major: [0, 1, 0.5, 0.25] => top-left 0, top-right 1, bottom-left 0.5, bottom-right 0.25.
  const map = createSubjectWeightMap(2, 2, { values: [0, 1, 0.5, 0.25] });

  it('samples corners exactly', () => {
    expect(sampleSubjectWeight(map, -0.5, -0.5, 1, 1)).toBe(0);
    expect(sampleSubjectWeight(map, 0.5, -0.5, 1, 1)).toBe(1);
    expect(sampleSubjectWeight(map, -0.5, 0.5, 1, 1)).toBe(0.5);
    expect(sampleSubjectWeight(map, 0.5, 0.5, 1, 1)).toBe(0.25);
  });

  it('samples centre and edge midpoints by bilinear interpolation', () => {
    expect(sampleSubjectWeight(map, 0, 0, 1, 1)).toBeCloseTo(0.4375, 6);
    expect(sampleSubjectWeight(map, 0, -0.5, 1, 1)).toBeCloseTo(0.5, 6);
    expect(sampleSubjectWeight(map, -0.5, 0, 1, 1)).toBeCloseTo(0.25, 6);
  });

  it('clamps out-of-range coordinates to the nearest edge', () => {
    expect(sampleSubjectWeight(map, -5, -5, 1, 1)).toBe(0);
    expect(sampleSubjectWeight(map, 5, 0.5, 1, 1)).toBe(0.25);
    expect(sampleSubjectWeight(map, 0, 99, 1, 1)).toBeCloseTo(0.375, 6);
  });

  it('rejects non-finite coordinates and invalid canonical dimensions', () => {
    expect(() => sampleSubjectWeight(map, Number.NaN, 0, 1, 1)).toThrow(RangeError);
    expect(() => sampleSubjectWeight(map, 0, Infinity, 1, 1)).toThrow(RangeError);
    expect(() => sampleSubjectWeight(map, 0, 0, 0, 1)).toThrow(RangeError);
    expect(() => sampleSubjectWeight(map, 0, 0, 1, -1)).toThrow(RangeError);
    expect(() => sampleSubjectWeight(map, 0, 0, Number.NaN, 1)).toThrow(RangeError);
  });

  it('handles degenerate 1x1 and 1xN maps', () => {
    const single = createSubjectWeightMap(1, 1, { values: [0.7] });
    expect(sampleSubjectWeight(single, 0, 0, 1, 1)).toBeCloseTo(0.7, 6);
    expect(sampleSubjectWeight(single, -0.5, 0.5, 1, 1)).toBeCloseTo(0.7, 6);
    const column = createSubjectWeightMap(1, 3, { values: [0, 0.5, 1] });
    expect(sampleSubjectWeight(column, 0.4, 0, 1, 1)).toBeCloseTo(0.5, 6);
    expect(sampleSubjectWeight(column, -0.4, -0.5, 1, 1)).toBe(0);
  });

  it('is deterministic across repeated sampling and construction', () => {
    const a = sampleSubjectWeight(map, 0.123, -0.234, 1, 1);
    const b = sampleSubjectWeight(map, 0.123, -0.234, 1, 1);
    expect(a).toBe(b);
    const rebuilt = createSubjectWeightMap(2, 2, { values: [0, 1, 0.5, 0.25] });
    expect(sampleSubjectWeight(rebuilt, 0.123, -0.234, 1, 1)).toBe(a);
  });
});
