import { describe, expect, it } from 'vitest';
import {
  buildSubjectAnalysis,
  buildSubjectAnalysisCacheKey,
  type SubjectAnalysisResult,
} from '../../src/engine/portrait/subjectAnalysis';
import { SubjectAnalysisCache } from '../../src/engine/portrait/subjectAnalysisCache';
import { createSubjectWeightMap } from '../../src/engine/portrait/subjectWeightMap';

function makeResult(width = 8, height = 8, fill = 0.75): SubjectAnalysisResult {
  const map = createSubjectWeightMap(width, height, { fill });
  return {
    map,
    confidence: 0.8,
    reliable: true,
    neutralFallback: false,
    version: 1,
    stats: {
      mean: fill,
      standardDeviation: 0,
      min: fill,
      max: fill,
      fractionNearZero: 0,
      fractionNearMax: 0,
      byteLength: map.data.byteLength,
      evidenceP95: 0.5,
      opaquePixelShare: 1,
    },
  };
}

describe('SubjectAnalysisCache (synchronous path)', () => {
  it('miss computes and stores; hit reuses without recomputing', () => {
    const cache = new SubjectAnalysisCache();
    let calls = 0;
    const compute = () => {
      calls += 1;
      return makeResult();
    };
    const miss = cache.getOrCompute('k1', compute);
    expect(miss.cacheHit).toBe(false);
    expect(calls).toBe(1);
    const hit = cache.getOrCompute('k1', compute);
    expect(hit.cacheHit).toBe(true);
    expect(hit.computeMs).toBe(0);
    expect(calls).toBe(1);
    expect(hit.result).toBe(miss.result);
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 1, entries: 1 });
  });

  it('identical content in different buffers produces the same key and a hit', () => {
    const cache = new SubjectAnalysisCache();
    const bytesA = new Uint8ClampedArray([9, 8, 7, 255, 1, 2, 3, 255]);
    const bytesB = new Uint8ClampedArray([9, 8, 7, 255, 1, 2, 3, 255]);
    const keyA = buildSubjectAnalysisCacheKey({ width: 2, height: 1, rgbaPixels: bytesA });
    const keyB = buildSubjectAnalysisCacheKey({ width: 2, height: 1, rgbaPixels: bytesB });
    expect(keyA).toBe(keyB);
    const result = makeResult(2, 1);
    cache.set(keyA, result);
    expect(cache.get(keyB)).toBe(result);
  });

  it('different content (e.g. different crop pixels) and different versions miss', () => {
    const cache = new SubjectAnalysisCache();
    cache.set('subject-v1:2x1:aaaaaaaa:8', makeResult(2, 1));
    expect(cache.get('subject-v1:2x1:bbbbbbbb:8')).toBeUndefined();
    // Algorithm-version change: a v2 key never matches the v1 entry.
    expect(cache.get('subject-v2:2x1:aaaaaaaa:8')).toBeUndefined();
  });

  it('evicts least-recently-used entries beyond maxEntries', () => {
    const cache = new SubjectAnalysisCache({ maxEntries: 2 });
    cache.set('a', makeResult());
    cache.set('b', makeResult());
    cache.set('c', makeResult());
    expect(cache.size).toBe(2);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.stats().evictions).toBeGreaterThanOrEqual(1);
  });

  it('promotes accessed entries so eviction removes the true LRU entry', () => {
    const cache = new SubjectAnalysisCache({ maxEntries: 2 });
    cache.set('a', makeResult());
    cache.set('b', makeResult());
    expect(cache.get('a')).toBeDefined();
    cache.set('c', makeResult());
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('b')).toBeUndefined();
  });

  it('respects the byte budget and refuses oversized single entries', () => {
    // Entry bytes = 8x8x4 + 1024 overhead = 1280.
    const cache = new SubjectAnalysisCache({ maxEntries: 10, maxBytes: 3000 });
    cache.set('a', makeResult());
    cache.set('b', makeResult());
    expect(cache.byteSize).toBeLessThanOrEqual(3000);
    const tiny = new SubjectAnalysisCache({ maxBytes: 100 });
    expect(tiny.set('big', makeResult())).toBe(false);
    expect(tiny.size).toBe(0);
  });

  it('invalidate removes one entry and reports absence honestly', () => {
    const cache = new SubjectAnalysisCache();
    cache.set('a', makeResult());
    expect(cache.invalidate('a')).toBe(true);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.invalidate('a')).toBe(false);
    expect(cache.stats().invalidations).toBe(1);
  });

  it('validates constructor bounds', () => {
    expect(() => new SubjectAnalysisCache({ maxEntries: 0 })).toThrow(RangeError);
    expect(() => new SubjectAnalysisCache({ maxBytes: 0 })).toThrow(RangeError);
    expect(() => new SubjectAnalysisCache({ maxEntries: 1.5 })).toThrow(RangeError);
  });
});

