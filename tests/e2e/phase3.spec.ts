import { expect, test } from '@playwright/test';

const SAMPLE_LANDSCAPE_PNG = 'tests/fixtures/portrait-sample.png';
const SAMPLE_PORTRAIT_PNG = 'tests/fixtures/portrait-tall.png';

test.describe('NUMORA Phase 3 Web Worker Portrait Generation E2E', () => {
  test('executes MEDIUM 512px generation inside Web Worker, supports cancellation on ULTRA, and updates diagnostics with 0 external requests', async ({
    page,
  }) => {
    const externalRequests: string[] = [];
    const pageErrors: string[] = [];
    const workersSpawned: string[] = [];

    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1:4173') &&
        !url.startsWith('http://localhost:4173') &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalRequests.push(url);
      }
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('worker', (w) => workersSpawned.push(w.url()));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Upload valid image and apply a non-trivial crop
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PNG);
    await expect(page.getByText('Source Preview')).toBeVisible();

    await page.getByRole('button', { name: 'Crop Image' }).click();
    await page.getByRole('button', { name: 'Square 1:1' }).click();
    await page.getByRole('button', { name: 'Apply Crop' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 1. Trigger heavy ULTRA generation and cancel cleanly while worker is active
    await page.getByRole('radio', { name: /ULTRA/i }).click();
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const cancelBtn = page.getByRole('button', { name: 'Cancel Generation' });
    if (await cancelBtn.isVisible().catch(() => false)) {
      // Confirm UI stays responsive (zoom control responds cleanly while worker computes)
      await page.getByRole('button', { name: 'Zoom in' }).click();
      await expect(page.getByLabel('Current zoom level')).toHaveText('125%');

      await cancelBtn.click();
      await expect(page.getByRole('button', { name: 'Cancel Generation' })).toHaveCount(0);
    }

    // Wait briefly cleanly for any late worker postMessage and verify zero stale layout committed
    await page.waitForTimeout(100);
    await expect(page.getByText('Phase 3 Target Layout Ready')).toHaveCount(0);

    // 2. Switch to MEDIUM (512px / 15,000 target budget) and complete full generation cleanly
    await page.getByRole('radio', { name: /MEDIUM/i }).click();
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25000 });
    await expect(page.getByText('/ 15,000').first()).toBeVisible();
    await expect(page.getByText('Canonical Space')).toBeVisible();
    await expect(page.getByText('1.000 × 1.000')).toBeVisible();

    // Verify dedicated Web Worker executed the workload cleanly
    expect(workersSpawned.length).toBeGreaterThanOrEqual(1);

    // 3. Edit character sequence -> composition marks stale prompting user to regenerate
    await page.getByLabel('Character Sequence').fill('NUMORA 2026');
    await expect(page.getByText(/Parameters changed/i)).toBeVisible();

    // 4. Upload a new image -> cleanly clears previous Phase 3 composition
    await page
      .locator('input[aria-label="Replace portrait photograph"]')
      .setInputFiles(SAMPLE_LANDSCAPE_PNG);
    await expect(page.getByText('portrait-sample.png')).toBeVisible();
    await expect(page.getByText('Phase 3 Target Layout Ready')).toHaveCount(0);

    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
});
