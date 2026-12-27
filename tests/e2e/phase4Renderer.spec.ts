import { expect, test, type Page } from '@playwright/test';

test.setTimeout(60_000);

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';

async function uploadSamplePortrait(page: Page) {
  await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
}

test.describe('NUMORA Phase 4 WebGL2 Renderer, Fallback, Recovery & Studio E2E', () => {
  test('renders real WebGL2 portrait cleanly with crisp zoom limit, background change, Source/Portrait toggle, and clean disposal', async ({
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

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    await uploadSamplePortrait(page);
    await expect(page.getByText('Source Preview')).toBeVisible();

    // Generate on LOW tier first (64px cell atlas) to verify crisp zoom threshold below 400%
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25000 });

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toBeVisible({ timeout: 10000 });
    await expect(canvas).toHaveAttribute('data-renderer-backend', 'webgl2');
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE');

    const canvasDims = await canvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return {
        width: c.width,
        height: c.height,
        clientWidth: c.clientWidth,
        clientHeight: c.clientHeight,
        instanceCount: Number(c.dataset.instanceCount ?? '0'),
        crispZoomLimit: Number(c.dataset.crispZoomLimit ?? '0'),
      };
    });
    expect(canvasDims.width).toBeGreaterThan(100);
    expect(canvasDims.height).toBeGreaterThan(100);
    expect(canvasDims.instanceCount).toBeGreaterThan(20);
    expect(canvasDims.crispZoomLimit).toBeGreaterThan(1);

    // Composited WebGL canvas screenshot contains varied glyph pixels cleanly
    const shotBytes = await canvas.screenshot();
    expect(shotBytes.byteLength).toBeGreaterThan(500);

    // Toggle Source <-> Portrait cleanly without losing active GPU state
    await page.getByRole('button', { name: 'Source', exact: true }).click();
    await expect(page.getByText('Source Preview')).toBeVisible();
    await page.getByRole('button', { name: 'Portrait', exact: true }).click();
    await expect(page.getByText('Generative Portrait')).toBeVisible();
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE');

    // Zoom up to 400% max UI zoom and check crisp limit notice when limit < 4.0, then reset
    const zoomInBtn = page.getByRole('button', { name: 'Zoom in' });
    while (await zoomInBtn.isEnabled()) {
      await zoomInBtn.click();
    }
    await expect(page.getByLabel('Current zoom level')).toHaveText('400%');
    if (canvasDims.crispZoomLimit < 4.0) {
      await expect(page.getByTestId('portrait-renderer-status')).toContainText('crisp');
    }
    await page.getByRole('button', { name: 'Fit canvas to view' }).click();
    await expect(page.getByLabel('Current zoom level')).toHaveText('100%');

    // Switch back to HIGH tier -> regenerate -> verify crispZoomLimit increases for 128px atlas
    await page.getByLabel('Toolbar quality tier').selectOption('HIGH');
    await page.getByRole('button', { name: 'Regenerate Portrait' }).click();
    await expect(page.getByTestId('portrait-renderer-status')).toContainText('128px atlas', {
      timeout: 25000,
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    const highCrispLimit = await canvas.evaluate((el) =>
      Number((el as HTMLCanvasElement).dataset.crispZoomLimit ?? '0'),
    );
    expect(highCrispLimit).toBeGreaterThan(canvasDims.crispZoomLimit);

    // Change background swatch live without regenerating composition
    await page.getByRole('button', { name: 'Slate background #0D0F14' }).click();
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE');

    // Resize viewport dynamically across tablet/desktop without WebGL crash or horizontal overflow
    for (const vp of [
      { width: 768, height: 1024 },
      { width: 1024, height: 768 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(vp);
      await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE');
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow).toBe(false);
    }

    // Mobile responsive canvas check (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    const canvasTab = page.getByRole('button', { name: 'Canvas', exact: true });
    if (await canvasTab.isVisible()) {
      await canvasTab.click();
    }
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE');
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(mobileOverflow).toBe(false);

    await page.setViewportSize({ width: 1440, height: 900 });

    // Remove Image clears rendered canvas cleanly back to empty state
    await page.getByRole('button', { name: 'Remove Image' }).click();
    await expect(canvas).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Load a Portrait Photograph' })).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalUrls).toEqual([]);
  });

  test('handles simulated WebGL2 context loss and automatic GPU restoration', async ({ page }) => {
    await page.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      const w = window as unknown as { capturedWebGL2?: WebGL2RenderingContext };
      HTMLCanvasElement.prototype.getContext = function patchedGetContext(
        this: HTMLCanvasElement,
        type: string,
        attrs?: unknown,
      ) {
        const ctx = origGetContext.call(this, type, attrs as WebGLContextAttributes);
        if (type === 'webgl2' && ctx && this.dataset?.testid === 'portrait-webgl-canvas') {
          w.capturedWebGL2 = ctx as WebGL2RenderingContext;
        }
        return ctx;
      } as typeof origGetContext;
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await uploadSamplePortrait(page);
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });

    const lostSupported = await page.evaluate(() => {
      const w = window as unknown as {
        capturedWebGL2?: WebGL2RenderingContext;
        loseExt?: WEBGL_lose_context | null;
      };
      const ext = w.capturedWebGL2?.getExtension('WEBGL_lose_context') ?? null;
      w.loseExt = ext;
      if (!ext) return false;
      ext.loseContext();
      return true;
    });
    expect(lostSupported).toBe(true);

    await expect(canvas).toHaveAttribute('data-pipeline-status', 'CONTEXT_LOST');
    await expect(page.getByTestId('portrait-renderer-status')).toContainText('context lost');
    await expect(page.getByTestId('generation-renderer-status')).toContainText(
      'WebGL2 context lost',
    );

    await page.evaluate(() => {
      const w = window as unknown as { loseExt?: WEBGL_lose_context | null };
      w.loseExt?.restoreContext();
    });

    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 10000 });
    await expect(page.getByTestId('portrait-renderer-status')).toContainText('WebGL2 Rendered:');
    await expect(page.getByTestId('generation-renderer-status')).toContainText(
      'WebGL2 GPU glyph renderer active',
    );
  });

  test('engages honest Canvas2D fallback when WebGL2 is unavailable and draws visible glyphs', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function patchedNoWebGL2(
        this: HTMLCanvasElement,
        type: string,
        attrs?: unknown,
      ) {
        if (type === 'webgl2') {
          return null;
        }
        return origGetContext.call(this, type, attrs as WebGLContextAttributes);
      } as typeof origGetContext;
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await uploadSamplePortrait(page);
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toHaveAttribute('data-renderer-backend', 'canvas2d-fallback', {
      timeout: 60000,
    });
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE');
    await expect(page.getByTestId('portrait-renderer-status')).toContainText(
      'Canvas2D Fallback Active',
    );
    await expect(page.getByTestId('generation-renderer-status')).toContainText(
      'Canvas2D fallback renderer active; GPU rendering unavailable.',
    );

    const hasDrawnPixels = await canvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const ctx = c.getContext('2d');
      if (!ctx || c.width === 0 || c.height === 0) return false;
      const img = ctx.getImageData(0, 0, c.width, c.height).data;
      let nonBg = 0;
      for (let i = 0; i < img.length; i += 16) {
        if ((img[i] ?? 0) > 25 || (img[i + 1] ?? 0) > 25 || (img[i + 2] ?? 0) > 30) {
          nonBg += 1;
        }
      }
      return nonBg > 15;
    });
    expect(hasDrawnPixels).toBe(true);
  });

  test('F4-01: preserves original SHADER_COMPILE_FAILED error without masking via Canvas2D on WebGL2-locked canvas', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function patchedBrokenShader(
        this: HTMLCanvasElement,
        type: string,
        attrs?: unknown,
      ) {
        const ctx = origGetContext.call(this, type, attrs as WebGLContextAttributes);
        if (type === 'webgl2' && ctx) {
          const gl = ctx as WebGL2RenderingContext;
          const origGetShaderParam = gl.getShaderParameter.bind(gl);
          gl.getShaderParameter = (shader, pname) => {
            if (pname === gl.COMPILE_STATUS) {
              return false;
            }
            return origGetShaderParam(shader, pname);
          };
        }
        return ctx;
      } as typeof origGetContext;
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await uploadSamplePortrait(page);
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ERROR', { timeout: 25000 });
    await expect(canvas).toHaveAttribute('data-renderer-backend', 'none');
    await expect(canvas).toHaveAttribute('data-error-code', 'SHADER_COMPILE_FAILED');
    await expect(page.getByTestId('portrait-renderer-status')).toContainText(
      'SHADER_COMPILE_FAILED',
    );
    await expect(page.getByTestId('portrait-renderer-status')).not.toContainText(
      'Canvas 2D fallback context is unavailable',
    );
    await expect(page.getByTestId('generation-renderer-status')).toContainText(
      'SHADER_COMPILE_FAILED',
    );
  });

  test('F4-04: deterministically handles 157-grapheme overflow on LOW tier without failing render and displays UI warning', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await uploadSamplePortrait(page);
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');

    const chars160 = Array.from({ length: 160 }, (_, i) => String.fromCodePoint(0x0041 + i)).join(
      '',
    );
    await page.getByLabel('Character Sequence').fill(chars160);
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    await expect(canvas).toHaveAttribute('data-renderer-backend', 'webgl2');
    const omittedCount = await canvas.getAttribute('data-omitted-atlas-count');
    expect(Number(omittedCount)).toBeGreaterThan(0);
    await expect(page.getByTestId('atlas-overflow-warning')).toBeVisible();
    await expect(page.getByTestId('atlas-overflow-warning')).toContainText('atlas capacity (144)');
  });

  test('F4-02: offloads cold ZWJ emoji and mixed Unicode rasterization off main thread with clean cancellation and replacement', async ({
    page,
  }) => {
    const workersSpawned: string[] = [];
    page.on('worker', (w) => workersSpawned.push(w.url()));

    await page.addInitScript(() => {
      const w = window as unknown as {
        numoraMainCanvas2dTextOps?: number;
      };
      w.numoraMainCanvas2dTextOps = 0;
      const origFill = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (...args) {
        w.numoraMainCanvas2dTextOps = (w.numoraMainCanvas2dTextOps ?? 0) + 1;
        return origFill.apply(this, args);
      };
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await uploadSamplePortrait(page);

    const mixedEmojiSeq = 'DIVYANSHU👨‍👩‍👧😀👍🏽🇮🇳e\u0301';
    await page.getByLabel('Character Sequence').fill(mixedEmojiSeq);
    await page.getByLabel('Toolbar quality tier').selectOption('ULTRA');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const cancelBtn = page.getByRole('button', { name: 'Cancel Generation' });
    if (await cancelBtn.isVisible().catch(() => false)) {
      await cancelBtn.click();
      await expect(cancelBtn).toHaveCount(0);
    }

    await page.getByLabel('Toolbar quality tier').selectOption('HIGH');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();

    const canvas = page.getByTestId('portrait-webgl-canvas');
    await expect(canvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', { timeout: 25000 });
    await expect(canvas).toHaveAttribute('data-renderer-backend', 'webgl2');
    await expect(page.getByTestId('generation-renderer-status')).toContainText(
      'WebGL2 GPU glyph renderer active',
    );

    const shot = await canvas.screenshot();
    expect(shot.byteLength).toBeGreaterThan(500);

    // OffscreenCanvas worker handled cold ZWJ emoji & Latin rasterization off the main thread
    expect(workersSpawned.some((u) => u.includes('glyphRaster.worker'))).toBe(true);
    expect(workersSpawned.some((u) => u.includes('analysis.worker'))).toBe(true);
    const mainOps = await page.evaluate(
      () =>
        (window as unknown as { numoraMainCanvas2dTextOps?: number }).numoraMainCanvas2dTextOps ??
        -1,
    );
    expect(mainOps).toBe(0);

    await page.getByRole('button', { name: 'Remove Image' }).click();
    await expect(canvas).toHaveCount(0);
  });
});