describe('SubjectAnalysisCache (async / lifecycle)', () => {
  it('de-duplicates concurrent same-key loads into one computation', async () => {
    const cache = new SubjectAnalysisCache();
    let calls = 0;
    const loader = async () => {
      calls += 1;
      await Promise.resolve();
      return makeResult();
    };
    const [a, b] = await Promise.all([
      cache.getOrComputeAsync('k', loader),
      cache.getOrComputeAsync('k', loader),
    ]);
    expect(calls).toBe(1);
    expect(a.result).toBe(b.result);
    expect(cache.get('k')).toBe(a.result);
  });

  it('does not insert stale completions (isCurrent false at completion)', async () => {
    const cache = new SubjectAnalysisCache();
    let current = true;
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = cache.getOrComputeAsync(
      'stale',
      async () => {
        await gate;
        return makeResult();
      },
      { isCurrent: () => current },
    );
    current = false;
    (release as (() => void) | null)?.();
    const { result } = await pending;
    expect(result).toBeDefined();
    expect(cache.get('stale')).toBeUndefined();
  });

  it('propagates loader rejection, caches nothing, and allows retry', async () => {
    const cache = new SubjectAnalysisCache();
    await expect(
      cache.getOrComputeAsync('boom', async () => {
        throw new Error('loader failed');
      }),
    ).rejects.toThrow('loader failed');
    expect(cache.get('boom')).toBeUndefined();
    const retry = await cache.getOrComputeAsync('boom', async () => makeResult());
    expect(retry.cacheHit).toBe(false);
    expect(cache.get('boom')).toBeDefined();
  });

  it('rejects immediately on an aborted signal without calling the loader', async () => {
    const cache = new SubjectAnalysisCache();
    let calls = 0;
    await expect(
      cache.getOrComputeAsync(
        'k',
        async () => {
          calls += 1;
          return makeResult();
        },
        { signal: { aborted: true } as AbortSignal },
      ),
    ).rejects.toThrow('CANCELLED');
    expect(calls).toBe(0);
  });

  it('dispose clears entries, disables storage, and blocks stale inserts', async () => {
    const cache = new SubjectAnalysisCache();
    cache.set('a', makeResult());
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = cache.getOrComputeAsync('late', async () => {
      await gate;
      return makeResult();
    });
    cache.dispose();
    expect(cache.isDisposed).toBe(true);
    expect(cache.get('a')).toBeUndefined();
    (release as (() => void) | null)?.();
    await pending;
    expect(cache.get('late')).toBeUndefined();
    // Post-disposal synchronous compute still returns a result but stores nothing.
    const lookup = cache.getOrCompute('x', () => makeResult());
    expect(lookup.cacheHit).toBe(false);
    expect(cache.size).toBe(0);
  });
});

describe('cache key + builder integration', () => {
  it('builder results are reusable through the cache keyed by pixel content', () => {
    const grids = {
      width: 4,
      height: 4,
      edgeMagnitude: new Float32Array(16).map((_, i) => (i % 5 === 0 ? 0.9 : 0.05)),
      localContrast: new Float32Array(16).fill(0.4),
      dog: new Float32Array(16).fill(0.3),
      alphaMask: new Float32Array(16).fill(1),
    };
    const rgba = new Uint8ClampedArray(4 * 4 * 4).fill(128);
    const key = buildSubjectAnalysisCacheKey({ width: 4, height: 4, rgbaPixels: rgba });
    const cache = new SubjectAnalysisCache();
    const first = cache.getOrCompute(key, () => buildSubjectAnalysis(grids));
    const second = cache.getOrCompute(key, () => buildSubjectAnalysis(grids));
    expect(second.cacheHit).toBe(true);
    expect(second.result).toBe(first.result);
  });
});
