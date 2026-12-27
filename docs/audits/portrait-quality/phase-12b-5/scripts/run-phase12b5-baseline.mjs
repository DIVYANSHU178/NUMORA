import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const TAG = process.argv.includes('--mode=after') ? 'after' : 'before';
const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-5');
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
const TIER_CASES = ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'];

const HARNESS_HTML = `<!doctype html><html><head><meta charset="UTF-8" />
<style>@font-face{font-family:'Inter';font-style:normal;font-weight:600;font-display:block;src:url('/fonts/inter-latin-600-normal.woff2') format('woff2');}html,body{margin:0;background:#07080B;}</style>
</head><body><script type="module" src="/@p12b5-diag.ts"></script></body></html>`;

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
import { buildSubjectAnalysis } from '/src/engine/portrait/subjectAnalysis.ts';

function b64ToU8(b64){const bin=atob(b64);const o=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)o[i]=bin.charCodeAt(i);return o;}
function clamp(v, lo, hi){return v < lo ? lo : v > hi ? hi : v;}
function pct(arr, q){if(!arr.length)return 0;const s=Float32Array.from(arr);s.sort();return s[Math.min(s.length-1,Math.floor(q*(s.length-1)))] ?? 0;}
async function sha256Hex(buf){const d=await crypto.subtle.digest('SHA-256', buf);return Array.from(new Uint8Array(d)).map(x=>x.toString(16).padStart(2,'0')).join('');}

// Compute local gradient orientation coherence (structure tensor coherence in [0,1])
// High (~0.7-1.0) = coherent boundary (face contour, glasses frame, roof, branch silhouette)
// Low  (~0.0-0.3) = isotropic repetitive clutter (dense leaf canopy / fine noise)
function computeOrientationCoherence(grids, radius = 3) {
  const { width, height, edgeMagnitude, edgeAngle } = grids;
  const n = width * height;
  const jxx = new Float32Array(n), jyy = new Float32Array(n), jxy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const m = edgeMagnitude[i] ?? 0;
    const a = edgeAngle[i] ?? 0;
    const gx = Math.cos(a) * m, gy = Math.sin(a) * m;
    jxx[i] = gx * gx; jyy[i] = gy * gy; jxy[i] = gx * gy;
  }
  const coh = new Float32Array(n);
  // Integral images for fast O(N) box sum
  const makeSat = (src) => {
    const sat = new Float64Array((width + 1) * (height + 1));
    for (let y = 0; y < height; y++) {
      let rowSum = 0;
      const sRow = (y + 1) * (width + 1), pRow = y * (width + 1), dRow = y * width;
      for (let x = 0; x < width; x++) {
        rowSum += src[dRow + x];
        sat[sRow + x + 1] = sat[pRow + x + 1] + rowSum;
      }
    }
    return sat;
  };
  const sxx = makeSat(jxx), syy = makeSat(jyy), sxy = makeSat(jxy);
  const box = (sat, x0, y0, x1, y1) => {
    const stride = width + 1;
    return sat[(y1 + 1) * stride + (x1 + 1)] - sat[y0 * stride + (x1 + 1)] - sat[(y1 + 1) * stride + x0] + sat[y0 * stride + x0];
  };
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(width - 1, x + radius);
      const a = box(sxx, x0, y0, x1, y1);
      const b = box(syy, x0, y0, x1, y1);
      const c = box(sxy, x0, y0, x1, y1);
      const trace = a + b;
      if (trace <= 1e-6) { coh[y * width + x] = 0; continue; }
      const diff = a - b;
      coh[y * width + x] = clamp(Math.sqrt(diff * diff + 4 * c * c) / trace, 0, 1);
    }
  }
  return coh;
}

