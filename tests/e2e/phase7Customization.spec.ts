import { expect, test } from '@playwright/test';

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function getCanvasInstanceCount(page: import('@playwright/test').Page): Promise<number> {
  return page
    .getByTestId('portrait-webgl-canvas')
    .evaluate((el) => Number((el as HTMLCanvasElement).dataset.instanceCount ?? '0'));
}

async function readDownloadText(download: import('@playwright/test').Download): Promise<string> {
  const stream = await download.createReadStream();
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) {
    chunks.push(
      typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk),
    );
  }
  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

test.describe('NUMORA Phase 7 Customization, Typography, Self-Hosted Fonts & JSON Config E2E', () => {
  test('exercises all Phase 7 controls, self-hosted fonts, debounced live update, multi-script, atomic config export/import, and deterministic seed lock', async ({
    page,
  }) => {
    const externalRequests: string[] = [];
    const loadedLocalFonts: string[] = [];
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('/fonts/') && url.endsWith('.woff2')) {
        loadedLocalFonts.push(url);
      }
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

    await page.addInitScript(() => {
      const w = window as unknown as {
        numoraTexStats?: { created: number; deleted: number; live: number };
      };
      w.numoraTexStats = { created: 0, deleted: 0, live: 0 };
      const origCreate = WebGL2RenderingContext.prototype.createTexture;
      const origDelete = WebGL2RenderingContext.prototype.deleteTexture;
      WebGL2RenderingContext.prototype.createTexture = function (...args) {
        w.numoraTexStats!.created += 1;
        w.numoraTexStats!.live += 1;
        return origCreate.apply(this, args);
      };
      WebGL2RenderingContext.prototype.deleteTexture = function (...args) {
        if (args[0]) {
          w.numoraTexStats!.deleted += 1;
          w.numoraTexStats!.live = Math.max(0, w.numoraTexStats!.live - 1);
        }
        return origDelete.apply(this, args);
      };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // 1. Upload photograph and generate initial baseline portrait (LOW for snappy E2E turnaround)
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
    await expect(page.getByText('Source Preview')).toBeVisible();
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    await expect(canvas).not.toHaveAttribute('data-rendered-generation-id', '', { timeout: 25000 });
    const initialCount = await getCanvasInstanceCount(page);
    const initialShot = await canvas.screenshot();
    expect(initialCount).toBeGreaterThan(200);

    // 2. Enable Live Auto-Update (Debounced) & switch fonts repeatedly -> local WOFF2 + zero GPU texture leak
    const liveSwitch = page.getByRole('switch', { name: /Live Auto-Update/i });
    await liveSwitch.click();
    await expect(liveSwitch).toHaveAttribute('aria-checked', 'true');

    const fontSelect = page.getByLabel('System Font Family');
    const rendererNote = page.getByTestId('generation-renderer-status');
    let prevGenId = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
    for (const label of [
      'Editorial Serif',
      'Technical Mono',
      'Grotesk Display',
      'System Sans (Inter)',
    ]) {
      await fontSelect.selectOption({ label });
      await expect(rendererNote).toContainText('Parameters changed');
      await expect
        .poll(
          async () => {
            const id = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
            const status = await canvas.getAttribute('data-pipeline-status');
            return status === 'ACTIVE' && id !== '' && Number(id) > Number(prevGenId);
          },
          { timeout: 25000 },
        )
        .toBe(true);
      await expect(rendererNote).toContainText('WebGL2 GPU glyph renderer active', {
        timeout: 25000,
      });
      prevGenId = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
    }
    const fontShot = await canvas.screenshot();
    expect(loadedLocalFonts.length).toBeGreaterThan(0);

    // Switch cleanly to Technical Mono via debounced live update -> pixels & glyphs visibly differ
    await fontSelect.selectOption({ label: 'Technical Mono' });
    await expect(rendererNote).toContainText('Parameters changed');
    await expect
      .poll(
        async () => {
          const id = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
          const status = await canvas.getAttribute('data-pipeline-status');
          return status === 'ACTIVE' && id !== '' && Number(id) > Number(prevGenId);
        },
        { timeout: 25000 },
      )
      .toBe(true);
    await expect(rendererNote).toContainText('WebGL2 GPU glyph renderer active', {
      timeout: 25000,
    });
    prevGenId = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
    const monoShot = await canvas.screenshot();
    expect(bytesEqual(monoShot, fontShot)).toBe(false);
    expect(bytesEqual(monoShot, initialShot)).toBe(false);

    const texStatsAfterFonts = await page.evaluate(
      () =>
        (
          window as unknown as {
            numoraTexStats?: { created: number; deleted: number; live: number };
          }
        ).numoraTexStats!,
    );
    expect(texStatsAfterFonts.created).toBeGreaterThanOrEqual(4);
    expect(texStatsAfterFonts.deleted).toBeGreaterThanOrEqual(3);
    // Live textures = atlasTexture + sourceTexture + CF-04B residualTexture (zero leak).
    expect(texStatsAfterFonts.live).toBeLessThanOrEqual(3);

    // 3. Toggle Live Auto-Update OFF temporarily to batch multi-control changes cleanly, then back ON
    await liveSwitch.click();
    await expect(liveSwitch).toHaveAttribute('aria-checked', 'false');
    await page.getByLabel('Min Glyph Size numeric value').fill('0.012');
    await page.getByLabel('Max Glyph Size numeric value').fill('0.026');
    await page.getByLabel('Spacing Factor numeric value').fill('1.65');
    await page.getByLabel('Edge Alignment Strength numeric value').fill('0');
    await page.getByLabel('Subject Focus Bias numeric value').fill('0.45');
    await page.getByLabel('Color Vibrance numeric value').fill('1.4');
    await page.getByLabel('Shadow Ink Floor numeric value').fill('0.2');
    await page.getByRole('button', { name: 'Regenerate Portrait' }).click();
    await expect(canvas).not.toHaveAttribute('data-rendered-generation-id', prevGenId, {
      timeout: 25000,
    });
    await expect(rendererNote).toContainText('WebGL2 GPU glyph renderer active', {
      timeout: 25000,
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    prevGenId = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
    const tunedCount = await getCanvasInstanceCount(page);
    const tunedShot = await canvas.screenshot();
    expect(tunedCount).toBeLessThan(initialCount);
    expect(bytesEqual(tunedShot, monoShot)).toBe(false);

    // 4. Multi-script + emoji + combining mark + Preserve Word Spaces check
    await liveSwitch.click();
    await expect(liveSwitch).toHaveAttribute('aria-checked', 'true');
    await fontSelect.selectOption({ label: 'Devanagari Sans (Noto)' });
    await page.getByLabel('Character Sequence').fill('नमस्ते   NUMORA\nПРИВЕТ 🎨');
    await page.getByRole('switch', { name: /Preserve Word Spaces/i }).click();
    await expect(canvas).not.toHaveAttribute('data-rendered-generation-id', prevGenId, {
      timeout: 25000,
    });
    await expect(rendererNote).toContainText('WebGL2 GPU glyph renderer active', {
      timeout: 25000,
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    prevGenId = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
    const countWithSpaces = await getCanvasInstanceCount(page);
    expect(countWithSpaces).toBeGreaterThan(50);

    // 5. Lock deterministic seed & export JSON config (verify download contents, no image/ObjectURL)
    const seedInput = page.getByLabel('Seed', { exact: true });
    const lockCheckbox = page.getByLabel('Lock seed', { exact: true });
    if (!(await lockCheckbox.isChecked())) {
      await lockCheckbox.check();
    }
    await seedInput.fill('77421');
    await page.getByRole('button', { name: 'Regenerate Portrait' }).click();
    await expect(canvas).not.toHaveAttribute('data-rendered-generation-id', prevGenId, {
      timeout: 25000,
    });
    await expect(rendererNote).toContainText('WebGL2 GPU glyph renderer active', {
      timeout: 25000,
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    prevGenId = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
    const lockedCount = await getCanvasInstanceCount(page);
    const lockedShot = await canvas.screenshot();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Typography Config' }).click();
    const download = await downloadPromise;
    const exportedJsonText = await readDownloadText(download);
    const exportedObj = JSON.parse(exportedJsonText) as Record<string, unknown>;
    expect(exportedObj.schemaVersion).toBe(1);
    expect(exportedObj.seed).toBe(77421);
    expect(exportedObj.seedLocked).toBe(true);
    expect(exportedJsonText.includes('objectUrl')).toBe(false);
    expect(exportedJsonText.includes('image')).toBe(false);

    // 6. Attempt invalid JSON import -> explicit alert error & existing config preserved cleanly
    const importInput = page.getByLabel('Import typography configuration JSON');
    const invalidJsonText = JSON.stringify({
      ...exportedObj,
      schemaVersion: 99,
      spacingFactor: 0.2,
    });
    await importInput.evaluate((el, text) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], 'invalid.json', { type: 'application/json' }));
      const input = el as HTMLInputElement;
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, invalidJsonText);
    await expect(page.getByTestId('phase7-import-error')).toContainText('Unsupported schema');
    await expect(seedInput).toHaveValue('77421');

    // 7. Randomize & change settings, then re-import valid config -> exact seeded output restored!
    await page.getByRole('button', { name: 'Randomize Seed' }).click();
    await page.getByLabel('Spacing Factor numeric value').fill('1.1');
    await page.getByRole('button', { name: 'Regenerate Portrait' }).click();
    await expect(canvas).not.toHaveAttribute('data-rendered-generation-id', prevGenId, {
      timeout: 25000,
    });
    await expect(rendererNote).toContainText('WebGL2 GPU glyph renderer active', {
      timeout: 25000,
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    prevGenId = (await canvas.getAttribute('data-rendered-generation-id')) ?? '';
    expect(await getCanvasInstanceCount(page)).not.toBe(lockedCount);

    await importInput.evaluate((el, text) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], 'valid.json', { type: 'application/json' }));
      const input = el as HTMLInputElement;
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, exportedJsonText);
    await expect(page.getByTestId('phase7-config-notice')).toContainText('Imported validated');
    await expect(seedInput).toHaveValue('77421');
    await expect(canvas).not.toHaveAttribute('data-rendered-generation-id', prevGenId, {
      timeout: 25000,
    });
    await expect(rendererNote).toContainText('WebGL2 GPU glyph renderer active', {
      timeout: 25000,
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    expect(await getCanvasInstanceCount(page)).toBe(lockedCount);
    const restoredShot = await canvas.screenshot();
    expect(bytesEqual(restoredShot, lockedShot)).toBe(true);

    // Zero external network requests, console errors, or uncaught page errors
    expect(externalRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
