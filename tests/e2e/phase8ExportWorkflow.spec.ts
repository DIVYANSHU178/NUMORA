import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';

test.describe('NUMORA Phase 8.5 Complete Export UI Workflow E2E', () => {
  test('exercises preview, all available formats, downloads, 64MP guard, cancellation, error recovery, and responsive layouts', async ({
    page,
  }) => {
    test.setTimeout(180_000);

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

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
    await expect(page.getByText('Source Preview')).toBeVisible();

    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25_000 });

    const studioCanvas = page.getByTestId('portrait-webgl-canvas');
    await expect(studioCanvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', {
      timeout: 15_000,
    });

    const studioBefore = await studioCanvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return { width: c.width, height: c.height, status: c.getAttribute('data-pipeline-status') };
    });

    // Open Export from toolbar without resetting live portrait
    const exportBtn = page.getByRole('button', { name: 'Export', exact: true });
    await exportBtn.click();

    const exportDialog = page.getByRole('dialog', { name: 'Export Portrait' });
    await expect(exportDialog).toBeVisible();

    // Artwork preview renders completed typography portrait glyphs
    const exportPreviewCanvas = exportDialog.getByTestId('export-artwork-preview-canvas');
    await expect(exportPreviewCanvas).toBeVisible();
    const previewActivePixels = await exportPreviewCanvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const ctx = c.getContext('2d');
      if (!ctx) return 0;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if ((data[i] ?? 0) > 12 || (data[i + 1] ?? 0) > 12 || (data[i + 2] ?? 0) > 12) {
          count += 1;
        }
      }
      return count;
    });
    expect(previewActivePixels).toBeGreaterThan(20);

    // 1. Check 64MP memory disclosure + 8000x8000 rejection + safe snap recovery
    await exportDialog.getByRole('switch', { name: 'Lock Portrait Aspect Ratio' }).click();
    await exportDialog.getByLabel('Width (px)').fill('8000');
    await exportDialog.getByLabel('Height (px)').fill('8000');
    await expect(exportDialog.getByRole('alert')).toContainText('64.00 MP');
    await expect(exportDialog.getByRole('button', { name: 'Export PNG' })).toBeDisabled();
    await exportDialog.getByRole('button', { name: 'Apply Safe Resolution' }).click();
    await exportDialog.getByRole('switch', { name: 'Lock Portrait Aspect Ratio' }).click();

    // Select fast Preview resolution (1024px longest edge) & export PNG with Transparent Background
    await exportDialog.getByRole('button', { name: 'Preview', exact: true }).click();
    await exportDialog.getByRole('switch', { name: 'Transparent Background' }).click();
    await exportDialog.getByRole('button', { name: 'Export PNG' }).click();

    await expect(exportDialog.getByText('Export Ready — PNG')).toBeVisible({ timeout: 20_000 });
    const [pngDownload] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.getByRole('button', { name: 'Download PNG' }).click(),
    ]);
    expect(pngDownload.suggestedFilename()).toMatch(/\.png$/);

    // 2. JPEG export & download (verifying transparency hidden and solid background required)
    await exportDialog.getByRole('radio', { name: 'JPEG' }).click();
    await expect(exportDialog.getByText('Solid background required')).toBeVisible();
    await expect(exportDialog.getByRole('switch', { name: 'Transparent Background' })).toHaveCount(
      0,
    );
    await exportDialog.getByRole('button', { name: 'Export JPEG' }).click();
    await expect(exportDialog.getByText('Export Ready — JPEG')).toBeVisible({ timeout: 20_000 });
    const [jpegDownload] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.getByRole('button', { name: 'Download JPEG' }).click(),
    ]);
    expect(jpegDownload.suggestedFilename()).toMatch(/\.jpg$/);

    // 3. SVG vector export & download
    await exportDialog.getByRole('radio', { name: 'SVG' }).click();
    await expect(exportDialog.getByText('without embedded WOFF2 binaries')).toBeVisible();
    await exportDialog.getByRole('button', { name: 'Export SVG' }).click();
    await expect(exportDialog.getByText('Export Ready — SVG')).toBeVisible({ timeout: 20_000 });
    const [svgDownload] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.getByRole('button', { name: 'Download SVG' }).click(),
    ]);
    expect(svgDownload.suggestedFilename()).toMatch(/\.svg$/);
    const svgPath = await svgDownload.path();
    if (svgPath) {
      const svgText = await fs.readFile(svgPath, 'utf8');
      expect(svgText).toContain('<svg');
      expect(svgText).toContain('<text');
    }

    // 4. GIF export + UI controls (FPS/colors/solid) + cancellation check + completion download
    await exportDialog.getByRole('radio', { name: 'GIF' }).click();
    await exportDialog.getByRole('button', { name: 'Preview', exact: true }).click();
    await exportDialog.getByLabel('GIF Frame Rate', { exact: true }).selectOption('10');
    await exportDialog.getByLabel('Palette Colors').selectOption('64');
    await exportDialog.getByRole('switch', { name: 'Transparent Background' }).click();
    await exportDialog.getByRole('button', { name: 'Export GIF' }).click();
    await expect(exportDialog.getByRole('button', { name: 'Cancel Export' })).toBeVisible({
      timeout: 5_000,
    });
    await exportDialog.getByRole('button', { name: 'Cancel Export' }).click();
    await expect(
      exportDialog.getByText('Export cancelled cleanly. No partial output was saved.'),
    ).toBeVisible({ timeout: 10_000 });

    await exportDialog.getByRole('button', { name: 'Export GIF' }).click();
    await expect(exportDialog.getByText('Export Ready — GIF')).toBeVisible({ timeout: 60_000 });
    const [gifDownload] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.getByRole('button', { name: 'Download GIF' }).click(),
    ]);
    expect(gifDownload.suggestedFilename()).toMatch(/\.gif$/);

    // 5. WebM animated export & download
    await exportDialog.getByRole('radio', { name: 'WEBM' }).click();
    await exportDialog.getByRole('button', { name: 'Preview', exact: true }).click();
    await exportDialog.getByLabel('Video Frame Rate', { exact: true }).selectOption('15');
    await exportDialog.getByRole('button', { name: 'Export WEBM' }).click();
    await expect(exportDialog.getByText('Export Ready — WEBM')).toBeVisible({ timeout: 60_000 });
    const [webmDownload] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.getByRole('button', { name: 'Download WEBM' }).click(),
    ]);
    expect(webmDownload.suggestedFilename()).toMatch(/\.webm$/);

    // 6. MP4 export (or honest unavailable UI check if environment lacks H.264 WebCodecs)
    await exportDialog.getByRole('radio', { name: 'MP4' }).click();
    const exportMp4Btn = exportDialog.getByRole('button', { name: 'Export MP4' });
    if (await exportMp4Btn.isEnabled()) {
      await exportMp4Btn.click();
      await expect(exportDialog.getByText('Export Ready — MP4')).toBeVisible({ timeout: 45_000 });
      const [mp4Download] = await Promise.all([
        page.waitForEvent('download'),
        exportDialog.getByRole('button', { name: 'Download MP4' }).click(),
      ]);
      expect(mp4Download.suggestedFilename()).toMatch(/\.mp4$/);
    } else {
      await expect(exportDialog.getByText(/MP4 unavailable/i)).toBeVisible();
    }

    // 7. Responsive overflow checks with Export dialog open across desktop, laptop, tablet, mobile
    for (const vp of [
      { w: 1440, h: 900 },
      { w: 1024, h: 768 },
      { w: 768, h: 1024 },
      { w: 390, h: 844 },
    ]) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      const overflow = await page.evaluate(() => ({
        docScrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        dlgScrollW: document.querySelector('[role="dialog"]')?.scrollWidth ?? 0,
        dlgClientW: document.querySelector('[role="dialog"]')?.clientWidth ?? 0,
      }));
      expect(overflow.docScrollW).toBeLessThanOrEqual(overflow.innerW);
      expect(overflow.dlgScrollW).toBeLessThanOrEqual(overflow.dlgClientW + 1);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await exportDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Verify unsupported MP4 handling in a browser context without VideoEncoder
    await page.evaluate(() => {
      (window as unknown as { VideoEncoder?: unknown }).VideoEncoder = undefined;
    });
    await exportBtn.click();
    await exportDialog.getByRole('radio', { name: 'MP4' }).click();
    await expect(exportDialog.getByRole('button', { name: 'Export MP4' })).toBeDisabled();
    await expect(exportDialog.getByRole('button', { name: 'Use WebM Instead' })).toBeVisible();
    await exportDialog.getByRole('button', { name: 'Use WebM Instead' }).click();
    await expect(exportDialog.getByRole('radio', { name: 'WEBM' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await exportDialog.getByRole('button', { name: 'Close', exact: true }).click();

    const studioAfter = await studioCanvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return { width: c.width, height: c.height, status: c.getAttribute('data-pipeline-status') };
    });
    expect(studioAfter).toEqual(studioBefore);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
});
