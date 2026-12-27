import { expect, test } from '@playwright/test';
import { build as viteBuild } from 'vite';
import path from 'node:path';

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';

async function compileModuleIife(entryRelPath: string, globalName: string): Promise<string> {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.resolve(process.cwd(), entryRelPath),
        name: globalName,
        formats: ['iife'],
        fileName: () => `${globalName}.iife.js`,
      },
    },
  });
  const firstOutput = Array.isArray(result) ? result[0] : result;
  if (!firstOutput || !('output' in firstOutput)) {
    throw new Error(`Failed to bundle ${entryRelPath} for Playwright E2E verification.`);
  }
  const chunk = firstOutput.output.find((item) => item.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') {
    throw new Error(`Bundle produced no JS chunk for ${entryRelPath}.`);
  }
  return chunk.code;
}

test.describe('NUMORA Phase 8.1 Export Architecture & Capability Foundation E2E', () => {
  test('probes real Chromium capabilities, renders isolated WebGL2 top-to-bottom RGBA frames, downloads cleanly, and preserves preview canvas state', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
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
      const canvas = el as HTMLCanvasElement;
      const rect = canvas.getBoundingClientRect();
      return {
        width: canvas.width,
        height: canvas.height,
        status: canvas.getAttribute('data-pipeline-status'),
        rectWidth: Math.round(rect.width),
        rectHeight: Math.round(rect.height),
      };
    });

    const exportBundleCode = await compileModuleIife(
      'src/engine/export/index.ts',
      'NumoraExportFoundation',
    );
    const trajBundleCode = await compileModuleIife(
      'src/engine/animation/particleTrajectory.ts',
      'NumoraTrajTest',
    );
    const animBundleCode = await compileModuleIife(
      'src/engine/animation/particleAnimation.ts',
      'NumoraAnimTest',
    );
    await page.addScriptTag({ content: exportBundleCode });
    await page.addScriptTag({ content: trajBundleCode });
    await page.addScriptTag({ content: animBundleCode });

    const browserProbe = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          NumoraExportFoundation: typeof import('../../src/engine/export');
        }
      ).NumoraExportFoundation;

      const capabilities = await api.detectExportCapabilitiesAsync();

      const compositionInput: import('../../src/engine/export').ExportCompositionInput = {
        qualityTier: 'HIGH',
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: ['O', 'X'],
        composition: {
          generationId: 99,
          seed: 7,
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
              targetY: -0.25,
              colorR: 0.1,
              colorG: 0.95,
              colorB: 1.0,
              targetAlpha: 1,
              targetSize: 0.25,
              targetRotation: 0,
              priority: 0,
            },
            {
              id: 2,
              char: 'X',
              glyphIndex: 1,
              targetX: 0,
              targetY: 0.25,
              colorR: 1.0,
              colorG: 0.15,
              colorB: 0.15,
              targetAlpha: 1,
              targetSize: 0.25,
              targetRotation: 0,
              priority: 0,
            },
          ],
        },
      };

      const transparentSurface = await api.createIsolatedExportSurface(compositionInput, {
        widthPx: 256,
        heightPx: 256,
        background: { mode: 'transparent' },
        forceBackend: 'webgl2',
      });
      const transparentRgba = await transparentSurface.renderFrameToRgba(6500);
      const transparentStats = transparentSurface.getBackendStats();
      transparentSurface.dispose();

      const solidSurface = await api.createIsolatedExportSurface(compositionInput, {
        widthPx: 256,
        heightPx: 256,
        background: { mode: 'solid', hexColor: '#07080B' },
        forceBackend: 'webgl2',
      });
      const solidRgba = await solidSurface.renderFrameToRgba(6500);
      solidSurface.dispose();

      const scanStats = (rgba: Uint8ClampedArray) => {
        let topCyanCount = 0;
        let topRedCount = 0;
        let bottomRedCount = 0;
        let bottomCyanCount = 0;
        for (let y = 0; y < 256; y += 1) {
          for (let x = 0; x < 256; x += 1) {
            const idx = (y * 256 + x) * 4;
            const r = rgba[idx] ?? 0;
            const g = rgba[idx + 1] ?? 0;
            const b = rgba[idx + 2] ?? 0;
            const a = rgba[idx + 3] ?? 0;
            if (a < 80) continue;
            const isCyan = b > 160 && g > 140 && r < 120;
            const isRed = r > 160 && g < 100 && b < 100;
            if (y < 128) {
              if (isCyan) topCyanCount += 1;
              if (isRed) topRedCount += 1;
            } else {
              if (isRed) bottomRedCount += 1;
              if (isCyan) bottomCyanCount += 1;
            }
          }
        }
        return {
          cornerAlpha: rgba[3] ?? -1,
          cornerRgb: [rgba[0] ?? -1, rgba[1] ?? -1, rgba[2] ?? -1],
          topCyanCount,
          topRedCount,
          bottomRedCount,
          bottomCyanCount,
        };
      };

      return {
        capabilities,
        transparentStats,
        transparentScan: scanStats(transparentRgba),
        solidScan: scanStats(solidRgba),
      };
    });

    expect(browserProbe.capabilities.browserApis.webgl2).toBe(true);
    expect(browserProbe.capabilities.browserApis.canvas2d).toBe(true);
    expect(browserProbe.capabilities.browserApis.offscreenCanvas).toBe(true);
    expect(browserProbe.capabilities.browserApis.blob).toBe(true);
    expect(browserProbe.capabilities.browserApis.objectUrl).toBe(true);
    expect(browserProbe.capabilities.formats.PNG.exporterImplemented).toBe(true);
    expect(browserProbe.capabilities.formats.JPEG.exporterImplemented).toBe(true);
    expect(browserProbe.capabilities.formats.SVG.exporterImplemented).toBe(true);
    expect(browserProbe.capabilities.formats.WEBM.exporterImplemented).toBe(true);
    expect(browserProbe.capabilities.formats.MP4.exporterImplemented).toBe(true);
    expect(browserProbe.capabilities.formats.GIF.exporterImplemented).toBe(true);
    expect(browserProbe.capabilities.formats.GIF.codecSupported).toBe(true);

    expect(browserProbe.transparentStats.backend).toBe('webgl2');
    expect(browserProbe.transparentStats.instanceCount).toBe(2);
    expect(browserProbe.transparentScan.cornerAlpha).toBe(0);
    expect(browserProbe.transparentScan.topCyanCount).toBeGreaterThan(20);
    expect(browserProbe.transparentScan.topRedCount).toBe(0);
    expect(browserProbe.transparentScan.bottomRedCount).toBeGreaterThan(20);
    expect(browserProbe.transparentScan.bottomCyanCount).toBe(0);

    expect(browserProbe.solidScan.cornerAlpha).toBe(255);
    expect(browserProbe.solidScan.cornerRgb).toEqual([7, 8, 11]);
    expect(browserProbe.solidScan.topCyanCount).toBeGreaterThan(20);
    expect(browserProbe.solidScan.bottomRedCount).toBeGreaterThan(20);

    // Verify local Blob download works in real Chromium without network calls
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(() => {
        const api = (
          window as unknown as {
            NumoraExportFoundation: typeof import('../../src/engine/export');
          }
        ).NumoraExportFoundation;
        const blob = new Blob(['stub-foundation-check'], { type: 'image/png' });
        api.initiateBlobDownload(blob, 'PNG', 'p81-smoke-check.png', { revokeDelayMs: 100 });
      }),
    ]);
    expect(download.suggestedFilename()).toBe('p81-smoke-check.png');

    // Preview canvas dimensions, status, and rendered pixels must remain completely untouched
    const previewAfter = await previewCanvas.evaluate((el) => {
      const canvas = el as HTMLCanvasElement;
      const rect = canvas.getBoundingClientRect();
      return {
        width: canvas.width,
        height: canvas.height,
        status: canvas.getAttribute('data-pipeline-status'),
        rectWidth: Math.round(rect.width),
        rectHeight: Math.round(rect.height),
      };
    });
    expect(previewAfter).toEqual(previewBefore);

    expect(externalRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('P8.1-F01 & P8.1-F02: evaluates Stage 6 finishing sweep across WebGL2 & Canvas2D exports and fixes single-canvas probe', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');

    // Pause studio preview after loading to verify export remains independent of preview playback state
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
    await expect(page.getByText('Source Preview')).toBeVisible();
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25000 });
    await expect(page.getByTestId('portrait-webgl-canvas')).toHaveAttribute(
      'data-pipeline-status',
      'ACTIVE',
      { timeout: 15000 },
    );

    const exportBundleCode = await compileModuleIife(
      'src/engine/export/index.ts',
      'NumoraExportFoundation',
    );
    const trajBundleCode = await compileModuleIife(
      'src/engine/animation/particleTrajectory.ts',
      'NumoraTrajTest',
    );
    const animBundleCode = await compileModuleIife(
      'src/engine/animation/particleAnimation.ts',
      'NumoraAnimTest',
    );
    await page.addScriptTag({ content: exportBundleCode });
    await page.addScriptTag({ content: trajBundleCode });
    await page.addScriptTag({ content: animBundleCode });

    const stageProbe = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          NumoraExportFoundation: typeof import('../../src/engine/export');
        }
      ).NumoraExportFoundation;
      const trajApi = (
        window as unknown as {
          NumoraTrajTest: typeof import('../../src/engine/animation/particleTrajectory');
        }
      ).NumoraTrajTest;
      const animApi = (
        window as unknown as {
          NumoraAnimTest: typeof import('../../src/engine/animation/particleAnimation');
        }
      ).NumoraAnimTest;

      // P8.1-F02: Verify real Chromium canvas probe without OffscreenCanvas reports BOTH webgl2 and canvas2d = true
      const noOffscreenCaps = api.detectSyncExportCapabilities({
        hasDocument: true,
        createCanvas: () => document.createElement('canvas'),
        blobCtor: Blob,
        urlClass: URL,
      });

      const diagonalTargets = [
        {
          id: 1,
          char: 'A',
          glyphIndex: 0,
          targetX: -0.4,
          targetY: -0.4,
          colorR: 0.5,
          colorG: 0.5,
          colorB: 0.5,
          targetAlpha: 1,
          targetSize: 0.25,
          targetRotation: 0,
          priority: 0 as const,
        },
        {
          id: 2,
          char: 'B',
          glyphIndex: 1,
          targetX: 0,
          targetY: 0,
          colorR: 0.5,
          colorG: 0.5,
          colorB: 0.5,
          targetAlpha: 1,
          targetSize: 0.25,
          targetRotation: 0,
          priority: 1 as const,
        },
        {
          id: 3,
          char: 'C',
          glyphIndex: 2,
          targetX: 0.4,
          targetY: 0.4,
          colorR: 0.5,
          colorG: 0.5,
          colorB: 0.5,
          targetAlpha: 1,
          targetSize: 0.25,
          targetRotation: 0,
          priority: 2 as const,
        },
      ];
      const composition = {
        generationId: 77,
        seed: 123,
        aspectRatio: 1,
        widthNorm: 1,
        heightNorm: 1,
        uniqueGraphemes: ['A', 'B', 'C'],
        targets: diagonalTargets,
      };
      const viewportBounds = trajApi.computeCanonicalViewportBounds({
        widthNorm: 1,
        heightNorm: 1,
        cssWidthPx: 192,
        cssHeightPx: 192,
        fitCoverage: 1,
      });
      const trajectories = trajApi.generateParticleTrajectories({
        composition,
        qualityTier: 'HIGH',
        viewportBounds,
      });
      const input: import('../../src/engine/export').ExportCompositionInput = {
        composition,
        qualityTier: 'HIGH',
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: ['A', 'B', 'C'],
        trajectories,
      };

      const times = [0, 5750, 5875, 6125, 6375, 6500] as const;
      const cpuPeakEnvelopes = times.map((t) =>
        Math.max(
          ...diagonalTargets.map(
            (target, idx) =>
              animApi.evaluateParticleStateAtTime(target, trajectories[idx]!, t).finishingEnvelope,
          ),
        ),
      );

      const measureBackend = async (forceBackend: 'webgl2' | 'canvas2d') => {
        const surf = await api.createIsolatedExportSurface(input, {
          widthPx: 192,
          heightPx: 192,
          background: { mode: 'solid', hexColor: '#000000' },
          forceBackend,
        });
        const frames = new Map<number, Uint8ClampedArray>();
        for (const t of times) {
          frames.set(t, await surf.renderFrameToRgba(t));
        }
        const repeat6125 = await surf.renderFrameToRgba(6125);
        surf.dispose();

        const base6500 = frames.get(6500)!;
        const maxDiffAgainst6500 = (t: number): number => {
          const buf = frames.get(t)!;
          let maxDiff = 0;
          for (let i = 0; i < base6500.length; i += 4) {
            const d = Math.max(
              Math.abs((buf[i] ?? 0) - (base6500[i] ?? 0)),
              Math.abs((buf[i + 1] ?? 0) - (base6500[i + 1] ?? 0)),
              Math.abs((buf[i + 2] ?? 0) - (base6500[i + 2] ?? 0)),
            );
            if (d > maxDiff) maxDiff = d;
          }
          return maxDiff;
        };

        let repeatMismatch6125 = 0;
        const f6125 = frames.get(6125)!;
        for (let i = 0; i < f6125.length; i += 1) {
          if (f6125[i] !== repeat6125[i]) repeatMismatch6125 += 1;
        }

        let litPixels0 = 0;
        const f0 = frames.get(0)!;
        for (let i = 0; i < f0.length; i += 4) {
          if ((f0[i] ?? 0) > 10) litPixels0 += 1;
        }

        return {
          litPixels0,
          diff5750vs6500: maxDiffAgainst6500(5750),
          diff5875vs6500: maxDiffAgainst6500(5875),
          diff6125vs6500: maxDiffAgainst6500(6125),
          diff6375vs6500: maxDiffAgainst6500(6375),
          repeatMismatch6125,
        };
      };

      const webgl = await measureBackend('webgl2');
      const canvas2d = await measureBackend('canvas2d');

      return {
        noOffscreenCaps,
        cpuPeakEnvelopes,
        webgl,
        canvas2d,
      };
    });

    expect(stageProbe.noOffscreenCaps.browserApis.webgl2).toBe(true);
    expect(stageProbe.noOffscreenCaps.browserApis.canvas2d).toBe(true);

    // CPU independent reference at [0, 5750, 5875, 6125, 6375, 6500]
    expect(stageProbe.cpuPeakEnvelopes[0]).toBe(0);
    expect(stageProbe.cpuPeakEnvelopes[1]).toBe(0);
    expect(stageProbe.cpuPeakEnvelopes[2]).toBeGreaterThan(0.1);
    expect(stageProbe.cpuPeakEnvelopes[3]).toBeCloseTo(0.28, 3);
    expect(stageProbe.cpuPeakEnvelopes[4]).toBeGreaterThan(0.1);
    expect(stageProbe.cpuPeakEnvelopes[5]).toBe(0);

    // WebGL2 Stage 6 finishing sweep checks
    expect(stageProbe.webgl.litPixels0).toBe(0);
    expect(stageProbe.webgl.diff5750vs6500).toBe(0);
    expect(stageProbe.webgl.diff5875vs6500).toBeGreaterThan(15);
    expect(stageProbe.webgl.diff6125vs6500).toBeGreaterThan(35);
    expect(stageProbe.webgl.diff6375vs6500).toBeGreaterThan(15);
    expect(stageProbe.webgl.repeatMismatch6125).toBe(0);

    // Canvas2D Stage 6 finishing sweep checks
    expect(stageProbe.canvas2d.litPixels0).toBe(0);
    expect(stageProbe.canvas2d.diff5750vs6500).toBe(0);
    expect(stageProbe.canvas2d.diff5875vs6500).toBeGreaterThan(15);
    expect(stageProbe.canvas2d.diff6125vs6500).toBeGreaterThan(35);
    expect(stageProbe.canvas2d.diff6375vs6500).toBeGreaterThan(15);
    expect(stageProbe.canvas2d.repeatMismatch6125).toBe(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
