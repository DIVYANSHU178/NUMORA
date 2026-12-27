import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-6');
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

// Primary & secondary regions derived from verified-regions.json (strictly for benchmarking user selections)
const FOCUS_SCENARIOS = {
  'IMG_20260915_115916053_HDR.jpg': {
    single_high: [{ id: 'f1', x: 0.29, y: 0.42, rx: 0.11, ry: 0.11, priority: 'high' }],
    multi: [
      { id: 'f1', x: 0.29, y: 0.42, rx: 0.11, ry: 0.11, priority: 'high' },
      { id: 'f2', x: 0.28, y: 0.68, rx: 0.16, ry: 0.16, priority: 'medium' },
    ],
    overlap: [
      { id: 'f1', x: 0.29, y: 0.42, rx: 0.12, ry: 0.12, priority: 'high' },
      { id: 'f2', x: 0.32, y: 0.45, rx: 0.12, ry: 0.12, priority: 'medium' },
    ],
    evalBox: { label: 'Face', x: 0.22, y: 0.36, w: 0.14, h: 0.13 },
  },
  'IMG_20260915_150253971_HDR.jpg': {
    single_high: [{ id: 'f1', x: 0.28, y: 0.70, rx: 0.18, ry: 0.12, priority: 'high' }],
    multi: [
      { id: 'f1', x: 0.28, y: 0.70, rx: 0.18, ry: 0.12, priority: 'high' },
      { id: 'f2', x: 0.30, y: 0.30, rx: 0.20, ry: 0.18, priority: 'medium' },
    ],
    overlap: [
      { id: 'f1', x: 0.28, y: 0.70, rx: 0.18, ry: 0.12, priority: 'high' },
      { id: 'f2', x: 0.33, y: 0.68, rx: 0.18, ry: 0.12, priority: 'medium' },
    ],
    evalBox: { label: 'DistantHill', x: 0.03, y: 0.63, w: 0.50, h: 0.14 },
  },
  'IMG_20260916_055300025_HDR.jpg': {
    single_high: [{ id: 'f1', x: 0.41, y: 0.68, rx: 0.14, ry: 0.10, priority: 'high' }],
    multi: [
      { id: 'f1', x: 0.41, y: 0.68, rx: 0.14, ry: 0.10, priority: 'high' },
      { id: 'f2', x: 0.30, y: 0.50, rx: 0.20, ry: 0.12, priority: 'medium' },
    ],
    overlap: [
      { id: 'f1', x: 0.41, y: 0.68, rx: 0.14, ry: 0.10, priority: 'high' },
      { id: 'f2', x: 0.44, y: 0.66, rx: 0.14, ry: 0.10, priority: 'medium' },
    ],
    evalBox: { label: 'HouseRoof', x: 0.28, y: 0.62, w: 0.26, h: 0.13 },
  },
  'IMG_20260916_144118461_HDR.jpg': {
    single_high: [{ id: 'f1', x: 0.49, y: 0.65, rx: 0.17, ry: 0.12, priority: 'high' }],
    multi: [
      { id: 'f1', x: 0.49, y: 0.65, rx: 0.17, ry: 0.12, priority: 'high' },
      { id: 'f2', x: 0.35, y: 0.47, rx: 0.20, ry: 0.08, priority: 'medium' },
    ],
    overlap: [
      { id: 'f1', x: 0.49, y: 0.65, rx: 0.17, ry: 0.12, priority: 'high' },
      { id: 'f2', x: 0.52, y: 0.62, rx: 0.17, ry: 0.12, priority: 'medium' },
    ],
    evalBox: { label: 'House', x: 0.32, y: 0.55, w: 0.34, h: 0.21 },
  },
  'IMG_20260917_165004180_HDR.jpg': {
    single_high: [{ id: 'f1', x: 0.49, y: 0.74, rx: 0.28, ry: 0.08, priority: 'high' }],
    multi: [
      { id: 'f1', x: 0.49, y: 0.74, rx: 0.28, ry: 0.08, priority: 'high' },
      { id: 'f2', x: 0.50, y: 0.48, rx: 0.26, ry: 0.16, priority: 'medium' },
    ],
    overlap: [
      { id: 'f1', x: 0.49, y: 0.74, rx: 0.28, ry: 0.08, priority: 'high' },
      { id: 'f2', x: 0.54, y: 0.74, rx: 0.24, ry: 0.08, priority: 'medium' },
    ],
    evalBox: { label: 'BuildingsStrip', x: 0.00, y: 0.70, w: 0.98, h: 0.09 },
  },
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset="UTF-8" />
<style>@font-face{font-family:'Inter';font-style:normal;font-weight:600;font-display:block;src:url('/fonts/inter-latin-600-normal.woff2') format('woff2');}html,body{margin:0;background:#07080B;}</style>
</head><body><script type="module" src="/@p12b6-bench.ts"></script></body></html>`;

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

function countInBox(comp, box) {
  const hw = comp.widthNorm * 0.5, hh = comp.heightNorm * 0.5;
  let p0 = 0, p1 = 0, p2 = 0;
  for (const t of comp.targets) {
    const u = (t.targetX + hw) / comp.widthNorm;
    const v = (t.targetY + hh) / comp.heightNorm;
    if (u >= box.x && u < box.x + box.w && v >= box.y && v < box.y + box.h) {
      if (t.priority === 0) p0++;
      else if (t.priority === 1) p1++;
      else p2++;
    }
  }
  return { p0, p1, p2, total: p0 + p1 + p2 };
}

function checkSat(comp, pf) {
  const aspectByChar = new Map(pf.metricsByGlyph.map(m => [m.char, m.aspectRatio]));
  const aMax = pf.maxGlyphAspectRatio;
  const maxS = Math.max(...comp.targets.map(t => t.targetSize), 0.01);
  const sh = new SpatialHashGrid(comp.widthNorm, comp.heightNorm, maxS * Math.hypot(aMax, 1) * 0.55, comp.targets.length + 1);
  let cols = 0;
  for (const t of comp.targets) {
    const asp = Math.min(aMax, aspectByChar.get(t.char) ?? aMax);
    const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1.0);
    if (!sh.canPlaceFootprint(t.targetX, t.targetY, fp)) cols++;
    sh.insertFootprint(t.targetX, t.targetY, fp);
  }
  return cols;
}

function checkSequence(comp, mode, pf) {
  if (mode !== 'custom' && mode !== 'words') return null;
  const seq = pf.visibleSequence.filter(c => c !== ' ');
  let matches = 0;
  for (let i = 0; i < comp.targets.length; i++) if (comp.targets[i].char === seq[i % seq.length]) matches++;
  return comp.targets.length ? matches / comp.targets.length : 1;
}

function measureToneCorr(comp, pf) {
  const inkByChar = new Map(pf.metricsByGlyph.map(m => [m.char, m.inkMass ?? 0.5]));
  const xs = [], ys = [];
  for (const t of comp.targets) {
    xs.push(linearRgbToLuminance(srgbByteToLinear(t.colorR * 255), srgbByteToLinear(t.colorG * 255), srgbByteToLinear(t.colorB * 255)));
    ys.push(inkByChar.get(t.char) ?? 0.5);
  }
  const n = xs.length;
  if (n < 2) return 0;
  const mx = xs.reduce((a,b)=>a+b,0)/n, my = ys.reduce((a,b)=>a+b,0)/n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i]-mx, dy = ys[i]-my; num += dx*dy; dx2 += dx*dx; dy2 += dy*dy; }
  return dx2 > 0 && dy2 > 0 ? num / Math.sqrt(dx2 * dy2) : 0;
}

async function prepImage(jpegB64, tier) {
  const blob = new Blob([b64ToU8(jpegB64)], { type: 'image/jpeg' });
  const objectUrl = URL.createObjectURL(blob);
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const natW = bitmap.width, natH = bitmap.height;
  const profile = QUALITY_TIER_PROFILES[tier];
  const pre = extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, profile.analysisMaxEdgePx, { closeBitmap: true });
  const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, { backgroundColor: '#07080B', subjectFocusBias: 0.25 });
  const baseSrc = await prepareCroppedSourceTexture({ objectUrl, crop: { x: 0, y: 0, width: 1, height: 1 }, naturalWidthPx: natW, naturalHeightPx: natH, maxTextureSizePx: 1024, exposureEV: 0 });
  return { objectUrl, aspectRatio: pre.aspectRatio, grids, baseSrc, close() { baseSrc.close(); URL.revokeObjectURL(objectUrl); } };
}

window.__p12b6 = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHU NUMORA PORTRAIT LIGHT');
    await document.fonts.ready;
  },
  async runSuiteForPhoto({ jpegB64, fileName, regions, scenarios }) {
    const prep = await prepImage(jpegB64, 'HIGH');
    const bounds = TIER_RECOMMENDED_GLYPH_BOUNDS.HIGH;
    const pf = await computeTypographyMetricsPreflight({ characterSource: 'DIVYANSHU', fontFamily: 'Inter', fontWeight: 600 }, 64);
    const atlas = await buildSinglePageGlyphAtlas({ uniqueGraphemes: pf.uniqueGraphemes, fontFamily: 'Inter', fontWeight: 600, qualityTier: 'HIGH', preflightMetrics: pf });

    const longEdge = 720;
    const rw = prep.aspectRatio >= 1 ? longEdge : Math.round(longEdge * prep.aspectRatio);
    const rh = prep.aspectRatio >= 1 ? Math.round(longEdge / prep.aspectRatio) : longEdge;

    const runOne = async (label, focusRegions, renderImg = false, checkDet = false) => {
      const cfg = {
        ...createDefaultGenerationConfig(),
        qualityTier: 'HIGH', minGlyphSize: bounds.minGlyphSize, maxGlyphSize: bounds.maxGlyphSize,
        fontFamily: 'Inter', fontWeight: 600, characterSource: 'DIVYANSHU', characterSourceMode: 'custom',
        exposureEV: 0, colorVibrance: 1.1, backgroundResidualStrength: 0.15, backgroundColor: '#07080B',
        seed: 104729, generationId: 1, animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
        focusRegions,
      };
      const t0 = performance.now();
      const solved = await solvePortraitTargets(prep.grids, prep.aspectRatio, cfg, pf);
      const solveMs = performance.now() - t0;
      const hash = await sha256Hex(solved.packedTargetsBuffer);
      let deterministic = null;
      if (checkDet) {
        const s2 = await solvePortraitTargets(prep.grids, prep.aspectRatio, cfg, pf);
        deterministic = hash === await sha256Hex(s2.packedTargetsBuffer);
      }
      const comp = decodeContractBToComposition({
        generationId: 1, seed: cfg.seed, aspectRatio: solved.aspectRatio, widthNorm: solved.widthNorm, heightNorm: solved.heightNorm,
        uniqueGraphemes: solved.uniqueGraphemes, targetCount: solved.targetCount, packedTargetsBuffer: solved.packedTargetsBuffer,
      });
      const regionCounts = {};
      for (const r of regions) regionCounts[r.label] = countInBox(comp, r);
      const evalCount = countInBox(comp, scenarios.evalBox);
      let dataUrl = null;
      if (renderImg) {
        const canvas = document.createElement('canvas'); canvas.width = rw; canvas.height = rh; document.body.appendChild(canvas);
        const renderer = new WebGL2PortraitRenderer(canvas, { qualityTier: 'HIGH', backgroundColor: '#07080B', backgroundResidualStrength: 0.15, colorVibrance: 1.1, attachResizeObserver: false, contextAttributes: { preserveDrawingBuffer: true, antialias: true, alpha: true } });
        renderer.resize(rw, rh, 1.0);
        renderer.setSourceTexture(prep.baseSrc);
        renderer.setColorVibrance(1.1);
        renderer.setBackgroundResidualStrength(0.15);
        renderer.setCompositionAndAtlas(comp, atlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
        renderer.render(false);
        dataUrl = canvas.toDataURL('image/png');
        renderer.dispose(); canvas.remove();
      }
      return {
        label, hash, deterministic, solveMs,
        stats: solved.stats,
        satCollisions: checkSat(comp, pf),
        seqPct: checkSequence(comp, 'custom', pf),
        evalLabel: scenarios.evalBox.label,
        evalCount,
        nonFocusTotal: comp.targets.length - evalCount.total,
        regionCounts,
        dataUrl,
      };
    };

    const runs = [
      await runOne('baseline', undefined, true, true),
      await runOne('single_high', scenarios.single_high, true, true),
      await runOne('multi', scenarios.multi, true, false),
      await runOne('overlap', scenarios.overlap, true, false),
      await runOne('cleared', [], false, false),
    ];
    const clearedMatchesBaseline = runs[0].hash === runs[4].hash;

    // Priority monotonicity sweep on portrait only
    const sweep = [];
    if (fileName === '${PORTRAIT_FILE}') {
      for (const prio of ['low', 'medium', 'high']) {
        const r = await runOne('prio_' + prio, [{ ...scenarios.single_high[0], priority: prio }], true, false);
        sweep.push({ priority: prio, ...r });
      }
    }

    prep.close();
    return { fileName, clearedMatchesBaseline, runs, sweep };
  },
  async runModesAndTiers({ jpegB64, regions, singleHigh }) {
    const modeCases = [
      { mode: 'custom', text: 'DIVYANSHU' },
      { mode: 'words', text: 'NUMORA PORTRAIT LIGHT' },
      { mode: 'letters', text: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
      { mode: 'numbers', text: '0123456789' },
    ];
    const prepH = await prepImage(jpegB64, 'HIGH');
    const boundsH = TIER_RECOMMENDED_GLYPH_BOUNDS.HIGH;
    const modes = [];
    for (const mc of modeCases) {
      const pf = await computeTypographyMetricsPreflight({ characterSource: mc.text, fontFamily: 'Inter', fontWeight: 600 }, 64);
      const baseCfg = {
        ...createDefaultGenerationConfig(),
        qualityTier: 'HIGH', minGlyphSize: boundsH.minGlyphSize, maxGlyphSize: boundsH.maxGlyphSize,
        fontFamily: 'Inter', fontWeight: 600, characterSource: mc.text, characterSourceMode: mc.mode,
        exposureEV: 0, colorVibrance: 1.1, backgroundResidualStrength: 0.15, backgroundColor: '#07080B',
        seed: 104729, generationId: 1, animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
      };
      const sB = await solvePortraitTargets(prepH.grids, prepH.aspectRatio, baseCfg, pf);
      const sF = await solvePortraitTargets(prepH.grids, prepH.aspectRatio, { ...baseCfg, focusRegions: singleHigh }, pf);
      const dec = (s) => decodeContractBToComposition({ generationId: 1, seed: baseCfg.seed, aspectRatio: s.aspectRatio, widthNorm: s.widthNorm, heightNorm: s.heightNorm, uniqueGraphemes: s.uniqueGraphemes, targetCount: s.targetCount, packedTargetsBuffer: s.packedTargetsBuffer });
      const cB = dec(sB), cF = dec(sF);
      const faceBox = regions.find(r => r.label === 'Face');
      const eyeBox = regions.find(r => r.label === 'EyesGlasses');
      modes.push({
        mode: mc.mode,
        baseTotal: cB.targets.length, focusTotal: cF.targets.length,
        baseFace: countInBox(cB, faceBox).total, focusFace: countInBox(cF, faceBox).total,
        baseEyes: countInBox(cB, eyeBox).total, focusEyes: countInBox(cF, eyeBox).total,
        sat: checkSat(cF, pf),
        seqPct: checkSequence(cF, mc.mode, pf),
        toneCorr: (mc.mode === 'letters' || mc.mode === 'numbers') ? measureToneCorr(cF, pf) : null,
      });
    }
    prepH.close();

    const tiers = [];
    for (const tier of ['LOW', 'MEDIUM', 'HIGH', 'ULTRA']) {
      const prep = await prepImage(jpegB64, tier);
      const b = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
      const pf = await computeTypographyMetricsPreflight({ characterSource: 'DIVYANSHU', fontFamily: 'Inter', fontWeight: 600 }, 64);
      const cfg = {
        ...createDefaultGenerationConfig(),
        qualityTier: tier, minGlyphSize: b.minGlyphSize, maxGlyphSize: b.maxGlyphSize,
        fontFamily: 'Inter', fontWeight: 600, characterSource: 'DIVYANSHU', characterSourceMode: 'custom',
        exposureEV: 0, colorVibrance: 1.1, backgroundResidualStrength: 0.15, backgroundColor: '#07080B',
        seed: 104729, generationId: 1, animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
      };
      const t0 = performance.now();
      const sB = await solvePortraitTargets(prep.grids, prep.aspectRatio, cfg, pf);
      const baseMs = performance.now() - t0;
      const t1 = performance.now();
      const sF = await solvePortraitTargets(prep.grids, prep.aspectRatio, { ...cfg, focusRegions: singleHigh }, pf);
      const focusMs = performance.now() - t1;
      const dec = (s) => decodeContractBToComposition({ generationId: 1, seed: cfg.seed, aspectRatio: s.aspectRatio, widthNorm: s.widthNorm, heightNorm: s.heightNorm, uniqueGraphemes: s.uniqueGraphemes, targetCount: s.targetCount, packedTargetsBuffer: s.packedTargetsBuffer });
      const cB = dec(sB), cF = dec(sF);
      const faceBox = regions.find(r => r.label === 'Face');
      tiers.push({
        tier, baseTotal: cB.targets.length, focusTotal: cF.targets.length,
        baseFace: countInBox(cB, faceBox).total, focusFace: countInBox(cF, faceBox).total,
        baseMs, focusMs, sat: checkSat(cF, pf), seqPct: checkSequence(cF, 'custom', pf),
      });
      prep.close();
    }
    return { modes, tiers };
  },
  async stitch({ title, panels, cols, panelW, panelH }) {
    const rows = Math.ceil(panels.length / cols), pad = 12, labelH = 24, titleH = 36;
    const c = document.createElement('canvas'); c.width = cols * panelW + (cols + 1) * pad; c.height = titleH + rows * (panelH + labelH) + (rows + 1) * pad;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#0e1116'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#f8fafc'; ctx.font = '600 15px Inter, sans-serif'; ctx.fillText(title, pad, 24);
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i], x = pad + (i % cols) * (panelW + pad), y = titleH + pad + Math.floor(i / cols) * (panelH + labelH + pad);
      const img = new Image(); img.src = p.dataUrl; await img.decode();
      if (p.crop) ctx.drawImage(img, p.crop.x * img.width, p.crop.y * img.height, p.crop.w * img.width, p.crop.h * img.height, x, y, panelW, panelH);
      else ctx.drawImage(img, x, y, panelW, panelH);
      if (p.overlay) {
        for (const r of p.overlay) {
          ctx.save();
          ctx.strokeStyle = r.priority === 'high' ? '#7C6AF6' : r.priority === 'medium' ? '#F59E0B' : '#38BDF8';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.ellipse(x + r.x * panelW, y + r.y * panelH, r.rx * panelW, r.ry * panelH, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.strokeRect(x, y, panelW, panelH);
      ctx.fillStyle = '#e2e8f0'; ctx.font = '600 11px Inter, sans-serif'; ctx.fillText(p.label, x, y + panelH + 16);
    }
    return c.toDataURL('image/png');
  },
};
`;

const plugin = {
  name: 'p12b6-bench',
  resolveId(id) { return id.includes('p12b6-bench.ts') ? '\0p12b6-bench.ts' : null; },
  load(id) { return id === '\0p12b6-bench.ts' ? HARNESS_TS : null; },
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url === '/bench.html') { res.setHeader('Content-Type', 'text/html'); res.end(HARNESS_HTML); return; }
      if (req.url === '/@p12b6-bench.ts') {
        const t = await server.transformRequest('/@p12b6-bench.ts');
        res.setHeader('Content-Type', 'application/javascript'); res.end(t?.code ?? ''); return;
      }
      next();
    });
  },
};

