import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const MODE = process.argv.includes('--mode=after') ? 'after' : 'before';
const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-3');
const DEMO_DIR = path.join(ROOT, 'demo');
const REGIONS = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'docs/audits/portrait-quality/phase-12a/data/verified-regions.json'), 'utf8'),
);

for (const sub of ['data', 'renders', 'comparison-sheets', 'regional-crops']) {
  fs.mkdirSync(path.join(OUT_DIR, sub), { recursive: true });
}

const demoFiles = fs.readdirSync(DEMO_DIR).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
const portraitFile = 'IMG_20260915_115916053_HDR.jpg';

const HARNESS_HTML = `<!doctype html><html><head><meta charset="UTF-8" />
<style>@font-face{font-family:'Inter';font-style:normal;font-weight:600;font-display:block;src:url('/fonts/inter-latin-600-normal.woff2') format('woff2');}html,body{margin:0;background:#07080B;}</style>
</head><body><script type="module" src="/@p12b3-cmp.ts"></script></body></html>`;

const HARNESS_TS = `
import { QUALITY_TIER_PROFILES, CANONICAL_ANIMATION_DURATION_MS } from '/src/types/contracts.ts';
import { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } from '/src/state/studioConfig.ts';
import { extractCroppedRgbaFromBitmap } from '/src/engine/image/imagePreprocess.ts';
import { analyzeImagePixels } from '/src/engine/image/imageAnalysis.ts';
import { solvePortraitTargets } from '/src/engine/portrait/portraitGenerator.ts';
import { decodeContractBToComposition } from '/src/engine/portrait/contractB.ts';
import { computeTypographyMetricsPreflight, buildReadingTokenSequence } from '/src/engine/typography/typographyPreflight.ts';
import { buildSinglePageGlyphAtlas } from '/src/engine/typography/glyphAtlas.ts';
import { prepareCroppedSourceTexture } from '/src/engine/renderer/sourceTextureResource.ts';
import { WebGL2PortraitRenderer } from '/src/engine/renderer/webglPortraitRenderer.ts';
import { srgbByteToLinear, linearRgbToLuminance } from '/src/engine/image/colorMath.ts';
import { computeGlyphFootprint, doRotatedRectsCollide } from '/src/engine/portrait/spatialHash.ts';

function b64ToU8(b64){const bin=atob(b64);const o=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)o[i]=bin.charCodeAt(i);return o;}
function fnv1a(bytes){let h=2166136261;for(let i=0;i<bytes.length;i++){h^=bytes[i];h=Math.imul(h,16777619);}return(h>>>0).toString(16).padStart(8,'0');}
function pearson(xs,ys){const n=xs.length;if(n<2)return 0;let mx=0,my=0;for(let i=0;i<n;i++){mx+=xs[i];my+=ys[i];}mx/=n;my/=n;let c=0,vx=0,vy=0;for(let i=0;i<n;i++){const dx=xs[i]-mx,dy=ys[i]-my;c+=dx*dy;vx+=dx*dx;vy+=dy*dy;}return vx>0&&vy>0?c/Math.sqrt(vx*vy):0;}

window.__p12b3 = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHUMNUMORAPORTRAITLIGHT');
    await document.fonts.ready;
  },
  async runCase({ jpegB64, fileName, tier = 'HIGH', characterSource = 'DIVYANSHU', characterSourceMode = 'custom', preserveWordSpaces = false, regions = null, renderPng = true, checkCollisions = false }) {
    const blob = new Blob([b64ToU8(jpegB64)], { type: 'image/jpeg' });
    const objectUrl = URL.createObjectURL(blob);
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const natW = bitmap.width, natH = bitmap.height;
    const profile = QUALITY_TIER_PROFILES[tier], bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const config = {
      ...createDefaultGenerationConfig(), qualityTier: tier,
      minGlyphSize: bounds.minGlyphSize, maxGlyphSize: bounds.maxGlyphSize,
      fontFamily: 'Inter', fontWeight: 600, characterSource, characterSourceMode, preserveWordSpaces,
      exposureEV: 0, colorVibrance: 1.1, backgroundResidualStrength: 0.15, backgroundColor: '#07080B',
      seed: 104729, generationId: 1, animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
    };
    const pre = extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, profile.analysisMaxEdgePx, { closeBitmap: true, exposureEV: 0 });
    const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, { backgroundColor: config.backgroundColor, subjectFocusBias: config.subjectFocusBias });
    const pf = await computeTypographyMetricsPreflight({ characterSource, fontFamily: 'Inter', fontWeight: 600 }, 64);

    const t0 = performance.now();
    const solved = await solvePortraitTargets(grids, pre.aspectRatio, config, pf);
    const solveMs = performance.now() - t0;

    const comp = decodeContractBToComposition({
      generationId: 1, seed: config.seed, aspectRatio: solved.aspectRatio, widthNorm: solved.widthNorm, heightNorm: solved.heightNorm,
      uniqueGraphemes: solved.uniqueGraphemes, targetCount: solved.targetCount, packedTargetsBuffer: solved.packedTargetsBuffer,
    });

    const hw = comp.widthNorm * 0.5, hh = comp.heightNorm * 0.5;
    const inkByChar = new Map(pf.metricsByGlyph.map(m => [m.char, m.inkMass ?? 0]));
    const aspByChar = new Map(pf.metricsByGlyph.map(m => [m.char, m.aspectRatio]));
    const seqNoSp = buildReadingTokenSequence(characterSource, false, new Set(pf.uniqueGraphemes));

    const regCounts = {};
    const masses = [], lumas = [];
    let seqMatches = 0, rotatedCount = 0;
    for (let i = 0; i < comp.targets.length; i++) {
      const t = comp.targets[i];
      if (seqNoSp.length && t.char === seqNoSp[i % seqNoSp.length]) seqMatches++;
      if (Math.abs(t.targetRotation) > 1e-4) rotatedCount++;
      const u = (t.targetX + hw) / comp.widthNorm, v = (t.targetY + hh) / comp.heightNorm;
      const px = Math.min(grids.width - 1, Math.max(0, Math.floor(u * grids.width)));
      const py = Math.min(grids.height - 1, Math.max(0, Math.floor(v * grids.height)));
      masses.push(inkByChar.get(t.char) ?? 0);
      lumas.push(grids.luminanceSmooth[py * grids.width + px]);
      if (regions) {
        for (const r of regions) if (u >= r.x && u < r.x + r.w && v >= r.y && v < r.y + r.h) regCounts[r.label] = (regCounts[r.label] || 0) + 1;
      }
    }

    let collisionCount = null;
    if (checkCollisions) {
      const fps = comp.targets.map(t => computeGlyphFootprint(t.targetSize, aspByChar.get(t.char) ?? 0.8, t.targetRotation, config.spacingFactor));
      let c = 0;
      for (let i = 0; i < fps.length; i++) {
        const a = comp.targets[i], fa = fps[i];
        for (let j = i + 1; j < fps.length; j++) {
          const b = comp.targets[j], fb = fps[j];
          const bs = fa.broadRadius + fb.broadRadius;
          if (Math.abs(b.targetX - a.targetX) > bs || Math.abs(b.targetY - a.targetY) > bs) continue;
          if (doRotatedRectsCollide(a.targetX, a.targetY, fa, b.targetX, b.targetY, fb)) c++;
        }
      }
      collisionCount = c;
    }

    let vis0 = 0, vis15 = 0, png0 = null, png15 = null, ink05 = 0;
    if (renderPng) {
      const longEdge = 960;
      const rw = pre.aspectRatio >= 1 ? longEdge : Math.round(longEdge * pre.aspectRatio);
      const rh = pre.aspectRatio >= 1 ? Math.round(longEdge / pre.aspectRatio) : longEdge;
      const canvas = document.createElement('canvas'); canvas.width = rw; canvas.height = rh; document.body.appendChild(canvas);
      const builtAtlas = await buildSinglePageGlyphAtlas({ uniqueGraphemes: comp.uniqueGraphemes, fontFamily: 'Inter', fontWeight: 600, qualityTier: tier, preflightMetrics: pf });
      const srcTex = await prepareCroppedSourceTexture({ objectUrl, crop: { x: 0, y: 0, width: 1, height: 1 }, naturalWidthPx: natW, naturalHeightPx: natH, maxTextureSizePx: 1024, exposureEV: 0 });
      const renderer = new WebGL2PortraitRenderer(canvas, { qualityTier: tier, backgroundColor: '#07080B', backgroundResidualStrength: 0, colorVibrance: 1.1, attachResizeObserver: false, contextAttributes: { preserveDrawingBuffer: true, antialias: true, alpha: true } });
      renderer.resize(rw, rh, 1.0); renderer.setSourceTexture(srcTex); renderer.setColorVibrance(1.1);
      renderer.setBackgroundResidualStrength(0);
      renderer.setCompositionAndAtlas(comp, builtAtlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
      renderer.render(false);
      const rc = document.createElement('canvas'); rc.width = rw; rc.height = rh; const rCtx = rc.getContext('2d', { willReadFrequently: true });
      rCtx.drawImage(canvas, 0, 0, rw, rh);
      const d0 = rCtx.getImageData(0, 0, rw, rh).data; png0 = rc.toDataURL('image/png');
      const bgLin = linearRgbToLuminance(srgbByteToLinear(7), srgbByteToLinear(8), srgbByteToLinear(11));
      let v0 = 0; for (let i = 0; i < rw * rh; i++) { const b = i * 4; if (linearRgbToLuminance(srgbByteToLinear(d0[b]), srgbByteToLinear(d0[b+1]), srgbByteToLinear(d0[b+2])) - bgLin > 0.02) v0++; }
      vis0 = v0 / (rw * rh);
      renderer.setBackgroundResidualStrength(0.15); renderer.render(false);
      rCtx.clearRect(0, 0, rw, rh); rCtx.drawImage(canvas, 0, 0, rw, rh);
      const d15 = rCtx.getImageData(0, 0, rw, rh).data; png15 = rc.toDataURL('image/png');
      let v15 = 0; for (let i = 0; i < rw * rh; i++) { const b = i * 4; if (linearRgbToLuminance(srgbByteToLinear(d15[b]), srgbByteToLinear(d15[b+1]), srgbByteToLinear(d15[b+2])) - bgLin > 0.02) v15++; }
      vis15 = v15 / (rw * rh);
      // True glyph ink mask
      const maskComp = { ...comp, targets: comp.targets.map(t => ({ ...t, colorR: 1, colorG: 1, colorB: 1, targetAlpha: 1 })) };
      renderer.setSourceTexture(null); renderer.setBackgroundResidualStrength(0);
      renderer.setCompositionAndAtlas(maskComp, builtAtlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
      renderer.render(false); rCtx.clearRect(0, 0, rw, rh); rCtx.drawImage(canvas, 0, 0, rw, rh);
      const dm = rCtx.getImageData(0, 0, rw, rh).data;
      let ik = 0; for (let i = 0; i < rw * rh; i++) if ((dm[i * 4] - 7) / (255 - 7) > 0.05) ik++;
      ink05 = ik / (rw * rh);
      renderer.dispose(); srcTex.close(); canvas.remove();
    }
    URL.revokeObjectURL(objectUrl);

    return {
      fileName, tier, characterSourceMode, targetCount: comp.targets.length, requested: solved.stats.requestedTargetCount,
      passCounts: solved.stats.passCounts, pass3PlacedByRound: solved.stats.pass3PlacedByRound ?? null,
      pass3AttemptsByRound: solved.stats.pass3AttemptsByRound ?? null,
      collisionRejectionCount: solved.stats.collisionRejectionCount, boundaryRejectionCount: solved.stats.boundaryRejectionCount,
      rejectedCandidateCount: solved.stats.rejectedCandidateCount, solveMs, bufferFnv1a: fnv1a(new Uint8Array(solved.packedTargetsBuffer)),
      exactSeqMatchRate: comp.targets.length ? seqMatches / comp.targets.length : 0,
      rotatedShare: comp.targets.length ? rotatedCount / comp.targets.length : 0,
      pearsonInkVsLum: pearson(masses, lumas), regCounts, collisionCount, ink05, vis0, vis15, png0, png15,
    };
  },
  async stitchComposite({ title, panels, cols, panelW, panelH }) {
    const rows = Math.ceil(panels.length / cols), pad = 14, labelH = 24, titleH = 36;
    const c = document.createElement('canvas'); c.width = cols * panelW + (cols + 1) * pad; c.height = titleH + rows * (panelH + labelH) + (rows + 1) * pad;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#0e1116'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#f1f5f9'; ctx.font = '600 16px Inter, sans-serif'; ctx.fillText(title, pad, 24);
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i], x = pad + (i % cols) * (panelW + pad), y = titleH + pad + Math.floor(i / cols) * (panelH + labelH + pad);
      const img = new Image(); img.src = p.dataUrl; await img.decode();
      if (p.crop) ctx.drawImage(img, p.crop.x * img.width, p.crop.y * img.height, p.crop.w * img.width, p.crop.h * img.height, x, y, panelW, panelH);
      else ctx.drawImage(img, x, y, panelW, panelH);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.strokeRect(x, y, panelW, panelH);
      ctx.fillStyle = '#e2e8f0'; ctx.font = '600 12px Inter, sans-serif'; ctx.fillText(p.label, x, y + panelH + 16);
    }
    return c.toDataURL('image/png');
  },
};
`;

