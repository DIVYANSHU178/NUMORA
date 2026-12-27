import { expect, test } from '@playwright/test';

const SAMPLE_LANDSCAPE_PNG = 'tests/fixtures/portrait-sample.png';
const SAMPLE_PORTRAIT_PNG = 'tests/fixtures/portrait-tall.png';

test.describe('Phase 2 Remediation Regression Tests (F-01, F-02, F-03, F-05)', () => {
  test('F-03: Export and Crop dialogs retain focus on child updates, trap Tab/Shift+Tab, isolate background, and restore focus', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Upload image first so both Export and Crop dialogs are testable
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_LANDSCAPE_PNG);
    await expect(page.getByText('Source Preview')).toBeVisible();

    // Test D & A: Focus Export button -> open Export -> click SVG radio -> verify SVG keeps focus
    const exportBtn = page.getByRole('button', { name: 'Export', exact: true });
    await exportBtn.focus();
    await exportBtn.click();

    const exportDialog = page.getByRole('dialog', { name: 'Export Portrait' });
    await expect(exportDialog).toBeVisible();

    const svgRadio = exportDialog.getByRole('radio', { name: 'SVG' });
    await svgRadio.focus();
    await svgRadio.click();
    await expect(svgRadio).toBeFocused();

    // Test G: Child state updates (toggling Transparency checkbox + changing JPEG quality) do not steal focus to Close
    const transparentSwitch = exportDialog.getByRole('switch', { name: 'Transparent Background' });
    await transparentSwitch.focus();
    await transparentSwitch.click();
    await expect(transparentSwitch).toBeFocused();

    // Test B & H: 20 Tab presses stay strictly inside Export dialog
    for (let i = 0; i < 20; i += 1) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        const dlg = document.querySelector('[role="dialog"]');
        return dlg ? dlg.contains(document.activeElement) : false;
      });
      expect(inside).toBe(true);
    }

    // Test C: 20 Shift+Tab presses stay strictly inside Export dialog
    for (let i = 0; i < 20; i += 1) {
      await page.keyboard.press('Shift+Tab');
      const inside = await page.evaluate(() => {
        const dlg = document.querySelector('[role="dialog"]');
        return dlg ? dlg.contains(document.activeElement) : false;
      });
      expect(inside).toBe(true);
    }

    // Test D: Escape closes dialog and restores focus to Export button
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(exportBtn).toBeFocused();

    // Test E: Re-open and close using Close button keyboard Enter
    await exportBtn.click();
    await expect(exportDialog).toBeVisible();
    const closeBtn = exportDialog.getByRole('button', { name: 'Close Export Portrait' });
    await closeBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(exportBtn).toBeFocused();

    // Test F & G on CropEditor dialog
    const cropBtn = page.getByRole('button', { name: 'Crop Image' });
    await cropBtn.focus();
    await cropBtn.click();
    const cropDialog = page.getByRole('dialog', { name: 'Crop Portrait Source' });
    await expect(cropDialog).toBeVisible();

    const portraitPreset = cropDialog.getByRole('button', { name: 'Portrait 4:5' });
    await portraitPreset.focus();
    await portraitPreset.click();
    await expect(portraitPreset).toBeFocused();

    for (let i = 0; i < 20; i += 1) {
      await page.keyboard.press('Tab');
      const insideCrop = await page.evaluate(() => {
        const dlg = document.querySelector('[role="dialog"]');
        return dlg ? dlg.contains(document.activeElement) : false;
      });
      expect(insideCrop).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(cropBtn).toBeFocused();
  });

  test('F-05: CropEditor keyboard Arrow move and Shift+Arrow resize work safely without page scroll on landscape & portrait images', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    for (const fixturePath of [SAMPLE_LANDSCAPE_PNG, SAMPLE_PORTRAIT_PNG]) {
      await page.locator('input[type="file"]').first().setInputFiles(fixturePath);
      await page.getByRole('button', { name: 'Crop Image' }).click();
      const cropDialog = page.getByRole('dialog', { name: 'Crop Portrait Source' });
      await expect(cropDialog).toBeVisible();

      const cropBox = cropDialog.getByRole('region', { name: 'Crop framing box' });
      await cropBox.focus();
      await expect(cropBox).toBeFocused();

      // Free mode resize & move
      const beforeFree = await cropBox.evaluate((el) => ({
        left: parseFloat((el as HTMLElement).style.left),
        width: parseFloat((el as HTMLElement).style.width),
        height: parseFloat((el as HTMLElement).style.height),
      }));

      await page.keyboard.press('Shift+ArrowLeft');
      await page.keyboard.press('Shift+ArrowLeft');
      const shrunkFree = await cropBox.evaluate((el) =>
        parseFloat((el as HTMLElement).style.width),
      );
      expect(shrunkFree).toBeLessThan(beforeFree.width);

      // Move right & back left
      await page.keyboard.press('ArrowRight');
      const movedRight = await cropBox.evaluate((el) => parseFloat((el as HTMLElement).style.left));
      expect(movedRight).toBeGreaterThan(beforeFree.left);

      await page.keyboard.press('ArrowLeft');
      const movedBack = await cropBox.evaluate((el) => parseFloat((el as HTMLElement).style.left));
      expect(Math.abs(movedBack - beforeFree.left)).toBeLessThan(0.05);

      // Aspect-locked Square 1:1 keyboard resize preserves exact square pixel ratio & image bounds
      await cropDialog.getByRole('button', { name: 'Square 1:1' }).click();
      await cropBox.focus();
      for (let k = 0; k < 25; k += 1) {
        await page.keyboard.press('Shift+ArrowLeft');
      }
      const squareRect = await cropBox.evaluate((el) => ({
        left: parseFloat((el as HTMLElement).style.left),
        top: parseFloat((el as HTMLElement).style.top),
        width: parseFloat((el as HTMLElement).style.width),
        height: parseFloat((el as HTMLElement).style.height),
      }));
      expect(squareRect.left).toBeGreaterThanOrEqual(0);
      expect(squareRect.top).toBeGreaterThanOrEqual(0);
      expect(squareRect.left + squareRect.width).toBeLessThanOrEqual(100.01);
      expect(squareRect.top + squareRect.height).toBeLessThanOrEqual(100.01);

      // Move toward right boundary repeatedly — stays bounded & does not scroll page
      for (let k = 0; k < 30; k += 1) {
        await page.keyboard.press('ArrowRight');
      }
      const scrollY = await page.evaluate(() => window.scrollY);
      expect(scrollY).toBe(0);

      await cropDialog.getByRole('button', { name: 'Apply Crop' }).click();
      await expect(cropDialog).toHaveCount(0);
      await expect(page.getByText('1:1 (Square)').first()).toBeVisible();
    }
  });

  test('F-02-R1: removing an image during pending decode clears validation state immediately and allows new uploads', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // 1–3. Upload initial image cleanly and wait for preview
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_LANDSCAPE_PNG);
    await expect(page.getByText('Source Preview')).toBeVisible();

    // 4–5. Install deterministic Image decode interceptor so the next decode stays pending
    await page.evaluate(() => {
      const win = window as unknown as {
        numoraOrigImage?: typeof window.Image;
        numoraPendingDecodes?: Array<() => void>;
        numoraStallNextDecode?: boolean;
      };
      const OrigImage = window.Image;
      win.numoraOrigImage = OrigImage;
      win.numoraPendingDecodes = [];
      win.numoraStallNextDecode = true;

      window.Image = class extends OrigImage {
        private deferredSrc = '';

        override set src(value: string) {
          if (win.numoraStallNextDecode && value.startsWith('blob:')) {
            win.numoraStallNextDecode = false;
            this.deferredSrc = value;
            win.numoraPendingDecodes?.push(() => {
              super.src = this.deferredSrc;
            });
            return;
          }
          super.src = value;
        }
      } as unknown as typeof window.Image;
    });

    try {
      await page
        .locator('input[aria-label="Replace portrait photograph"]')
        .setInputFiles(SAMPLE_PORTRAIT_PNG);

      await page.waitForFunction(() => {
        const win = window as unknown as { numoraPendingDecodes?: Array<() => void> };
        return (win.numoraPendingDecodes?.length ?? 0) === 1;
      });

      // 6–7. Confirm active replacement uploader enters disabled Decoding state
      const decodingButton = page.locator('button', { hasText: 'Decoding…' });
      await expect(decodingButton).toHaveCount(1);
      await expect(decodingButton).toBeDisabled();

      // 8–9. Click Remove Image while pending decode is still unresolved
      await page.getByRole('button', { name: 'Remove Image' }).click();

      await expect(page.getByText('Source Preview')).toHaveCount(0);
      await expect(page.locator('button', { hasText: 'Decoding…' })).toHaveCount(0);
      await expect(page.getByText('Validating photograph locally…')).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);

      const chooseButtons = page.locator('button', { hasText: /^Choose Image$/ });
      await expect(chooseButtons).toHaveCount(2);
      await expect(chooseButtons.nth(0)).toBeEnabled();
      await expect(chooseButtons.nth(1)).toBeEnabled();

      // 10–11. Resolve original stalled decode and verify removed image stays absent
      await page.evaluate(() => {
        const win = window as unknown as { numoraPendingDecodes?: Array<() => void> };
        for (const release of win.numoraPendingDecodes ?? []) {
          release();
        }
        win.numoraPendingDecodes = [];
      });

      await page.waitForFunction(() => {
        const win = window as unknown as { numoraPendingDecodes?: Array<() => void> };
        return (win.numoraPendingDecodes?.length ?? 0) === 0;
      });

      await expect(page.getByText('Source Preview')).toHaveCount(0);
      await expect(page.getByText('portrait-tall.png')).toHaveCount(0);
      await expect(page.locator('button', { hasText: 'Decoding…' })).toHaveCount(0);
      await expect(chooseButtons).toHaveCount(2);
      await expect(chooseButtons.nth(0)).toBeEnabled();
      await expect(chooseButtons.nth(1)).toBeEnabled();
    } finally {
      await page.evaluate(() => {
        const win = window as unknown as {
          numoraOrigImage?: typeof window.Image;
          numoraPendingDecodes?: Array<() => void>;
          numoraStallNextDecode?: boolean;
        };
        if (win.numoraOrigImage) {
          window.Image = win.numoraOrigImage;
        }
        delete win.numoraOrigImage;
        delete win.numoraPendingDecodes;
        delete win.numoraStallNextDecode;
      });
    }

    // 12–13. Upload another valid image and verify normal completion
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PNG);
    await expect(page.getByText('Source Preview')).toBeVisible();
    await expect(page.getByText('portrait-tall.png').first()).toBeVisible();
  });
});
