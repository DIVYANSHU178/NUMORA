import path from 'node:path';
import { expect, test } from '@playwright/test';

const PORTRAIT_PHOTO = path.resolve(process.cwd(), 'demo/IMG_20260915_115916053_HDR.jpg');
const NO_FACE_PHOTO = path.resolve(process.cwd(), 'demo/IMG_20260915_150253971_HDR.jpg');

test('Phase 12B-8: local face detection detects real portrait face, distinguishes no-face & unavailable, coexists with manual focus, invalidates on crop, and makes 0 external requests', async ({
  page,
}) => {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      !url.startsWith('http://127.0.0.1') &&
      !url.startsWith('http://localhost') &&
      !url.startsWith('blob:') &&
      !url.startsWith('data:')
    ) {
      externalRequests.push(url);
    }
  });

  await page.goto('/studio');
  await page.getByLabel('Upload portrait photograph').first().setInputFiles(PORTRAIT_PHOTO);
  await expect(page.getByTestId('detect-faces-button')).toBeVisible({ timeout: 15000 });

  // Run REAL local Pico facefinder detection inside the Web Worker!
  await page.getByTestId('detect-faces-button').click();
  await expect(page.getByTestId('face-detection-results')).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('detected-face-overlay-1')).toBeVisible();
  await expect(page.getByText('1 Face')).toBeVisible();

  // Manual focus region creation still works and does not overwrite detected face overlay!
  const surface = page.getByTestId('focus-region-surface');
  await surface.scrollIntoViewIfNeeded();
  const box = await surface.boundingBox();
  expect(box).not.toBeNull();
  await surface.click({ position: { x: box!.width * 0.72, y: box!.height * 0.72 } });
  await expect(page.getByTestId('focus-region-overlay-1')).toBeVisible();
  await expect(page.getByTestId('detected-face-overlay-1')).toBeVisible();

  // Generate portrait on LOW tier for crisp E2E speed and verify responsive completion.
  await page.getByRole('button', { name: 'LOW' }).click();
  await page
    .getByRole('button', { name: /Generate Portrait/i })
    .first()
    .click();
  await expect(page.getByRole('button', { name: /Regenerate Portrait/i }).first()).toBeVisible({
    timeout: 30000,
  });

  // Toggle face prioritization off hides overlay and marks portrait stale for regeneration.
  const toggle = page.getByRole('switch', { name: /Face Prioritization/i });
  await toggle.click();
  await expect(page.getByTestId('detected-face-overlay-1')).toBeHidden();
  await toggle.click();
  await expect(page.getByTestId('detected-face-overlay-1')).toBeVisible();

  // Applying a crop clears both manual focus regions and detected faces so no stale boxes remain.
  await page.getByRole('button', { name: 'Crop Image' }).click();
  await expect(
    page.getByText(/Applying a crop clears active focus regions and detected faces/i),
  ).toBeVisible();
  await page.getByRole('button', { name: '1:1' }).click();
  await page.getByRole('button', { name: 'Apply Crop' }).click();
  await expect(page.getByTestId('detected-face-overlay-1')).toBeHidden();
  await expect(page.getByTestId('focus-region-overlay-1')).toBeHidden();

  // Upload a real landscape photograph with no faces -> distinct "No Faces" state!
  await page.getByLabel('Replace portrait photograph').setInputFiles(NO_FACE_PHOTO);
  await expect(page.getByTestId('detect-faces-button')).toBeVisible({ timeout: 15000 });
  await page.getByTestId('detect-faces-button').click();
  await expect(page.getByTestId('face-detection-status')).toContainText(/No faces detected/i, {
    timeout: 20000,
  });

  expect(externalRequests).toEqual([]);
});

test('Phase 12B-8: reports unavailable state distinctly when local model cannot load', async ({
  page,
}) => {
  await page.route('**/models/facefinder', (route) => route.abort('failed'));
  await page.goto('/studio');
  await page.getByLabel('Upload portrait photograph').first().setInputFiles(PORTRAIT_PHOTO);
  await expect(page.getByTestId('detect-faces-button')).toBeVisible({ timeout: 15000 });

  await page.getByTestId('detect-faces-button').click();
  await expect(page.getByTestId('face-detection-status')).toContainText(
    /unavailable|failed to load|failed to fetch/i,
    { timeout: 15000 },
  );
  await expect(page.getByText('Unavailable', { exact: true })).toBeVisible();
});
