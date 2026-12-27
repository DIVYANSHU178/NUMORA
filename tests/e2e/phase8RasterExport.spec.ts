import { expect, test } from '@playwright/test';
import { build as viteBuild } from 'vite';
import path from 'node:path';

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';

async function compileExportBundleIife(): Promise<string> {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.resolve(process.cwd(), 'src/engine/export/index.ts'),
        name: 'NumoraExportP82',
        formats: ['iife'],
        fileName: () => 'export-p82.iife.js',
      },
    },
  });
  const firstOutput = Array.isArray(result) ? result[0] : result;
  if (!firstOutput || !('output' in firstOutput)) {
    throw new Error('Failed to bundle export pipeline for Phase 8.2 E2E test.');
  }
  const chunk = firstOutput.output.find((item) => item.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') {
    throw new Error('Export bundle produced no JS chunk.');
  }
  return chunk.code;
}

test.describe('NUMORA Phase 8.2 PNG & JPEG Export Pipeline E2E', () => {
  test('encodes real WebGL2 portraits into lossless transparent/solid PNG and composited quality-controlled JPEG Blobs in Chromium', async ({
    page,
  }) => {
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

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
    await expect(page.getByText('Source Preview')).toBeVisible();
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25000 });

    const previewCanvas = page.getByTestId('portrait-webgl-canvas');
    await expect(previewCanvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', {
      timeout: 15000,
    });

    const previewBefore = await previewCanvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const r = c.getBoundingClientRect();
      return {
        width: c.width,
        height: c.height,
        status: c.getAttribute('data-pipeline-status'),
        rectWidth: Math.round(r.width),
        rectHeight: Math.round(r.height),
      };
    });

    const bundleCode = await compileExportBundleIife();
    await page.addScriptTag({ content: bundleCode });

    const results = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          NumoraExportP82: typeof import('../../src/engine/export');
        }
      ).NumoraExportP82;

      const decodeBlobToPixels = async (blob: Blob) => {
        const bitmap = await createImageBitmap(blob);
        const w = bitmap.width;
        const h = bitmap.height;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const data = ctx.getImageData(0, 0, w, h).data;
        c.width = 0;
        c.height = 0;
        c.remove();
        return { width: w, height: h, data: new Uint8ClampedArray(data) };
      };

      const compInput: import('../../src/engine/export').ExportCompositionInput = {
        qualityTier: 'HIGH',
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: ['O', 'X'],
        composition: {
          generationId: 202,
          seed: 77,
          aspectRatio: 1,
          widthNorm: 1,
          heightNorm: 1,
          uniqueGraphemes: ['O', 'X'],
          targets: [
            {
              id: 1,
              char: 'O',
              glyphIndex: 0,
              targetX: 0,
              targetY: -0.22,
              colorR: 0.1,
              colorG: 0.9,
              colorB: 1.0,
              targetAlpha: 1,
              targetSize: 0.24,
              targetRotation: 0,
              priority: 0,
            },
            {
              id: 2,
              char: 'X',
              glyphIndex: 1,
              targetX: 0,
              targetY: 0.22,
              colorR: 1.0,
              colorG: 0.2,
              colorB: 0.15,
              targetAlpha: 0.5,
              targetSize: 0.24,
              targetRotation: 0,
              priority: 1,
            },
          ],
        },
      };

      const coordinator = api.createExportCoordinator();
      const capabilities = await coordinator.getCapabilities(true);

      // 1. Transparent PNG export + repeat determinism + quality independence
      const pngTransparent1 = await coordinator.startExport(
        {
          format: 'PNG',
          widthPx: 320,
          heightPx: 320,
          background: { mode: 'transparent' },
          quality: 0.95,
          animated: false,
          filename: 'portrait-alpha',
        },
        compInput,
      );
      const pngTransparent2 = await coordinator.startExport(
        {
          format: 'PNG',
          widthPx: 320,
          heightPx: 320,
          background: { mode: 'transparent' },
          quality: 0.1,
          animated: false,
          filename: 'portrait-alpha',
        },
        compInput,
      );

      const pngBytes1 = new Uint8Array(await pngTransparent1.blob.arrayBuffer());
      const pngBytes2 = new Uint8Array(await pngTransparent2.blob.arrayBuffer());
      const pngHeader = Array.from(pngBytes1.slice(0, 8));
      const decodedPng1 = await decodeBlobToPixels(pngTransparent1.blob);
      const decodedPng2 = await decodeBlobToPixels(pngTransparent2.blob);

      let pngPixelDiffCount = 0;
      let topOpaqueCyanCount = 0;
      let bottomSemiRedAlphaMax = 0;
      for (let y = 0; y < 320; y += 1) {
        for (let x = 0; x < 320; x += 1) {
          const idx = (y * 320 + x) * 4;
          const r = decodedPng1.data[idx] ?? 0;
          const g = decodedPng1.data[idx + 1] ?? 0;
          const b = decodedPng1.data[idx + 2] ?? 0;
          const a = decodedPng1.data[idx + 3] ?? 0;
          if (
            r !== (decodedPng2.data[idx] ?? 0) ||
            g !== (decodedPng2.data[idx + 1] ?? 0) ||
            b !== (decodedPng2.data[idx + 2] ?? 0) ||
            a !== (decodedPng2.data[idx + 3] ?? 0)
          ) {
            pngPixelDiffCount += 1;
          }
          if (y < 160 && a > 200 && b > 180 && g > 150 && r < 100) {
            topOpaqueCyanCount += 1;
          }
          if (y >= 160 && r > 150 && a > bottomSemiRedAlphaMax && a < 200) {
            bottomSemiRedAlphaMax = a;
          }
        }
      }

      // 2. Solid #2A4B7C (42, 75, 124) JPEG at quality 0.95 vs 0.20 (verifies compositing & quality size effect)
      const jpgHigh = await coordinator.startExport(
        {
          format: 'JPEG',
          widthPx: 320,
          heightPx: 320,
          background: { mode: 'solid', hexColor: '#2A4B7C' },
          quality: 0.95,
          animated: false,
          filename: 'portrait.jpeg',
        },
        compInput,
      );
      const jpgLow = await coordinator.startExport(
        {
          format: 'JPEG',
          widthPx: 320,
          heightPx: 320,
          background: { mode: 'solid', hexColor: '#2A4B7C' },
          quality: 0.2,
          animated: false,
          filename: 'portrait.jpeg',
        },
        compInput,
      );
      const jpgBytesHigh = new Uint8Array(await jpgHigh.blob.arrayBuffer());
      const decodedJpgHigh = await decodeBlobToPixels(jpgHigh.blob);

      // 3. Verify HTMLCanvas fallback encoder works identically without OffscreenCanvas
      const htmlFallbackCoord = api.createExportCoordinator({
        encoders: [
          api.createPngExportEncoder({
            surfaceFactory: (w, h) => {
              const canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d')!;
              return {
                canvas,
                ctx,
                encodeToBlob: (mime, q) =>
                  new Promise((resolve) => canvas.toBlob((b) => resolve(b), mime, q)),
                release: () => {
                  canvas.width = 0;
                  canvas.height = 0;
                  canvas.remove();
                },
              };
            },
          }),
        ],
      });
      const fallbackPng = await htmlFallbackCoord.startExport(
        {
          format: 'PNG',
          widthPx: 160,
          heightPx: 160,
          background: { mode: 'solid', hexColor: '#07080B' },
          animated: false,
        },
        compInput,
      );
      htmlFallbackCoord.dispose();

      // 4. Medium (1024x1024), large (2048x2048), and max-pixel (4096x4096 = 16,777,216px) timings + overflow guard
      const tMed0 = performance.now();
      const medJpg = await coordinator.startExport(
        {
          format: 'JPEG',
          widthPx: 1024,
          heightPx: 1024,
          background: { mode: 'solid', hexColor: '#07080B' },
          quality: 0.92,
          animated: false,
        },
        compInput,
      );
      const medJpgMs = Math.round(performance.now() - tMed0);

      const t0 = performance.now();
      const largePng = await coordinator.startExport(
        {
          format: 'PNG',
          widthPx: 2048,
          heightPx: 2048,
          background: { mode: 'solid', hexColor: '#07080B' },
          animated: false,
        },
        compInput,
      );
      const largePngMs = Math.round(performance.now() - t0);

      const tMax0 = performance.now();
      const maxPng = await coordinator.startExport(
        {
          format: 'PNG',
          widthPx: 4096,
          heightPx: 4096,
          background: { mode: 'solid', hexColor: '#07080B' },
          animated: false,
        },
        compInput,
      );
      const maxPngMs = Math.round(performance.now() - tMax0);

      let oversizedCode: string | null = null;
      try {
        await coordinator.startExport(
          {
            format: 'PNG',
            widthPx: 6000,
            heightPx: 6000,
            background: { mode: 'solid', hexColor: '#07080B' },
            animated: false,
          },
          compInput,
        );
      } catch (err) {
        oversizedCode = err instanceof api.ExportError ? err.code : 'OTHER';
      }

      // 5. Cancellation during large render leaves snapshot CANCELLED cleanly
      const largePending = coordinator.startExport(
        {
          format: 'JPEG',
          widthPx: 1600,
          heightPx: 1600,
          background: { mode: 'solid', hexColor: '#07080B' },
          animated: false,
        },
        compInput,
      );
      const didCancel = coordinator.cancelCurrentExport();
      let cancelErrCode: string | null = null;
      try {
        await largePending;
      } catch (err) {
        cancelErrCode = err instanceof api.ExportError ? err.code : 'OTHER';
      }

      coordinator.dispose();

      return {
        capabilities,
        pngTransparent1: {
          mimeType: pngTransparent1.mimeType,
          filename: pngTransparent1.filename,
          byteSize: pngTransparent1.byteSize,
          byteEqualToLowQualityPng:
            pngBytes1.length === pngBytes2.length && pngBytes1.every((v, i) => v === pngBytes2[i]),
          header: pngHeader,
          decodedW: decodedPng1.width,
          decodedH: decodedPng1.height,
          cornerRgba: Array.from(decodedPng1.data.slice(0, 4)),
          topOpaqueCyanCount,
          bottomSemiRedAlphaMax,
          pngPixelDiffCount,
        },
        jpgHigh: {
          mimeType: jpgHigh.mimeType,
          filename: jpgHigh.filename,
          byteSize: jpgHigh.byteSize,
          header: Array.from(jpgBytesHigh.slice(0, 3)),
          decodedW: decodedJpgHigh.width,
          decodedH: decodedJpgHigh.height,
          cornerRgba: Array.from(decodedJpgHigh.data.slice(0, 4)),
        },
        jpgLowByteSize: jpgLow.byteSize,
        fallbackPngByteSize: fallbackPng.byteSize,
        medJpg: {
          widthPx: medJpg.widthPx,
          heightPx: medJpg.heightPx,
          byteSize: medJpg.byteSize,
          durationMs: medJpgMs,
        },
        largePng: {
          widthPx: largePng.widthPx,
          heightPx: largePng.heightPx,
          byteSize: largePng.byteSize,
          durationMs: largePngMs,
        },
        maxPng: {
          widthPx: maxPng.widthPx,
          heightPx: maxPng.heightPx,
          byteSize: maxPng.byteSize,
          durationMs: maxPngMs,
        },
        oversizedCode,
        didCancel,
        cancelErrCode,
      };
    });

    // Capability matrix assertions (all 6 formats implemented in P8.4; WEBM/GIF usable, MP4 follows WebCodecs AVC)
    expect(results.capabilities.formats.PNG.exporterImplemented).toBe(true);
    expect(results.capabilities.formats.PNG.usable).toBe(true);
    expect(results.capabilities.formats.JPEG.exporterImplemented).toBe(true);
    expect(results.capabilities.formats.JPEG.usable).toBe(true);
    expect(results.capabilities.formats.SVG.exporterImplemented).toBe(true);
    expect(results.capabilities.formats.SVG.usable).toBe(true);
    for (const fmt of ['WEBM', 'MP4', 'GIF'] as const) {
      expect(results.capabilities.formats[fmt].exporterImplemented).toBe(true);
    }
    expect(results.capabilities.formats.GIF.usable).toBe(true);
    expect(results.capabilities.formats.WEBM.usable).toBe(true);

    // PNG assertions: valid magic header, alpha preserved, RGB preserved, lossless repeat parity
    expect(results.pngTransparent1.mimeType).toBe('image/png');
    expect(results.pngTransparent1.filename).toBe('portrait-alpha.png');
    expect(results.pngTransparent1.header).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(results.pngTransparent1.decodedW).toBe(320);
    expect(results.pngTransparent1.decodedH).toBe(320);
    expect(results.pngTransparent1.cornerRgba).toEqual([0, 0, 0, 0]);
    expect(results.pngTransparent1.topOpaqueCyanCount).toBeGreaterThan(20);
    expect(results.pngTransparent1.bottomSemiRedAlphaMax).toBeGreaterThan(80);
    expect(results.pngTransparent1.pngPixelDiffCount).toBe(0);
    expect(results.pngTransparent1.byteEqualToLowQualityPng).toBe(true);

    // JPEG assertions: valid SOI marker FFD8FF, .jpg canonical extension, non-white compositing, quality impact
    expect(results.jpgHigh.mimeType).toBe('image/jpeg');
    expect(results.jpgHigh.filename).toBe('portrait.jpg');
    expect(results.jpgHigh.header).toEqual([0xff, 0xd8, 0xff]);
    expect(results.jpgHigh.decodedW).toBe(320);
    expect(results.jpgHigh.decodedH).toBe(320);
    // Corner pixel within tight JPEG quantization tolerance of #2A4B7C (42, 75, 124) — never #000000 black!
    expect(Math.abs((results.jpgHigh.cornerRgba[0] ?? 0) - 42)).toBeLessThanOrEqual(4);
    expect(Math.abs((results.jpgHigh.cornerRgba[1] ?? 0) - 75)).toBeLessThanOrEqual(4);
    expect(Math.abs((results.jpgHigh.cornerRgba[2] ?? 0) - 124)).toBeLessThanOrEqual(4);
    expect(results.jpgHigh.cornerRgba[3]).toBe(255);
    expect(results.jpgHigh.byteSize).toBeGreaterThan(results.jpgLowByteSize);

    // Fallback HTMLCanvas, medium/large/max exports, overflow guard, and cancel lifecycle
    expect(results.fallbackPngByteSize).toBeGreaterThan(100);
    expect(results.medJpg.widthPx).toBe(1024);
    expect(results.medJpg.heightPx).toBe(1024);
    expect(results.medJpg.byteSize).toBeGreaterThan(1000);
    expect(results.largePng.widthPx).toBe(2048);
    expect(results.largePng.heightPx).toBe(2048);
    expect(results.largePng.byteSize).toBeGreaterThan(1000);
    expect(results.maxPng.widthPx).toBe(4096);
    expect(results.maxPng.heightPx).toBe(4096);
    expect(results.maxPng.byteSize).toBeGreaterThan(1000);
    expect(results.oversizedCode).toBe('DIMENSION_EXCEEDED');
    expect(results.didCancel).toBe(true);
    expect(results.cancelErrCode).toBe('CANCELLED');
    console.info(
      `[Phase 8.2 Raster Export Metrics] 1024x1024 JPEG: ${results.medJpg.durationMs}ms (${results.medJpg.byteSize}B) | 2048x2048 PNG: ${results.largePng.durationMs}ms (${results.largePng.byteSize}B) | 4096x4096 PNG: ${results.maxPng.durationMs}ms (${results.maxPng.byteSize}B)`,
    );

    // Preview canvas untouched
    const previewAfter = await previewCanvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const r = c.getBoundingClientRect();
      return {
        width: c.width,
        height: c.height,
        status: c.getAttribute('data-pipeline-status'),
        rectWidth: Math.round(r.width),
        rectHeight: Math.round(r.height),
      };
    });
    expect(previewAfter).toEqual(previewBefore);

    expect(externalRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
