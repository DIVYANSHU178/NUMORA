import { expect, test } from '@playwright/test';

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';

const SAMPLES = [
  { id: 'classic-studio', label: 'Classic Studio', fileName: 'classic-studio.webp' },
  { id: 'dramatic-lighting', label: 'Dramatic Lighting', fileName: 'dramatic-lighting.webp' },
  { id: 'natural-portrait', label: 'Natural Portrait', fileName: 'natural-portrait.webp' },
  { id: 'artistic-colour', label: 'Artistic Colour', fileName: 'artistic-colour.webp' },
] as const;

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

test.describe('NUMORA Phase 11.3 Curated Local Demo Portraits & Sample Picker E2E', () => {
  test('generates real typography portraits for all 4 local WebP samples with zero external requests', async ({
    page,
  }) => {
    const externalRequests: string[] = [];
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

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
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Verify all 4 thumbnail images decode cleanly inside CanvasEmptyState
    const mainStage = page.locator('main');
    for (const sample of SAMPLES) {
      const btn = mainStage.getByTestId(`sample-portrait-${sample.id}`);
      await expect(btn).toBeVisible();
      await expect(btn).toHaveAttribute('aria-pressed', 'false');
      const imgLoaded = await btn
        .locator('img')
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
      expect(imgLoaded).toBe(true);
    }

    await page.getByLabel('Toolbar quality tier').selectOption('LOW');

    let prevGenId = '';
    for (const sample of SAMPLES) {
      const sampleBtn = page.getByTestId(`sample-portrait-${sample.id}`).first();
      await sampleBtn.click();

      await expect(page.getByText('Source Preview')).toBeVisible();
      await expect(page.getByText(sample.fileName)).toBeVisible();
      await expect(page.getByText('768 × 1024').first()).toBeVisible();
      await expect(page.getByTestId(`sample-portrait-${sample.id}`).first()).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      await page.getByRole('button', { name: 'Generate Portrait' }).click();
      prevGenId = await waitForPortraitActive(page, prevGenId);
      const shot = await page.getByTestId('portrait-webgl-canvas').screenshot();
      expect(shot.byteLength).toBeGreaterThan(5000);
    }

    expect(externalRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('covers keyboard navigation, crop, custom-vs-sample replacement, rapid selection, failed fetch recovery, and mobile viewport', async ({
    page,
  }) => {
    const externalRequests: string[] = [];
    const pageErrors: string[] = [];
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
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // 1. Keyboard navigation on empty stage sample picker (ArrowRight -> Enter)
    const stageClassic = page.locator('main').getByTestId('sample-portrait-classic-studio');
    await stageClassic.focus();
    await page.keyboard.press('ArrowRight');
    await expect(
      page.locator('main').getByTestId('sample-portrait-dramatic-lighting'),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByText('dramatic-lighting.webp')).toBeVisible();

    // 2. Reopen Crop after sample selection -> apply Square 1:1 -> generates cropped portrait
    await page.getByRole('button', { name: 'Crop Image' }).click();
    await expect(page.getByRole('dialog', { name: 'Crop Portrait Source' })).toBeVisible();
    await page.getByRole('button', { name: 'Square 1:1' }).click();
    await page.getByRole('button', { name: 'Apply Crop' }).click();
    await expect(page.getByText('768 × 768 (Cropped)')).toBeVisible();

    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await waitForPortraitActive(page);

    // 3. Replace sample with custom upload, then replace custom upload with sample
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
    await expect(page.getByText('portrait-sample.png')).toBeVisible();
    await expect(page.getByTestId('sample-portrait-dramatic-lighting').first()).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await page.getByTestId('sample-portrait-classic-studio').first().click();
    await expect(page.getByText('classic-studio.webp')).toBeVisible();
    await expect(page.getByTestId('sample-portrait-classic-studio').first()).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // 4. Rapid repeated selections settle cleanly on last selection
    await page.getByTestId('sample-portrait-dramatic-lighting').first().click();
    await page.getByTestId('sample-portrait-natural-portrait').first().click();
    await page.getByTestId('sample-portrait-artistic-colour').first().click();
    await expect(page.getByText('artistic-colour.webp')).toBeVisible();
    await expect(page.getByTestId('sample-portrait-artistic-colour').first()).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // 5. Failed sample load surfaces error cleanly and allows selecting healthy sample
    await page.route('**/samples/natural-portrait.webp', (route) =>
      route.fulfill({ status: 500, body: 'corrupted' }),
    );
    await page.getByTestId('sample-portrait-natural-portrait').first().click();
    await expect(page.getByRole('alert').first()).toContainText('Natural Portrait');
    await page.unroute('**/samples/natural-portrait.webp');

    // 6. Mobile viewport selection + portrait generation + zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const hasOverflowEmpty = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflowEmpty).toBe(false);

    await page.locator('main').getByTestId('sample-portrait-classic-studio').click();
    await expect(page.getByText('Source Preview')).toBeVisible();
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Typography & Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await page.getByRole('button', { name: 'Canvas', exact: true }).click();
    await waitForPortraitActive(page);
    const hasOverflowActive = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflowActive).toBe(false);

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('M7A: shows Source Preview CTA without auto-generation, preserves active portrait on same-sample re-click, switches cleanly, and supports keyboard CTA', async ({
    page,
  }) => {
    const sampleRequests: string[] = [];
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('/samples/') && url.endsWith('.webp')) {
        sampleRequests.push(url);
      }
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');

    // 1. Selecting a sample enters Source Preview with explicit CTA and does NOT auto-generate
    const classicBtn = page.locator('main').getByTestId('sample-portrait-classic-studio');
    await classicBtn.click();
    await expect(page.getByText('Source Preview')).toBeVisible();
    await expect(page.getByTestId('source-preview-ready-bar')).toBeVisible();
    const startCta = page.getByTestId('source-preview-generate-cta');
    await expect(startCta).toBeVisible();
    await expect(startCta).toBeEnabled();
    await expect(startCta).toHaveText('Start Generation');
    await expect(page.getByTestId('portrait-webgl-canvas')).toHaveCount(0);

    // 2. Keyboard activation (focus -> Enter) starts generation via the exact same requestGeneration flow
    await startCta.focus();
    await expect(startCta).toBeFocused();
    await page.keyboard.press('Enter');
    const classicGenId = await waitForPortraitActive(page);
    await expect(page.getByTestId('source-preview-ready-bar')).toHaveCount(0);

    // 3. Re-clicking the already active sample is a safe no-op: zero sample fetches, active portrait & genId preserved
    const requestsBeforeReclick = sampleRequests.length;
    await page.getByTestId('sample-portrait-classic-studio').first().click();
    await page.waitForTimeout(350);
    expect(sampleRequests.length).toBe(requestsBeforeReclick);
    await expect(page.getByTestId('portrait-webgl-canvas')).toHaveAttribute(
      'data-rendered-generation-id',
      classicGenId,
    );
    await expect(page.getByTestId('portrait-webgl-canvas')).toHaveAttribute(
      'data-pipeline-status',
      'ACTIVE',
    );
    await expect(page.getByTestId('source-preview-ready-bar')).toHaveCount(0);

    // 4. Switching to a different sample clears portrait back to Source Preview with Start Generation CTA
    await page.getByTestId('sample-portrait-dramatic-lighting').first().click();
    await expect(page.getByText('Source Preview')).toBeVisible();
    await expect(page.getByTestId('source-preview-ready-bar')).toBeVisible();
    await expect(page.getByTestId('portrait-webgl-canvas')).toHaveCount(0);
    await page.getByTestId('source-preview-generate-cta').click();
    const dramaticGenId = await waitForPortraitActive(page, classicGenId);
    expect(dramaticGenId).not.toBe(classicGenId);

    // 5. Clicking same sample during active generation does NOT interrupt or wipe it
    await page.getByLabel('Toolbar quality tier').selectOption('HIGH');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    const requestsBeforeDuringGen = sampleRequests.length;
    await page.getByTestId('sample-portrait-dramatic-lighting').first().click();
    const highGenId = await waitForPortraitActive(page, dramaticGenId);
    expect(highGenId).not.toBe(dramaticGenId);
    expect(sampleRequests.length).toBe(requestsBeforeDuringGen);

    // 6. Selecting a DIFFERENT sample during active generation cancels/switches to new Source Preview
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await page.getByTestId('sample-portrait-artistic-colour').first().click();
    await expect(page.getByText('Source Preview')).toBeVisible();
    await expect(page.getByText('artistic-colour.webp')).toBeVisible();
    await expect(page.getByTestId('source-preview-ready-bar')).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