const savePng = (rel, url) => fs.writeFileSync(path.join(OUT_DIR, rel), Buffer.from(url.replace(/^data:image\/png;base64,/, ''), 'base64'));
const loadUrl = (rel) => 'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, rel)).toString('base64');

const server = await createServer({ root: ROOT, logLevel: 'error', plugins: [plugin], server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
page.on('pageerror', (e) => console.error('[pageerror]', e.message));
const externalRequests = [];
page.on('request', (req) => {
  const u = req.url();
  if (!u.startsWith('http://127.0.0.1') && !u.startsWith('blob:') && !u.startsWith('data:')) externalRequests.push(u);
});
await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/bench.html`, { waitUntil: 'networkidle' });
await page.evaluate(() => window.__p12b6.ensureFont());

const allPhotos = [];
const sheetPanels = [];
for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const stem = file.replace(/\..+$/, ''), short = stem.split('_')[2];
  const sc = FOCUS_SCENARIOS[file];
  const r = await page.evaluate((a) => window.__p12b6.runSuiteForPhoto(a), {
    jpegB64: b64, fileName: file, regions: REGIONS[file], scenarios: sc,
  });
  for (const run of r.runs) {
    if (run.dataUrl) {
      savePng(`renders/${stem}-${run.label}.png`, run.dataUrl);
      sheetPanels.push({
        label: `${short} ${run.label} (${run.evalLabel}=${run.evalCount.total}, n=${run.stats.actualTargetCount})`,
        dataUrl: run.dataUrl,
        overlay: run.label === 'baseline' ? null : sc[run.label],
      });
    }
    delete run.dataUrl;
  }
  if (r.sweep.length) {
    const faceBox = REGIONS[PORTRAIT_FILE].find((x) => x.label === 'Face');
    const sweepPanels = [
      { label: `none (Face=${r.runs[0].evalCount.total})`, dataUrl: loadUrl(`renders/${stem}-baseline.png`), crop: faceBox },
    ];
    for (const s of r.sweep) {
      savePng(`renders/${stem}-prio-${s.priority}.png`, s.dataUrl);
      sweepPanels.push({ label: `${s.priority} (Face=${s.evalCount.total}, Eyes=${s.regionCounts.EyesGlasses.total})`, dataUrl: s.dataUrl, crop: faceBox });
      delete s.dataUrl;
    }
    savePng('comparison-sheets/focus-priority-sweep-115916053.png', await page.evaluate((a) => window.__p12b6.stitch(a), {
      title: 'Phase 12B-6 Priority Sweep — 115916053 Face Crop (none → low → medium → high)',
      panels: sweepPanels, cols: 4, panelW: 260, panelH: 240,
    }));

    // Regional crops sheet for 115916053
    const regLabels = ['Face', 'EyesGlasses', 'Hair', 'DarkShirt', 'GreenTree', 'SkyClouds', 'OchreLedge'];
    const rPanels = [];
    for (const lbl of regLabels) {
      const box = REGIONS[PORTRAIT_FILE].find((x) => x.label === lbl);
      for (const key of ['baseline', 'single_high', 'multi']) {
        rPanels.push({ label: `${lbl} (${key})`, dataUrl: loadUrl(`renders/${stem}-${key}.png`), crop: box });
      }
    }
    savePng('regional-crops/focus-regions-115916053.png', await page.evaluate((a) => window.__p12b6.stitch(a), {
      title: 'Phase 12B-6 Regional Crops — 115916053 (baseline vs single_high vs multi)',
      panels: rPanels, cols: 3, panelW: 250, panelH: 180,
    }));
  }
  allPhotos.push(r);
  console.log(`\n=== ${file} (cleared===baseline: ${r.clearedMatchesBaseline}) ===`);
  console.table(r.runs.map((x) => ({
    scenario: x.label, n: x.stats.actualTargetCount,
    P1: x.stats.passCounts[0], P2: x.stats.passCounts[1], P3: x.stats.passCounts[2],
    [x.evalLabel]: x.evalCount.total, evalP0: x.evalCount.p0,
    nonFocus: x.nonFocusTotal, sat: x.satCollisions, det: x.deterministic, ms: Math.round(x.solveMs),
  })));
  if (r.sweep.length) {
    console.log('Priority sweep (115916053 Face):');
    console.table(r.sweep.map((s) => ({ priority: s.priority, n: s.stats.actualTargetCount, Face: s.evalCount.total, FaceP0: s.evalCount.p0, Eyes: s.regionCounts.EyesGlasses.total, Hair: s.regionCounts.Hair.total, sat: s.satCollisions })));
  }
}

savePng('comparison-sheets/focus-5-photos-scenarios.png', await page.evaluate((a) => window.__p12b6.stitch(a), {
  title: 'Phase 12B-6 Five Demo Photos — baseline / single_high / multi / overlap (HIGH, seed 104729)',
  panels: sheetPanels, cols: 4, panelW: 260, panelH: 346,
}));

const pB64 = fs.readFileSync(path.join(DEMO_DIR, PORTRAIT_FILE)).toString('base64');
const mt = await page.evaluate((a) => window.__p12b6.runModesAndTiers(a), {
  jpegB64: pB64, regions: REGIONS[PORTRAIT_FILE], singleHigh: FOCUS_SCENARIOS[PORTRAIT_FILE].single_high,
});
console.log('\n=== 4 Modes (115916053 HIGH, single_high on Face) ===');
console.table(mt.modes);
console.log('\n=== 4 Tiers (115916053 custom, single_high on Face) ===');
console.table(mt.tiers);

await browser.close();
await server.close();
fs.writeFileSync(path.join(OUT_DIR, 'data', 'p6-benchmark.json'), JSON.stringify({
  externalRequestCount: externalRequests.length,
  photos: allPhotos,
  modes: mt.modes,
  tiers: mt.tiers,
}, null, 2));
console.log(`DONE. externalRequestCount=${externalRequests.length}`);
