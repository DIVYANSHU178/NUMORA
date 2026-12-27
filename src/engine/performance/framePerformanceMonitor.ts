export interface FramePerformanceSnapshot {
  readonly sampleCount: number;
  readonly totalRecordedFrames: number;
  readonly emaFps: number;
  readonly emaFrameMs: number;
  readonly p50FrameMs: number;
  readonly p95FrameMs: number;
  /** p99 frame-interval percentile (same bounded-rank method as p95; no interpolation). */
  readonly p99FrameMs: number;
  readonly maxFrameMs: number;
  /** CPU WebGL submission time (NOT GPU execution time). */
  readonly meanCpuDrawMs: number;
  /** Complete production animation callback synchronous duration (NOT rAF interval; NOT GPU execution). */
  readonly meanCpuCallbackMs: number;
  readonly p50CpuCallbackMs: number;
  readonly p95CpuCallbackMs: number;
  readonly cpuCallbackSampleCount: number;
  readonly droppedFramesOver20Ms: number;
  readonly droppedFramesOver33Ms: number;
  /** droppedFramesOver20Ms / totalRecordedFrames. */
  readonly missedFrameRatio: number;
  readonly targetRefreshHz: number;
  readonly nominalFrameIntervalMs: number;
}

export interface FramePerformanceMonitorOptions {
  readonly windowSize?: number | undefined;
  readonly emaAlpha?: number | undefined;
}

/**
 * Bounded circular-buffer frame-time monitor tracking EMA FPS, percentile frame intervals,
 * and dropped frame counts with zero per-frame React state or heap growth.
 */
export class FramePerformanceMonitor {
  private readonly capacity: number;
  private readonly emaAlpha: number;
  private readonly frameIntervals: Float64Array;
  private readonly cpuDurations: Float64Array;
  private readonly cpuCallbacks: Float64Array;
  private readonly sortScratch: Float64Array;
  private readonly cpuCallbackSortScratch: Float64Array;

  private writeCursor = 0;
  private cpuCallbackCursor = 0;
  private cpuCallbackCount = 0;
  private sampleCount = 0;
  private totalRecordedFrames = 0;
  private emaFrameMs = 16.67;
  private hasEma = false;
  private droppedFramesOver20Ms = 0;
  private droppedFramesOver33Ms = 0;

  constructor(options: FramePerformanceMonitorOptions = {}) {
    this.capacity = Math.max(16, Math.round(options.windowSize ?? 120));
    this.emaAlpha =
      options.emaAlpha !== undefined && options.emaAlpha > 0 && options.emaAlpha <= 1
        ? options.emaAlpha
        : 0.2;
    this.frameIntervals = new Float64Array(this.capacity);
    this.cpuDurations = new Float64Array(this.capacity);
    this.cpuCallbacks = new Float64Array(this.capacity);
    this.sortScratch = new Float64Array(this.capacity);
    this.cpuCallbackSortScratch = new Float64Array(this.capacity);
  }

  recordFrame(deltaMs: number, cpuDrawMs = 0): void {
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) {
      return;
    }
    const safeDelta = Math.min(2000, Math.max(0.5, deltaMs));
    const safeCpu = Number.isFinite(cpuDrawMs) && cpuDrawMs >= 0 ? cpuDrawMs : 0;

    this.frameIntervals[this.writeCursor] = safeDelta;
    this.cpuDurations[this.writeCursor] = safeCpu;
    this.writeCursor = (this.writeCursor + 1) % this.capacity;
    if (this.sampleCount < this.capacity) {
      this.sampleCount += 1;
    }
    this.totalRecordedFrames += 1;

    if (!this.hasEma) {
      this.emaFrameMs = safeDelta;
      this.hasEma = true;
    } else {
      this.emaFrameMs = this.emaAlpha * safeDelta + (1 - this.emaAlpha) * this.emaFrameMs;
    }

