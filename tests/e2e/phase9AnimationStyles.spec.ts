import { expect, test, type Page } from '@playwright/test';
import { build as viteBuild } from 'vite';
import path from 'node:path';

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';

const ALL_STYLES = [
  { id: 'PARTICLE_ASSEMBLY', label: 'Particle Assembly' },
  { id: 'DIGITAL_RAIN', label: 'Digital Rain' },
  { id: 'SPIRAL_FORMATION', label: 'Spiral Formation' },
  { id: 'EXPLOSION_CONVERGENCE', label: 'Explosion Convergence' },
  { id: 'SEQUENTIAL_DRAWING', label: 'Sequential Drawing' },
  { id: 'WAVE_FORMATION', label: 'Wave Formation' },
] as const;

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function byteDifferenceRatio(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.byteLength, b.byteLength);
  if (len === 0) return 0;
  let diff = Math.abs(a.byteLength - b.byteLength);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) diff += 1;
  }
  return diff / Math.max(a.byteLength, b.byteLength);
}

async function setupPortrait(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
  await expect(page.getByText('Source Preview')).toBeVisible();
  await page.getByLabel('Toolbar quality tier').selectOption('LOW');
  await page.getByRole('button', { name: 'Generate Portrait' }).click();
  await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25_000 });
  const canvas = page.getByTestId('portrait-webgl-canvas');
  await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 15_000 });
  return canvas;
}

async function compileExportBundleIife(): Promise<string> {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.resolve(process.cwd(), 'src/engine/export/index.ts'),
        name: 'NumoraExportP9',
        formats: ['iife'],
        fileName: () => 'export-p9.iife.js',
      },
    },
  });
  const firstOutput = Array.isArray(result) ? result[0] : result;
  if (!firstOutput || !('output' in firstOutput)) {
    throw new Error('Failed to bundle export pipeline for Phase 9 E2E.');
  }
  const chunk = firstOutput.output.find((item) => item.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') {
    throw new Error('Export bundle produced no chunk.');
  }
  return chunk.code;
}

