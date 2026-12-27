import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const DIST_DIR = path.join(ROOT, 'dist');
const OUT_DIR = path.join(ROOT, 'docs/audits/phase-12b-11');
const SHOT_DIR = path.join(OUT_DIR, 'screenshots');
const EXP_DIR = path.join(OUT_DIR, 'exports');
const DATA_DIR = path.join(OUT_DIR, 'data');

for (const d of [SHOT_DIR, EXP_DIR, DATA_DIR]) fs.mkdirSync(d, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

// Lightweight static production server serving dist/ with zero external proxies
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback for extension-less routes
    if (!path.extname(urlPath)) filePath = path.join(DIST_DIR, 'index.html');
    else {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

const browser = await chromium.launch({ headless: true });
const report = {
  startup: { baseUrl, consoleErrors: [], pageErrors: [], failedRequests: [], externalRequests: [], localAssets: [] },
  viewports: {},
  workflow: {},
  exports: {},
  performance: {},
};

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

page.on('console', (msg) => {
  if (msg.type() === 'error') report.startup.consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => report.startup.pageErrors.push(String(err)));
page.on('requestfailed', (req) => report.startup.failedRequests.push({ url: req.url(), reason: req.failure()?.errorText }));
page.on('request', (req) => {
  const u = req.url();
  if (u.startsWith('http://') || u.startsWith('https://')) {
    if (!u.startsWith(baseUrl)) report.startup.externalRequests.push(u);
    else report.startup.localAssets.push(u.slice(baseUrl.length));
  }
});

// Track long tasks during startup & interaction
await page.addInitScript(() => {
  window.__numoraLongTasks = [];
  if (typeof PerformanceObserver === 'function') {
    try {
      const po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          window.__numoraLongTasks.push({ name: e.name, duration: Math.round(e.duration), startTime: Math.round(e.startTime) });
        }
      });
      po.observe({ type: 'longtask', buffered: true });
    } catch {}
  }
});

const tNav0 = Date.now();
await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
report.performance.initialLoadMs = Date.now() - tNav0;

// Check SPA deep route fallback works cleanly
const spaStatus = await page.evaluate(async () => {
  const r = await fetch('/studio/deep-link-check');
  const html = await r.text();
  return { status: r.status, hasRoot: html.includes('<div id="root"></div>') };
});
report.startup.spaFallback = spaStatus;

// Check bundled model fetch returns 200 and expected byte size
report.startup.modelCheck = await page.evaluate(async () => {
  const r = await fetch('/models/facefinder');
  const b = await r.arrayBuffer();
  return { status: r.status, bytes: b.byteLength, contentType: r.headers.get('content-type') };
});

// Capture desktop empty state
await page.screenshot({ path: path.join(SHOT_DIR, 'prod-desktop-empty.png'), fullPage: false });

// Check overflow at desktop / tablet / mobile
for (const [label, size] of [
  ['desktop', { width: 1440, height: 900 }],
  ['tablet', { width: 768, height: 1024 }],
  ['mobile', { width: 390, height: 844 }],
]) {
  await page.setViewportSize(size);
  await page.waitForTimeout(150);
  const ov = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    bodyHeight: document.body.scrollHeight,
  }));
  report.viewports[label] = ov;
  if (label === 'mobile') {
    await page.screenshot({ path: path.join(SHOT_DIR, 'prod-mobile-empty.png'), fullPage: false });
  } else if (label === 'tablet') {
    await page.screenshot({ path: path.join(SHOT_DIR, 'prod-tablet-empty.png'), fullPage: false });
  }
}

// Return to desktop for complete real-user workflow
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(150);

// Select bundled Classic Studio sample portrait
await page.getByTestId('sample-portrait-classic-studio').first().click();
await page.waitForSelector('text=Detect Faces', { timeout: 10000 });

// Run real local face detection
await page.getByTestId('detect-faces-button').click();
await page.waitForSelector('[data-testid="face-detection-results"]', { timeout: 15000 });
report.workflow.faceDetectionText = await page.getByTestId('face-detection-results').innerText();

// Generate real portrait
const tGen0 = Date.now();
await page.getByRole('button', { name: /Generate Portrait/i }).click();
await page.waitForSelector('text=Phase 3 Target Layout Ready', { timeout: 45000 });
report.performance.uiGenerateMs = Date.now() - tGen0;
await page.waitForTimeout(600);