function analyzeRegionsAndRidge(grids, regions, requestedTargetCount, coherence, comp, pf) {
  const { width, height, saliency, edgeMagnitude, dog, localContrast, alphaMask } = grids;
  const n = width * height;
  const pass1Cap = Math.floor(0.3 * requestedTargetCount);
  let maxSal = 0;
  for (let i = 0; i < n; i++) if (saliency[i] > maxSal) maxSal = saliency[i];
  const adaptiveFloor = Math.min(0.25, maxSal * 0.55);
  const tauHigh = clamp(pct(saliency, 0.8), adaptiveFloor, 0.65);

  const ridgeIndices = [];
  if (maxSal > 0.02) {
    for (let i = 0; i < n; i++) {
      if ((alphaMask[i] ?? 1) >= 0.1 && (saliency[i] ?? 0) >= tauHigh) ridgeIndices.push(i);
    }
  }
  ridgeIndices.sort((a, b) => {
    const d = (saliency[b] ?? 0) - (saliency[a] ?? 0);
    return Math.abs(d) > 1e-6 ? d : a - b;
  });

  // Determine exact Pass 1 saliency at placed P0 targets
  const hw = comp.widthNorm * 0.5, hh = comp.heightNorm * 0.5;
  let minP0Sal = 1, maxP0Sal = 0, p0Count = 0;
  for (const t of comp.targets) {
    if (t.priority !== 0) continue;
    p0Count++;
    const px = clamp(Math.floor(((t.targetX + hw) / comp.widthNorm) * width), 0, width - 1);
    const py = clamp(Math.floor(((t.targetY + hh) / comp.heightNorm) * height), 0, height - 1);
    const s = saliency[py * width + px] ?? 0;
    if (s < minP0Sal) minP0Sal = s;
    if (s > maxP0Sal) maxP0Sal = s;
  }

  // Build spatial density grid (24x32 bins) for Pass 1 spatial clustering metric
  const totalP0 = Math.max(1, p0Count);
  const totalAll = Math.max(1, comp.targets.length);
  const regionStats = {};
  const subjectRes = buildSubjectAnalysis(grids);

  for (const r of regions ?? []) {
    const x0 = Math.max(0, Math.floor(r.x * width));
    const y0 = Math.max(0, Math.floor(r.y * height));
    const x1 = Math.min(width, Math.ceil((r.x + r.w) * width));
    const y1 = Math.min(height, Math.ceil((r.y + r.h) * height));
    const areaPx = Math.max(1, (x1 - x0) * (y1 - y0));
    const areaShare = areaPx / n;
    let salSum = 0, edgeSum = 0, dogSum = 0, conSum = 0, cohSum = 0, subSum = 0, ridgeCount = 0, ridgeTopCount = 0;
    const salVals = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * width + x;
        const s = saliency[i] ?? 0;
        salSum += s; edgeSum += edgeMagnitude[i] ?? 0; dogSum += dog[i] ?? 0;
        conSum += localContrast[i] ?? 0; cohSum += coherence[i] ?? 0;
        subSum += subjectRes.map.data[i] ?? 0.5;
        salVals.push(s);
        if ((alphaMask[i] ?? 1) >= 0.1 && s >= tauHigh) {
          ridgeCount++;
          if (s >= minP0Sal) ridgeTopCount++;
        }
      }
    }

    let p0 = 0, p1 = 0, p2 = 0, p0CohSum = 0, p0EdgeSum = 0, p0SalSum = 0;
    const subBins = new Uint16Array(64); // 8x8 occupancy concentration inside region
    for (const t of comp.targets) {
      const u = (t.targetX + hw) / comp.widthNorm;
      const v = (t.targetY + hh) / comp.heightNorm;
      if (u >= r.x && u < r.x + r.w && v >= r.y && v < r.y + r.h) {
        if (t.priority === 0) {
          p0++;
          const px = clamp(Math.floor(u * width), 0, width - 1);
          const py = clamp(Math.floor(v * height), 0, height - 1);
          const idx = py * width + px;
          p0CohSum += coherence[idx] ?? 0;
          p0EdgeSum += edgeMagnitude[idx] ?? 0;
          p0SalSum += saliency[idx] ?? 0;
          const bx = clamp(Math.floor(((u - r.x) / Math.max(1e-6, r.w)) * 8), 0, 7);
          const by = clamp(Math.floor(((v - r.y) / Math.max(1e-6, r.h)) * 8), 0, 7);
          subBins[by * 8 + bx]++;
        } else if (t.priority === 1) p1++;
        else p2++;
      }
    }
    const maxBin = Math.max(...subBins);
    const meanBin = p0 / 64;
    regionStats[r.label] = {
      areaShare,
      meanSal: salSum / areaPx,
      p90Sal: pct(salVals, 0.9),
      meanEdge: edgeSum / areaPx,
      meanDog: dogSum / areaPx,
      meanContrast: conSum / areaPx,
      meanCoherence: cohSum / areaPx,
      meanSubject: subSum / areaPx,
      ridgeCount,
      ridgeShare: ridgeIndices.length ? ridgeCount / ridgeIndices.length : 0,
      ridgeAtOrAboveCutoff: ridgeTopCount,
      p0, p0Share: p0 / totalP0,
      p0DensityPerArea: (p0 / totalP0) / areaShare,
      p0MeanCoherence: p0 ? p0CohSum / p0 : 0,
      p0MeanEdge: p0 ? p0EdgeSum / p0 : 0,
      p0MeanSal: p0 ? p0SalSum / p0 : 0,
      p0AcceptVsRidge: ridgeCount ? p0 / ridgeCount : 0,
      p0ClusterPeakToMean: meanBin > 0 ? maxBin / meanBin : 0,
      p1, p2,
      total: p0 + p1 + p2,
      totalShare: (p0 + p1 + p2) / totalAll,
      totalDensityPerArea: ((p0 + p1 + p2) / totalAll) / areaShare,
    };
  }

  // Independent SAT collision check on final emitted targets
  const aspectByChar = new Map(pf.metricsByGlyph.map(m => [m.char, m.aspectRatio]));
  const aMax = pf.maxGlyphAspectRatio;
  const maxS = Math.max(...comp.targets.map(t => t.targetSize), 0.01);
  const sh = new SpatialHashGrid(comp.widthNorm, comp.heightNorm, maxS * Math.hypot(aMax, 1) * 0.55, comp.targets.length + 1);
  let satCollisions = 0;
  for (const t of comp.targets) {
    const asp = Math.min(aMax, aspectByChar.get(t.char) ?? aMax);
    const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1.0);
    if (!sh.canPlaceFootprint(t.targetX, t.targetY, fp)) satCollisions++;
    sh.insertFootprint(t.targetX, t.targetY, fp);
  }

  // Exact reading order check for custom/words
  return {
    maxSal, tauHigh, adaptiveFloor,
    ridgeTotal: ridgeIndices.length,
    pass1Cap,
    p0Placed: p0Count,
    p0MinSal: p0Count ? minP0Sal : 0,
    p0MaxSal: p0Count ? maxP0Sal : 0,
    satCollisions,
    regionStats,
  };
}

