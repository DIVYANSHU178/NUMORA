import { expect, test } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { build as viteBuild } from 'vite';

const M7C3_CLASSIC_STUDIO_GIF_SHA256 =
  '056447dae9ccb9a4c987da4277392507d5c0e392b9f47e8bed1b891c70152401';

function countGifFramesAndDelays(bytes: Uint8Array): {
  readonly frameCount: number;
  readonly delaysCs: number[];
  readonly hasNetscapeLoopZero: boolean;
} {
  let pos = 13;
  if ((bytes[10]! & 0x80) !== 0) {
    pos += 3 * (1 << ((bytes[10]! & 0x07) + 1));
  }
  let frameCount = 0;
  const delaysCs: number[] = [];
  let hasNetscapeLoopZero = false;
  while (pos < bytes.byteLength) {
    const intro = bytes[pos]!;
    if (intro === 0x3b) break;
    if (intro === 0x21) {
      const label = bytes[pos + 1]!;
      pos += 2;
      if (label === 0xf9 && bytes[pos] === 4) {
        delaysCs.push(bytes[pos + 2]! | (bytes[pos + 3]! << 8));
      } else if (label === 0xff && bytes[pos] === 11) {
        const appId = String.fromCharCode(...bytes.slice(pos + 1, pos + 12));
        if (appId === 'NETSCAPE2.0' && bytes[pos + 12] === 3 && bytes[pos + 13] === 1) {
          const loopCount = bytes[pos + 14]! | (bytes[pos + 15]! << 8);
          hasNetscapeLoopZero = loopCount === 0;
        }
      }
      while (pos < bytes.byteLength && bytes[pos] !== 0) {
        pos += 1 + bytes[pos]!;
      }
      pos += 1;
    } else if (intro === 0x2c) {
      frameCount += 1;
      const flags = bytes[pos + 9]!;
      pos += 10;
      if ((flags & 0x80) !== 0) {
        pos += 3 * (1 << ((flags & 0x07) + 1));
      }
      pos += 1; // LZW min code size
      while (pos < bytes.byteLength && bytes[pos] !== 0) {
        pos += 1 + bytes[pos]!;
      }
      pos += 1;
    } else {
      break;
    }
  }
  return { frameCount, delaysCs, hasNetscapeLoopZero };
}

interface ParityBundleMap {
  readonly files: Map<string, { readonly code: string; readonly contentType: string }>;
}

async function compileExportEsBundle(): Promise<ParityBundleMap> {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    base: '/__m7c3_parity__/',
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
    worker: { format: 'es' },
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
  return { files };
}

