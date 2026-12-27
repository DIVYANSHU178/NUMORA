import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-5');
const DEMO_DIR = path.join(ROOT, 'demo');
const REGIONS = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'docs/audits/portrait-quality/phase-12a/data/verified-regions.json'), 'utf8'),
);

const demoFiles = fs.readdirSync(DEMO_DIR).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
const PORTRAIT_FILE = 'IMG_20260915_115916053_HDR.jpg';

const HARNESS_HTML = `<!doctype html><html><body style="margin:0;background:#07080B"><script type="module" src="/@p12b5-abl.ts"></script></body></html>`;
const HARNESS_TS = `
import { QUALITY_TIER_PROFILES, CANONICAL_ANIMATION_DURATION_MS } from '/src/types/contracts.ts';
import { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } from '/src/state/studioConfig.ts';
import { extractCroppedRgbaFromBitmap } from '/src/engine/image/imagePreprocess.ts';
import { analyzeImagePixels } from '/src/engine/image/imageAnalysis.ts';
import { computeTypographyMetricsPreflight } from '/src/engine/typography/typographyPreflight.ts';
import { computeCanonicalPortraitDimensions } from '/src/engine/image/imagePreprocess.ts';
import { SpatialHashGrid, computeEffectiveRadius, computeGlyphFootprint } from '/src/engine/portrait/spatialHash.ts';
import { createMulberry32 } from '/src/utils/prng.ts';

function b64ToU8(b64){const bin=atob(b64);const o=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)o[i]=bin.charCodeAt(i);return o;}
function clamp(v, lo, hi){return v < lo ? lo : v > hi ? hi : v;}
function smoothstep(e0, e1, x){const t=clamp((x-e0)/Math.max(1e-6,e1-e0),0,1);return t*t*(3-2*t);}
function pct(arr, q){if(!arr.length)return 0;const s=Float32Array.from(arr);s.sort();return s[Math.min(s.length-1,Math.floor(q*(s.length-1)))] ?? 0;}

function computeCoherence(grids) {
  const { width, height, edgeMagnitude, edgeAngle } = grids;
  const r = Math.max(2, Math.min(4, Math.round(Math.min(width, height) / 128)));
  const n = width * height;
  const jxx = new Float32Array(n), jyy = new Float32Array(n), jxy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const m = edgeMagnitude[i] ?? 0, a = edgeAngle[i] ?? 0;
    const gx = Math.cos(a) * m, gy = Math.sin(a) * m;
    jxx[i] = gx * gx; jyy[i] = gy * gy; jxy[i] = gx * gy;
  }
  const makeSat = (src) => {
    const sat = new Float64Array((width + 1) * (height + 1));
    for (let y = 0; y < height; y++) {
      let row = 0;
      const sr = (y + 1) * (width + 1), pr = y * (width + 1), dr = y * width;
      for (let x = 0; x < width; x++) { row += src[dr + x]; sat[sr + x + 1] = sat[pr + x + 1] + row; }
    }
    return sat;
  };
  const sxx = makeSat(jxx), syy = makeSat(jyy), sxy = makeSat(jxy);
  const stride = width + 1;
  const box = (s, x0, y0, x1, y1) => s[(y1+1)*stride+(x1+1)] - s[y0*stride+(x1+1)] - s[(y1+1)*stride+x0] + s[y0*stride+x0];
  const coh = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(height - 1, y + r);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(width - 1, x + r);
      const a = box(sxx, x0, y0, x1, y1), b = box(syy, x0, y0, x1, y1), c = box(sxy, x0, y0, x1, y1);
      const tr = a + b;
      coh[y * width + x] = tr > 1e-6 ? clamp(Math.sqrt((a - b) * (a - b) + 4 * c * c) / tr, 0, 1) : 0;
    }
  }
  return coh;
}

function simulatePass1(grids, aspect, config, pf, coh, variant) {
  const { width, height, saliency, edgeMagnitude, edgeAngle, alphaMask } = grids;
  const { widthNorm, heightNorm } = computeCanonicalPortraitDimensions(aspect);
  const halfW = widthNorm * 0.5, halfH = heightNorm * 0.5;
  const sUpper = Math.min(config.maxGlyphSize, 0.12 * Math.min(widthNorm, heightNorm));
  const sMin = Math.min(config.minGlyphSize, 0.85 * sUpper);
  const sMid = 0.5 * (sMin + sUpper);
  const pass1Cap = Math.floor(0.3 * QUALITY_TIER_PROFILES[config.qualityTier].maxParticles);
  const spacing = config.spacingFactor;
  const aMax = pf.maxGlyphAspectRatio;
  const rMax = computeEffectiveRadius(sUpper, aMax, spacing);
  const sh = new SpatialHashGrid(widthNorm, heightNorm, rMax, pass1Cap + 1);
  const prng = createMulberry32(config.seed);

  let maxSal = 0;
  for (let i = 0; i < saliency.length; i++) if (saliency[i] > maxSal) maxSal = saliency[i];
  const adaptiveFloor = Math.min(0.25, maxSal * 0.55);
  const tauHigh = clamp(pct(saliency, 0.8), adaptiveFloor, 0.65);

  const scoreArr = new Float32Array(width * height);
  const ridge = [];
  for (let idx = 0; idx < width * height; idx++) {
    if ((alphaMask[idx] ?? 1) < 0.1) continue;
    const s = saliency[idx] ?? 0;
    if (s < tauHigh) continue;
    const c = coh[idx] ?? 0;
    const e = edgeMagnitude[idx] ?? 0;
    if (variant === 'baseline') {
      scoreArr[idx] = s; ridge.push(idx);
    } else if (variant === 'coh_gate_55') {
      if (c >= 0.55 || e >= 0.75) { scoreArr[idx] = s * (0.4 + 0.6 * c); ridge.push(idx); }
    } else if (variant === 'coh_gate_62') {
      if (c >= 0.62 || e >= 0.80) { scoreArr[idx] = s * (0.4 + 0.6 * c); ridge.push(idx); }
    } else if (variant === 'coh_gate_65') {
      if (c >= 0.65 || e >= 0.82) { scoreArr[idx] = s * (0.35 + 0.65 * c); ridge.push(idx); }
    } else if (variant === 'coh_soft_72') {
      const w = 0.25 + 0.75 * smoothstep(0.32, 0.75, c);
      const sc = s * w;
      if (sc >= tauHigh * 0.82 || e >= 0.78) { scoreArr[idx] = sc; ridge.push(idx); }
    } else if (variant === 'coh_gate_60_nocluster') {
      if (c >= 0.60 || e >= 0.78) { scoreArr[idx] = s * (0.35 + 0.65 * c); ridge.push(idx); }
    }
  }
  ridge.sort((a, b) => {
    const d = scoreArr[b] - scoreArr[a];
    return Math.abs(d) > 1e-6 ? d : a - b;
  });

  const pxToX = (px) => ((px + 0.5) / width - 0.5) * widthNorm;
  const pxToY = (py) => ((py + 0.5) / height - 0.5) * heightNorm;
  const pxStepX = widthNorm / width, pxStepY = heightNorm / height;

  // Mild spatial density guard for isotropic areas in coh_gate_60_nocluster
  const gridCols = 24, gridRows = Math.max(16, Math.round(24 / aspect));
  const cellCounts = new Uint16Array(gridCols * gridRows);

  const placed = [];
  for (let i = 0; i < ridge.length && placed.length < pass1Cap; i++) {
    const idx = ridge[i];
    const py = Math.floor(idx / width), px = idx - py * width;
    const eMag = edgeMagnitude[idx] ?? 0;
    const c = coh[idx] ?? 0;
    const cx = clamp(pxToX(px) + (prng.next() - 0.5) * 0.7 * pxStepX, -halfW, halfW);
    const cy = clamp(pxToY(py) + (prng.next() - 0.5) * 0.7 * pxStepY, -halfH, halfH);
    if (variant === 'coh_gate_60_nocluster' && c < 0.75) {
      const gx = clamp(Math.floor(((cx + halfW) / widthNorm) * gridCols), 0, gridCols - 1);
      const gy = clamp(Math.floor(((cy + halfH) / heightNorm) * gridRows), 0, gridRows - 1);
      if (cellCounts[gy * gridCols + gx] >= 6) continue;
    }
    const size = clamp(sMin + (sMid - sMin) * 0.55 * (1 - eMag), sMin, sUpper);
    const rot = eMag > 0.05 ? ((edgeAngle[idx] ?? 0) + Math.PI * 0.5) : 0;
    const fp = computeGlyphFootprint(size, aMax, rot, spacing);
    if (sh.canPlaceFootprint(cx, cy, fp)) {
      sh.insertFootprint(cx, cy, fp);
      placed.push({ cx, cy, c, eMag });
      const gx = clamp(Math.floor(((cx + halfW) / widthNorm) * gridCols), 0, gridCols - 1);
      const gy = clamp(Math.floor(((cy + halfH) / heightNorm) * gridRows), 0, gridRows - 1);
      cellCounts[gy * gridCols + gx]++;
    }
  }
  return { placed, ridgeLen: ridge.length, widthNorm, heightNorm };
}

window.__p12b5abl = {
  async run({ jpegB64, regions, renderOverlay = false }) {
    const blob = new Blob([b64ToU8(jpegB64)], { type: 'image/jpeg' });
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const tier = 'HIGH';
    const profile = QUALITY_TIER_PROFILES[tier], bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const config = {
      ...createDefaultGenerationConfig(), qualityTier: tier,
      minGlyphSize: bounds.minGlyphSize, maxGlyphSize: bounds.maxGlyphSize,
      fontFamily: 'Inter', fontWeight: 600, characterSource: 'DIVYANSHU', characterSourceMode: 'custom',
      seed: 104729, generationId: 1, animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
    };
    const pre = extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, profile.analysisMaxEdgePx, { closeBitmap: true });
    const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, { backgroundColor: '#07080B', subjectFocusBias: config.subjectFocusBias });
    const pf = await computeTypographyMetricsPreflight({ characterSource: 'DIVYANSHU', fontFamily: 'Inter', fontWeight: 600 }, 64);
    const tC = performance.now();
    const coh = computeCoherence(grids);
    const cohMs = performance.now() - tC;

    const variants = ['baseline', 'coh_gate_55', 'coh_gate_62', 'coh_gate_65', 'coh_soft_72', 'coh_gate_60_nocluster'];
    const out = { cohMs, variants: {} };
    const overlays = {};
    for (const v of variants) {
      const sim = simulatePass1(grids, pre.aspectRatio, config, pf, coh, v);
      const hw = sim.widthNorm * 0.5, hh = sim.heightNorm * 0.5;
      const byRegion = {};
      for (const r of regions) {
        let cnt = 0;
        for (const p of sim.placed) {
          const u = (p.cx + hw) / sim.widthNorm, vv = (p.cy + hh) / sim.heightNorm;
          if (u >= r.x && u < r.x + r.w && vv >= r.y && vv < r.y + r.h) cnt++;
        }
        byRegion[r.label] = cnt;
      }
      out.variants[v] = { total: sim.placed.length, ridgeLen: sim.ridgeLen, byRegion };
      if (renderOverlay) {
        const rw = 300, rh = Math.round(300 / pre.aspectRatio);
        const c = document.createElement('canvas'); c.width = rw; c.height = rh;
        const ctx = c.getContext('2d'); ctx.fillStyle = '#07080B'; ctx.fillRect(0, 0, rw, rh);
        ctx.fillStyle = '#22d3ee';
        for (const p of sim.placed) {
          ctx.fillRect(((p.cx + hw) / sim.widthNorm) * rw - 1, ((p.cy + hh) / sim.heightNorm) * rh - 1, 2, 2);
        }
        overlays[v] = c.toDataURL('image/png');
      }
    }
    return { out, overlays };
  },
  async stitch(panels, title) {
    const cols = 3, pw = 300, ph = 400, pad = 12, lh = 22, th = 34;
    const rows = Math.ceil(panels.length / cols);
    const c = document.createElement('canvas'); c.width = cols * pw + (cols + 1) * pad; c.height = th + rows * (ph + lh) + (rows + 1) * pad;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#0e1116'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#f8fafc'; ctx.font = '600 14px sans-serif'; ctx.fillText(title, pad, 22);
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i], x = pad + (i % cols) * (pw + pad), y = th + pad + Math.floor(i / cols) * (ph + lh + pad);
      const img = new Image(); img.src = p.url; await img.decode();
      ctx.drawImage(img, x, y, pw, ph); ctx.strokeStyle = 'rgba(255,255,255,0.2)'; ctx.strokeRect(x, y, pw, ph);
      ctx.fillStyle = '#e2e8f0'; ctx.font = '600 11px sans-serif'; ctx.fillText(p.label, x, y + ph + 15);
    }
    return c.toDataURL('image/png');
  },
};
`;