function checkSequenceMatch(comp, config, pf) {
  if (config.characterSourceMode !== 'custom' && config.characterSourceMode !== 'words') return null;
  const seq = pf.visibleSequence.filter(c => c !== ' ');
  if (!seq.length) return null;
  let matches = 0;
  for (let i = 0; i < comp.targets.length; i++) {
    if (comp.targets[i].char === seq[i % seq.length]) matches++;
  }
  return { total: comp.targets.length, matches, pct: comp.targets.length ? matches / comp.targets.length : 1 };
}

window.__p12b5 = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHU NUMORA PORTRAIT LIGHT');
    await document.fonts.ready;
  },
  async runCase({ jpegB64, fileName, tier, characterSource, characterSourceMode, regions, renderImage = false, checkDeterminism = false }) {
    const blob = new Blob([b64ToU8(jpegB64)], { type: 'image/jpeg' });
    const objectUrl = URL.createObjectURL(blob);
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const natW = bitmap.width, natH = bitmap.height;
    const profile = QUALITY_TIER_PROFILES[tier], bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const config = {
      ...createDefaultGenerationConfig(),
      qualityTier: tier,
      minGlyphSize: bounds.minGlyphSize,
      maxGlyphSize: bounds.maxGlyphSize,
      fontFamily: 'Inter',
      fontWeight: 600,
      characterSource,
      characterSourceMode,
      exposureEV: 0,
      colorVibrance: 1.1,
      backgroundResidualStrength: 0.15,
      backgroundColor: '#07080B',
      seed: 104729,
      generationId: 1,
      animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
    };
    const pre = extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, profile.analysisMaxEdgePx, { closeBitmap: true });
    const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, { backgroundColor: config.backgroundColor, subjectFocusBias: config.subjectFocusBias });
    const pf = await computeTypographyMetricsPreflight({ characterSource: config.characterSource, fontFamily: 'Inter', fontWeight: 600 }, 64);

    const t0 = performance.now();
    const solved = await solvePortraitTargets(grids, pre.aspectRatio, config, pf);
    const solveMs = performance.now() - t0;
    const hash1 = await sha256Hex(solved.packedTargetsBuffer);

    let deterministic = null;
    if (checkDeterminism) {
      const solved2 = await solvePortraitTargets(grids, pre.aspectRatio, config, pf);
      const hash2 = await sha256Hex(solved2.packedTargetsBuffer);
      deterministic = hash1 === hash2;
    }

    const comp = decodeContractBToComposition({
      generationId: 1, seed: config.seed, aspectRatio: solved.aspectRatio, widthNorm: solved.widthNorm, heightNorm: solved.heightNorm,
      uniqueGraphemes: solved.uniqueGraphemes, targetCount: solved.targetCount, packedTargetsBuffer: solved.packedTargetsBuffer,
    });

    const coherence = computeOrientationCoherence(grids, 3);
    const analysis = analyzeRegionsAndRidge(grids, regions, solved.stats.requestedTargetCount, coherence, comp, pf);
    const seqCheck = checkSequenceMatch(comp, config, pf);

    let dataUrl = null;
    if (renderImage) {
      const longEdge = 960;
      const rw = pre.aspectRatio >= 1 ? longEdge : Math.round(longEdge * pre.aspectRatio);
      const rh = pre.aspectRatio >= 1 ? Math.round(longEdge / pre.aspectRatio) : longEdge;
      const builtAtlas = await buildSinglePageGlyphAtlas({ uniqueGraphemes: comp.uniqueGraphemes, fontFamily: 'Inter', fontWeight: 600, qualityTier: tier, preflightMetrics: pf });
      const baseSrc = await prepareCroppedSourceTexture({ objectUrl, crop: { x: 0, y: 0, width: 1, height: 1 }, naturalWidthPx: natW, naturalHeightPx: natH, maxTextureSizePx: 1024, exposureEV: 0 });
      const canvas = document.createElement('canvas'); canvas.width = rw; canvas.height = rh; document.body.appendChild(canvas);
      const renderer = new WebGL2PortraitRenderer(canvas, { qualityTier: tier, backgroundColor: '#07080B', backgroundResidualStrength: 0.15, colorVibrance: 1.1, attachResizeObserver: false, contextAttributes: { preserveDrawingBuffer: true, antialias: true, alpha: true } });
      renderer.resize(rw, rh, 1.0);
      renderer.setSourceTexture(baseSrc);
      renderer.setColorVibrance(1.1);
      renderer.setBackgroundResidualStrength(0.15);
      renderer.setCompositionAndAtlas(comp, builtAtlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
      renderer.render(false);
      dataUrl = canvas.toDataURL('image/png');
      renderer.dispose(); canvas.remove(); baseSrc.close();
    }
    URL.revokeObjectURL(objectUrl);

    return {
      fileName, tier, mode: characterSourceMode, characterSource,
      hash: hash1, deterministic, solveMs,
      stats: solved.stats,
      analysis,
      seqCheck,
      dataUrl,
    };
  },
  async renderAnchorOverlay({ jpegB64, tier, characterSource, characterSourceMode }) {
    const blob = new Blob([b64ToU8(jpegB64)], { type: 'image/jpeg' });
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const profile = QUALITY_TIER_PROFILES[tier], bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const config = {
      ...createDefaultGenerationConfig(),
      qualityTier: tier,
      minGlyphSize: bounds.minGlyphSize, maxGlyphSize: bounds.maxGlyphSize,
      fontFamily: 'Inter', fontWeight: 600, characterSource, characterSourceMode,
      exposureEV: 0, colorVibrance: 1.1, backgroundResidualStrength: 0.15, backgroundColor: '#07080B',
      seed: 104729, generationId: 1, animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
    };
    const pre = extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, profile.analysisMaxEdgePx, { closeBitmap: true });
    const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, { backgroundColor: config.backgroundColor, subjectFocusBias: config.subjectFocusBias });
    const pf = await computeTypographyMetricsPreflight({ characterSource: config.characterSource, fontFamily: 'Inter', fontWeight: 600 }, 64);
    const solved = await solvePortraitTargets(grids, pre.aspectRatio, config, pf);
    const comp = decodeContractBToComposition({
      generationId: 1, seed: config.seed, aspectRatio: solved.aspectRatio, widthNorm: solved.widthNorm, heightNorm: solved.heightNorm,
      uniqueGraphemes: solved.uniqueGraphemes, targetCount: solved.targetCount, packedTargetsBuffer: solved.packedTargetsBuffer,
    });
    const rw = 540, rh = Math.round(540 / pre.aspectRatio);
    const c = document.createElement('canvas'); c.width = rw; c.height = rh;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#07080B'; ctx.fillRect(0, 0, rw, rh);
    const hw = comp.widthNorm * 0.5, hh = comp.heightNorm * 0.5;
    // Draw P1/P2 faint grey, P0 (Pass 1 anchors) bright cyan!
    for (const t of comp.targets) {
      const x = ((t.targetX + hw) / comp.widthNorm) * rw;
      const y = ((t.targetY + hh) / comp.heightNorm) * rh;
      if (t.priority === 0) { ctx.fillStyle = '#22d3ee'; ctx.fillRect(x - 1.5, y - 1.5, 3, 3); }
      else { ctx.fillStyle = 'rgba(148,163,184,0.18)'; ctx.fillRect(x - 1, y - 1, 2, 2); }
    }
    return c.toDataURL('image/png');
  },
  async stitch({ title, panels, cols, panelW, panelH }) {
    const rows = Math.ceil(panels.length / cols), pad = 12, labelH = 24, titleH = 36;
    const c = document.createElement('canvas');
    c.width = cols * panelW + (cols + 1) * pad;
    c.height = titleH + rows * (panelH + labelH) + (rows + 1) * pad;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0e1116'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#f8fafc'; ctx.font = '600 15px Inter, sans-serif'; ctx.fillText(title, pad, 24);
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      const x = pad + (i % cols) * (panelW + pad);
      const y = titleH + pad + Math.floor(i / cols) * (panelH + labelH + pad);
      const img = new Image(); img.src = p.dataUrl; await img.decode();
      if (p.crop) ctx.drawImage(img, p.crop.x * img.width, p.crop.y * img.height, p.crop.w * img.width, p.crop.h * img.height, x, y, panelW, panelH);
      else ctx.drawImage(img, x, y, panelW, panelH);
      ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.strokeRect(x, y, panelW, panelH);
      ctx.fillStyle = '#e2e8f0'; ctx.font = '600 12px Inter, sans-serif'; ctx.fillText(p.label, x, y + panelH + 16);
    }
    return c.toDataURL('image/png');
  },
};
`;

const virtualPlugin = {
  name: 'p12b5-diag',
  resolveId(id) { return id.includes('p12b5-diag.ts') ? '\0p12b5-diag.ts' : null; },
  load(id) { return id === '\0p12b5-diag.ts' ? HARNESS_TS : null; },
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url === '/diag.html') { res.setHeader('Content-Type', 'text/html'); res.end(HARNESS_HTML); return; }
      if (req.url === '/@p12b5-diag.ts') {
        const transformed = await server.transformRequest('/@p12b5-diag.ts');
        res.setHeader('Content-Type', 'application/javascript');
        res.end(transformed?.code ?? '');
        return;
      }
      next();
    });
  },
};

const savePng = (rel, url) => fs.writeFileSync(path.join(OUT_DIR, rel), Buffer.from(url.replace(/^data:image\/png;base64,/, ''), 'base64'));
const loadUrl = (rel) => 'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, rel)).toString('base64');

const server = await createServer({ root: ROOT, logLevel: 'error', plugins: [virtualPlugin], server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
page.on('pageerror', (e) => console.error('[pageerror]', e.message));
await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/diag.html`, { waitUntil: 'networkidle' });
await page.evaluate(() => window.__p12b5.ensureFont());

