import { expect, test, type Page } from '@playwright/test';

test.setTimeout(60_000);

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

async function setupPortrait(page: Page, qualityTier: 'LOW' | 'MEDIUM' | 'HIGH' = 'LOW') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
  await expect(page.getByText('Source Preview')).toBeVisible();
  await page.getByLabel('Toolbar quality tier').selectOption(qualityTier);
  await page.getByRole('button', { name: 'Generate Portrait' }).click();
  await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 60000 });
  const canvas = page.getByTestId('portrait-webgl-canvas');
  await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 15000 });
  return canvas;
}

test.describe('NUMORA Phase 5 Particle Animation & Playback Timeline E2E', () => {
  test('renders curved particle assembly with real pixel motion, pause/resume, scrubbing, completion parity, resize, and unload cleanup', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalUrls: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1:') &&
        !url.startsWith('http://localhost:') &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalUrls.push(url);
      }
    });

    const canvas = await setupPortrait(page, 'LOW');
    const readout = page.getByTestId('animation-time-readout');
    const stageBadge = page.getByTestId('animation-stage-badge');
    const scrubber = page.getByLabel('Animation timeline scrubber');

    // Initial state after portrait generation settles cleanly at completed static composition (zero unrequested autoplay)
    await expect(readout).toHaveText('6.50s / 6.50s');
    await expect(stageBadge).toHaveText('Completed');
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Restart playback' })).toBeEnabled();

    const staticCompletedBytes = await canvas.screenshot();
    expect(staticCompletedBytes.byteLength).toBeGreaterThan(500);

    // Seek to t=0 via scrubber and confirm near-empty canvas vs completed portrait
    await scrubber.fill('0');
    await expect(readout).toHaveText('0.00s / 6.50s');
    const frameAtZeroBytes = await canvas.screenshot();
    expect(bytesEqual(frameAtZeroBytes, staticCompletedBytes)).toBe(false);

    // Seek to mid-flight t=1800ms (Inward Flight) and verify animated pixels differ from both t=0 and t=6500
    await scrubber.fill('1800');
    await expect(readout).toHaveText('1.80s / 6.50s');
    await expect(stageBadge).toHaveText('Inward Flight');
    const frameAt1800Bytes = await canvas.screenshot();
    expect(bytesEqual(frameAt1800Bytes, frameAtZeroBytes)).toBe(false);
    expect(bytesEqual(frameAt1800Bytes, staticCompletedBytes)).toBe(false);

    // Seek forward to t=4500ms (Detail Refinement) and verify visual change
    await scrubber.fill('4500');
    await expect(readout).toHaveText('4.50s / 6.50s');
    await expect(stageBadge).toHaveText('Detail Refinement');
    const frameAt4500Bytes = await canvas.screenshot();
    expect(bytesEqual(frameAt4500Bytes, frameAt1800Bytes)).toBe(false);

    // Restart & Play smoothly, capture progression, pause mid-flight, confirm freeze
    await page.getByLabel('Playback speed').selectOption('2');
    await page.getByRole('button', { name: 'Restart playback' }).click();
    await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible();

    await page.waitForTimeout(350);
    await page.getByRole('button', { name: 'Pause animation' }).click();
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeVisible();
    const pausedTimeText = await readout.textContent();
    expect(pausedTimeText).not.toBe('0.00s / 6.50s');
    expect(pausedTimeText).not.toBe('6.50s / 6.50s');

    const pausedShot1 = await canvas.screenshot();
    await page.waitForTimeout(250);
    await expect(readout).toHaveText(pausedTimeText!);
    const pausedShot2 = await canvas.screenshot();
    expect(bytesEqual(pausedShot1, pausedShot2)).toBe(true);

    // Resize viewport during active playback without losing timeline continuity
    await page.getByRole('button', { name: 'Play animation' }).click();
    await page.setViewportSize({ width: 1120, height: 760 });
    await page.waitForTimeout(200);
    await expect(readout).toHaveText('6.50s / 6.50s', { timeout: 10000 });
    await expect(stageBadge).toHaveText('Completed');

    // Return to original 1440x900 viewport and verify completed composition byte parity vs pre-playback static frame
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(150);
    const completedAfterPlaybackBytes = await canvas.screenshot();
    expect(bytesEqual(completedAfterPlaybackBytes, staticCompletedBytes)).toBe(true);

    // Remove image mid-playback -> verify immediate clean teardown & re-upload playback
    await page.getByLabel('Playback speed').selectOption('1');
    await page.getByRole('button', { name: 'Restart playback' }).click();
    await page.waitForTimeout(180);
    await page.getByRole('button', { name: 'Remove Image' }).click();
    await expect(page.getByRole('heading', { name: 'Load a Portrait Photograph' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeDisabled();
    await expect(readout).toHaveText('0.00s / 6.50s');

    // Re-upload and generate again -> Play works cleanly
    await setupPortrait(page, 'LOW');
    await page.getByLabel('Playback speed').selectOption('2');
    await page.getByRole('button', { name: 'Restart playback' }).click();
    await expect(readout).toHaveText('6.50s / 6.50s', { timeout: 10000 });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalUrls).toEqual([]);
  });

  test('suspends cleanly on WebGL context loss/restore during active playback and respects prefers-reduced-motion', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const canvas = await setupPortrait(page, 'LOW');
    const readout = page.getByTestId('animation-time-readout');

    // Reduced-motion preserves canonical 6.5s timeline and surfaces quick Final jump
    await expect(page.getByRole('button', { name: 'Skip to final portrait' })).toBeVisible();
    await page.getByLabel('Animation timeline scrubber').fill('2100');
    await expect(readout).toHaveText('2.10s / 6.50s');
    await page.getByRole('button', { name: 'Skip to final portrait' }).click();
    await expect(readout).toHaveText('6.50s / 6.50s');

    // Real WEBGL_lose_context during playback preserves position cleanly and restores to COMPLETED
    await page.getByLabel('Playback speed').selectOption('2');
    await page.getByRole('button', { name: 'Restart playback' }).click();
    await page.waitForTimeout(250);

    const hasLoseExt = await canvas.evaluate((el) => {
      const gl = (el as HTMLCanvasElement).getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_lose_context');
      if (!ext) {
        return false;
      }
      ext.loseContext();
      setTimeout(() => ext.restoreContext(), 250);
      return true;
    });

    if (hasLoseExt) {
      await expect(canvas).toHaveAttribute('data-pipeline-status', 'CONTEXT_LOST');
      await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 8000 });
      await expect(readout).toHaveText('6.50s / 6.50s', { timeout: 10000 });
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('P5-02 & P5-04: locks playback synchronously during regeneration/replacement, prevents GL overlap, and scrubs cleanly via keyboard', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.addInitScript(() => {
      const w = window as unknown as {
        numoraGlOps?: Array<{ op: string; t: number }>;
      };
      w.numoraGlOps = [];
      const proto = WebGL2RenderingContext.prototype;
      for (const name of [
        'texImage2D',
        'texSubImage2D',
        'bufferData',
        'bufferSubData',
        'drawElementsInstanced',
      ] as const) {
        const orig = proto[name] as (...args: unknown[]) => unknown;
        (proto as unknown as Record<string, (...args: unknown[]) => unknown>)[name] = function (
          this: WebGL2RenderingContext,
          ...args: unknown[]
        ) {
          w.numoraGlOps!.push({ op: name, t: performance.now() });
          return orig.apply(this, args);
        };
      }
    });

    const canvas = await setupPortrait(page, 'LOW');
    const readout = page.getByTestId('animation-time-readout');
    const scrubber = page.getByLabel('Animation timeline scrubber');

    // P5-04: Keyboard scrubbing moves playhead visibly across 100ms, 500ms, Home, and End steps
    await expect(scrubber).toBeEnabled({ timeout: 10000 });
    await scrubber.focus();
    await page.keyboard.press('Home');
    await expect(readout).toHaveText('0.00s / 6.50s');
    await page.keyboard.press('ArrowRight');
    await expect(readout).toHaveText('0.10s / 6.50s');
    await page.keyboard.press('ArrowRight');
    await expect(readout).toHaveText('0.20s / 6.50s');
    await page.keyboard.press('PageUp');
    await expect(readout).toHaveText('0.70s / 6.50s');
    await page.keyboard.press('ArrowLeft');
    await expect(readout).toHaveText('0.60s / 6.50s');
    await page.keyboard.press('PageDown');
    await expect(readout).toHaveText('0.10s / 6.50s');
    await page.keyboard.press('End');
    await expect(readout).toHaveText('6.50s / 6.50s');

    // P5-02: Start active playback, then click Regenerate Portrait under ULTRA tier
    await page.getByRole('button', { name: 'Play animation' }).click();
    await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible();
    await page.waitForTimeout(160);

    await page.getByLabel('Toolbar quality tier').selectOption('ULTRA');
    await page.evaluate(() => {
      const w = window as unknown as { numoraGlOps?: Array<{ op: string; t: number }> };
      w.numoraGlOps = [];
    });
    await page.getByRole('button', { name: 'Regenerate Portrait' }).click();

    // Immediately verify playback controls and scrubber lock cleanly
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Restart playback' })).toBeDisabled();
    await expect(page.getByLabel('Playback speed')).toBeDisabled();
    await expect(scrubber).toBeDisabled();

    // Wait for ULTRA regeneration + cooperative atlas & Contract C replacement to finish
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    await expect(page.getByRole('button', { name: 'Play animation' })).toBeEnabled({
      timeout: 10000,
    });
    await expect(readout).toHaveText('6.50s / 6.50s');

    // Playback itself triggers zero WebGL buffer or texture uploads
    await page.evaluate(() => {
      const w = window as unknown as { numoraGlOps?: Array<{ op: string; t: number }> };
      w.numoraGlOps = [];
    });
    await page.getByRole('button', { name: 'Play animation' }).click();
    await page.waitForTimeout(250);
    await page.getByRole('button', { name: 'Pause animation' }).click();

    const opsDuringPlayback = await page.evaluate(() => {
      const w = window as unknown as { numoraGlOps?: Array<{ op: string; t: number }> };
      return w.numoraGlOps ?? [];
    });
    expect(opsDuringPlayback.some((o) => o.op === 'drawElementsInstanced')).toBe(true);
    expect(
      opsDuringPlayback.filter((o) =>
        ['texImage2D', 'texSubImage2D', 'bufferData', 'bufferSubData'].includes(o.op),
      ),
    ).toEqual([]);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('P5-03: Canvas2D fallback caps live animated fillText draw calls at <= 2,500 on dense > 2,500 target portraits', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.addInitScript(() => {
      const w = window as unknown as {
        numoraFillCountsPerFrame?: number[];
        numoraCurFrameFillCount?: number;
      };
      w.numoraFillCountsPerFrame = [];
      w.numoraCurFrameFillCount = 0;
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        type: string,
        attrs?: unknown,
      ) {
        if (type === 'webgl2') {
          return null;
        }
        return origGetCtx.call(this, type, attrs as WebGLContextAttributes);
      } as typeof origGetCtx;

      const c2dProto = CanvasRenderingContext2D.prototype;
      const origFillRect = c2dProto.fillRect;
      const origFillText = c2dProto.fillText;
      c2dProto.fillRect = function (
        this: CanvasRenderingContext2D,
        ...args: Parameters<CanvasRenderingContext2D['fillRect']>
      ) {
        if (this.canvas?.dataset?.testid === 'portrait-webgl-canvas') {
          if ((w.numoraCurFrameFillCount ?? 0) > 0) {
            w.numoraFillCountsPerFrame!.push(w.numoraCurFrameFillCount!);
          }
          w.numoraCurFrameFillCount = 0;
        }
        return origFillRect.apply(this, args);
      };
      c2dProto.fillText = function (
        this: CanvasRenderingContext2D,
        ...args: Parameters<CanvasRenderingContext2D['fillText']>
      ) {
        if (this.canvas?.dataset?.testid === 'portrait-webgl-canvas') {
          w.numoraCurFrameFillCount = (w.numoraCurFrameFillCount ?? 0) + 1;
        }
        return origFillText.apply(this, args);
      };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
    await expect(page.getByText('Source Preview')).toBeVisible();
    await page.getByRole('slider', { name: 'Min Glyph Size' }).fill('0.004');
    await page.getByRole('slider', { name: 'Max Glyph Size' }).fill('0.008');
    await page.getByRole('slider', { name: 'Spacing Factor' }).fill('1');
    await page.getByLabel('Toolbar quality tier').selectOption('MEDIUM');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 60000 });

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toHaveAttribute('data-renderer-backend', 'canvas2d-fallback', {
      timeout: 60000,
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 15000 });

    const instanceCount = Number(await canvas.getAttribute('data-instance-count'));
    expect(instanceCount).toBeGreaterThan(2500);

    await page.evaluate(() => {
      const w = window as unknown as {
        numoraFillCountsPerFrame?: number[];
        numoraCurFrameFillCount?: number;
      };
      w.numoraFillCountsPerFrame = [];
      w.numoraCurFrameFillCount = 0;
    });

    await page.getByLabel('Animation timeline scrubber').focus();
    await page.keyboard.press('Home');
    await page.getByRole('button', { name: 'Play animation' }).click();
    await page.waitForTimeout(450);
    await page.getByRole('button', { name: 'Pause animation' }).click();

    const animatedFrameCounts = await page.evaluate(() => {
      const w = window as unknown as {
        numoraFillCountsPerFrame?: number[];
        numoraCurFrameFillCount?: number;
      };
      const out = [...(w.numoraFillCountsPerFrame ?? [])];
      if ((w.numoraCurFrameFillCount ?? 0) > 0) out.push(w.numoraCurFrameFillCount!);
      return out;
    });

    expect(animatedFrameCounts.length).toBeGreaterThan(0);
    for (const c of animatedFrameCounts) {
      expect(c).toBeLessThanOrEqual(2500);
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
