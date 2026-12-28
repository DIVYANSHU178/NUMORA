import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';

test.describe('NUMORA M7B GIF Web Worker Export E2E', () => {
  test('encodes GIF off main thread with responsive progress, instant cancellation, rapid restart, valid GIF89a output, and zero CSP/console errors', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1:') &&
        !url.startsWith('http://localhost:') &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalRequests.push(url);
      }
    });

    await page.addInitScript(() => {
      const g = window as unknown as {
        m7bCsp: string[];
        m7bWorkers: number;
        m7bWorkerFrames: number;
        m7bWorkerEncodeMs: number;
        m7bWorkerRoundTripMs: number;
        m7bReadPixelsMs: number;
      };
      g.m7bCsp = [];
      g.m7bWorkers = 0;
      g.m7bWorkerFrames = 0;
      g.m7bWorkerEncodeMs = 0;
      g.m7bWorkerRoundTripMs = 0;
      g.m7bReadPixelsMs = 0;
      document.addEventListener('securitypolicyviolation', (e) => {
        g.m7bCsp.push(`${e.violatedDirective}:${e.blockedURI}`);
      });
      const origReadPixels = WebGL2RenderingContext.prototype.readPixels;
      WebGL2RenderingContext.prototype.readPixels = function (...args: unknown[]) {
        const t0 = performance.now();
        const res = origReadPixels.apply(
          this,
          args as Parameters<WebGL2RenderingContext['readPixels']>,
        );
        g.m7bReadPixelsMs += performance.now() - t0;
        return res;
      };
      const NativeWorker = window.Worker;
      window.Worker = class TrackedWorker extends NativeWorker {
        constructor(scriptURL: string | URL, options?: WorkerOptions) {
          super(scriptURL, options);
          const urlStr = String(scriptURL);
          if (urlStr.includes('gifEncoder')) {
            g.m7bWorkers += 1;
            const sentTimes = new Map<number, number>();
            const origPost = this.postMessage.bind(this);
            this.postMessage = (
              message: unknown,
              optionsOrTransfer?: Transferable[] | StructuredSerializeOptions,
            ): void => {
              const msg = message as { type?: string; frameIndex?: number };
              if (msg?.type === 'ENCODE_FRAME' && typeof msg.frameIndex === 'number') {
                sentTimes.set(msg.frameIndex, performance.now());
              }
              if (Array.isArray(optionsOrTransfer)) {
                origPost(message, optionsOrTransfer);
              } else if (optionsOrTransfer !== undefined) {
                origPost(message, optionsOrTransfer);
              } else {
                origPost(message);
              }
            };
            this.addEventListener('message', (ev) => {
              const d = ev.data as { type?: string; frameIndex?: number; encodeMs?: number };
              if (d?.type === 'FRAME_ENCODED' && typeof d.frameIndex === 'number') {
                g.m7bWorkerFrames += 1;
                g.m7bWorkerEncodeMs += d.encodeMs ?? 0;
                const tSent = sentTimes.get(d.frameIndex);
                if (tSent !== undefined) {
                  g.m7bWorkerRoundTripMs += performance.now() - tSent;
                  sentTimes.delete(d.frameIndex);
                }
              }
            });
          } else if (urlStr.includes('exportRender')) {
            this.addEventListener('message', (ev) => {
              const d = ev.data as {
                type?: string;
                totalFrames?: number;
                encodeMs?: number;
              };
              if (d?.type === 'RELAY_PROGRESS') {
                g.m7bWorkerEncodeMs += d.encodeMs ?? 0;
              } else if (d?.type === 'RELAY_COMPLETE' && typeof d.totalFrames === 'number') {
                g.m7bWorkerFrames += d.totalFrames;
              }
            });
          }
        }
      };
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.locator('main').getByTestId('sample-portrait-classic-studio').click();
    await page.getByTestId('source-preview-generate-cta').click();
    await expect(page.getByTestId('portrait-webgl-canvas')).toHaveAttribute(
      'data-pipeline-status',
      'ACTIVE',
      { timeout: 25_000 },
    );

    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export Portrait' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('radio', { name: /GIF/i }).click();
    await dialog.getByRole('button', { name: 'Preview', exact: true }).click();

    // 1. Mid-export cancellation during active GIF worker quantization
    await dialog.getByRole('button', { name: 'Export GIF' }).click();
    await page.waitForFunction(
      () => {
        const txt = document.querySelector('[role="dialog"] [role="status"]')?.textContent || '';
        return txt.includes('Encoded GIF frame');
      },
      { timeout: 30_000 },
    );
    await dialog.getByRole('button', { name: 'Cancel Export' }).click();
    await expect(dialog.getByText('Export cancelled cleanly.')).toBeVisible({ timeout: 5_000 });
    await dialog.getByRole('button', { name: 'Dismiss' }).click();

    // 2. Rapid restart -> full GIF89a export with long-task + worker/readPixels attribution
    await page.evaluate(() => {
      const g = window as unknown as {
        m7bLongTasks: number[];
        m7bObs?: PerformanceObserver;
        m7bWorkerFrames: number;
        m7bWorkerEncodeMs: number;
        m7bWorkerRoundTripMs: number;
        m7bReadPixelsMs: number;
      };
      g.m7bLongTasks = [];
      g.m7bWorkerFrames = 0;
      g.m7bWorkerEncodeMs = 0;
      g.m7bWorkerRoundTripMs = 0;
      g.m7bReadPixelsMs = 0;
      g.m7bObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          g.m7bLongTasks.push(entry.duration);
        }
      });
      g.m7bObs.observe({ entryTypes: ['longtask'] });
    });

    await dialog.getByRole('button', { name: 'Export GIF' }).click();
    await expect(dialog.getByText('Export Ready — GIF')).toBeVisible({ timeout: 60_000 });

    const perf = await page.evaluate(() => {
      const g = window as unknown as {
        m7bLongTasks: number[];
        m7bObs?: PerformanceObserver;
        m7bWorkers: number;
        m7bCsp: string[];
        m7bWorkerFrames: number;
        m7bWorkerEncodeMs: number;
        m7bWorkerRoundTripMs: number;
        m7bReadPixelsMs: number;
      };
      g.m7bObs?.disconnect();
      const totalBlockedMs = Math.round(g.m7bLongTasks.reduce((a, b) => a + b, 0));
      const readPixelsMs = Math.round(g.m7bReadPixelsMs);
      const avgIpcOverheadMs =
        g.m7bWorkerRoundTripMs > 0 && g.m7bWorkerFrames > 0
          ? Number(((g.m7bWorkerRoundTripMs - g.m7bWorkerEncodeMs) / g.m7bWorkerFrames).toFixed(2))
          : 0;
      return {
        longTaskCount: g.m7bLongTasks.length,
        totalBlockedMs,
        readPixelsMs,
        nonReadPixelsBlockedMs: Math.max(0, totalBlockedMs - readPixelsMs),
        maxLongTaskMs: Math.round(g.m7bLongTasks.reduce((a, b) => Math.max(a, b), 0)),
        gifWorkersSpawned: g.m7bWorkers,
        workerFrames: g.m7bWorkerFrames,
        workerEncodeMs: Math.round(g.m7bWorkerEncodeMs),
        avgIpcOverheadMs,
        cspViolations: g.m7bCsp,
      };
    });

    expect(perf.gifWorkersSpawned).toBeGreaterThanOrEqual(2);
    expect(perf.cspViolations).toEqual([]);
    // All 98 GIF frames must encode off main thread inside the dedicated worker with low Transferable IPC overhead
    expect(perf.workerFrames).toBe(98);
    expect(perf.workerEncodeMs).toBeGreaterThan(50);
    expect(perf.avgIpcOverheadMs).toBeGreaterThanOrEqual(0);
    expect(perf.avgIpcOverheadMs).toBeLessThan(10);
    // Main-thread blocking outside synchronous gl.readPixels() (SwiftShader in headless Chromium) must remain minimal
    expect(perf.nonReadPixelsBlockedMs).toBeLessThan(2500);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Download GIF' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.gif$/);
    const dlPath = await download.path();
    expect(dlPath).toBeTruthy();
    const bytes = new Uint8Array(await fs.readFile(dlPath!));
    expect(String.fromCharCode(...bytes.slice(0, 6))).toBe('GIF89a');
    expect(bytes[bytes.length - 1]).toBe(0x3b);
    expect(bytes.byteLength).toBeGreaterThan(50_000);

    // 3. Repeated export succeeds cleanly
    await dialog.getByRole('button', { name: 'Export Another' }).click();
    await dialog.getByRole('button', { name: 'Export GIF' }).click();
    await expect(dialog.getByText('Export Ready — GIF')).toBeVisible({ timeout: 60_000 });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
});
