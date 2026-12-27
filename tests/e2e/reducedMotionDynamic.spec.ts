import { expect, test } from '@playwright/test';

const SAMPLE = 'tests/fixtures/portrait-sample.png';

test('dynamic prefers-reduced-motion reacts without losing complete portrait', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles(SAMPLE);
  await page.waitForTimeout(300);
  await page.getByLabel('Toolbar quality tier').selectOption('MEDIUM');
  await page.getByRole('button', { name: 'Generate Portrait' }).click();

  const canvas = page.getByTestId('portrait-webgl-canvas');
  await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
  await expect(canvas).toHaveAttribute('data-reduced-motion', 'false');
  await expect(page.getByRole('button', { name: 'Skip to final portrait' })).toHaveCount(0);

  // Start active playback.
  await page.getByRole('button', { name: 'Restart playback' }).click();
  await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible();
  await page.waitForTimeout(120);

  // Enable reduced motion while PLAYING.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(canvas).toHaveAttribute('data-reduced-motion', 'true');
  await expect(page.getByRole('button', { name: 'Skip to final portrait' })).toBeVisible();

  // Pause under reduced motion; complete portrait remains accessible.
  await page.getByRole('button', { name: 'Pause animation' }).click();
  await expect(page.getByRole('button', { name: 'Play animation' })).toBeVisible();

  // Disable reduced motion while PAUSED; restore only policy-permitted glow.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(canvas).toHaveAttribute('data-reduced-motion', 'false');
  await expect(page.getByRole('button', { name: 'Skip to final portrait' })).toHaveCount(0);

  // Reduced motion can still jump to complete result; Final remains available when re-enabled.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Skip to final portrait' }).click();
  await expect(page.getByTestId('animation-time-readout')).toHaveText('6.50s / 6.50s');
  await expect(canvas).toHaveAttribute('data-instance-count', /[1-9]\d*/);
});