const virtualPlugin = {
  name: 'p12b3-cmp',
  resolveId(id) { return id === '/@p12b3-cmp.ts' ? '\0p12b3-cmp.ts' : null; },
  load(id) { return id === '\0p12b3-cmp.ts' ? HARNESS_TS : null; },
  configureServer(server) { server.middlewares.use((req, res, next) => { if (req.url === '/cmp.html') { res.setHeader('Content-Type', 'text/html'); res.end(HARNESS_HTML); return; } next(); }); },
};

function saveDataUrl(u, p) { fs.writeFileSync(p, Buffer.from(u.replace(/^data:image\/png;base64,/, ''), 'base64')); }

const server = await createServer({ root: ROOT, logLevel: 'error', plugins: [virtualPlugin], server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const extReqs = [];
const page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
page.on('request', (req) => { const u = req.url(); if (!u.startsWith(baseUrl) && !u.startsWith('blob:') && !u.startsWith('data:')) extReqs.push(u); });
await page.goto(`${baseUrl}/cmp.html`, { waitUntil: 'networkidle' });
await page.evaluate(() => window.__p12b3.ensureFont());

const photoRuns = [];
for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const r = await page.evaluate((a) => window.__p12b3.runCase(a), { jpegB64: b64, fileName: file, tier: 'HIGH', characterSource: 'DIVYANSHU', characterSourceMode: 'custom', regions: REGIONS[file] ?? null, renderPng: true, checkCollisions: true });
  const stem = path.parse(file).name;
  saveDataUrl(r.png0, path.join(OUT_DIR, 'renders', `${stem}-${MODE}-custom-res0.png`));
  saveDataUrl(r.png15, path.join(OUT_DIR, 'renders', `${stem}-${MODE}-custom-res15.png`));
  const { png0, png15, ...sum } = r; void png0; void png15;
  photoRuns.push(sum);
  console.log(`[${MODE}:custom] ${stem}: n=${sum.targetCount} pass=[${sum.passCounts}] ink=${(sum.ink05*100).toFixed(1)}% vis0=${(sum.vis0*100).toFixed(1)}% seq=${(sum.exactSeqMatchRate*100).toFixed(1)}% coll=${sum.collisionCount} ms=${Math.round(sum.solveMs)}`);
}

const pB64 = fs.readFileSync(path.join(DEMO_DIR, portraitFile)).toString('base64');
const modeRuns = [];
for (const mc of [
  { characterSource: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', characterSourceMode: 'letters', preserveWordSpaces: false, tag: 'letters' },
  { characterSource: '0123456789', characterSourceMode: 'numbers', preserveWordSpaces: false, tag: 'numbers' },
  { characterSource: 'NUMORA PORTRAIT LIGHT', characterSourceMode: 'words', preserveWordSpaces: true, tag: 'words' },
]) {
  const r = await page.evaluate((a) => window.__p12b3.runCase(a), { jpegB64: pB64, fileName: portraitFile, tier: 'HIGH', ...mc, regions: REGIONS[portraitFile], renderPng: true, checkCollisions: true });
  saveDataUrl(r.png15, path.join(OUT_DIR, 'renders', `115916053-${MODE}-${mc.tag}-res15.png`));
  const { png0, png15, ...sum } = r; void png0; void png15;
  modeRuns.push(sum);
  console.log(`[${MODE}:${mc.tag}] n=${sum.targetCount} pass=[${sum.passCounts}] ink=${(sum.ink05*100).toFixed(1)}% vis0=${(sum.vis0*100).toFixed(1)}% seq=${(sum.exactSeqMatchRate*100).toFixed(1)}% r=${sum.pearsonInkVsLum.toFixed(3)} coll=${sum.collisionCount} ms=${Math.round(sum.solveMs)}`);
}

const tierRuns = [];
for (const tier of ['LOW', 'MEDIUM', 'HIGH', 'ULTRA']) {
  const r = await page.evaluate((a) => window.__p12b3.runCase(a), { jpegB64: pB64, fileName: portraitFile, tier, characterSource: 'DIVYANSHU', characterSourceMode: 'custom', regions: REGIONS[portraitFile], renderPng: false, checkCollisions: false });
  const { png0, png15, ...sum } = r; void png0; void png15;
  tierRuns.push(sum);
  console.log(`[${MODE}:tier=${tier}] n=${sum.targetCount} pass=[${sum.passCounts}] rounds=${JSON.stringify(sum.pass3PlacedByRound)} ms=${Math.round(sum.solveMs)}`);
}

if (MODE === 'after') {
  const load = (n) => 'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, 'renders', n)).toString('base64');
  const p5 = [];
  for (const file of demoFiles) {
    const stem = path.parse(file).name, short = stem.replace('IMG_202609', '').replace('_HDR', '');
    p5.push({ label: `${short} BEFORE`, dataUrl: load(`${stem}-before-custom-res15.png`) });
    p5.push({ label: `${short} AFTER`, dataUrl: load(`${stem}-after-custom-res15.png`) });
  }
  saveDataUrl(await page.evaluate((a) => window.__p12b3.stitchComposite(a), { title: 'NUMORA Phase 12B-3 — 5 Photos BEFORE vs AFTER (DIVYANSHU custom, HIGH, 15% res)', panels: p5, cols: 4, panelW: 260, panelH: 300 }), path.join(OUT_DIR, 'comparison-sheets', 'phase12b3-5-photos-before-after.png'));

  const stem = 'IMG_20260915_115916053_HDR';
  const cp = [];
  for (const c of [
    { name: 'Face', rect: { x: 0.22, y: 0.36, w: 0.14, h: 0.13 } },
    { name: 'Eyes', rect: { x: 0.23, y: 0.395, w: 0.12, h: 0.04 } },
    { name: 'Hair', rect: { x: 0.215, y: 0.355, w: 0.145, h: 0.045 } },
    { name: 'DarkShirt', rect: { x: 0.13, y: 0.51, w: 0.29, h: 0.39 } },
    { name: 'SkyClouds', rect: { x: 0.30, y: 0.00, w: 0.70, h: 0.32 } },
    { name: 'Letters Face', rect: { x: 0.22, y: 0.36, w: 0.14, h: 0.13 }, fn: '115916053', tag: 'letters' },
  ]) {
    const base = c.fn ? `${c.fn}-{M}-${c.tag}-res15.png` : `${stem}-{M}-custom-res15.png`;
    cp.push({ label: `${c.name} BEFORE`, dataUrl: load(base.replace('{M}', 'before')), crop: c.rect });
    cp.push({ label: `${c.name} AFTER`, dataUrl: load(base.replace('{M}', 'after')), crop: c.rect });
  }
  saveDataUrl(await page.evaluate((a) => window.__p12b3.stitchComposite(a), { title: 'NUMORA Phase 12B-3 — Regional Crops BEFORE vs AFTER (115916053, HIGH)', panels: cp, cols: 4, panelW: 250, panelH: 230 }), path.join(OUT_DIR, 'regional-crops', 'phase12b3-crops-before-after.png'));

  saveDataUrl(await page.evaluate((a) => window.__p12b3.stitchComposite(a), {
    title: 'NUMORA Phase 12B-3 — Tone-Aware Modes (letters & numbers) BEFORE vs AFTER',
    panels: [
      { label: 'letters A-Z BEFORE', dataUrl: load('115916053-before-letters-res15.png') },
      { label: 'letters A-Z AFTER', dataUrl: load('115916053-after-letters-res15.png') },
      { label: 'numbers 0-9 BEFORE', dataUrl: load('115916053-before-numbers-res15.png') },
      { label: 'numbers 0-9 AFTER', dataUrl: load('115916053-after-numbers-res15.png') },
    ], cols: 4, panelW: 260, panelH: 345,
  }), path.join(OUT_DIR, 'comparison-sheets', 'phase12b3-tone-modes-before-after.png'));
}

await browser.close();
await server.close();
fs.writeFileSync(path.join(OUT_DIR, 'data', `metrics-${MODE}.json`), JSON.stringify({ mode: MODE, externalRequestCount: extReqs.length, photoRuns, modeRuns, tierRuns }, null, 2));
console.log(`[${MODE}] saved metrics-${MODE}.json (ext=${extReqs.length})`);
