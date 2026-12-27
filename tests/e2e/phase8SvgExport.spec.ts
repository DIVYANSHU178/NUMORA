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
        name: 'NumoraExportP83',
        formats: ['iife'],
        fileName: () => 'export-p83.iife.js',
      },
    },
  });
  const firstOutput = Array.isArray(result) ? result[0] : result;
  if (!firstOutput || !('output' in firstOutput)) {
    throw new Error('Failed to bundle export pipeline for Phase 8.3 E2E test.');
  }
  const chunk = firstOutput.output.find((item) => item.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') {
    throw new Error('Export bundle produced no JS chunk.');
  }
  return chunk.code;
}

test.describe('NUMORA Phase 8.3 SVG Vector Export Pipeline E2E', () => {
  test('exports deterministic vector SVG portraits in Chromium, passes XML DOMParser, preserves composition & preview, and downloads locally', async ({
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

    // Run vector SVG exports, native DOMParser checks, rasterized SVG composition comparison, benchmarks, and cancel recovery
    const metrics = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          NumoraExportP83: typeof import('../../src/engine/export');
        }
      ).NumoraExportP83;

      const makeGridTargets = (countSide: number) => {
        const glyphs = ['N', 'U', 'M', 'O', 'R', 'A', '&', '★'];
        const list = [];
        for (let row = 0; row < countSide; row += 1) {
          for (let col = 0; col < countSide; col += 1) {
            const idx = row * countSide + col;
            const normX = -0.35 + (col / Math.max(1, countSide - 1)) * 0.7;
            const normY = -0.25 + (row / Math.max(1, countSide - 1)) * 0.5;
            list.push({
              id: idx + 1,
              char: glyphs[idx % glyphs.length]!,
              glyphIndex: idx % glyphs.length,
              targetX: normX,
              targetY: normY,
              colorR: row < countSide / 2 ? 0.1 : 0.95,
              colorG: row < countSide / 2 ? 0.85 : 0.25,
              colorB: row < countSide / 2 ? 1.0 : 0.15,
              targetAlpha: idx % 5 === 0 ? 0.65 : 1,
              targetSize: countSide <= 8 ? 0.08 : 0.015,
              targetRotation: idx % 3 === 0 ? 0.35 : -0.2,
              priority: (idx % 3) as 0 | 1 | 2,
            });
          }
        }
        return list;
      };

      const makeComp = (targets: ReturnType<typeof makeGridTargets>) => ({
        qualityTier: 'HIGH' as const,
        fontFamily: '"Numora Inter", ui-sans-serif, system-ui, sans-serif',
        fontWeight: 600 as const,
        uniqueGraphemes: Array.from(new Set(targets.map((t) => t.char))),
        composition: {
          generationId: 808,
          seed: 4242,
          aspectRatio: 1.5,
          widthNorm: 1,
          heightNorm: 0.6666667,
          uniqueGraphemes: Array.from(new Set(targets.map((t) => t.char))),
          targets,
        },
      });

      const smallTargets = makeGridTargets(8); // 64 glyphs
      const smallComp = makeComp(smallTargets);

      const coordinator = api.createExportCoordinator();
      const caps = await coordinator.getCapabilities(true);

      // 1. Export transparent & solid SVG and verify determinism + DOMParser validity
      const svgTrans1 = await coordinator.startExport(
        {
          format: 'SVG',
          widthPx: 900,
          heightPx: 600,
          background: { mode: 'transparent' },
          animated: false,
          filename: 'numora-vector-check',
        },
        smallComp,
      );
      const svgTrans2 = await coordinator.startExport(
        {
          format: 'SVG',
          widthPx: 900,
          heightPx: 600,
          background: { mode: 'transparent' },
          animated: false,
          filename: 'numora-vector-check',
        },
        smallComp,
      );
      const svgSolid = await coordinator.startExport(
        {
          format: 'SVG',
          widthPx: 480,
          heightPx: 320,
          background: { mode: 'solid', hexColor: '#0D1321' },
          animated: false,
          filename: 'solid-vector.svg',
        },
        smallComp,
      );

      const text1 = await svgTrans1.blob.text();
      const text2 = await svgTrans2.blob.text();
      const solidText = await svgSolid.blob.text();

      const parsedTrans = new DOMParser().parseFromString(text1, 'image/svg+xml');
      const parsedSolid = new DOMParser().parseFromString(solidText, 'image/svg+xml');

      // 2. Render generated solid SVG via native browser <img> onto temporary canvas and check top/bottom color separation
      const svgUrl = URL.createObjectURL(svgSolid.blob);
      const loadedImg = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed to load SVG into Image element'));
        img.src = svgUrl;
      });
      const scratchCanvas = document.createElement('canvas');
      scratchCanvas.width = 480;
      scratchCanvas.height = 320;
      const sctx = scratchCanvas.getContext('2d')!;
      sctx.drawImage(loadedImg, 0, 0);
      URL.revokeObjectURL(svgUrl);
      const rasterizedPixels = sctx.getImageData(0, 0, 480, 320).data;
      scratchCanvas.width = 0;
      scratchCanvas.height = 0;
      scratchCanvas.remove();

      let topCyanCount = 0;
      let bottomOrangeRedCount = 0;
      for (let y = 0; y < 320; y += 1) {
        for (let x = 0; x < 480; x += 1) {
          const idx = (y * 480 + x) * 4;
          const r = rasterizedPixels[idx] ?? 0;
          const g = rasterizedPixels[idx + 1] ?? 0;
          const b = rasterizedPixels[idx + 2] ?? 0;
          if (y < 160 && b > 170 && g > 140 && r < 90) topCyanCount += 1;
          if (y >= 160 && r > 170 && b < 90) bottomOrangeRedCount += 1;
        }
      }

      // 3. Cancellation check on large batch + subsequent recovery export
      const mediumComp = makeComp(makeGridTargets(78)); // 6,084 glyphs (LOW tier max ~6k)
      const largeComp = makeComp(makeGridTargets(123)); // 15,129 glyphs (MEDIUM tier ~15k)
      const ultraComp = makeComp(makeGridTargets(235)); // 55,225 glyphs (ULTRA tier ~55k)

      const tMed0 = performance.now();
      const medRes = await coordinator.startExport(
        {
          format: 'SVG',
          widthPx: 1200,
          heightPx: 800,
          background: { mode: 'solid', hexColor: '#07080B' },
          animated: false,
        },
        mediumComp,
      );
      const medMs = Math.round(performance.now() - tMed0);

      const tLarge0 = performance.now();
      const largeRes = await coordinator.startExport(
        {
          format: 'SVG',
          widthPx: 1600,
          heightPx: 1066,
          background: { mode: 'solid', hexColor: '#07080B' },
          animated: false,
        },
        largeComp,
      );
      const largeMs = Math.round(performance.now() - tLarge0);

      const tUltra0 = performance.now();
      const ultraRes = await coordinator.startExport(
        {
          format: 'SVG',
          widthPx: 2048,
          heightPx: 1365,
          background: { mode: 'solid', hexColor: '#07080B' },
          animated: false,
        },
        ultraComp,
      );
      const ultraMs = Math.round(performance.now() - tUltra0);

      const cancelPending = coordinator.startExport(
        {
          format: 'SVG',
          widthPx: 2048,
          heightPx: 1365,
          background: { mode: 'transparent' },
          animated: false,
        },
        ultraComp,
      );
      const didCancel = coordinator.cancelCurrentExport();
      let cancelCode: string | null = null;
      try {
        await cancelPending;
      } catch (err) {
        cancelCode = err instanceof api.ExportError ? err.code : String(err);
      }

      const recoveredRes = await coordinator.startExport(
        {
          format: 'SVG',
          widthPx: 600,
          heightPx: 400,
          background: { mode: 'transparent' },
          animated: false,
        },
        smallComp,
      );
      coordinator.dispose();

      // Store recovered Blob briefly on window for Playwright download verification
      (window as unknown as { p83SvgBlob?: Blob }).p83SvgBlob = recoveredRes.blob;

      return {
        svgUsable: caps.formats.SVG.usable && caps.formats.SVG.exporterImplemented,
        deterministicExactMatch: text1 === text2,
        mimeType: svgTrans1.mimeType,
        filename: svgTrans1.filename,
        transParseErrorCount: parsedTrans.querySelectorAll('parsererror').length,
        solidParseErrorCount: parsedSolid.querySelectorAll('parsererror').length,
        transTextCount: parsedTrans.querySelectorAll('text').length,
        transRectCount: parsedTrans.querySelectorAll('rect').length,
        solidRectCount: parsedSolid.querySelectorAll('rect').length,
        solidImgOrScriptCount: parsedSolid.querySelectorAll('image, script').length,
        cornerSolidBg: [
          rasterizedPixels[0],
          rasterizedPixels[1],
          rasterizedPixels[2],
          rasterizedPixels[3],
        ],
        topCyanCount,
        bottomOrangeRedCount,
        didCancel,
        cancelCode,
        recoveredFilename: recoveredRes.filename,
        benchmarks: {
          smallCount: 64,
          smallBytes: svgTrans1.byteSize,
          mediumCount: mediumComp.composition.targets.length,
          mediumBytes: medRes.byteSize,
          mediumMs: medMs,
          largeCount: largeComp.composition.targets.length,
          largeBytes: largeRes.byteSize,
          largeMs: largeMs,
          ultraCount: ultraComp.composition.targets.length,
          ultraBytes: ultraRes.byteSize,
          ultraMs: ultraMs,
        },
      };
    });

    expect(metrics.svgUsable).toBe(true);
    expect(metrics.deterministicExactMatch).toBe(true);
    expect(metrics.mimeType).toBe('image/svg+xml');
    expect(metrics.filename).toBe('numora-vector-check.svg');
    expect(metrics.transParseErrorCount).toBe(0);
    expect(metrics.solidParseErrorCount).toBe(0);
    expect(metrics.transTextCount).toBe(64);
    expect(metrics.transRectCount).toBe(0);
    expect(metrics.solidRectCount).toBe(1);
    expect(metrics.solidImgOrScriptCount).toBe(0);
    expect(metrics.cornerSolidBg).toEqual([13, 19, 33, 255]); // #0D1321
    expect(metrics.topCyanCount).toBeGreaterThan(25);
    expect(metrics.bottomOrangeRedCount).toBeGreaterThan(25);
    expect(metrics.didCancel).toBe(true);
    expect(metrics.cancelCode).toBe('CANCELLED');
    expect(metrics.recoveredFilename).toBe('numora-portrait.svg');

    // Trigger real Chromium browser download via shared initiateBlobDownload()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(() => {
        const w = window as unknown as {
          NumoraExportP83: typeof import('../../src/engine/export');
          p83SvgBlob?: Blob;
        };
        w.NumoraExportP83.initiateBlobDownload(w.p83SvgBlob!, 'SVG', 'e2e-vector-portrait.svg', {
          revokeDelayMs: 100,
        });
      }),
    ]);
    expect(download.suggestedFilename()).toBe('e2e-vector-portrait.svg');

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

    console.info(
      `[Phase 8.3 SVG Benchmarks] 64g=${metrics.benchmarks.smallBytes}B | ${metrics.benchmarks.mediumCount}g=${metrics.benchmarks.mediumMs}ms (${metrics.benchmarks.mediumBytes}B) | ${metrics.benchmarks.largeCount}g=${metrics.benchmarks.largeMs}ms (${metrics.benchmarks.largeBytes}B) | ${metrics.benchmarks.ultraCount}g=${metrics.benchmarks.ultraMs}ms (${metrics.benchmarks.ultraBytes}B)`,
    );

    expect(externalRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
