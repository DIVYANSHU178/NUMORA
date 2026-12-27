import type { SubjectAnalysisResult } from './subjectAnalysis';

/**
 * Bounded LRU cache for SubjectAnalysisResult.
 *
 * Identity is the caller-supplied key (see `buildSubjectAnalysisCacheKey`): algorithm
 * version + analysis dimensions + content hash of the analysed pixels. The cache stores
 * only the compact weight map + metadata (never source images), is deterministically
 * bounded by both entry count and total bytes, and degrades safely:
 * - same-key concurrent async loads are de-duplicated (one loader run);
 * - stale completions (caller-supplied `isCurrent()` false, aborted signal, or disposal
 *   mid-flight) are returned to their caller but never inserted;
 * - a rejected/aborted loader inserts nothing and propagates the error;
 * - after `dispose()`, every lookup computes fresh without storing (no-cache mode).
 */

export const SUBJECT_CACHE_DEFAULT_MAX_ENTRIES = 6 as const;
export const SUBJECT_CACHE_DEFAULT_MAX_BYTES: number = 16 * 1024 * 1024;
/** Fixed per-entry bookkeeping allowance added to the map's typed-array bytes. */
const ENTRY_OVERHEAD_BYTES = 1024;

export interface SubjectAnalysisCacheOptions {
  readonly maxEntries?: number | undefined;
  readonly maxBytes?: number | undefined;
}

export interface SubjectCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly invalidations: number;
  readonly entries: number;
  readonly bytes: number;
  readonly disposed: boolean;
}

export interface SubjectCacheLookup {
  readonly result: SubjectAnalysisResult;
  readonly cacheHit: boolean;
  /** Time spent computing on a miss (0 on a hit). */
  readonly computeMs: number;
}

function entryBytes(result: SubjectAnalysisResult): number {
  return result.map.data.byteLength + ENTRY_OVERHEAD_BYTES;
}

export class SubjectAnalysisCache {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly entries = new Map<string, SubjectAnalysisResult>();
  private readonly inFlight = new Map<string, Promise<SubjectAnalysisResult>>();
  private totalBytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private invalidations = 0;
  private disposed = false;

  constructor(options: SubjectAnalysisCacheOptions = {}) {
    const maxEntries = options.maxEntries ?? SUBJECT_CACHE_DEFAULT_MAX_ENTRIES;
    const maxBytes = options.maxBytes ?? SUBJECT_CACHE_DEFAULT_MAX_BYTES;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError(
        `maxEntries must be a positive integer; received ${String(maxEntries)}.`,
      );
    }
    if (!Number.isInteger(maxBytes) || maxBytes < 1) {
      throw new RangeError(`maxBytes must be a positive integer; received ${String(maxBytes)}.`);
    }
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  get byteSize(): number {
    return this.totalBytes;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  stats(): SubjectCacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      invalidations: this.invalidations,
      entries: this.entries.size,
      bytes: this.totalBytes,
      disposed: this.disposed,
    };
  }

  /** Returns the cached result (promoting it to most-recently-used) or undefined. */
  get(key: string): SubjectAnalysisResult | undefined {
    if (this.disposed) return undefined;
    const existing = this.entries.get(key);
    if (existing === undefined) return undefined;
    // Promote to MRU.
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing;
  }

  /**
   * Inserts a result, evicting least-recently-used entries until both bounds hold.
   * Returns false (stores nothing) when disposed or when the single entry exceeds
   * the byte budget. Re-setting an existing key replaces it without double-counting.
   */
  set(key: string, result: SubjectAnalysisResult): boolean {
    if (this.disposed) return false;
    const bytes = entryBytes(result);
    if (bytes > this.maxBytes) return false;
    const previous = this.entries.get(key);
    if (previous !== undefined) {
      this.totalBytes -= entryBytes(previous);
      this.entries.delete(key);
    }
    while (this.entries.size >= this.maxEntries || this.totalBytes + bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const evicted = this.entries.get(oldest) as SubjectAnalysisResult;
      this.entries.delete(oldest);
      this.totalBytes -= entryBytes(evicted);
      this.evictions += 1;
    }
    this.entries.set(key, result);
    this.totalBytes += bytes;
    return true;
  }

  /** Synchronous lookup-or-compute used by the (synchronous) solver path. */
  getOrCompute(key: string, compute: () => SubjectAnalysisResult): SubjectCacheLookup {
    const hit = this.get(key);
    if (hit !== undefined) {
      this.hits += 1;
      return { result: hit, cacheHit: true, computeMs: 0 };
    }
    this.misses += 1;
    const t0 = performance.now();
    const result = compute();
    const computeMs = Math.max(0, performance.now() - t0);
    this.set(key, result);
    return { result, cacheHit: false, computeMs };
  }

  /**
   * Async lookup-or-compute with in-flight de-duplication. Concurrent calls for the
   * same key share one loader invocation. If `isCurrent` is supplied and returns false
   * at completion, or the signal is aborted, or the cache was disposed mid-flight, the
   * result is returned to the caller but NOT inserted (stale protection). Loader
   * rejections propagate and insert nothing.
   */
  async getOrComputeAsync(
    key: string,
    loader: () => Promise<SubjectAnalysisResult>,
    options?: {
      readonly isCurrent?: (() => boolean) | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<SubjectCacheLookup> {
    if (options?.signal?.aborted) {
      throw new Error('CANCELLED');
    }
    const hit = this.get(key);
    if (hit !== undefined) {
      this.hits += 1;
      return { result: hit, cacheHit: true, computeMs: 0 };
    }
    const pending = this.inFlight.get(key);
    if (pending !== undefined) {
      this.hits += 1;
      const result = await pending;
      return { result, cacheHit: true, computeMs: 0 };
    }
    this.misses += 1;
    let taskComputeMs = 0;
    const task = (async (): Promise<SubjectAnalysisResult> => {
      const t0 = performance.now();
      const result = await loader();
      taskComputeMs = Math.max(0, performance.now() - t0);
      if (options?.signal?.aborted) {
        throw new Error('CANCELLED');
      }
      const stillCurrent = options?.isCurrent === undefined || options.isCurrent();
      if (stillCurrent && !this.disposed) {
        this.set(key, result);
      }
      return result;
    })();
    this.inFlight.set(key, task);
    try {
      const result = await task;
      return { result, cacheHit: false, computeMs: taskComputeMs };
    } finally {
      if (this.inFlight.get(key) === task) {
        this.inFlight.delete(key);
      }
    }
  }

  invalidate(key: string): boolean {
    const existing = this.entries.get(key);
    if (existing === undefined) return false;
    this.entries.delete(key);
    this.totalBytes -= entryBytes(existing);
    this.invalidations += 1;
    return true;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  /** Clears all entries and disables storage. In-flight loads resolve but never insert. */
  dispose(): void {
    this.clear();
    this.disposed = true;
  }
}

let sharedCache: SubjectAnalysisCache | null = null;

/** Process/worker-wide shared cache (one per worker realm). */
export function getSharedSubjectAnalysisCache(): SubjectAnalysisCache {
  if (sharedCache === null) {
    sharedCache = new SubjectAnalysisCache();
  }
  return sharedCache;
}

/** Resets the shared cache (tests / worker teardown). Does not dispose the replacement. */
export function resetSharedSubjectAnalysisCache(): void {
  sharedCache?.dispose();
  sharedCache = null;
}