    // 20ms tolerates normal 60Hz VSync jitter (~16.6-18.5ms); 33.3ms tracks >=2 missed VSyncs
    if (safeDelta > 20.0) {
      this.droppedFramesOver20Ms += 1;
    }
    if (safeDelta > 33.33) {
      this.droppedFramesOver33Ms += 1;
    }
  }

  /**
   * Records complete synchronous animation-callback duration after callback work completes.
   * Bounded Float64Array; no per-frame allocation; separate from rAF interval and WebGL submission.
   */
  recordCpuCallback(cpuCallbackMs: number): void {
    if (!Number.isFinite(cpuCallbackMs) || cpuCallbackMs < 0) {
      return;
    }
    const safe = Math.min(2000, cpuCallbackMs);
    this.cpuCallbacks[this.cpuCallbackCursor] = safe;
    this.cpuCallbackCursor = (this.cpuCallbackCursor + 1) % this.capacity;
    if (this.cpuCallbackCount < this.capacity) {
      this.cpuCallbackCount += 1;
    }
  }

  getSnapshot(): FramePerformanceSnapshot {
    if (this.sampleCount === 0) {
      return {
        sampleCount: 0,
        totalRecordedFrames: this.totalRecordedFrames,
        emaFps: 0,
        emaFrameMs: 0,
        p50FrameMs: 0,
        p95FrameMs: 0,
        p99FrameMs: 0,
        maxFrameMs: 0,
        meanCpuDrawMs: 0,
        meanCpuCallbackMs: 0,
        p50CpuCallbackMs: 0,
        p95CpuCallbackMs: 0,
        cpuCallbackSampleCount: this.cpuCallbackCount,
        droppedFramesOver20Ms: this.droppedFramesOver20Ms,
        droppedFramesOver33Ms: this.droppedFramesOver33Ms,
        missedFrameRatio:
          this.totalRecordedFrames > 0 ? this.droppedFramesOver20Ms / this.totalRecordedFrames : 0,
        targetRefreshHz: 60,
        nominalFrameIntervalMs: 1000 / 60,
      };
    }

    const n = this.sampleCount;
    let cpuSum = 0;
    for (let i = 0; i < n; i += 1) {
      this.sortScratch[i] = this.frameIntervals[i]!;
      cpuSum += this.cpuDurations[i]!;
    }
    const activeView = this.sortScratch.subarray(0, n);
    activeView.sort();

    const p50FrameMs = activeView[Math.min(n - 1, Math.floor(0.5 * (n - 1)))] ?? 0;
    const p95FrameMs = activeView[Math.min(n - 1, Math.floor(0.95 * (n - 1)))] ?? 0;
    const p99FrameMs = activeView[Math.min(n - 1, Math.floor(0.99 * (n - 1)))] ?? 0;
    const maxFrameMs = activeView[n - 1] ?? 0;
    const emaFps = this.emaFrameMs > 0 ? Math.min(240, 1000 / this.emaFrameMs) : 0;

    let cpuCallbackSum = 0;
    const m = this.cpuCallbackCount;
    for (let i = 0; i < m; i += 1) {
      this.cpuCallbackSortScratch[i] = this.cpuCallbacks[i]!;
      cpuCallbackSum += this.cpuCallbacks[i]!;
    }
    const cbView = this.cpuCallbackSortScratch.subarray(0, m);
    cbView.sort();
    const p50CpuCallbackMs = m > 0 ? (cbView[Math.min(m - 1, Math.floor(0.5 * (m - 1)))] ?? 0) : 0;
    const p95CpuCallbackMs = m > 0 ? (cbView[Math.min(m - 1, Math.floor(0.95 * (m - 1)))] ?? 0) : 0;

    return {
      sampleCount: n,
      totalRecordedFrames: this.totalRecordedFrames,
      emaFps: Number(emaFps.toFixed(1)),
      emaFrameMs: Number(this.emaFrameMs.toFixed(2)),
      p50FrameMs: Number(p50FrameMs.toFixed(2)),
      p95FrameMs: Number(p95FrameMs.toFixed(2)),
      p99FrameMs: Number(p99FrameMs.toFixed(2)),
      maxFrameMs: Number(maxFrameMs.toFixed(2)),
      meanCpuDrawMs: Number((cpuSum / n).toFixed(3)),
      meanCpuCallbackMs: m > 0 ? Number((cpuCallbackSum / m).toFixed(3)) : 0,
      p50CpuCallbackMs: Number(p50CpuCallbackMs.toFixed(3)),
      p95CpuCallbackMs: Number(p95CpuCallbackMs.toFixed(3)),
      cpuCallbackSampleCount: m,
      droppedFramesOver20Ms: this.droppedFramesOver20Ms,
      droppedFramesOver33Ms: this.droppedFramesOver33Ms,
      missedFrameRatio:
        this.totalRecordedFrames > 0 ? this.droppedFramesOver20Ms / this.totalRecordedFrames : 0,
      targetRefreshHz: 60,
      nominalFrameIntervalMs: 1000 / 60,
    };
  }

  reset(): void {
    this.writeCursor = 0;
    this.sampleCount = 0;
    this.totalRecordedFrames = 0;
    this.emaFrameMs = 16.67;
    this.hasEma = false;
    this.droppedFramesOver20Ms = 0;
    this.droppedFramesOver33Ms = 0;
    this.frameIntervals.fill(0);
    this.cpuDurations.fill(0);
    this.cpuCallbacks.fill(0);
    this.cpuCallbackCursor = 0;
    this.cpuCallbackCount = 0;
    this.cpuCallbackSortScratch.fill(0);
  }
}
