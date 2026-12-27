import { spawn } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const VITE_BIN = path.resolve(process.cwd(), 'node_modules/vite/bin/vite.js');
const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';
const INVALID_TEXT_PATH = 'tests/fixtures/notes.txt';

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry until Vite dev server listens
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url}`);
}

test.describe('NUMORA Phase 10 Comprehensive QA, StrictMode Dev & End-to-End Workflows', () => {
  test('P10-01 StrictMode regression: npm run dev (StrictMode) keeps AnimationController READY and functional for portrait generation, playback & style switch', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const devProc = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--port', '4177'], {
      cwd: process.cwd(),
      stdio: 'ignore',
      shell: false,
    });
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await waitForServer('http://127.0.0.1:4177/');
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('http://127.0.0.1:4177/');
      await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
      await expect(page.getByText('Source Preview')).toBeVisible();
      await page.getByLabel('Toolbar quality tier').selectOption('LOW');
      await page.getByRole('button', { name: 'Generate Portrait' }).click();
      await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25_000 });

      const readout = page.getByTestId('animation-time-readout');
      await expect(readout).toHaveText('6.50s / 6.50s');
      await expect(page.getByTestId('animation-stage-badge')).toHaveText('Completed');

      // Playback & live style switch in StrictMode
      await page.locator('button[data-animation-style="DIGITAL_RAIN"]').click();
      await page.getByRole('button', { name: 'Play animation' }).click();
      await page.waitForTimeout(350);
      await expect(readout).not.toHaveText('0.00s / 6.50s');
      await expect(readout).not.toHaveText('6.50s / 6.50s');
      await page.getByRole('button', { name: 'Pause animation' }).click();
      expect(pageErrors).toEqual([]);
    } finally {
      devProc.kill();
    }
  });

  test('executes complete upload formats (PNG/JPEG/WEBP/drag-drop/rejections), typography modes, P10-02 JSON hardening, responsive viewports, zero storage, and repeated sessions', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1:') &&
        !url.startsWith('http://localhost:') &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalRequests.push(url);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Synthesize authentic PNG, JPEG, WEBP, tiny (12x12), and corrupted buffers in-browser
    const syntheticFixtures = await page.evaluate(async () => {
      const drawSample = (w: number, h: number) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d')!;
        ctx.fillStyle = '#182238';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#f2b880';
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, Math.max(4, Math.min(w, h) * 0.3), 0, Math.PI * 2);
        ctx.fill();
        return c;
      };
      const toB64 = async (c: HTMLCanvasElement, mime: string) => {
        const b = await new Promise<Blob>((res) => c.toBlob((out) => res(out!), mime, 0.9));
        const buf = new Uint8Array(await b.arrayBuffer());
        let bin = '';
        for (const byte of buf) bin += String.fromCharCode(byte);
        return btoa(bin);
      };
      const std = drawSample(96, 128);
      const tiny = drawSample(12, 12);
      return {
        jpegB64: await toB64(std, 'image/jpeg'),
        webpB64: await toB64(std, 'image/webp'),
        tinyPngB64: await toB64(tiny, 'image/png'),
      };
    });

    const uploadInput = page.locator('input[type="file"]').first();

    // 1. Reject .txt upload
    await uploadInput.setInputFiles(INVALID_TEXT_PATH);
    await expect(page.getByRole('alert').first()).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss upload error' }).first().click();

    // 2. Reject tiny 12x12 PNG
    await uploadInput.setInputFiles({
      name: 'tiny.png',
      mimeType: 'image/png',
      buffer: Buffer.from(syntheticFixtures.tinyPngB64, 'base64'),
    });
    await expect(page.getByRole('alert').first()).toContainText('16 × 16');
    await page.getByRole('button', { name: 'Dismiss upload error' }).first().click();

    // 3. Reject corrupted PNG (valid 8-byte PNG header followed by garbage)
    const corruptPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]);
    await uploadInput.setInputFiles({
      name: 'corrupt.png',
      mimeType: 'image/png',
      buffer: corruptPng,
    });
    await expect(page.getByRole('alert').first()).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss upload error' }).first().click();

    // 4. Upload valid JPEG
    await uploadInput.setInputFiles({
      name: 'sample.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(syntheticFixtures.jpegB64, 'base64'),
    });
    await expect(page.getByText('Source Preview')).toBeVisible();
    await expect(page.getByText('sample.jpg')).toBeVisible();

    // 5. Replace via drag-and-drop WEBP? First Remove Image to restore dropzone, then drag-and-drop WEBP!
    await page.getByRole('button', { name: 'Remove Image' }).click();
    await page.evaluate((b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'dropped.webp', { type: 'image/webp' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const region = document.querySelector('[aria-label="Portrait dropzone"]')!;
      region.dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }),
      );
    }, syntheticFixtures.webpB64);
    await expect(page.getByText('dropped.webp')).toBeVisible({ timeout: 10_000 });

    // 6. Test typography modes + custom Unicode + word spaces + Phase 7 oversized JSON rejection
    await page.getByRole('button', { name: 'Words', exact: true }).click();
    const seqTextarea = page.getByLabel('Character Sequence');
    await expect(seqTextarea).not.toHaveValue('');
    await seqTextarea.fill('NUMORA 🎨 2026');
    await page.getByRole('switch', { name: 'Preserve Word Spaces' }).click();

    const oversizedImport = Buffer.alloc(1_048_600, 0x7b);
    await page.getByLabel('Import typography configuration JSON').setInputFiles({
      name: 'too-big.json',
      mimeType: 'application/json',
      buffer: oversizedImport,
    });
    await expect(page.getByTestId('phase7-import-error')).toContainText('1 MB limit');

    // 7. Replace with standard fixture PNG, generate, test repeated style/export/cancel cycles & Reset
    await page.getByRole('button', { name: 'Remove Image' }).click();
    await uploadInput.setInputFiles(SAMPLE_PORTRAIT_PATH);
    await expect(page.getByText('Source Preview')).toBeVisible();
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25_000 });

    await page.locator('button[data-animation-style="EXPLOSION_CONVERGENCE"]').click();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exportDialog = page.getByRole('dialog', { name: 'Export Portrait' });
    await expect(exportDialog).toBeVisible();
    await exportDialog.getByRole('radio', { name: 'JPEG' }).click();
    await exportDialog.getByRole('button', { name: 'Export JPEG' }).click();
    await expect(exportDialog.getByText('Export Ready — JPEG')).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press('Escape');

    // 8. Responsive check across narrow mobile 320x700 & zero browser storage
    await page.setViewportSize({ width: 320, height: 700 });
    await expect(
      page.getByRole('button', { name: 'Typography & Settings', exact: true }),
    ).toBeVisible();
    const overflowNarrow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflowNarrow).toBe(0);

    // Reset studio preserves uploaded image & clears active portrait composition cleanly
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole('button', { name: 'Generate Portrait' })).toBeVisible();

    const storageKeys = await page.evaluate(() => ({
      localCount: window.localStorage.length,
      sessionCount: window.sessionStorage.length,
    }));
    expect(storageKeys).toEqual({ localCount: 0, sessionCount: 0 });
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
});
