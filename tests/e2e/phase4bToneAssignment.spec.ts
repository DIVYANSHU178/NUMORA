import { expect, test } from '@playwright/test';

async function waitForPortraitActive(page: import('@playwright/test').Page, prevGenId = '') {
  const canvas = page.getByTestId('portrait-webgl-canvas');
  await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
  await expect
    .poll(
      async () => {
        const genId = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
        const count = Number((await canvas.getAttribute('data-instance-count')) ?? '0');
        return genId !== '' && genId !== prevGenId && count > 200 ? genId : '';
      },
      { timeout: 25000 },
    )
    .not.toBe('');
  return (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
}

test('Phase 4B captures tone-aware Classic Studio at all four tiers', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('sample-portrait-classic-studio').first().click();

  let previousGenId = '';
  for (const tier of ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'] as const) {
    await page.getByLabel('Toolbar quality tier').selectOption(tier);
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    previousGenId = await waitForPortraitActive(page, previousGenId);
    await page.waitForTimeout(700);
    await page.getByTestId('portrait-webgl-canvas').screenshot({
      path: `docs/audits/portrait-fidelity/phase-4b/screenshots/classic-studio-${tier.toLowerCase()}-phase4b.png`,
      animations: 'disabled',
    });
  }

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