const results = { tag: TAG, fiveByFour: [], portraitTiers: [] };

for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const stem = file.replace(/\..+$/, '');
  for (const mc of MODE_CASES) {
    const renderImg = mc.mode === 'custom';
    const checkDet = file === PORTRAIT_FILE && mc.mode === 'custom';
    const r = await page.evaluate((a) => window.__p12b5.runCase(a), {
      jpegB64: b64, fileName: file, tier: 'HIGH',
      characterSource: mc.text, characterSourceMode: mc.mode,
      regions: REGIONS[file] ?? [], renderImage: renderImg, checkDeterminism: checkDet,
    });
    if (r.dataUrl) savePng(`renders/${TAG}-${stem}-custom-HIGH.png`, r.dataUrl);
    const { dataUrl, ...clean } = r; void dataUrl;
    results.fiveByFour.push(clean);
    if (mc.mode === 'custom') {
      const ov = await page.evaluate((a) => window.__p12b5.renderAnchorOverlay(a), {
        jpegB64: b64, tier: 'HIGH', characterSource: mc.text, characterSourceMode: mc.mode,
      });
      savePng(`renders/${TAG}-${stem}-anchors.png`, ov);
      console.log(`[${TAG}] ${file} custom HIGH: n=${clean.stats.actualTargetCount} P1=${clean.stats.passCounts[0]}/${clean.analysis.pass1Cap} (ridge=${clean.analysis.ridgeTotal}) P2=${clean.stats.passCounts[1]} P3=${clean.stats.passCounts[2]} sat=${clean.analysis.satCollisions} det=${clean.deterministic} ms=${clean.solveMs.toFixed(0)}`);
      for (const [k, v] of Object.entries(clean.analysis.regionStats)) {
        console.log(`   ${k.padEnd(18)} area=${(v.areaShare*100).toFixed(1)}% ridge=${v.ridgeCount}(${(v.ridgeShare*100).toFixed(1)}%) P0=${v.p0}(${(v.p0Share*100).toFixed(1)}%, dens=${v.p0DensityPerArea.toFixed(2)}x) coh=${v.meanCoherence.toFixed(2)} p0Coh=${v.p0MeanCoherence.toFixed(2)} edge=${v.meanEdge.toFixed(2)} sub=${v.meanSubject.toFixed(2)} total=${v.total}`);
      }
    }
  }
}

