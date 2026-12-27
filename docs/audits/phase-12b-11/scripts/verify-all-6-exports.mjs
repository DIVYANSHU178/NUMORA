import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const DIST_DIR = path.join(ROOT, 'dist');
const OUT_DIR = path.join(ROOT, 'docs/audits/phase-12b-11');
const EXP_DIR = path.join(OUT_DIR, 'exports');
const DATA_DIR = path.join(OUT_DIR, 'data');

fs.mkdirSync(EXP_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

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
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (!path.extname(urlPath)) filePath = path.join(DIST_DIR, 'index.html');
    else {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();

const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);

// Generate classic-studio with local face detection
await page.getByTestId('sample-portrait-classic-studio').first().click();
await page.waitForSelector('[data-testid="detect-faces-button"]', { timeout: 10000 });
await page.getByTestId('detect-faces-button').click();
await page.waitForSelector('[data-testid="face-detection-results"]', { timeout: 15000 });
await page.getByRole('button', { name: /Generate Portrait/i }).click();
await page.waitForSelector('text=Phase 3 Target Layout Ready', { timeout: 45000 });
await page.waitForTimeout(400);

// Open Export Dialog
await page.getByRole('button', { name: /^Export/i }).first().click();
await page.waitForSelector('text=Export Portrait', { timeout: 10000 });
await page.waitForTimeout(400);

// Use modest Preview/Custom resolution for fast animated verification while keeping real encoders!
const results = {};
const formats = [
  { fmt: 'PNG', file: 'classic-studio.png', mime: 'image/png', isVideo: false },
  { fmt: 'JPEG', file: 'classic-studio.jpg', mime: 'image/jpeg', isVideo: false },
  { fmt: 'SVG', file: 'classic-studio.svg', mime: 'image/svg+xml', isVideo: false },
  { fmt: 'GIF', file: 'classic-studio.gif', mime: 'image/gif', isVideo: false },
  { fmt: 'WEBM', file: 'classic-studio.webm', mime: 'video/webm', isVideo: true },
  { fmt: 'MP4', file: 'classic-studio.mp4', mime: 'video/mp4', isVideo: true },
];

for (const item of formats) {
  try {
    await page.getByRole('radio', { name: new RegExp(`^${item.fmt}\\b`, 'i') }).first().click();
    await page.waitForTimeout(150);
    // Start export (button text is "Start <FMT> Export" or "Export <FMT>")
    const startBtn = page.getByRole('button', { name: new RegExp(`^(Start |Export )?${item.fmt}`, 'i') }).last();
    await startBtn.click();
    // Wait for Download <FMT> button (up to 90s for software video encoding)
    const dlBtn = page.getByRole('button', { name: new RegExp(`^Download ${item.fmt}$`, 'i') });
    await dlBtn.waitFor({ state: 'visible', timeout: 90000 });
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      dlBtn.click(),
    ]);
    const target = path.join(EXP_DIR, item.file);
    await dl.saveAs(target);
    const buf = fs.readFileSync(target);
    const b64 = buf.toString('base64');

    let decoded = null;
    if (item.fmt === 'PNG' || item.fmt === 'JPEG' || item.fmt === 'GIF') {
      decoded = await page.evaluate(async ({ b64, mime }) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
        const info = { width: bmp.width, height: bmp.height };
        bmp.close();
        return info;
      }, { b64, mime: item.mime });
    } else if (item.fmt === 'SVG') {
      decoded = await page.evaluate((xml) => {
        const doc = new DOMParser().parseFromString(xml, 'image/svg+xml');
        const err = doc.querySelector('parsererror');
        const root = doc.documentElement;
        return {
          validXml: !err && root.tagName.toLowerCase() === 'svg',
          xmlns: root.getAttribute('xmlns'),
          width: root.getAttribute('width'),
          height: root.getAttribute('height'),
          textCount: doc.querySelectorAll('text').length,
        };
      }, buf.toString('utf8'));
    } else if (item.isVideo) {
      decoded = await page.evaluate(async ({ b64, mime }) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        const v = document.createElement('video');
        v.muted = true;
        v.src = url;
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 6000);
          v.onloadeddata = () => { clearTimeout(timer); resolve(); };
          v.onerror = () => { clearTimeout(timer); resolve(); };
        });
        const info = {
          readyState: v.readyState,
          videoWidth: v.videoWidth,
          videoHeight: v.videoHeight,
          duration: Number.isFinite(v.duration) ? +v.duration.toFixed(3) : null,
          errorCode: v.error ? v.error.code : null,
        };
        v.src = '';
        URL.revokeObjectURL(url);
        return info;
      }, { b64, mime: item.mime });
    }

    results[item.fmt] = {
      ok: true,
      suggestedFilename: dl.suggestedFilename(),
      bytes: buf.length,
      headHex: buf.subarray(0, 16).toString('hex'),
      headAscii: buf.subarray(0, 20).toString('ascii').replace(/[^\x20-\x7e]/g, '.'),
      decoded,
    };
    console.log(`[EXP] ${item.fmt.padEnd(4)} OK ${buf.length} B head=${results[item.fmt].headAscii} decoded=${JSON.stringify(decoded)}`);
    // Reset for next format
    const another = page.getByRole('button', { name: 'Export Another' });
    if (await another.isVisible().catch(() => false)) await another.click();
  } catch (e) {
    results[item.fmt] = { ok: false, error: String(e) };
    console.log(`[EXP] ${item.fmt.padEnd(4)} FAIL ${String(e)}`);
  }
}

fs.writeFileSync(path.join(DATA_DIR, 'all-6-exports-verified.json'), JSON.stringify({ errors, results }, null, 2));
await browser.close();
server.close();