// Verify renderer status & canvas size
report.workflow.canvasInfo = await page.evaluate(() => {
  const c = document.querySelector('canvas');
  return {
    hasCanvas: !!c,
    width: c?.width ?? 0,
    height: c?.height ?? 0,
    clientW: c?.clientWidth ?? 0,
    clientH: c?.clientHeight ?? 0,
  };
});

// Capture settled/animating state
await page.screenshot({ path: path.join(SHOT_DIR, 'prod-desktop-generated.png'), fullPage: false });

// Exercise playback: pause, seek, replay, speed change
const pauseBtn = page.getByRole('button', { name: 'Pause animation' });
if (await pauseBtn.isVisible().catch(() => false)) {
  await pauseBtn.click();
}
const scrubber = page.getByLabel('Animation timeline scrubber');
await scrubber.fill('3250');
await page.waitForTimeout(200);
report.workflow.timeAtMid = await page.getByTestId('animation-time-readout').innerText();
await page.screenshot({ path: path.join(SHOT_DIR, 'prod-desktop-mid-animation.png'), fullPage: false });

await scrubber.fill('6500');
await page.waitForTimeout(250);
report.workflow.timeAtEnd = await page.getByTestId('animation-time-readout').innerText();
await page.screenshot({ path: path.join(SHOT_DIR, 'prod-desktop-settled.png'), fullPage: false });

await page.getByLabel('Playback speed').selectOption('2');
await page.getByRole('button', { name: 'Restart playback' }).click();
await page.waitForTimeout(300);
report.workflow.restartTime = await page.getByTestId('animation-time-readout').innerText();
await page.getByRole('button', { name: 'Pause animation' }).click().catch(() => {});

// Open Crop Editor and capture screenshot, test aspect switch & close
await page.getByRole('button', { name: /Crop/i }).first().click();
await page.waitForSelector('text=Crop & Aspect', { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(250);
await page.screenshot({ path: path.join(SHOT_DIR, 'prod-crop-dialog.png'), fullPage: false });
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// Open Export Dialog and capture screenshot
await page.getByRole('button', { name: /^Export/i }).first().click();
await page.waitForSelector('text=Export Portrait', { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(SHOT_DIR, 'prod-export-dialog.png'), fullPage: false });

// Exercise real UI download for PNG & SVG & verify actual magic bytes / XML
const downloadFormat = async (fmtLabel, saveName) => {
  await page.getByRole('button', { name: new RegExp(`^${fmtLabel}\\b`, 'i') }).first().click();
  await page.waitForTimeout(150);
  const dlPromise = page.waitForEvent('download', { timeout: 45000 });
  await page.getByRole('button', { name: /Export & Download|Download|Export PNG|Export JPEG|Export SVG|Export GIF/i }).last().click();
  const dl = await dlPromise;
  const target = path.join(EXP_DIR, saveName);
  await dl.saveAs(target);
  const buf = fs.readFileSync(target);
  return {
    suggestedFilename: dl.suggestedFilename(),
    bytes: buf.length,
    headHex: buf.subarray(0, 16).toString('hex'),
    headAscii: buf.subarray(0, 24).toString('ascii').replace(/[^\x20-\x7e]/g, '.'),
  };
};

for (const [label, fname] of [
  ['PNG', 'sample.png'],
  ['JPEG', 'sample.jpg'],
  ['SVG', 'sample.svg'],
]) {
  try {
    report.exports[label] = await downloadFormat(label, fname);
  } catch (e) {
    report.exports[label] = { error: String(e) };
  }
}

await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// Collect font status, memory, and long tasks
report.startup.loadedFonts = await page.evaluate(() =>
  Array.from(document.fonts)
    .filter((f) => f.status === 'loaded')
    .map((f) => `${f.family}:${f.weight}`),
);
report.performance.longTasks = await page.evaluate(() => window.__numoraLongTasks || []);
report.performance.heap = await page.evaluate(() => {
  const m = performance.memory;
  return m
    ? {
        usedMB: +(m.usedJSHeapSize / 1048576).toFixed(2),
        totalMB: +(m.totalJSHeapSize / 1048576).toFixed(2),
        limitMB: +(m.jsHeapSizeLimit / 1048576).toFixed(2),
      }
    : null;
});

fs.writeFileSync(path.join(DATA_DIR, 'prod-e2e-audit.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

await browser.close();
server.close();