const pB64 = fs.readFileSync(path.join(DEMO_DIR, PORTRAIT_FILE)).toString('base64');
for (const t of TIER_CASES) {
  const r = await page.evaluate((a) => window.__p12b5.runCase(a), {
    jpegB64: pB64, fileName: PORTRAIT_FILE, tier: t,
    characterSource: 'DIVYANSHU', characterSourceMode: 'custom',
    regions: REGIONS[PORTRAIT_FILE], renderImage: true, checkDeterminism: false,
  });
  savePng(`renders/${TAG}-115916053-custom-${t}.png`, r.dataUrl);
  const { dataUrl, ...clean } = r; void dataUrl;
  results.portraitTiers.push(clean);
  console.log(`[${TAG}] 115916053 ${t}: n=${clean.stats.actualTargetCount} P1=${clean.stats.passCounts[0]} P2=${clean.stats.passCounts[1]} P3=${clean.stats.passCounts[2]} FaceP0=${clean.analysis.regionStats.Face.p0} EyesP0=${clean.analysis.regionStats.EyesGlasses.p0} HairP0=${clean.analysis.regionStats.Hair.p0} TreeP0=${clean.analysis.regionStats.GreenTree.p0} ms=${clean.solveMs.toFixed(0)}`);
}

if (TAG === 'after') {
  // Stitch visual comparisons
  const pStem = PORTRAIT_FILE.replace(/\..+$/, '');
  const pRegs = REGIONS[PORTRAIT_FILE];
  const panels5 = [];
  const anchorPanels = [];
  for (const f of demoFiles) {
    const st = f.replace(/\..+$/, ''), sh = st.split('_')[2];
    panels5.push({ label: `${sh} BEFORE`, dataUrl: loadUrl(`renders/before-${st}-custom-HIGH.png`) });
    panels5.push({ label: `${sh} AFTER`, dataUrl: loadUrl(`renders/after-${st}-custom-HIGH.png`) });
    anchorPanels.push({ label: `${sh} P1 BEFORE`, dataUrl: loadUrl(`renders/before-${st}-anchors.png`) });
    anchorPanels.push({ label: `${sh} P1 AFTER`, dataUrl: loadUrl(`renders/after-${st}-anchors.png`) });
  }
  savePng('comparison-sheets/before-after-5-photos.png', await page.evaluate((a) => window.__p12b5.stitch(a), { title: 'Phase 12B-5 Before vs After — 5 Demo Photos (custom HIGH, 15% res)', panels: panels5, cols: 2, panelW: 360, panelH: 480 }));
  savePng('comparison-sheets/before-after-pass1-anchors.png', await page.evaluate((a) => window.__p12b5.stitch(a), { title: 'Phase 12B-5 Pass 1 Anchor Map (Cyan = P0) — Before vs After', panels: anchorPanels, cols: 2, panelW: 320, panelH: 426 }));

  const regLabels = ['Face', 'EyesGlasses', 'Hair', 'DarkShirt', 'GreenTree', 'SkyClouds', 'OchreLedge'];
  const rPanels = [];
  for (const lbl of regLabels) {
    const box = pRegs.find(r => r.label === lbl);
    rPanels.push({ label: `${lbl} BEFORE`, dataUrl: loadUrl(`renders/before-${pStem}-custom-HIGH.png`), crop: box });
    rPanels.push({ label: `${lbl} AFTER`, dataUrl: loadUrl(`renders/after-${pStem}-custom-HIGH.png`), crop: box });
  }
  savePng('regional-crops/before-after-regions-115916053.png', await page.evaluate((a) => window.__p12b5.stitch(a), { title: 'Phase 12B-5 Regional Crops Before vs After (115916053, custom HIGH)', panels: rPanels, cols: 2, panelW: 320, panelH: 220 }));

  const tPanels = [];
  for (const t of TIER_CASES) {
    tPanels.push({ label: `${t} BEFORE`, dataUrl: loadUrl(`renders/before-115916053-custom-${t}.png`) });
    tPanels.push({ label: `${t} AFTER`, dataUrl: loadUrl(`renders/after-115916053-custom-${t}.png`) });
  }
  savePng('comparison-sheets/before-after-4-tiers-115916053.png', await page.evaluate((a) => window.__p12b5.stitch(a), { title: 'Phase 12B-5 Four Quality Tiers Before vs After (115916053, custom)', panels: tPanels, cols: 2, panelW: 300, panelH: 400 }));
}

await browser.close();
await server.close();
fs.writeFileSync(path.join(OUT_DIR, 'data', `metrics-${TAG}.json`), JSON.stringify(results, null, 2));
console.log(`[${TAG}] DONE.`);
