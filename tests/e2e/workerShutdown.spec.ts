import { expect, test, type Worker } from '@playwright/test';

const SAMPLE = 'tests/fixtures/portrait-sample.png';

test('real Chromium worker: cancellation closes transferred ImageBitmap once', async ({ page }) => {
  let analysisWorker: Worker | null = null;
  let workerClosed = false;

  page.on('worker', (worker) => {
    if (!worker.url().includes('analysis.worker')) return;
    analysisWorker = worker;
    worker.on('close', () => {
      workerClosed = true;
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles(SAMPLE);
  await page.waitForTimeout(300);
  await page.getByLabel('Toolbar quality tier').selectOption('LOW');
  await page.getByRole('button', { name: 'Generate Portrait' }).click();
  await page.getByRole('button', { name: 'Cancel Generation' }).waitFor({ timeout: 10000 });
  await expect.poll(() => analysisWorker !== null, { timeout: 10000 }).toBe(true);
  await page.getByRole('button', { name: 'Cancel Generation' }).click();
  await expect(page.getByRole('button', { name: 'Cancel Generation' })).toHaveCount(0);

  const worker = analysisWorker as Worker | null;
  if (worker === null) throw new Error('analysis worker not observed');

  const explicitClose = await worker.evaluate(() => {
    const g = globalThis as unknown as {
      __numoraAnalysisRuntime?: { getBitmapCloseCount(): number };
    };
    return g.__numoraAnalysisRuntime?.getBitmapCloseCount() ?? -1;
  });

  expect(explicitClose).toBe(1);
  expect(workerClosed).toBe(false); // cancellation does not require termination; shutdown does.
});

test('real Chromium worker: Remove Image during analysis cancels and closes without stale completion', async ({
  page,
}) => {
  let analysisWorker: Worker | null = null;
  page.on('worker', (worker) => {
    if (!worker.url().includes('analysis.worker')) return;
    analysisWorker = worker;
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles(SAMPLE);
  await page.waitForTimeout(300);
  await page.getByLabel('Toolbar quality tier').selectOption('ULTRA');
  await page.getByRole('button', { name: 'Generate Portrait' }).click();
  await page.getByRole('button', { name: 'Cancel Generation' }).waitFor({ timeout: 10000 });
  await expect.poll(() => analysisWorker !== null, { timeout: 10000 }).toBe(true);

  await page.getByRole('button', { name: 'Remove Image' }).click();
  await expect(page.getByRole('heading', { name: 'Load a Portrait Photograph' })).toBeVisible();
  await page.waitForTimeout(150);

  const worker = analysisWorker as Worker | null;
  if (worker === null) throw new Error('analysis worker not observed');
  const explicitClose = await worker.evaluate(() => {
    const g = globalThis as unknown as {
      __numoraAnalysisRuntime?: { getBitmapCloseCount(): number };
    };
    return g.__numoraAnalysisRuntime?.getBitmapCloseCount() ?? -1;
  });
  expect(explicitClose).toBe(1);
  await expect(page.getByRole('button', { name: 'Play animation' })).toBeDisabled();
});
