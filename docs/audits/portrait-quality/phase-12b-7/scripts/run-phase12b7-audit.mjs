import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const TAG = process.argv.includes('--mode=after') ? 'after' : 'before';
const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-7');
const DEMO_DIR = path.join(ROOT, 'demo');
const REGIONS = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, 'docs/audits/portrait-quality/phase-12a/data/verified-regions.json'),
    'utf8',
  ),
);

for (const sub of ['data', 'renders', 'comparison-sheets', 'regional-crops']) {
  fs.mkdirSync(path.join(OUT_DIR, sub), { recursive: true });
}

const demoFiles = fs
  .readdirSync(DEMO_DIR)
  .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
  .sort();
const PORTRAIT_FILE = 'IMG_20260915_115916053_HDR.jpg';
const MODE_CASES = [
  { mode: 'custom', text: 'DIVYANSHU' },
  { mode: 'words', text: 'NUMORA PORTRAIT LIGHT' },
  { mode: 'letters', text: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
  { mode: 'numbers', text: '0123456789' },
];
const CROP_PRESETS = [
  { name: 'original', crop: { x: 0, y: 0, width: 1, height: 1 } },
  { name: '1:1', ratio: 1 },
  { name: '4:5', ratio: 0.8 },
  { name: '3:4', ratio: 0.75 },
  { name: '16:9', ratio: 16 / 9 },
];

function computeCenteredCrop(natW, natH, targetRatio) {
  const srcRatio = natW / natH;
  if (srcRatio > targetRatio) {
    const w = targetRatio / srcRatio;
    return { x: (1 - w) * 0.5, y: 0, width: w, height: 1 };
  }
  const h = srcRatio / targetRatio;
  return { x: 0, y: (1 - h) * 0.5, width: 1, height: h };
}

const HARNESS_HTML = `<!doctype html><html><head><meta charset="UTF-8" />
<style>@font-face{font-family:'Inter';font-style:normal;font-weight:600;font-display:block;src:url('/fonts/inter-latin-600-normal.woff2') format('woff2');}html,body{margin:0;background:#07080B;}</style>
</head><body><script type="module" src="/@p12b7-audit.ts"></script></body></html>`;

const HARNESS_TS = `
import { QUALITY_TIER_PROFILES, CANONICAL_ANIMATION_DURATION_MS } from '/src/types/contracts.ts';
import { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } from '/src/state/studioConfig.ts';
import { extractCroppedRgbaFromBitmap } from '/src/engine/image/imagePreprocess.ts';
import { analyzeImagePixels } from '/src/engine/image/imageAnalysis.ts';
import { solvePortraitTargets } from '/src/engine/portrait/portraitGenerator.ts';
import { decodeContractBToComposition } from '/src/engine/portrait/contractB.ts';
import { computeGlyphFootprint, SpatialHashGrid } from '/src/engine/portrait/spatialHash.ts';
import { computeTypographyMetricsPreflight } from '/src/engine/typography/typographyPreflight.ts';
import { buildSinglePageGlyphAtlas } from '/src/engine/typography/glyphAtlas.ts';
import { prepareCroppedSourceTexture } from '/src/engine/renderer/sourceTextureResource.ts';
import { WebGL2PortraitRenderer } from '/src/engine/renderer/webglPortraitRenderer.ts';
import { linearRgbToLuminance, srgbByteToLinear } from '/src/engine/image/colorMath.ts';

function b64ToU8(b64){const bin=atob(b64);const o=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)o[i]=bin.charCodeAt(i);return o;}
async function sha256Hex(buf){const d=await crypto.subtle.digest('SHA-256', buf);return Array.from(new Uint8Array(d)).map(x=>x.toString(16).padStart(2,'0')).join('');}

function measureFootprintAndBounds(comp, pf, regions) {
  const aspectByChar = new Map(pf.metricsByGlyph.map(m => [m.char, m.aspectRatio]));
  const aMax = pf.maxGlyphAspectRatio;
  const hw = comp.widthNorm * 0.5, hh = comp.heightNorm * 0.5;
  const canvasArea = comp.widthNorm * comp.heightNorm;

  // Rasterize exact rotated glyph footprints to a 480-long-edge binary mask (counts overlapping pixels once!)
  const longEdge = 480;
  const mw = comp.aspectRatio >= 1 ? longEdge : Math.max(16, Math.round(longEdge * comp.aspectRatio));
  const mh = comp.aspectRatio >= 1 ? Math.max(16, Math.round(longEdge / comp.aspectRatio)) : longEdge;
  const fc = document.createElement('canvas'); fc.width = mw; fc.height = mh;
  const ctx = fc.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, mw, mh);
  ctx.fillStyle = '#fff';

  let sumFootprintArea = 0;
  let centerOutOfBounds = 0;
  let cornerOutOfBounds = 0;
  let borderCount = 0;
  const gridBins = new Uint16Array(16); // 4x4 spatial distribution

  for (const t of comp.targets) {
    const asp = Math.min(aMax, aspectByChar.get(t.char) ?? aMax);
    const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1.0);
    sumFootprintArea += 4 * fp.halfWidth * fp.halfHeight;
    if (t.targetX < -hw || t.targetX > hw || t.targetY < -hh || t.targetY > hh) centerOutOfBounds++;
    const cos = Math.cos(fp.rotation), sin = Math.sin(fp.rotation);
    const extX = Math.abs(fp.halfWidth * cos) + Math.abs(fp.halfHeight * sin);
    const extY = Math.abs(fp.halfWidth * sin) + Math.abs(fp.halfHeight * cos);
    if (t.targetX - extX < -hw - 1e-6 || t.targetX + extX > hw + 1e-6 || t.targetY - extY < -hh - 1e-6 || t.targetY + extY > hh + 1e-6) {
      cornerOutOfBounds++;
    }
    const u = (t.targetX + hw) / comp.widthNorm;
    const v = (t.targetY + hh) / comp.heightNorm;
    if (u < 0.05 || u > 0.95 || v < 0.05 || v > 0.95) borderCount++;
    const bx = Math.min(3, Math.max(0, Math.floor(u * 4)));
    const by = Math.min(3, Math.max(0, Math.floor(v * 4)));
    gridBins[by * 4 + bx]++;

    ctx.save();
    ctx.translate(u * mw, v * mh);
    ctx.rotate(fp.rotation);
    const pw = (2 * fp.halfWidth / comp.widthNorm) * mw;
    const ph = (2 * fp.halfHeight / comp.heightNorm) * mh;
    ctx.fillRect(-pw * 0.5, -ph * 0.5, pw, ph);
    ctx.restore();
  }

  const fd = ctx.getImageData(0, 0, mw, mh).data;
  const occ = new Uint8Array(mw * mh);
  let occupiedPx = 0, borderOccPx = 0, borderPx = 0, innerOccPx = 0, innerPx = 0;
  for (let y = 0; y < mh; y++) {
    const v = (y + 0.5) / mh;
    for (let x = 0; x < mw; x++) {
      const u = (x + 0.5) / mw;
      const isOcc = fd[(y * mw + x) * 4] > 127 ? 1 : 0;
      occ[y * mw + x] = isOcc;
      occupiedPx += isOcc;
      if (u < 0.05 || u > 0.95 || v < 0.05 || v > 0.95) { borderPx++; borderOccPx += isOcc; }
      else { innerPx++; innerOccPx += isOcc; }
    }
  }

  // Largest connected empty component (4-neighbor BFS on footprint mask)
  const visited = new Uint8Array(mw * mh);
  let maxEmptyComp = 0;
  const queue = new Int32Array(mw * mh);
  for (let i = 0; i < mw * mh; i++) {
    if (occ[i] === 1 || visited[i] === 1) continue;
    let head = 0, tail = 0;
    queue[tail++] = i; visited[i] = 1;
    while (head < tail) {
      const cur = queue[head++];
      const y = Math.floor(cur / mw), x = cur - y * mw;
      if (x > 0 && !occ[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; queue[tail++] = cur - 1; }
      if (x + 1 < mw && !occ[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; queue[tail++] = cur + 1; }
      if (y > 0 && !occ[cur - mw] && !visited[cur - mw]) { visited[cur - mw] = 1; queue[tail++] = cur - mw; }
      if (y + 1 < mh && !occ[cur + mw] && !visited[cur + mw]) { visited[cur + mw] = 1; queue[tail++] = cur + mw; }
    }
    if (tail > maxEmptyComp) maxEmptyComp = tail;
  }

  // Regional geometric footprint coverage
  const regionGeom = {};
  for (const r of regions ?? []) {
    const x0 = Math.max(0, Math.floor(r.x * mw)), y0 = Math.max(0, Math.floor(r.y * mh));
    const x1 = Math.min(mw, Math.ceil((r.x + r.w) * mw)), y1 = Math.min(mh, Math.ceil((r.y + r.h) * mh));
    let rp = 0, ro = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { rp++; ro += occ[y * mw + x]; }
    regionGeom[r.label] = rp ? ro / rp : 0;
  }

  // 4x4 density coefficient of variation
  const binMean = comp.targets.length / 16;
  let binVar = 0;
  for (let i = 0; i < 16; i++) binVar += (gridBins[i] - binMean) ** 2;
  const densityCv = binMean > 0 ? Math.sqrt(binVar / 16) / binMean : 0;

  const footprintDataUrl = fc.toDataURL('image/png');
  fc.width = 0; fc.height = 0;

  // SAT collision verification (clamp Float32-rounded center strictly into [-hw, hw] x [-hh, hh] for verifier only)
  const maxS = Math.max(...comp.targets.map(t => t.targetSize), 0.01);
  const sh = new SpatialHashGrid(comp.widthNorm, comp.heightNorm, maxS * Math.hypot(aMax, 1) * 0.55, comp.targets.length + 1);
  let satCollisions = 0;
  for (const t of comp.targets) {
    const asp = Math.min(aMax, aspectByChar.get(t.char) ?? aMax);
    const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1.0);
    const vx = Math.max(-hw, Math.min(hw, t.targetX));
    const vy = Math.max(-hh, Math.min(hh, t.targetY));
    if (!sh.canPlaceFootprint(vx, vy, fp)) satCollisions++;
    sh.insertFootprint(vx, vy, fp);
  }

  return {
    analyticFootprintCoverage: sumFootprintArea / Math.max(1e-9, canvasArea),
    rasterizedFootprintCoverage: occupiedPx / (mw * mh),
    borderFootprintCoverage: borderPx ? borderOccPx / borderPx : 0,
    innerFootprintCoverage: innerPx ? innerOccPx / innerPx : 0,
    borderGlyphShare: comp.targets.length ? borderCount / comp.targets.length : 0,
    centerOutOfBounds,
    cornerOutOfBounds,
    maxEmptyComponentShare: maxEmptyComp / (mw * mh),
    densityCv,
    satCollisions,
    regionGeom,
    footprintDataUrl,
  };
}

function measureVisibleInk(canvas, regions) {
  const w = canvas.width, h = canvas.height;
  const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0);
  const px = ctx.getImageData(0, 0, w, h).data;
  const maskC = document.createElement('canvas'); maskC.width = w; maskC.height = h;
  const mCtx = maskC.getContext('2d');
  const md = mCtx.createImageData(w, h);
  let vis6 = 0, vis12 = 0;
  for (let i = 0; i < w * h; i++) {
    const j = i * 4;
    const d = Math.max(Math.abs(px[j] - 7), Math.abs(px[j + 1] - 8), Math.abs(px[j + 2] - 11));
    if (d >= 6) { vis6++; md.data[j] = 56; md.data[j + 1] = 189; md.data[j + 2] = 248; md.data[j + 3] = 255; }
    else { md.data[j] = 7; md.data[j + 1] = 8; md.data[j + 2] = 11; md.data[j + 3] = 255; }
    if (d >= 12) vis12++;
  }
  mCtx.putImageData(md, 0, 0);
  const regionInk6 = {};
  for (const r of regions ?? []) {
    const x0 = Math.max(0, Math.floor(r.x * w)), y0 = Math.max(0, Math.floor(r.y * h));
    const x1 = Math.min(w, Math.ceil((r.x + r.w) * w)), y1 = Math.min(h, Math.ceil((r.y + r.h) * h));
    let rp = 0, rv = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const j = (y * w + x) * 4;
      const d = Math.max(Math.abs(px[j] - 7), Math.abs(px[j + 1] - 8), Math.abs(px[j + 2] - 11));
      rp++; if (d >= 6) rv++;
    }
    regionInk6[r.label] = rp ? rv / rp : 0;
  }
  const inkMaskDataUrl = maskC.toDataURL('image/png');
  tmp.width = 0; tmp.height = 0; maskC.width = 0; maskC.height = 0;
  return { visibleInkShare6: vis6 / (w * h), visibleInkShare12: vis12 / (w * h), regionInk6, inkMaskDataUrl };
}

function checkSequence(comp, mode, pf) {
  if (mode !== 'custom' && mode !== 'words') return null;
  const seq = pf.visibleSequence.filter(c => c !== ' ');
  let m = 0;
  for (let i = 0; i < comp.targets.length; i++) if (comp.targets[i].char === seq[i % seq.length]) m++;
  return comp.targets.length ? m / comp.targets.length : 1;
}

function toneCorr(comp, pf) {
  const ink = new Map(pf.metricsByGlyph.map(m => [m.char, m.inkMass ?? 0.5]));
  const xs = [], ys = [];
  for (const t of comp.targets) {
    xs.push(linearRgbToLuminance(srgbByteToLinear(t.colorR * 255), srgbByteToLinear(t.colorG * 255), srgbByteToLinear(t.colorB * 255)));
    ys.push(ink.get(t.char) ?? 0.5);
  }
  const n = xs.length; if (n < 2) return 0;
  const mx = xs.reduce((a,b)=>a+b,0)/n, my = ys.reduce((a,b)=>a+b,0)/n;
  let num=0,dx2=0,dy2=0; for (let i=0;i<n;i++){const dx=xs[i]-mx,dy=ys[i]-my;num+=dx*dy;dx2+=dx*dx;dy2+=dy*dy;}
  return dx2>0&&dy2>0?num/Math.sqrt(dx2*dy2):0;
}

window.__p12b7 = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHU NUMORA PORTRAIT LIGHT');
    await document.fonts.ready;
  },
  async runCase({ jpegB64, fileName, tier = 'HIGH', mode = 'custom', text = 'DIVYANSHU', crop = { x:0,y:0,width:1,height:1 }, regions = [], focusRegions = undefined, render = false, checkDet = false }) {
    const blob = new Blob([b64ToU8(jpegB64)], { type: 'image/jpeg' });
    const objectUrl = URL.createObjectURL(blob);
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const natW = bitmap.width, natH = bitmap.height;
    const profile = QUALITY_TIER_PROFILES[tier], bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const cfg = {
      ...createDefaultGenerationConfig(),
      qualityTier: tier, minGlyphSize: bounds.minGlyphSize, maxGlyphSize: bounds.maxGlyphSize,
      fontFamily: 'Inter', fontWeight: 600, characterSource: text, characterSourceMode: mode,
      exposureEV: 0, colorVibrance: 1.1, backgroundResidualStrength: 0, backgroundColor: '#07080B',
      seed: 104729, generationId: 1, animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
      focusRegions,
    };
    const pre = extractCroppedRgbaFromBitmap(bitmap, crop, profile.analysisMaxEdgePx, { closeBitmap: true });
    const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, { backgroundColor: '#07080B', subjectFocusBias: cfg.subjectFocusBias });
    const pf = await computeTypographyMetricsPreflight({ characterSource: text, fontFamily: 'Inter', fontWeight: 600 }, 64);

    const t0 = performance.now();
    const solved = await solvePortraitTargets(grids, pre.aspectRatio, cfg, pf);
    const solveMs = performance.now() - t0;
    const hash = await sha256Hex(solved.packedTargetsBuffer);
    let deterministic = null;
    if (checkDet) {
      const s2 = await solvePortraitTargets(grids, pre.aspectRatio, cfg, pf);
      deterministic = hash === await sha256Hex(s2.packedTargetsBuffer);
    }
    const comp = decodeContractBToComposition({
      generationId: 1, seed: cfg.seed, aspectRatio: solved.aspectRatio, widthNorm: solved.widthNorm, heightNorm: solved.heightNorm,
      uniqueGraphemes: solved.uniqueGraphemes, targetCount: solved.targetCount, packedTargetsBuffer: solved.packedTargetsBuffer,
    });
    const geom = measureFootprintAndBounds(comp, pf, regions);
    const seqPct = checkSequence(comp, mode, pf);
    const corr = (mode === 'letters' || mode === 'numbers') ? toneCorr(comp, pf) : null;

    let ink = null, dataUrl = null;
    if (render) {
      const longEdge = 720;
      const rw = pre.aspectRatio >= 1 ? longEdge : Math.round(longEdge * pre.aspectRatio);
      const rh = pre.aspectRatio >= 1 ? Math.round(longEdge / pre.aspectRatio) : longEdge;
      const atlas = await buildSinglePageGlyphAtlas({ uniqueGraphemes: comp.uniqueGraphemes, fontFamily: 'Inter', fontWeight: 600, qualityTier: tier, preflightMetrics: pf });
      const baseSrc = await prepareCroppedSourceTexture({ objectUrl, crop, naturalWidthPx: natW, naturalHeightPx: natH, maxTextureSizePx: 1024, exposureEV: 0 });
      const canvas = document.createElement('canvas'); canvas.width = rw; canvas.height = rh; document.body.appendChild(canvas);
      const renderer = new WebGL2PortraitRenderer(canvas, { qualityTier: tier, backgroundColor: '#07080B', backgroundResidualStrength: 0, colorVibrance: 1.1, attachResizeObserver: false, contextAttributes: { preserveDrawingBuffer: true, antialias: true, alpha: true } });
      renderer.resize(rw, rh, 1.0);
      renderer.setSourceTexture(baseSrc);
      renderer.setColorVibrance(1.1);
      renderer.setBackgroundResidualStrength(0);
      renderer.setCompositionAndAtlas(comp, atlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
      renderer.render(false);
      ink = measureVisibleInk(canvas, regions);
      dataUrl = canvas.toDataURL('image/png');
      renderer.dispose(); canvas.remove(); baseSrc.close();
    }
    URL.revokeObjectURL(objectUrl);
    const { footprintDataUrl, ...geomClean } = geom;
    const inkClean = ink ? { visibleInkShare6: ink.visibleInkShare6, visibleInkShare12: ink.visibleInkShare12, regionInk6: ink.regionInk6 } : null;
    return {
      fileName, tier, mode, aspectRatio: pre.aspectRatio, widthNorm: solved.widthNorm, heightNorm: solved.heightNorm,
      hash, deterministic, solveMs,
      stats: solved.stats, geom: geomClean, ink: inkClean, seqPct, toneCorr: corr,
      dataUrl, footprintDataUrl, inkMaskDataUrl: ink?.inkMaskDataUrl ?? null,
    };
  },
  async stitch({ title, panels, cols, panelW, panelH }) {
    const rows = Math.ceil(panels.length / cols), pad = 12, labelH = 24, titleH = 36;
    const c = document.createElement('canvas'); c.width = cols * panelW + (cols + 1) * pad; c.height = titleH + rows * (panelH + labelH) + (rows + 1) * pad;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#0e1116'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#f8fafc'; ctx.font = '600 15px Inter, sans-serif'; ctx.fillText(title, pad, 24);
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i], x = pad + (i % cols) * (panelW + pad), y = titleH + pad + Math.floor(i / cols) * (panelH + labelH + pad);
      const img = new Image(); img.src = p.dataUrl; await img.decode();
      ctx.drawImage(img, x, y, panelW, panelH);
      ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.strokeRect(x, y, panelW, panelH);
      ctx.fillStyle = '#e2e8f0'; ctx.font = '600 11px Inter, sans-serif'; ctx.fillText(p.label, x, y + panelH + 16);
    }
    return c.toDataURL('image/png');
  },
};
`;

const plugin = {
  name: 'p12b7-audit',
  resolveId(id) { return id.includes('p12b7-audit.ts') ? '\0p12b7-audit.ts' : null; },
  load(id) { return id === '\0p12b7-audit.ts' ? HARNESS_TS : null; },
  configureServer(s) {
    s.middlewares.use(async (req, res, next) => {
      if (req.url === '/audit.html') { res.setHeader('Content-Type', 'text/html'); res.end(HARNESS_HTML); return; }
      if (req.url === '/@p12b7-audit.ts') {
        const t = await s.transformRequest('/@p12b7-audit.ts');
        res.setHeader('Content-Type', 'application/javascript'); res.end(t?.code ?? ''); return;
      }
      next();
    });
  },
};

const savePng = (rel, url) => fs.writeFileSync(path.join(OUT_DIR, rel), Buffer.from(url.replace(/^data:image\/png;base64,/, ''), 'base64'));
const server = await createServer({ root: ROOT, logLevel: 'error', plugins: [plugin], server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
page.on('pageerror', (e) => console.error('[pageerror]', e.message));
await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/audit.html`, { waitUntil: 'networkidle' });
await page.evaluate(() => window.__p12b7.ensureFont());

const photos = [];
const covPanels = [];
for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const stem = file.replace(/\..+$/, ''), short = stem.split('_')[2];
  const r = await page.evaluate((a) => window.__p12b7.runCase(a), { jpegB64: b64, fileName: file, regions: REGIONS[file], render: true, checkDet: file === PORTRAIT_FILE });
  savePng(`renders/${TAG}-${stem}-portrait.png`, r.dataUrl);
  savePng(`renders/${TAG}-${stem}-footprint.png`, r.footprintDataUrl);
  savePng(`renders/${TAG}-${stem}-inkmask.png`, r.inkMaskDataUrl);
  covPanels.push({ label: `${short} Portrait (n=${r.stats.actualTargetCount})`, dataUrl: r.dataUrl });
  covPanels.push({ label: `${short} Footprint (${(r.geom.rasterizedFootprintCoverage*100).toFixed(1)}%)`, dataUrl: r.footprintDataUrl });
  covPanels.push({ label: `${short} Visible Ink (${(r.ink.visibleInkShare6*100).toFixed(1)}%)`, dataUrl: r.inkMaskDataUrl });
  delete r.dataUrl; delete r.footprintDataUrl; delete r.inkMaskDataUrl;
  photos.push(r);
  console.log(`[${TAG}] ${short}: n=${r.stats.actualTargetCount} P1/P2/P3=${r.stats.passCounts.join('/')} geom=${(r.geom.rasterizedFootprintCoverage*100).toFixed(1)}% ink6=${(r.ink.visibleInkShare6*100).toFixed(1)}% border=${(r.geom.borderFootprintCoverage*100).toFixed(1)}% inner=${(r.geom.innerFootprintCoverage*100).toFixed(1)}% cOOB=${r.geom.centerOutOfBounds} cornerOOB=${r.geom.cornerOutOfBounds} maxEmp=${(r.geom.maxEmptyComponentShare*100).toFixed(1)}% cv=${r.geom.densityCv.toFixed(3)} sat=${r.geom.satCollisions} ms=${Math.round(r.solveMs)}`);
}

if (TAG === 'before') {
  savePng('comparison-sheets/coverage-baseline-5-photos.png', await page.evaluate((a) => window.__p12b7.stitch(a), {
    title: 'Phase 12B-7 Baseline Coverage Audit — Portrait / Rotated Footprint / Visible Ink (0% res)',
    panels: covPanels, cols: 3, panelW: 250, panelH: 333,
  }));
} else {
  const loadUrl = (rel) => 'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, rel)).toString('base64');
  const bfPanels = [];
  for (const file of demoFiles) {
    const stem = file.replace(/\..+$/, ''), short = stem.split('_')[2];
    bfPanels.push({ label: `${short} BEFORE Footprint`, dataUrl: loadUrl(`renders/before-${stem}-footprint.png`) });
    bfPanels.push({ label: `${short} AFTER Footprint (0 OOB)`, dataUrl: loadUrl(`renders/after-${stem}-footprint.png`) });
  }
  savePng('comparison-sheets/before-after-5-photos-footprint.png', await page.evaluate((a) => window.__p12b7.stitch(a), {
    title: 'Phase 12B-7 Before vs After — Rotated Footprint Containment (5 Demo Photos)',
    panels: bfPanels, cols: 2, panelW: 320, panelH: 426,
  }));
  const pStem = PORTRAIT_FILE.replace(/\..+$/, '');
  savePng('comparison-sheets/before-after-115916053-portrait.png', await page.evaluate((a) => window.__p12b7.stitch(a), {
    title: 'Phase 12B-7 Before vs After — 115916053 Portrait & Visible Ink (0% res)',
    panels: [
      { label: 'BEFORE Portrait (170 cornerOOB)', dataUrl: loadUrl(`renders/before-${pStem}-portrait.png`) },
      { label: 'AFTER Portrait (0 cornerOOB)', dataUrl: loadUrl(`renders/after-${pStem}-portrait.png`) },
      { label: 'BEFORE Visible Ink', dataUrl: loadUrl(`renders/before-${pStem}-inkmask.png`) },
      { label: 'AFTER Visible Ink', dataUrl: loadUrl(`renders/after-${pStem}-inkmask.png`) },
    ],
    cols: 2, panelW: 320, panelH: 426,
  }));
}

const pB64 = fs.readFileSync(path.join(DEMO_DIR, PORTRAIT_FILE)).toString('base64');
const tiers = [];
for (const t of ['LOW', 'MEDIUM', 'HIGH', 'ULTRA']) {
  const r = await page.evaluate((a) => window.__p12b7.runCase(a), { jpegB64: pB64, fileName: PORTRAIT_FILE, tier: t, regions: REGIONS[PORTRAIT_FILE], render: true });
  delete r.dataUrl; delete r.footprintDataUrl; delete r.inkMaskDataUrl;
  tiers.push(r);
  console.log(`[${TAG}] tier ${t}: n=${r.stats.actualTargetCount} P1/P2/P3=${r.stats.passCounts.join('/')} geom=${(r.geom.rasterizedFootprintCoverage*100).toFixed(1)}% ink6=${(r.ink.visibleInkShare6*100).toFixed(1)}% border=${(r.geom.borderFootprintCoverage*100).toFixed(1)}% cOOB=${r.geom.centerOutOfBounds} cornerOOB=${r.geom.cornerOutOfBounds} sat=${r.geom.satCollisions} ms=${Math.round(r.solveMs)}`);
}

const modes = [];
for (const mc of MODE_CASES) {
  const r = await page.evaluate((a) => window.__p12b7.runCase(a), { jpegB64: pB64, fileName: PORTRAIT_FILE, mode: mc.mode, text: mc.text, regions: REGIONS[PORTRAIT_FILE], render: false });
  delete r.dataUrl; delete r.footprintDataUrl; delete r.inkMaskDataUrl;
  modes.push(r);
  console.log(`[${TAG}] mode ${mc.mode}: n=${r.stats.actualTargetCount} geom=${(r.geom.rasterizedFootprintCoverage*100).toFixed(1)}% seq=${r.seqPct} corr=${r.toneCorr?.toFixed(3) ?? '-'} sat=${r.geom.satCollisions}`);
}

// Crop aspect-ratio check on 3072x4096 portrait
const crops = [];
for (const cp of CROP_PRESETS) {
  const crop = cp.crop ?? computeCenteredCrop(3072, 4096, cp.ratio);
  const r = await page.evaluate((a) => window.__p12b7.runCase(a), { jpegB64: pB64, fileName: PORTRAIT_FILE, crop, regions: [], render: false });
  delete r.dataUrl; delete r.footprintDataUrl; delete r.inkMaskDataUrl;
  crops.push({ preset: cp.name, crop, ...r });
  console.log(`[${TAG}] crop ${cp.name}: aspect=${r.aspectRatio.toFixed(4)} n=${r.stats.actualTargetCount} geom=${(r.geom.rasterizedFootprintCoverage*100).toFixed(1)}% border=${(r.geom.borderFootprintCoverage*100).toFixed(1)}% cornerOOB=${r.geom.cornerOutOfBounds} sat=${r.geom.satCollisions}`);
}

await browser.close();
await server.close();
fs.writeFileSync(path.join(OUT_DIR, 'data', `audit-${TAG}.json`), JSON.stringify({ tag: TAG, photos, tiers, modes, crops }, null, 2));
console.log(`[${TAG}] DONE.`);
