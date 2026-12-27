export interface AnimationScheduler {
  readonly now: () => number;
  readonly requestFrame: (callback: (timestampMs: number) => void) => number;
  readonly cancelFrame: (handle: number) => void;
}

export interface ManualAnimationScheduler extends AnimationScheduler {
  advanceBy: (deltaMs: number) => void;
  setTime: (timeMs: number) => void;
  getPendingFrameCount: () => number;
  getTotalScheduledCount: () => number;
  getTotalCanceledCount: () => number;
}

export function createBrowserAnimationScheduler(): AnimationScheduler {
  const hasPerformance =
    typeof performance !== 'undefined' && typeof performance.now === 'function';
  const hasRaf =
    typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function';

  let fallbackHandle = 0;
  const fallbackTimers = new Map<number, ReturnType<typeof setTimeout>>();

  return {
    now: () => (hasPerformance ? performance.now() : Date.now()),
    requestFrame: (callback) => {
      if (hasRaf) {
        return requestAnimationFrame(callback);
      }
      fallbackHandle += 1;
      const id = fallbackHandle;
      const timer = setTimeout(() => {
        fallbackTimers.delete(id);
        callback(hasPerformance ? performance.now() : Date.now());
      }, 16);
      fallbackTimers.set(id, timer);
      return id;
    },
    cancelFrame: (handle) => {
      if (hasRaf) {
        cancelAnimationFrame(handle);
        return;
      }
      const timer = fallbackTimers.get(handle);
      if (timer !== undefined) {
        clearTimeout(timer);
        fallbackTimers.delete(handle);
      }
    },
  };
}

/**
 * Deterministic single-thread scheduler for fake-clock unit and controller lifecycle verification.
 */
export function createManualAnimationScheduler(initialTimeMs = 0): ManualAnimationScheduler {
  let currentTimeMs = initialTimeMs;
  let nextHandle = 1;
  let totalScheduled = 0;
  let totalCanceled = 0;
  const pending = new Map<number, (timestampMs: number) => void>();

  return {
    now: () => currentTimeMs,
    requestFrame: (callback) => {
      const handle = nextHandle;
      nextHandle += 1;
      totalScheduled += 1;
      pending.set(handle, callback);
      return handle;
    },
    cancelFrame: (handle) => {
      if (pending.delete(handle)) {
        totalCanceled += 1;
      }
    },
    advanceBy: (deltaMs) => {
      const step = Number.isFinite(deltaMs) ? Math.max(0, deltaMs) : 0;
      currentTimeMs += step;
      const entries = Array.from(pending.entries());
      pending.clear();
      for (let i = 0; i < entries.length; i += 1) {
        const cb = entries[i]![1];
        cb(currentTimeMs);
      }
    },
    setTime: (timeMs) => {
      currentTimeMs = Number.isFinite(timeMs) ? timeMs : currentTimeMs;
    },
    getPendingFrameCount: () => pending.size,
    getTotalScheduledCount: () => totalScheduled,
    getTotalCanceledCount: () => totalCanceled,
  };
}
