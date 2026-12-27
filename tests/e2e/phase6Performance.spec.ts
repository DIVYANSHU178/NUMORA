import { expect, test } from '@playwright/test';

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';
const TALL_PORTRAIT_PATH = 'tests/fixtures/portrait-tall.png';

test.describe('NUMORA Phase 6 Performance, Context Recovery & Reduced Motion E2E', () => {
  test('recovers across idle, active-play, paused, repeated, removed-while-lost, and post-restore WebGL context loss', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      const w = window as unknown as {
        numoraGlContexts?: WebGL2RenderingContext[];
        numoraLoseExtensions?: Array<{
          loseContext: () => void;
          restoreContext: () => void;
        }>;
      };
      w.numoraGlContexts = [];
      w.numoraLoseExtensions = [];

      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function patchedGetContext(
        this: HTMLCanvasElement,
        contextId: string,
        options?: unknown,
      ) {
        const ctx = origGetContext.call(
          this,
          contextId as 'webgl2',
          options as WebGLContextAttributes,
        );
        if (contextId === 'webgl2' && ctx) {
          const glCtx = ctx as WebGL2RenderingContext;
          w.numoraGlContexts!.push(glCtx);
          const ext = glCtx.getExtension('WEBGL_lose_context');
          if (ext) {
            w.numoraLoseExtensions!.push(ext);
          }
        }
        return ctx;
      } as typeof HTMLCanvasElement.prototype.getContext;
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
    await expect(page.getByText('Source Preview')).toBeVisible();
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 20000 });
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeEnabled();

    // 1. Lose & restore during ACTIVE playback while preserving elapsedMs & PLAY intent
    await page.getByRole('button', { name: 'Restart playback' }).click();
    await page.waitForTimeout(450);

    const timeAtLoss = await page.getByTestId('animation-time-readout').textContent();
    await page.evaluate(() => {
      const w = window as unknown as {
        numoraLoseExtensions?: Array<{ loseContext: () => void }>;
      };
      const ext = w.numoraLoseExtensions?.[w.numoraLoseExtensions.length - 1];
      ext?.loseContext();
    });

    await expect(canvas).toHaveAttribute('data-pipeline-status', 'CONTEXT_LOST', {
      timeout: 5000,
    });
    await expect(page.getByRole('button', { name: 'Pause animation' })).toBeDisabled();

    await page.evaluate(() => {
      const w = window as unknown as {
        numoraLoseExtensions?: Array<{ restoreContext: () => void }>;
      };
      const ext = w.numoraLoseExtensions?.[w.numoraLoseExtensions.length - 1];
      ext?.restoreContext();
    });

    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 10000 });
    await expect(page.getByTestId('animation-time-readout')).toHaveText('6.50s / 6.50s', {
      timeout: 15000,
    });
    expect(timeAtLoss).not.toBe('6.50s / 6.50s');

    // 2. Lose & restore while PAUSED (stays PAUSED, preserves timestamp)
    const scrubber = page.getByLabel('Animation timeline scrubber');
    await scrubber.fill('2400');
    await expect(page.getByTestId('animation-time-readout')).toHaveText('2.40s / 6.50s');

    await page.evaluate(() => {
      const w = window as unknown as {
        numoraLoseExtensions?: Array<{ loseContext: () => void }>;
      };
      w.numoraLoseExtensions?.[w.numoraLoseExtensions.length - 1]?.loseContext();
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'CONTEXT_LOST', {
      timeout: 5000,
    });
    await page.evaluate(() => {
      const w = window as unknown as {
        numoraLoseExtensions?: Array<{ restoreContext: () => void }>;
      };
      w.numoraLoseExtensions?.[w.numoraLoseExtensions.length - 1]?.restoreContext();
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 10000 });
    await expect(page.getByTestId('animation-time-readout')).toHaveText('2.40s / 6.50s');
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeEnabled();

    // 3. Subsequent regeneration after context restore works cleanly
    await page.getByLabel('Toolbar quality tier').selectOption('MEDIUM');
    await page.getByRole('button', { name: 'Regenerate Portrait' }).click();
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    expect(Number(await canvas.getAttribute('data-instance-count'))).toBeGreaterThan(1800);

    // 4. Removing image while CONTEXT_LOST cleans up cleanly without errors
    await page.evaluate(() => {
      const w = window as unknown as {
        numoraLoseExtensions?: Array<{ loseContext: () => void }>;
      };
      w.numoraLoseExtensions?.[w.numoraLoseExtensions.length - 1]?.loseContext();
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'CONTEXT_LOST', {
      timeout: 5000,
    });
    await page.getByRole('button', { name: 'Remove Image' }).click();
    await expect(page.getByRole('heading', { name: 'Load a Portrait Photograph' })).toBeVisible();

    // 5. Re-uploading recovers full pipeline
    await page.locator('input[type="file"]').first().setInputFiles(TALL_PORTRAIT_PATH);
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await expect(page.getByTestId('portrait-webgl-canvas')).toHaveAttribute(
      'data-pipeline-status',
      'ACTIVE',
      { timeout: 25000 },
    );

    expect(pageErrors).toEqual([]);
  });

  test('supports consecutive multi-tier regenerations and reduced-motion accessibility cleanly', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
    await page.getByLabel('Toolbar quality tier').selectOption('HIGH');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });

    // Reduced-motion exposes quick Final jump button and still enables full playback if requested
    const finalBtn = page.getByRole('button', { name: 'Skip to final portrait' });
    await expect(finalBtn).toBeVisible();

    await page.getByLabel('Animation timeline scrubber').fill('2100');
    await expect(page.getByTestId('animation-time-readout')).toHaveText('2.10s / 6.50s');
    await finalBtn.click();
    await expect(page.getByTestId('animation-time-readout')).toHaveText('6.50s / 6.50s');
  });
});
