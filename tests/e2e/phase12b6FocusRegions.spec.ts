import { expect, test } from '@playwright/test';

test('Phase 12B-6: interactive focus regions create, edit, prioritize, remove, reset, and clear on crop', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('request', (req) => {
    const u = req.url();
    if (
      !u.startsWith('http://127.0.0.1') &&
      !u.startsWith('http://localhost') &&
      !u.startsWith('blob:') &&
      !u.startsWith('data:')
    ) {
      externalRequests.push(u);
    }
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  // Load fixture image via real upload input to show Source + Focus Regions panels.
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles('tests/fixtures/portrait-tall.png');
  await expect(page.getByText('Source Preview')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Focus Regions' })).toBeVisible({
    timeout: 15_000,
  });

  // Add a focus region via "+ Add Focus" button.
  await page.getByRole('button', { name: '+ Add Focus' }).click();
  await expect(page.getByTestId('focus-region-overlay-1')).toBeVisible();
  await expect(page.getByText('1/8')).toBeVisible();

  // Switch priority from High -> Low -> Medium.
  await page.getByRole('button', { name: 'Low', exact: true }).click();
  await expect(page.getByRole('button', { name: /#1 · Low/i })).toBeVisible();
  await page.getByRole('button', { name: 'Medium', exact: true }).click();
  await expect(page.getByRole('button', { name: /#1 · Medium/i })).toBeVisible();

  // Keyboard nudge moves the region cleanly.
  const overlay1 = page.getByTestId('focus-region-overlay-1');
  const boxBefore = await overlay1.boundingBox();
  await overlay1.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  const boxAfter = await overlay1.boundingBox();
  expect(boxAfter!.x).toBeGreaterThan(boxBefore!.x);

  // Add second region by clicking the surface.
  await page.getByTestId('focus-region-surface').click({ position: { x: 40, y: 40 } });
  await expect(page.getByText('2/8')).toBeVisible();

  // Remove selected region leaves 1/8.
  await page.getByRole('button', { name: 'Remove Region' }).click();
  await expect(page.getByText('1/8')).toBeVisible();

  // Crop Editor warns and applying crop resets active focus regions.
  await page.getByRole('button', { name: 'Crop Image' }).click();
  await expect(page.getByText(/Applying a crop clears active focus regions/i)).toBeVisible();
  await page.getByRole('button', { name: 'Apply Crop' }).click();
  await expect(page.getByText('0/8')).toBeVisible();

  // Add again and Reset All clears cleanly.
  await page.getByRole('button', { name: '+ Add Focus' }).click();
  await expect(page.getByText('1/8')).toBeVisible();
  await page.getByRole('button', { name: 'Reset All' }).click();
  await expect(page.getByText('0/8')).toBeVisible();

  // Add high-priority region and generate portrait through real Web Worker pipeline.
  await page.getByRole('button', { name: '+ Add Focus' }).click();
  await page.getByRole('button', { name: /Generate Portrait/i }).click();
  await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25_000 });

  expect(externalRequests).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
