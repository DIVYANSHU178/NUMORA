import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { build as viteBuild } from 'vite';

interface ParityBundleMap {
  readonly files: Map<string, { readonly code: string; readonly contentType: string }>;
  readonly entryName: string;
}

async function compileExportParityEsBundle(): Promise<ParityBundleMap> {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    base: '/__m7c_parity__/',
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      rollupOptions: {
        input: path.resolve(process.cwd(), 'src/engine/export/index.ts'),
        preserveEntrySignatures: 'strict',
        output: {
          format: 'es',
          entryFileNames: 'entry.js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
    worker: {
      format: 'es',
    },
  });

  const outputs = Array.isArray(result) ? result : [result];
  const files = new Map<string, { readonly code: string; readonly contentType: string }>();
  for (const out of outputs) {
    if (!('output' in out)) continue;
    for (const item of out.output) {
      const contentType = item.fileName.endsWith('.js')
        ? 'application/javascript; charset=utf-8'
        : 'application/octet-stream';
      if (item.type === 'chunk') {
        files.set(item.fileName, { code: item.code, contentType });
      } else if (typeof item.source === 'string') {
        files.set(item.fileName, { code: item.source, contentType });
      }
    }
  }
  return { files, entryName: 'entry.js' };
}

test.describe('NUMORA M7C-2 OffscreenCanvas Export Render Worker E2E', () => {
  test('production UI exports SVG lazily (0 render workers), PNG via real OffscreenCanvas WebGL2 worker, and GIF via dual workers with zero CSP/console errors', async ({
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
        m7cCsp: string[];
        m7cRenderWorkers: number;
        m7cGifWorkers: number;
        m7cRenderFrames: number;
        m7cBlobFrames: number;
        m7cRelayTotalFrames: number;
        m7cRenderMs: number;
        m7cReadbackMs: number;
        m7cWorkerTerminateCalls: number;
        m7cWorkerErrors: string[];
        m7cMainReadPixelsCalls: number;
        m7cMainTransferControlCalls: number;
      };
      g.m7cCsp = [];
      g.m7cRenderWorkers = 0;
      g.m7cGifWorkers = 0;
      g.m7cRenderFrames = 0;
      g.m7cBlobFrames = 0;
      g.m7cRelayTotalFrames = 0;
      g.m7cRenderMs = 0;
      g.m7cReadbackMs = 0;
      g.m7cWorkerTerminateCalls = 0;
      g.m7cWorkerErrors = [];
      g.m7cMainReadPixelsCalls = 0;
      g.m7cMainTransferControlCalls = 0;

      document.addEventListener('securitypolicyviolation', (e) => {
        g.m7cCsp.push(`${e.violatedDirective}:${e.blockedURI}`);
      });

      const origTransfer = HTMLCanvasElement.prototype.transferControlToOffscreen;
      if (typeof origTransfer === 'function') {
        HTMLCanvasElement.prototype.transferControlToOffscreen = function () {
          g.m7cMainTransferControlCalls += 1;
          return origTransfer.call(this);
        };
      }

      const origReadPixels = WebGL2RenderingContext.prototype.readPixels;
      WebGL2RenderingContext.prototype.readPixels = function (...args: unknown[]) {
        g.m7cMainReadPixelsCalls += 1;
        return origReadPixels.apply(this, args as Parameters<WebGL2RenderingContext['readPixels']>);
      };

      const NativeWorker = window.Worker;
      window.Worker = class TrackedM7CWorker extends NativeWorker {
        constructor(scriptURL: string | URL, options?: WorkerOptions) {
          super(scriptURL, options);
          const urlStr = String(scriptURL);
          if (urlStr.includes('exportRender')) {
            g.m7cRenderWorkers += 1;
            const origTerminate = this.terminate.bind(this);
            this.terminate = () => {
              g.m7cWorkerTerminateCalls += 1;
              origTerminate();
            };
            this.addEventListener('message', (ev) => {
              const d = ev.data as {
                type?: string;
                totalFrames?: number;
                renderMs?: number;
                readbackMs?: number;
                message?: string;
                code?: string;
              };
              if (d?.type === 'FRAME_RGBA') {
                g.m7cRenderFrames += 1;
                g.m7cRenderMs += d.renderMs ?? 0;
                g.m7cReadbackMs += d.readbackMs ?? 0;
              } else if (d?.type === 'FRAME_BLOB') {
                g.m7cBlobFrames += 1;
                g.m7cRenderMs += d.renderMs ?? 0;
              } else if (d?.type === 'RELAY_COMPLETE') {
                g.m7cRelayTotalFrames += d.totalFrames ?? 0;
                g.m7cRenderMs += d.renderMs ?? 0;
                g.m7cReadbackMs += d.readbackMs ?? 0;
              } else if (d?.type === 'ERROR') {
                g.m7cWorkerErrors.push(`${d.code ?? 'ERROR'}:${d.message ?? ''}`);
              }
            });
          } else if (urlStr.includes('gifEncoder')) {
            g.m7cGifWorkers += 1;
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

    // 1. SVG export must NOT spawn an exportRender worker (strictly lazy)
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export Portrait' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('radio', { name: /SVG/i }).click();
    await dialog.getByRole('button', { name: 'Export SVG' }).click();
    await expect(dialog.getByText('Export Ready — SVG')).toBeVisible({ timeout: 30_000 });
    const afterSvg = await page.evaluate(() => {
      const g = window as unknown as {
        m7cRenderWorkers: number;
        m7cMainTransferControlCalls: number;
      };
      return {
        renderWorkers: g.m7cRenderWorkers,
        transferCalls: g.m7cMainTransferControlCalls,
      };
    });
    expect(afterSvg.renderWorkers).toBe(0);
    expect(afterSvg.transferCalls).toBe(0);

    // 2. PNG export MUST run through the real OffscreenCanvas WebGL2 worker
    await dialog.getByRole('button', { name: 'Export Another' }).click();
    await dialog.getByRole('radio', { name: /PNG/i }).click();
    await dialog.getByRole('button', { name: 'Export PNG' }).click();
    await expect(dialog.getByText('Export Ready — PNG')).toBeVisible({ timeout: 30_000 });

    const [pngDownload] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Download PNG' }).click(),
    ]);
    const pngPath = await pngDownload.path();
    expect(pngPath).toBeTruthy();
    const pngBytes = new Uint8Array(await fs.readFile(pngPath!));
    expect(Array.from(pngBytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const afterPng = await page.evaluate(() => {
      const g = window as unknown as {
        m7cRenderWorkers: number;
        m7cRenderFrames: number;
        m7cBlobFrames: number;
        m7cMainReadPixelsCalls: number;
        m7cWorkerTerminateCalls: number;
        m7cWorkerErrors: string[];
        m7cMainTransferControlCalls: number;
      };
      return {
        renderWorkers: g.m7cRenderWorkers,
        renderFrames: g.m7cRenderFrames,
        blobFrames: g.m7cBlobFrames,
        mainReadPixelsCalls: g.m7cMainReadPixelsCalls,
        terminateCalls: g.m7cWorkerTerminateCalls,
        workerErrors: g.m7cWorkerErrors,
        transferCalls: g.m7cMainTransferControlCalls,
      };
    });
    expect(afterPng.renderWorkers).toBe(1);
    expect(afterPng.blobFrames).toBe(1);
    expect(afterPng.renderFrames).toBe(0);
    expect(afterPng.mainReadPixelsCalls).toBe(0);
    expect(afterPng.terminateCalls).toBe(1);
    expect(afterPng.workerErrors).toEqual([]);
    expect(afterPng.transferCalls).toBe(0);

    // 3. GIF export MUST run both exportRender worker AND gifEncoder worker via direct MessageChannel relay
    await dialog.getByRole('button', { name: 'Export Another' }).click();
    await dialog.getByRole('radio', { name: /GIF/i }).click();
    await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
    await page.evaluate(() => {
      const g = window as unknown as {
        m7cRenderFrames: number;
        m7cRelayTotalFrames: number;
        m7cRenderMs: number;
        m7cReadbackMs: number;
      };
      g.m7cRenderFrames = 0;
      g.m7cRelayTotalFrames = 0;
      g.m7cRenderMs = 0;
      g.m7cReadbackMs = 0;
    });
    await dialog.getByRole('button', { name: 'Export GIF' }).click();
    await expect(dialog.getByText('Export Ready — GIF')).toBeVisible({ timeout: 60_000 });

    const afterGif = await page.evaluate(() => {
      const g = window as unknown as {
        m7cRenderWorkers: number;
        m7cGifWorkers: number;
        m7cRenderFrames: number;
        m7cRelayTotalFrames: number;
        m7cRenderMs: number;
        m7cReadbackMs: number;
        m7cMainReadPixelsCalls: number;
        m7cWorkerTerminateCalls: number;
        m7cWorkerErrors: string[];
        m7cCsp: string[];
        m7cMainTransferControlCalls: number;
      };
      return {
        renderWorkers: g.m7cRenderWorkers,
        gifWorkers: g.m7cGifWorkers,
        renderFrames: g.m7cRenderFrames,
        relayTotalFrames: g.m7cRelayTotalFrames,
        renderMs: Math.round(g.m7cRenderMs),
        readbackMs: Math.round(g.m7cReadbackMs),
        mainReadPixelsCalls: g.m7cMainReadPixelsCalls,
        terminateCalls: g.m7cWorkerTerminateCalls,
        workerErrors: g.m7cWorkerErrors,
        cspViolations: g.m7cCsp,
        transferCalls: g.m7cMainTransferControlCalls,
      };
    });
    expect(afterGif.renderWorkers).toBe(2);
    expect(afterGif.gifWorkers).toBe(1);
    expect(afterGif.relayTotalFrames).toBe(98);
    expect(afterGif.renderFrames).toBe(0);
    expect(afterGif.mainReadPixelsCalls).toBe(0);
    expect(afterGif.terminateCalls).toBe(2);
    expect(afterGif.workerErrors).toEqual([]);
    expect(afterGif.cspViolations).toEqual([]);
    expect(afterGif.transferCalls).toBe(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });

  test('achieves pixel-level parity between main-thread WebGL2 export and OffscreenCanvas worker export across backgrounds, vibrance, sizes, glyph counts, and timestamps', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const bundle = await compileExportParityEsBundle();
    await page.route('http://127.0.0.1:4173/__m7c_parity__/**', async (route) => {
      const reqUrl = new URL(route.request().url());
      const relPath = reqUrl.pathname.replace(/^\/__m7c_parity__\//, '');
      const asset = bundle.files.get(relPath);
      if (!asset) {
        await route.fulfill({ status: 404, body: `Not found: ${relPath}` });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: asset.contentType,
        body: asset.code,
      });
    });

    await page.addInitScript(() => {
      const g = window as unknown as {
        m7cParityWorkers: number;
        m7cParityFrames: number;
        m7cParityMainReadPixels: number;
      };
      g.m7cParityWorkers = 0;
      g.m7cParityFrames = 0;
      g.m7cParityMainReadPixels = 0;
      const origReadPixels = WebGL2RenderingContext.prototype.readPixels;
      WebGL2RenderingContext.prototype.readPixels = function (...args: unknown[]) {
        g.m7cParityMainReadPixels += 1;
        return origReadPixels.apply(this, args as Parameters<WebGL2RenderingContext['readPixels']>);
      };
      const NativeWorker = window.Worker;
      window.Worker = class ParityTrackedWorker extends NativeWorker {
        constructor(scriptURL: string | URL, options?: WorkerOptions) {
          super(scriptURL, options);
          if (String(scriptURL).includes('exportRender')) {
            g.m7cParityWorkers += 1;
            this.addEventListener('message', (ev) => {
              if ((ev.data as { type?: string })?.type === 'FRAME_RGBA') {
                g.m7cParityFrames += 1;
              }
            });
          }
        }
      };
    });

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/');

    const parityResults = await page.evaluate(async () => {
      const g = window as unknown as {
        m7cParityWorkers: number;
        m7cParityFrames: number;
        m7cParityMainReadPixels: number;
      };
      const parityEntryUrl = 'http://127.0.0.1:4173/__m7c_parity__/entry.js';
      const api = (await import(
        /* @vite-ignore */ parityEntryUrl
      )) as typeof import('../../src/engine/export');

      // Generate a deterministic synthetic source image URL for source-texture & residual tests
      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = 160;
      srcCanvas.height = 200;
      const sctx = srcCanvas.getContext('2d')!;
      const grad = sctx.createLinearGradient(0, 0, 160, 200);
      grad.addColorStop(0, '#ff4d6d');
      grad.addColorStop(0.5, '#2b9348');
      grad.addColorStop(1, '#3a86ff');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, 160, 200);
      sctx.fillStyle = '#ffd166';
      sctx.beginPath();
      sctx.arc(80, 90, 42, 0, Math.PI * 2);
      sctx.fill();
      const sourceBlob = await new Promise<Blob>((resolve) =>
        srcCanvas.toBlob((b) => resolve(b!), 'image/png'),
      );
      const sourceObjectUrl = URL.createObjectURL(sourceBlob);

      const glyphs = ['0', '1', '2', '3', '5', '8', '9'];
      const makeTargets = (count: number) => {
        const cols = Math.max(1, Math.round(Math.sqrt(count * 0.75)));
        const rows = Math.max(1, Math.ceil(count / cols));
        return Array.from({ length: count }, (_, i) => {
          const glyphIndex = i % glyphs.length;
          const u = ((i % cols) + 0.5) / cols;
          const v = (Math.floor(i / cols) + 0.5) / rows;
          // Map to normalized portrait coordinates centered at (0, 0) within [-0.35, 0.35] x [-0.45, 0.45]
          return {
            id: i + 1,
            char: glyphs[glyphIndex]!,
            glyphIndex,
            targetX: (u - 0.5) * 0.68,
            targetY: (v - 0.5) * 0.9,
            colorR: ((i * 53) % 255) / 255,
            colorG: ((i * 97) % 255) / 255,
            colorB: ((i * 149) % 255) / 255,
            targetAlpha: 0.45 + ((i * 19) % 55) / 100,
            targetSize: 0.055,
            targetRotation: ((i % 7) - 3) * 0.14,
            priority: (i % 3 === 0 ? 0 : 1) as 0 | 1,
          };
        });
      };

      const makeInput = (opts: {
        glyphCount: number;
        colorVibrance: number;
        residualStrength: number;
        withSource: boolean;
      }): import('../../src/engine/export').ExportCompositionInput => ({
        qualityTier: 'HIGH',
        fontFamily: 'Inter',
        fontWeight: 700,
        uniqueGraphemes: glyphs,
        colorVibrance: opts.colorVibrance,
        backgroundResidualStrength: opts.residualStrength,
        ...(opts.withSource
          ? {
              sourceObjectUrl,
              sourceNaturalWidthPx: 160,
              sourceNaturalHeightPx: 200,
              sourceCrop: {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
              },
              exposureEV: 0,
            }
          : {}),
        composition: {
          generationId: 101,
          seed: 4242,
          aspectRatio: 0.75,
          widthNorm: 0.75,
          heightNorm: 1.0,
          uniqueGraphemes: glyphs,
          targets: makeTargets(opts.glyphCount),
        },
      });

      const captureRgba = async (
        preferRenderWorker: boolean,
        comp: import('../../src/engine/export').ExportCompositionInput,
        cfg: {
          widthPx: number;
          heightPx: number;
          background: import('../../src/engine/export').ExportBackgroundConfig;
          elapsedMs: number;
        },
      ): Promise<Uint8ClampedArray> => {
        const isAnimatedFrame = cfg.elapsedMs < 6500;
        const format = isAnimatedFrame ? 'GIF' : 'PNG';
        const mimeType = isAnimatedFrame ? 'image/gif' : 'image/png';
        let captured: Uint8ClampedArray = new Uint8ClampedArray(0);
        const coord = api.createExportCoordinator({
          preferRenderWorker,
          encoders: [
            {
              format,
              async encode(ctx) {
                captured = new Uint8ClampedArray(await ctx.renderFrameRgba(cfg.elapsedMs));
                return {
                  blob: new Blob([new Uint8Array([1])], { type: mimeType }),
                  mimeType,
                };
              },
            },
          ],
        });
        await coord.startExport(
          {
            format,
            widthPx: cfg.widthPx,
            heightPx: cfg.heightPx,
            background: cfg.background,
            animated: isAnimatedFrame,
            elapsedMs: cfg.elapsedMs,
          },
          comp,
        );
        coord.dispose();
        return captured;
      };

      const diffStats = (a: Uint8ClampedArray, b: Uint8ClampedArray, widthPx: number) => {
        let sumAbs = 0;
        let maxDelta = 0;
        let maxCoord = { x: 0, y: 0, a: [0, 0, 0, 0], b: [0, 0, 0, 0] };
        let nonzeroPixels = 0;
        for (let i = 0; i < a.length; i += 4) {
          const dr = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
          const dg = Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0));
          const db = Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
          const da = Math.abs((a[i + 3] ?? 0) - (b[i + 3] ?? 0));
          const pxMax = Math.max(dr, dg, db, da);
          if (pxMax > 0) nonzeroPixels += 1;
          if (pxMax > maxDelta) {
            maxDelta = pxMax;
            const px = i / 4;
            maxCoord = {
              x: px % widthPx,
              y: Math.floor(px / widthPx),
              a: [a[i] ?? 0, a[i + 1] ?? 0, a[i + 2] ?? 0, a[i + 3] ?? 0],
              b: [b[i] ?? 0, b[i + 1] ?? 0, b[i + 2] ?? 0, b[i + 3] ?? 0],
            };
          }
          sumAbs += dr + dg + db + da;
        }
        return {
          meanAbsChannelDelta: Number((sumAbs / a.length).toFixed(4)),
          maxChannelDelta: maxDelta,
          maxCoord,
          diffPixelRatio: Number((nonzeroPixels / (a.length / 4)).toFixed(6)),
          byteLength: a.length,
        };
      };

      const cases: Array<{
        name: string;
        widthPx: number;
        heightPx: number;
        background: import('../../src/engine/export').ExportBackgroundConfig;
        elapsedMs: number;
        glyphCount: number;
        colorVibrance: number;
        residualStrength: number;
        withSource: boolean;
      }> = [
        {
          name: 'solid_no_residual_360x480_t6500',
          widthPx: 360,
          heightPx: 480,
          background: { mode: 'solid', hexColor: '#07080B' },
          elapsedMs: 6500,
          glyphCount: 64,
          colorVibrance: 1.0,
          residualStrength: 0,
          withSource: true,
        },
        {
          name: 'solid_residual_015_vib_110_360x480_t6500',
          widthPx: 360,
          heightPx: 480,
          background: { mode: 'solid', hexColor: '#07080B' },
          elapsedMs: 6500,
          glyphCount: 120,
          colorVibrance: 1.1,
          residualStrength: 0.15,
          withSource: true,
        },
        {
          name: 'solid_residual_025_vib_160_360x480_t3000',
          widthPx: 360,
          heightPx: 480,
          background: { mode: 'solid', hexColor: '#101828' },
          elapsedMs: 3000,
          glyphCount: 120,
          colorVibrance: 1.6,
          residualStrength: 0.25,
          withSource: true,
        },
        {
          name: 'transparent_vib_080_360x480_t6500',
          widthPx: 360,
          heightPx: 480,
          background: { mode: 'transparent' },
          elapsedMs: 6500,
          glyphCount: 80,
          colorVibrance: 0.8,
          residualStrength: 0.2,
          withSource: true,
        },
        {
          name: 'solid_no_source_t0_360x480',
          widthPx: 360,
          heightPx: 480,
          background: { mode: 'solid', hexColor: '#07080B' },
          elapsedMs: 0,
          glyphCount: 48,
          colorVibrance: 1.1,
          residualStrength: 0.15,
          withSource: false,
        },
        {
          name: 'large_768x1024_residual_t6500',
          widthPx: 768,
          heightPx: 1024,
          background: { mode: 'solid', hexColor: '#07080B' },
          elapsedMs: 6500,
          glyphCount: 240,
          colorVibrance: 1.1,
          residualStrength: 0.15,
          withSource: true,
        },
      ];

      const summary: Array<{
        name: string;
        meanAbsChannelDelta: number;
        maxChannelDelta: number;
        maxCoord: { x: number; y: number; a: number[]; b: number[] };
        diffPixelRatio: number;
        mainWorkers: number;
        mainReadPixels: number;
        workerWorkers: number;
        workerFrames: number;
        workerMainReadPixels: number;
      }> = [];

      try {
        for (const c of cases) {
          const comp = makeInput(c);
          g.m7cParityWorkers = 0;
          g.m7cParityFrames = 0;
          g.m7cParityMainReadPixels = 0;
          const mainPx = await captureRgba(false, comp, c);
          const mainWorkers = g.m7cParityWorkers;
          const mainReadPixels = g.m7cParityMainReadPixels;

          g.m7cParityWorkers = 0;
          g.m7cParityFrames = 0;
          g.m7cParityMainReadPixels = 0;
          const workerPx = await captureRgba(true, comp, c);
          const workerWorkers = g.m7cParityWorkers;
          const workerFrames = g.m7cParityFrames;
          const workerMainReadPixels = g.m7cParityMainReadPixels;

          if (mainPx.byteLength !== workerPx.byteLength) {
            throw new Error(
              `Length mismatch on ${c.name}: ${mainPx.byteLength} vs ${workerPx.byteLength}`,
            );
          }
          const stats = diffStats(mainPx, workerPx, c.widthPx);
          summary.push({
            name: c.name,
            meanAbsChannelDelta: stats.meanAbsChannelDelta,
            maxChannelDelta: stats.maxChannelDelta,
            maxCoord: stats.maxCoord,
            diffPixelRatio: stats.diffPixelRatio,
            mainWorkers,
            mainReadPixels,
            workerWorkers,
            workerFrames,
            workerMainReadPixels,
          });
        }
      } finally {
        URL.revokeObjectURL(sourceObjectUrl);
        srcCanvas.width = 0;
        srcCanvas.height = 0;
      }

      return summary;
    });

    console.log('M7C2_PARITY_RESULTS:', JSON.stringify(parityResults, null, 2));
    // Strict pixel-level parity + explicit proof that worker cases actually executed in the worker
    for (const row of parityResults) {
      expect(row.mainWorkers, `${row.name} mainWorkers`).toBe(0);
      expect(row.mainReadPixels, `${row.name} mainReadPixels`).toBe(1);
      expect(row.workerWorkers, `${row.name} workerWorkers`).toBe(1);
      expect(row.workerFrames, `${row.name} workerFrames`).toBe(1);
      expect(row.workerMainReadPixels, `${row.name} workerMainReadPixels`).toBe(0);
      expect(row.meanAbsChannelDelta, `${row.name} mean delta`).toBeLessThanOrEqual(0.05);
      expect(row.maxChannelDelta, `${row.name} max delta`).toBeLessThanOrEqual(1);
    }
  });
});