test.describe('NUMORA M7C-3 Export Encoding Integration E2E', () => {
  test('production UI routes PNG/JPEG via convertToBlob, GIF via direct MessageChannel relay (byte-identical), WebM/MP4 via worker WebCodecs, and SVG lazily with zero CSP/console errors', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalRequests: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => pageErrors.push(e.message));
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
        m7c3: {
          csp: string[];
          renderWorkers: number;
          gifWorkers: number;
          frameBlobCount: number;
          frameRgbaCount: number;
          relayCompleteFrames: number;
          videoCompleteCount: number;
          videoFramesTotal: number;
          mainReadPixels: number;
          renderTerminates: number;
          gifTerminates: number;
          workerErrors: string[];
        };
      };
      g.m7c3 = {
        csp: [],
        renderWorkers: 0,
        gifWorkers: 0,
        frameBlobCount: 0,
        frameRgbaCount: 0,
        relayCompleteFrames: 0,
        videoCompleteCount: 0,
        videoFramesTotal: 0,
        mainReadPixels: 0,
        renderTerminates: 0,
        gifTerminates: 0,
        workerErrors: [],
      };
      document.addEventListener('securitypolicyviolation', (e) => {
        g.m7c3.csp.push(`${e.violatedDirective}:${e.blockedURI}`);
      });
      const origRP = WebGL2RenderingContext.prototype.readPixels;
      WebGL2RenderingContext.prototype.readPixels = function (...args: unknown[]) {
        g.m7c3.mainReadPixels += 1;
        return origRP.apply(this, args as Parameters<WebGL2RenderingContext['readPixels']>);
      };
      const NativeW = window.Worker;
      window.Worker = class TrackedM7C3Worker extends NativeW {
        constructor(url: string | URL, opts?: WorkerOptions) {
          super(url, opts);
          const s = String(url);
          if (s.includes('exportRender')) {
            g.m7c3.renderWorkers += 1;
            const origTerm = this.terminate.bind(this);
            this.terminate = () => {
              g.m7c3.renderTerminates += 1;
              origTerm();
            };
            this.addEventListener('message', (ev) => {
              const d = ev.data as { type?: string; totalFrames?: number; message?: string };
              if (d?.type === 'FRAME_BLOB') g.m7c3.frameBlobCount += 1;
              else if (d?.type === 'FRAME_RGBA') g.m7c3.frameRgbaCount += 1;
              else if (d?.type === 'RELAY_COMPLETE')
                g.m7c3.relayCompleteFrames += d.totalFrames ?? 0;
              else if (d?.type === 'VIDEO_COMPLETE') {
                g.m7c3.videoCompleteCount += 1;
                g.m7c3.videoFramesTotal += d.totalFrames ?? 0;
              } else if (d?.type === 'ERROR') {
                g.m7c3.workerErrors.push(`render:${d.message ?? ''}`);
              }
            });
          } else if (s.includes('gifEncoder')) {
            g.m7c3.gifWorkers += 1;
            const origTerm = this.terminate.bind(this);
            this.terminate = () => {
              g.m7c3.gifTerminates += 1;
              origTerm();
            };
            this.addEventListener('message', (ev) => {
              const d = ev.data as { type?: string; message?: string };
              if (d?.type === 'ERROR') g.m7c3.workerErrors.push(`gif:${d.message ?? ''}`);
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

    // 1. SVG stays lazy (0 render workers)
    await dialog.getByRole('radio', { name: /SVG/i }).click();
    await dialog.getByRole('button', { name: 'Export SVG' }).click();
    await expect(dialog.getByText('Export Ready — SVG')).toBeVisible({ timeout: 30_000 });
    expect(
      await page.evaluate(
        () => (window as unknown as { m7c3: { renderWorkers: number } }).m7c3.renderWorkers,
      ),
    ).toBe(0);

    // 2. PNG via convertToBlob()
    await dialog.getByRole('button', { name: 'Export Another' }).click();
    await dialog.getByRole('radio', { name: /PNG/i }).click();
    await dialog.getByRole('button', { name: 'Export PNG' }).click();
    await expect(dialog.getByText('Export Ready — PNG')).toBeVisible({ timeout: 30_000 });
    const [pngDl] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Download PNG' }).click(),
    ]);
    const pngBytes = new Uint8Array(await fs.readFile((await pngDl.path())!));
    expect(Array.from(pngBytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    // 3. JPEG via convertToBlob()
    await dialog.getByRole('button', { name: 'Export Another' }).click();
    await dialog.getByRole('radio', { name: /JPEG/i }).click();
    await dialog.getByRole('button', { name: 'Export JPEG' }).click();
    await expect(dialog.getByText('Export Ready — JPEG')).toBeVisible({ timeout: 30_000 });
    const [jpgDl] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Download JPEG' }).click(),
    ]);
    const jpgBytes = new Uint8Array(await fs.readFile((await jpgDl.path())!));
    expect(Array.from(jpgBytes.slice(0, 2))).toEqual([0xff, 0xd8]);

    // 4. GIF via direct worker-to-worker MessageChannel relay (verify byte-for-byte parity with M7B/M7C-2)
    await dialog.getByRole('button', { name: 'Export Another' }).click();
    await dialog.getByRole('radio', { name: /GIF/i }).click();
    await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
    await dialog.getByRole('button', { name: 'Export GIF' }).click();
    await expect(dialog.getByText('Export Ready — GIF')).toBeVisible({ timeout: 60_000 });
    const [gifDl] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Download GIF' }).click(),
    ]);
    const gifBytes = new Uint8Array(await fs.readFile((await gifDl.path())!));
    expect(String.fromCharCode(...gifBytes.slice(0, 6))).toBe('GIF89a');
    expect(gifBytes[gifBytes.length - 1]).toBe(0x3b);
    expect(gifBytes.byteLength).toBe(4_072_964);
    expect(crypto.createHash('sha256').update(gifBytes).digest('hex')).toBe(
      M7C3_CLASSIC_STUDIO_GIF_SHA256,
    );
    const gifMeta = countGifFramesAndDelays(gifBytes);
    expect(gifMeta.frameCount).toBe(98);
    expect(gifMeta.hasNetscapeLoopZero).toBe(true);
    expect(gifMeta.delaysCs.length).toBe(98);

    // 5. WebM via worker-side WebCodecs VideoFrame(canvas)
    await dialog.getByRole('button', { name: 'Export Another' }).click();
    await dialog.getByRole('radio', { name: /WebM/i }).click();
    await dialog.getByRole('button', { name: 'Export WebM' }).click();
    await expect(dialog.getByText('Export Ready — WebM')).toBeVisible({ timeout: 60_000 });
    const [webmDl] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Download WebM' }).click(),
    ]);
    const webmBytes = new Uint8Array(await fs.readFile((await webmDl.path())!));
    expect(Array.from(webmBytes.slice(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);

    // 6. MP4 via worker-side WebCodecs VideoFrame(canvas)
    await dialog.getByRole('button', { name: 'Export Another' }).click();
    await dialog.getByRole('radio', { name: /MP4/i }).click();
    await dialog.getByRole('button', { name: 'Export MP4' }).click();
    await expect(dialog.getByText('Export Ready — MP4')).toBeVisible({ timeout: 60_000 });
    const [mp4Dl] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Download MP4' }).click(),
    ]);
    const mp4Bytes = new Uint8Array(await fs.readFile((await mp4Dl.path())!));
    expect(String.fromCharCode(...mp4Bytes.slice(4, 8))).toBe('ftyp');

    const finalStats = await page.evaluate(
      () => (window as unknown as { m7c3: Record<string, unknown> }).m7c3,
    );
    expect(finalStats['frameBlobCount']).toBe(2); // PNG + JPEG
    expect(finalStats['frameRgbaCount']).toBe(0); // ZERO RGBA frames ever crossed main thread!
    expect(finalStats['relayCompleteFrames']).toBe(98); // Direct GIF relay
    expect(finalStats['videoCompleteCount']).toBe(2); // WebM + MP4 inside worker!
    expect(finalStats['videoFramesTotal']).toBe(390); // 195 + 195
    expect(finalStats['mainReadPixels']).toBe(0);
    expect(finalStats['renderTerminates']).toBe(finalStats['renderWorkers']);
    expect(finalStats['gifTerminates']).toBe(finalStats['gifWorkers']);
    expect(finalStats['csp']).toEqual([]);
    expect(finalStats['workerErrors']).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });

  test('decoded PNG/JPEG pixels from worker convertToBlob() match main-thread baseline across solid, transparent, residual, and vibrance configs', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const bundle = await compileExportEsBundle();
    await page.route('http://127.0.0.1:4173/__m7c3_parity__/**', async (route) => {
      const rel = new URL(route.request().url()).pathname.replace(/^\/__m7c3_parity__\//, '');
      const asset = bundle.files.get(rel);
      if (!asset) {
        await route.fulfill({ status: 404, body: `Missing ${rel}` });
        return;
      }
      await route.fulfill({ status: 200, contentType: asset.contentType, body: asset.code });
    });

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/');

    const results = await page.evaluate(async () => {
      const url = 'http://127.0.0.1:4173/__m7c3_parity__/entry.js';
      const api = (await import(
        /* @vite-ignore */ url
      )) as typeof import('../../src/engine/export');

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
      const sourceBlob = await new Promise<Blob>((r) =>
        srcCanvas.toBlob((b) => r(b!), 'image/png'),
      );
      const sourceObjectUrl = URL.createObjectURL(sourceBlob);

      const glyphs = ['0', '1', '2', '3', '5', '8', '9'];
      const targets = Array.from({ length: 120 }, (_, i) => {
        const cols = 10;
        const rows = 12;
        const u = ((i % cols) + 0.5) / cols;
        const v = (Math.floor(i / cols) + 0.5) / rows;
        return {
          id: i + 1,
          char: glyphs[i % glyphs.length]!,
          glyphIndex: i % glyphs.length,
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

      const decodeBlob = async (blob: Blob) => {
        const bm = await createImageBitmap(blob, {
          premultiplyAlpha: 'none',
          colorSpaceConversion: 'none',
        });
        const c = document.createElement('canvas');
        c.width = bm.width;
        c.height = bm.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(bm, 0, 0);
        const data = new Uint8ClampedArray(ctx.getImageData(0, 0, bm.width, bm.height).data);
        const w = bm.width;
        const h = bm.height;
        bm.close();
        c.width = 0;
        c.height = 0;
        return { w, h, data };
      };

      const diff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
        let sum = 0;
        let max = 0;
        let nz = 0;
        for (let i = 0; i < a.length; i += 4) {
          const d = Math.max(
            Math.abs((a[i] ?? 0) - (b[i] ?? 0)),
            Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)),
            Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)),
            Math.abs((a[i + 3] ?? 0) - (b[i + 3] ?? 0)),
          );
          if (d > 0) nz += 1;
          if (d > max) max = d;
          sum +=
            Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
            Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
            Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) +
            Math.abs((a[i + 3] ?? 0) - (b[i + 3] ?? 0));
        }
        return {
          meanAbsChannelDelta: Number((sum / a.length).toFixed(4)),
          maxChannelDelta: max,
          diffPixelRatio: Number((nz / (a.length / 4)).toFixed(6)),
        };
      };

      const cases: Array<{
        name: string;
        format: 'PNG' | 'JPEG';
        widthPx: number;
        heightPx: number;
        background: import('../../src/engine/export').ExportBackgroundConfig;
        colorVibrance: number;
        residualStrength: number;
        quality?: number;
      }> = [
        {
          name: 'png_solid_residual_015_vib_110',
          format: 'PNG',
          widthPx: 360,
          heightPx: 480,
          background: { mode: 'solid', hexColor: '#07080B' },
          colorVibrance: 1.1,
          residualStrength: 0.15,
        },
        {
          name: 'png_transparent_vib_140',
          format: 'PNG',
          widthPx: 360,
          heightPx: 480,
          background: { mode: 'transparent' },
          colorVibrance: 1.4,
          residualStrength: 0.15,
        },
        {
          name: 'jpeg_solid_residual_025_q92',
          format: 'JPEG',
          widthPx: 360,
          heightPx: 480,
          background: { mode: 'solid', hexColor: '#101828' },
          colorVibrance: 1.3,
          residualStrength: 0.25,
          quality: 0.92,
        },
        {
          name: 'png_768x1024_solid_residual',
          format: 'PNG',
          widthPx: 768,
          heightPx: 1024,
          background: { mode: 'solid', hexColor: '#07080B' },
          colorVibrance: 1.1,
          residualStrength: 0.15,
        },
      ];

      const summary = [];
      try {
        for (const c of cases) {
          const comp: import('../../src/engine/export').ExportCompositionInput = {
            qualityTier: 'HIGH',
            fontFamily: 'Inter',
            fontWeight: 700,
            uniqueGraphemes: glyphs,
            colorVibrance: c.colorVibrance,
            backgroundResidualStrength: c.residualStrength,
            sourceObjectUrl,
            sourceNaturalWidthPx: 160,
            sourceNaturalHeightPx: 200,
            sourceCrop: { x: 0, y: 0, width: 1, height: 1 },
            exposureEV: 0,
            composition: {
              generationId: 303,
              seed: 4242,
              aspectRatio: 0.75,
              widthNorm: 0.75,
              heightNorm: 1.0,
              uniqueGraphemes: glyphs,
              targets,
            },
          };

          const mainCoord = api.createExportCoordinator({ preferRenderWorker: false });
          const workerCoord = api.createExportCoordinator({ preferRenderWorker: true });
          const req = {
            format: c.format,
            widthPx: c.widthPx,
            heightPx: c.heightPx,
            background: c.background,
            animated: false,
            ...(c.quality !== undefined ? { quality: c.quality } : {}),
          };
          const mainRes = await mainCoord.startExport(req, comp);
          const workerRes = await workerCoord.startExport(req, comp);
          mainCoord.dispose();
          workerCoord.dispose();

          const mainPx = await decodeBlob(mainRes.blob);
          const workerPx = await decodeBlob(workerRes.blob);
          summary.push({
            name: c.name,
            dimsMatch: mainPx.w === workerPx.w && mainPx.h === workerPx.h,
            mainBytes: mainRes.byteSize,
            workerBytes: workerRes.byteSize,
            ...diff(mainPx.data, workerPx.data),
          });
        }
      } finally {
        URL.revokeObjectURL(sourceObjectUrl);
        srcCanvas.width = 0;
        srcCanvas.height = 0;
      }
      return summary;
    });

    console.log('M7C3_CONVERTTOBLOB_PARITY:', JSON.stringify(results, null, 2));
    for (const row of results) {
      expect(row.dimsMatch, row.name).toBe(true);
      expect(row.meanAbsChannelDelta, `${row.name} mean`).toBeLessThanOrEqual(0.5);
      // Allow minimal premultiply/JPEG rounding tolerance on WebGL2 direct convertToBlob()
      expect(row.maxChannelDelta, `${row.name} max`).toBeLessThanOrEqual(3);
    }
  });

  test('M7C-4A GIF cancellation during bounded two-frame overlap cleans up both workers and restart produces exact M7C-3 SHA-256 parity', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.addInitScript(() => {
      const g = window as unknown as {
        m7c4a: {
          renderWorkers: number;
          renderTerminates: number;
          gifWorkers: number;
          gifTerminates: number;
          workerErrors: string[];
        };
      };
      g.m7c4a = {
        renderWorkers: 0,
        renderTerminates: 0,
        gifWorkers: 0,
        gifTerminates: 0,
        workerErrors: [],
      };
      const NativeW = window.Worker;
      window.Worker = class TrackedM7C4AWorker extends NativeW {
        constructor(url: string | URL, opts?: WorkerOptions) {
          super(url, opts);
          const s = String(url);
          if (s.includes('exportRender')) {
            g.m7c4a.renderWorkers += 1;
            const origTerm = this.terminate.bind(this);
            this.terminate = () => {
              g.m7c4a.renderTerminates += 1;
              origTerm();
            };
            this.addEventListener('message', (ev) => {
              const d = ev.data as { type?: string; message?: string };
              if (d?.type === 'ERROR') g.m7c4a.workerErrors.push(`render:${d.message ?? ''}`);
            });
          } else if (s.includes('gifEncoder')) {
            g.m7c4a.gifWorkers += 1;
            const origTerm = this.terminate.bind(this);
            this.terminate = () => {
              g.m7c4a.gifTerminates += 1;
              origTerm();
            };
            this.addEventListener('message', (ev) => {
              const d = ev.data as { type?: string; message?: string };
              if (d?.type === 'ERROR') g.m7c4a.workerErrors.push(`gif:${d.message ?? ''}`);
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

    // Start GIF export and cancel mid-pipeline
    await dialog.getByRole('button', { name: 'Export GIF' }).click();
    const cancelBtn = dialog.getByRole('button', { name: 'Cancel Export' });
    await expect(cancelBtn).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(400);
    await cancelBtn.click();
    await expect(dialog.getByText(/cancelled/i)).toBeVisible({ timeout: 10_000 });

    // Restart GIF export and verify exact byte-for-byte parity with M7C-3 baseline
    await dialog.getByRole('button', { name: 'Export GIF' }).click();
    await expect(dialog.getByText('Export Ready — GIF')).toBeVisible({ timeout: 60_000 });
    const [gifDl] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Download GIF' }).click(),
    ]);
    const gifBytes = new Uint8Array(await fs.readFile((await gifDl.path())!));
    expect(crypto.createHash('sha256').update(gifBytes).digest('hex')).toBe(
      M7C3_CLASSIC_STUDIO_GIF_SHA256,
    );
    const meta = countGifFramesAndDelays(gifBytes);
    expect(meta.frameCount).toBe(98);
    expect(meta.hasNetscapeLoopZero).toBe(true);

    const stats = await page.evaluate(
      () => (window as unknown as { m7c4a: Record<string, unknown> }).m7c4a,
    );
    expect(stats['renderWorkers']).toBe(2);
    expect(stats['renderTerminates']).toBe(2);
    expect(stats['gifWorkers']).toBe(2);
    expect(stats['gifTerminates']).toBe(2);
    expect(stats['workerErrors']).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
