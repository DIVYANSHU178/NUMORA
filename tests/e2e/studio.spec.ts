import { expect, test, type Locator, type Page } from '@playwright/test';

const SCREENSHOT_DIR =
  'C:\\Users\\Divya\\.gemini\\antigravity-cli\\brain\\ed681e9d-494b-48e8-a42d-f750ec754351\\scratch\\phase2-screenshots';

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';
const INVALID_TEXT_PATH = 'tests/fixtures/notes.txt';

async function uploadSamplePortrait(page: Page) {
  const fileInput: Locator = page.locator('input[type="file"]').first();
  await fileInput.setInputFiles(SAMPLE_PORTRAIT_PATH);
}

async function openMobileTabIfVisible(
  page: Page,
  label: 'Canvas' | 'Source & Crop' | 'Typography & Settings',
) {
  const navTab = page.getByRole('button', { name: label, exact: true });
  if (await navTab.isVisible()) {
    await navTab.click();
  }
}

test.describe('NUMORA Phase 2 Studio UI & Responsive Flows', () => {
  test('1–14: complete local-first studio workflow with zero external network requests', async ({
    page,
  }) => {
    const externalRequests: string[] = [];
    page.on('request', (request) => {
      const url = request.url();
      if (
        !url.startsWith('http://127.0.0.1:4173') &&
        !url.startsWith('http://localhost:4173') &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalRequests.push(url);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // 1. Studio renders cleanly with no empty crash and dark shell styling
    await expect(page).toHaveTitle(/NUMORA/);
    await expect(page.getByRole('heading', { level: 1, name: 'NUMORA' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Load a Portrait Photograph' })).toBeVisible();

    // 2. Empty canvas & disabled Generate Portrait + Playback gating before upload
    const generateBtn = page.getByRole('button', { name: 'Generate Portrait' });
    await expect(generateBtn).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Restart playback' })).toBeDisabled();
    await expect(page.getByText('0.00s / 6.50s')).toBeVisible();
    await expect(
      page.getByText('Upload a portrait photograph first to enable portrait generation.'),
    ).toBeVisible();

    // 3. Invalid non-image upload shows explicit error feedback
    await page.locator('input[type="file"]').first().setInputFiles(INVALID_TEXT_PATH);
    await expect(page.getByRole('alert').first()).toContainText(
      'Unsupported file extension ".txt"',
    );

    // 4. Valid local image upload works and shows preview + dimensions
    await uploadSamplePortrait(page);
    await expect(page.getByText('Source Preview')).toBeVisible();
    await expect(page.getByText('80 × 60').first()).toBeVisible();
    await expect(page.getByText('portrait-sample.png')).toBeVisible();

    // 5. Crop editor opens, allows Square 1:1 preset, Apply updates dimensions cleanly
    await page.getByRole('button', { name: 'Crop Image' }).click();
    await expect(page.getByRole('dialog', { name: 'Crop Portrait Source' })).toBeVisible();
    await page.getByRole('button', { name: 'Square 1:1' }).click();
    await page.getByRole('button', { name: 'Apply Crop' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('60 × 60 (Cropped)')).toBeVisible();

    // 6. Switching character source presets + custom Unicode input + count
    await page.getByRole('button', { name: 'Numbers', exact: true }).click();
    const sequenceBox = page.getByLabel('Character Sequence');
    await expect(sequenceBox).toHaveValue('0123456789');

    await page.getByRole('button', { name: 'Words', exact: true }).click();
    await expect(sequenceBox).toHaveValue('NUMORA PORTRAIT LIGHT');

    await sequenceBox.fill('DIVYANSHU 🎨');
    await expect(page.getByLabel('Character grapheme count')).toContainText('11 / 500');

    // 7. Font selector & weight adjustments update local type specimen
    await page.getByLabel('System Font Family').selectOption({ label: 'Editorial Serif' });
    await page.getByRole('button', { name: '700' }).click();
    await expect(page.getByText('Weight 700')).toBeVisible();

    // 8. Glyph min/max bounds & spacingFactor >= 1.0 enforcement
    const minGlyphNum = page.getByLabel('Min Glyph Size numeric value');
    const maxGlyphNum = page.getByLabel('Max Glyph Size numeric value');
    await maxGlyphNum.fill('0.015');
    await minGlyphNum.fill('0.025');
    await expect(maxGlyphNum).toHaveValue('0.025');

    const spacingNum = page.getByLabel('Spacing Factor numeric value');
    await spacingNum.fill('0.5');
    await expect(spacingNum).toHaveValue('1');

    // 9. Quality tier selector displays all 4 tiers & ULTRA caution notice
    await page.getByRole('radio', { name: /ULTRA/i }).click();
    await expect(page.getByRole('note')).toContainText('55,000 instanced glyphs');

    // 10. Color settings update canvas matte frame
    await page.getByRole('button', { name: 'Slate background #0D0F14' }).click();
    await expect(page.getByText('#0D0F14').first()).toBeVisible();

    // 11. Canvas zoom & Fit/Reset controls update zoom % readout cleanly
    await expect(page.getByLabel('Current zoom level')).toHaveText('100%');
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(page.getByLabel('Current zoom level')).toHaveText('125%');
    await page.getByRole('button', { name: 'Fit canvas to view' }).click();
    await expect(page.getByLabel('Current zoom level')).toHaveText('100%');

    // 12. Generate Portrait triggers Phase 3 worker + live Phase 4 WebGL2 GPU glyph rendering
    await expect(generateBtn).toBeEnabled();
    await generateBtn.click();
    await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25000 });
    await expect(
      page.getByText('WebGL2 GPU glyph renderer active via Contract C instancing.'),
    ).toBeVisible();
    await expect(page.getByTestId('portrait-webgl-canvas')).toBeVisible();

    // 13. Timeline & Playback controls unlock cleanly once portrait composition is active
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Restart playback' })).toBeEnabled();
    await expect(page.getByTestId('animation-time-readout')).toHaveText('6.50s / 6.50s');
    await expect(page.getByTestId('animation-stage-badge')).toHaveText('Completed');

    // 14. Export modal opens, allows format toggle, exports SVG cleanly, and Escape closes
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exportDialog = page.getByRole('dialog', { name: 'Export Portrait' });
    await expect(exportDialog).toBeVisible();
    await exportDialog.getByRole('radio', { name: 'SVG' }).click();
    await expect(exportDialog).toContainText('local encoders');
    await exportDialog.getByRole('button', { name: 'Export SVG' }).click();
    await expect(exportDialog.getByText('Export Ready — SVG')).toBeVisible({ timeout: 20000 });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 15. Removing image clears source cleanly back to empty state
    await page.getByRole('button', { name: 'Remove Image' }).click();
    await expect(page.getByRole('heading', { name: 'Load a Portrait Photograph' })).toBeVisible();
    await expect(generateBtn).toBeDisabled();

    expect(externalRequests).toEqual([]);
  });

  test('15: responsive layouts across desktop, laptop, tablet, and mobile have zero horizontal overflow', async ({
    page,
  }) => {
    const viewports = [
      { name: 'desktop-1440x900', width: 1440, height: 900 },
      { name: 'small-desktop-1024x768', width: 1024, height: 768 },
      { name: 'tablet-768x1024', width: 768, height: 1024 },
      { name: 'mobile-390x844', width: 390, height: 844 },
    ] as const;

    await page.goto('/');
    await uploadSamplePortrait(page);
    await expect(page.getByText('Source Preview')).toBeVisible();

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openMobileTabIfVisible(page, 'Canvas');
      await page.waitForTimeout(120);

      const overflowCheck = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(overflowCheck.scrollWidth).toBeLessThanOrEqual(overflowCheck.innerWidth);

      await page.screenshot({
        path: `${SCREENSHOT_DIR}\\${vp.name}.png`,
        fullPage: false,
      });

      if (vp.width < 1024) {
        await openMobileTabIfVisible(page, 'Source & Crop');
        const srcOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        );
        expect(srcOverflow).toBe(true);

        await openMobileTabIfVisible(page, 'Typography & Settings');
        const ctrlOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        );
        expect(ctrlOverflow).toBe(true);
      }
    }
  });
});