test.describe('NUMORA Phase 9 Advanced Animation Styles E2E', () => {
  test('switches all 6 styles without regeneration, produces distinct mid-flight visuals, identical completed output, live playback switching, and style-aware animated export', async ({
    page,
  }) => {
    test.setTimeout(150_000);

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

    const canvas = await setupPortrait(page);
    const radiogroup = page.getByRole('radiogroup', { name: 'Animation style' });
    await expect(radiogroup).toBeVisible();

    // Default style is Particle Assembly
    const defaultRadio = radiogroup.locator('button[data-animation-style="PARTICLE_ASSEMBLY"]');
    await expect(defaultRadio).toHaveAttribute('aria-checked', 'true');
    await expect(defaultRadio).toContainText('Default');

    const readout = page.getByTestId('animation-time-readout');
    const stageBadge = page.getByTestId('animation-stage-badge');
    const scrubber = page.getByLabel('Animation timeline scrubber');

    await expect(readout).toHaveText('6.50s / 6.50s');
    const baselineCompleted = await canvas.screenshot();

    const midFlightBytesByStyle: Uint8Array[] = [];

    // Verify completed output parity and distinct mid-flight trajectories across all 6 styles without portrait regeneration
    for (const style of ALL_STYLES) {
      const radio = radiogroup.locator(`button[data-animation-style="${style.id}"]`);
      await radio.click();
      await expect(radio).toHaveAttribute('aria-checked', 'true');

      // Assert no regeneration / stale banner occurred
      await expect(page.getByText('Generating…')).toHaveCount(0);
      await expect(page.getByText('Settings Edited')).toHaveCount(0);
      await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible();

      // Verify exact completed parity at 6.50s
      await scrubber.fill('6500');
      await expect(readout).toHaveText('6.50s / 6.50s');
      await expect(stageBadge).toHaveText('Completed');
      await page.waitForTimeout(100);
      const completedShot = await canvas.screenshot();
      expect(bytesEqual(completedShot, baselineCompleted)).toBe(true);

      // Verify mid-flight motion at 1.80s differs from completed portrait and across styles
      await scrubber.fill('1800');
      await expect(readout).toHaveText('1.80s / 6.50s');
      await expect(stageBadge).toHaveText('Inward Flight');
      await page.waitForTimeout(100);
      const midShot = await canvas.screenshot();
      expect(bytesEqual(midShot, baselineCompleted)).toBe(false);
      midFlightBytesByStyle.push(midShot);
    }

    // Confirm pairwise distinct mid-flight visuals across all 6 styles
    for (let i = 0; i < midFlightBytesByStyle.length; i += 1) {
      for (let j = i + 1; j < midFlightBytesByStyle.length; j += 1) {
        const diff = byteDifferenceRatio(midFlightBytesByStyle[i]!, midFlightBytesByStyle[j]!);
        expect(diff).toBeGreaterThan(0.01);
      }
    }

    // Keyboard navigation across style selector
    await defaultRadio.focus();
    await page.keyboard.press('ArrowRight');
    const rainRadio = radiogroup.locator('button[data-animation-style="DIGITAL_RAIN"]');
    await expect(rainRadio).toHaveAttribute('aria-checked', 'true');

    // Live style switching during active playback preserves PLAYING without stopping or duplicating playback
    await scrubber.fill('500');
    await page.getByRole('button', { name: 'Play animation' }).click();
    await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible();
    await radiogroup.locator('button[data-animation-style="SPIRAL_FORMATION"]').click();
    await page.waitForTimeout(250);
    await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible();
    await page.getByRole('button', { name: 'Pause animation' }).click();
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeVisible();

    // Replay with selected style
    await page.getByRole('button', { name: 'Restart playback' }).click();
    await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible();
    await page.getByRole('button', { name: 'Pause animation' }).click();

    // Mobile responsive selector visibility without horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Typography & Settings', exact: true }).click();
    await expect(page.getByRole('radiogroup', { name: 'Animation style' })).toBeVisible();
    const overflowPx = await page.evaluate(() => {
      return document.documentElement.scrollWidth - window.innerWidth;
    });
    expect(overflowPx).toBeLessThanOrEqual(2);

    // Restore desktop and verify Export UI shows active style + real coordinator differentiates animated style output
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exportDialog = page.getByRole('dialog', { name: 'Export Portrait' });
    await expect(exportDialog).toBeVisible();
    await exportDialog.getByRole('radio', { name: 'GIF' }).click();
    await expect(exportDialog.getByText(/Spiral Formation timeline/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(exportDialog).toHaveCount(0);

    // Verify real ExportCoordinator honors animationStyle in animated GIF output while keeping PNG identical
    const bundleCode = await compileExportBundleIife();
    await page.addScriptTag({ content: bundleCode });
    const exportComparison = await page.evaluate(async () => {
      interface GlobalExportP9 {
        NumoraExportP9: {
          createExportCoordinator: (opts?: Record<string, unknown>) => {
            startExport: (
              req: Record<string, unknown>,
              comp: Record<string, unknown>,
            ) => Promise<{ blob: Blob; byteSize: number }>;
            dispose: () => void;
          };
        };
      }
      const { createExportCoordinator } = (window as unknown as GlobalExportP9).NumoraExportP9;
      const uniqueGraphemes = ['N', 'U', 'M', 'O', 'R', 'A'];
      const targets = Array.from({ length: 18 }, (_, i) => ({
        id: i,
        char: uniqueGraphemes[i % 6]!,
        glyphIndex: i % 6,
        targetX: -0.25 + (i % 6) * 0.1,
        targetY: -0.2 + Math.floor(i / 6) * 0.2,
        colorR: 0.9,
        colorG: 0.6,
        colorB: 0.4,
        targetAlpha: 0.95,
        targetSize: 0.06,
        targetRotation: 0,
        priority: i % 3,
      }));
      const baseComposition = {
        composition: {
          generationId: 101,
          seed: 424242,
          aspectRatio: 1,
          widthNorm: 1,
          heightNorm: 1,
          uniqueGraphemes,
          targets,
        },
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes,
        qualityTier: 'LOW',
      };
      const coord = createExportCoordinator();
      try {
        const pngA = await coord.startExport(
          {
            format: 'PNG',
            widthPx: 160,
            heightPx: 160,
            background: { mode: 'solid', hexColor: '#0A0B0E' },
            animated: false,
            filename: 'p9-png-a',
          },
          { ...baseComposition, animationStyle: 'PARTICLE_ASSEMBLY' },
        );
        const pngB = await coord.startExport(
          {
            format: 'PNG',
            widthPx: 160,
            heightPx: 160,
            background: { mode: 'solid', hexColor: '#0A0B0E' },
            animated: false,
            filename: 'p9-png-b',
          },
          { ...baseComposition, animationStyle: 'DIGITAL_RAIN' },
        );
        const gifA = await coord.startExport(
          {
            format: 'GIF',
            widthPx: 120,
            heightPx: 120,
            background: { mode: 'solid', hexColor: '#0A0B0E' },
            animated: true,
            filename: 'p9-gif-a',
            formatOptions: { gif: { fps: 10, maxColors: 64 } },
          },
          { ...baseComposition, animationStyle: 'PARTICLE_ASSEMBLY' },
        );
        const gifB = await coord.startExport(
          {
            format: 'GIF',
            widthPx: 120,
            heightPx: 120,
            background: { mode: 'solid', hexColor: '#0A0B0E' },
            animated: true,
            filename: 'p9-gif-b',
            formatOptions: { gif: { fps: 10, maxColors: 64 } },
          },
          { ...baseComposition, animationStyle: 'DIGITAL_RAIN' },
        );
        const [pngBufA, pngBufB, gifBufA, gifBufB] = await Promise.all([
          pngA.blob.arrayBuffer(),
          pngB.blob.arrayBuffer(),
          gifA.blob.arrayBuffer(),
          gifB.blob.arrayBuffer(),
        ]);
        const sameBytes = (x: ArrayBuffer, y: ArrayBuffer) => {
          const ax = new Uint8Array(x);
          const ay = new Uint8Array(y);
          if (ax.length !== ay.length) return false;
          for (let k = 0; k < ax.length; k += 1) {
            if (ax[k] !== ay[k]) return false;
          }
          return true;
        };
        return {
          pngSame: sameBytes(pngBufA, pngBufB),
          gifSame: sameBytes(gifBufA, gifBufB),
          gifBytesA: gifBufA.byteLength,
          gifBytesB: gifBufB.byteLength,
        };
      } finally {
        coord.dispose();
      }
    });

    expect(exportComparison.pngSame).toBe(true);
    expect(exportComparison.gifSame).toBe(false);
    expect(exportComparison.gifBytesA).toBeGreaterThan(500);
    expect(exportComparison.gifBytesB).toBeGreaterThan(500);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
});
