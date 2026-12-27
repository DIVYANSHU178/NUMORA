import { expect, test } from '@playwright/test';

test('renders the NUMORA dark foundation shell', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/NUMORA/);
  await expect(page.getByRole('heading', { level: 1, name: 'NUMORA' })).toBeVisible();
});