const plugin = {
  name: 'p12b5-abl',
  resolveId(id) { return id.includes('p12b5-abl.ts') ? '\0p12b5-abl.ts' : null; },
  load(id) { return id === '\0p12b5-abl.ts' ? HARNESS_TS : null; },
  configureServer(s) {
    s.middlewares.use(async (req, res, next) => {
      if (req.url === '/abl.html') { res.setHeader('Content-Type', 'text/html'); res.end(HARNESS_HTML); return; }
      if (req.url === '/@p12b5-abl.ts') {
        const t = await s.transformRequest('/@p12b5-abl.ts');
        res.setHeader('Content-Type', 'application/javascript'); res.end(t?.code ?? ''); return;
      }
      next();
    });
  },
};

const server = await createServer({ root: ROOT, logLevel: 'error', plugins: [plugin], server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/abl.html`, { waitUntil: 'networkidle' });

const summary = {};
for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const isP = file === PORTRAIT_FILE;
  const r = await page.evaluate((a) => window.__p12b5abl.run(a), { jpegB64: b64, regions: REGIONS[file], renderOverlay: isP });
  summary[file] = r.out;
  console.log(`\n=== ${file} (cohMs=${r.out.cohMs.toFixed(1)}) ===`);
  console.table(Object.entries(r.out.variants).map(([k, v]) => ({ variant: k, P1: v.total, ridge: v.ridgeLen, ...v.byRegion })));
  if (isP) {
    const panels = Object.entries(r.overlays).map(([k, url]) => ({ label: `${k} (P1=${r.out.variants[k].total}, Tree=${r.out.variants[k].byRegion.GreenTree})`, url }));
    const sheet = await page.evaluate(([p, t]) => window.__p12b5abl.stitch(p, t), [panels, 'Phase 12B-5 Pass 1 Anchor Ablation (115916053, HIGH)']);
    fs.writeFileSync(path.join(OUT_DIR, 'comparison-sheets', 'ablation-pass1-anchors-115916053.png'), Buffer.from(sheet.replace(/^data:image\/png;base64,/, ''), 'base64'));
  }
}

await browser.close();
await server.close();
fs.writeFileSync(path.join(OUT_DIR, 'data', 'p5-ablation.json'), JSON.stringify(summary, null, 2));
