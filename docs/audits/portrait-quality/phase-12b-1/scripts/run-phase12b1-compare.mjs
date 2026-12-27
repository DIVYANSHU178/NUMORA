import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const MODE = process.argv.includes('--mode=after') ? 'after' : 'before';
const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-1');
const DEMO_DIR = path.join(ROOT, 'demo');

const EXPECTED_DEMO_HASHES = {
  'IMG_20260915_115916053_HDR.jpg': 'dfa5efa36f613d5d2a40fb1a88c71d785671ab3453ce7e58d91dd418630051aa',
  'IMG_20260915_150253971_HDR.jpg': 'c5c28d38246b504ebf067642b27af0a78e42347b406d3f5549290aaf444c8195',
  'IMG_20260916_055300025_HDR.jpg': '4c8787739e30bc81c37a72365a4533a9c7d9b010a2160b1b72b442593138a82a',
  'IMG_20260916_144118461_HDR.jpg': '807efe80aacc6e1ffb2fa50abc6fcc5fe3f5726e8d6cfbe119397bda004a4c3c',
  'IMG_20260917_165004180_HDR.jpg': 'ee345b9ccf4e2afbfbb7ade7ba2e5d8576215a85d229059025180901f673d2d6',
};

for (const sub of ['data', 'renders', 'comparison-sheets', 'regional-crops']) {
  fs.mkdirSync(path.join(OUT_DIR, sub), { recursive: true });
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

const demoFiles = fs
  .readdirSync(DEMO_DIR)
  .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
  .sort();

const demoHashes = [];
for (const file of demoFiles) {
  const hash = sha256File(path.join(DEMO_DIR, file));
  if (hash !== EXPECTED_DEMO_HASHES[file]) {
    throw new Error(`Demo SHA-256 mismatch: ${file}`);
  }
  demoHashes.push({ file, sha256: hash });
}

const HARNESS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>NUMORA Phase 12B-1 Comparison Harness</title>
  <style>
    @font-face {
      font-family: 'Inter';
      font-style: normal;
      font-weight: 600;
      font-display: block;
      src: url('/fonts/inter-latin-600-normal.woff2') format('woff2');
    }
    html, body { margin: 0; padding: 0; background: #07080B; }
  </style>
</head>
<body>
  <script type="module" src="/@phase12b1-harness.ts"></script>
</body>
</html>`;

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

function base64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function shaLike(bytes) {
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i += 1) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 2) return 0;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i += 1) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let cov = 0, vx = 0, vy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    cov += dx * dy; vx += dx * dx; vy += dy * dy;
  }
  return vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : 0;
}

window.__phase12b1 = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHUMNUMORAPORTRAITLIGHT');
    await document.fonts.ready;
    return Array.from(document.fonts).filter(f => f.status === 'loaded').map(f => f.family + ':' + f.weight);
  },

  async measurePoolMetrics(chars) {
    const pf = await computeTypographyMetricsPreflight(
      { characterSource: chars, fontFamily: 'Inter', fontWeight: 600 },
      64,
    );
    return pf.metricsByGlyph.map(m => ({
      char: m.char,
      visualWidthPx: m.visualWidthPx,
      visualHeightPx: m.visualHeightPx,
      aspectRatio: m.aspectRatio,
      inkMass: m.inkMass,
      tightBoxArea: m.visualWidthPx * m.visualHeightPx,
    }));
  },

  async runCase({ jpegB64, fileName, characterSource, characterSourceMode, preserveWordSpaces = false, renderPng = true, checkCollisions = false }) {
    const blob = new Blob([base64ToUint8(jpegB64)], { type: 'image/jpeg' });
    const objectUrl = URL.createObjectURL(blob);
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const natW = bitmap.width, natH = bitmap.height;
    const tier = 'HIGH';
    const profile = QUALITY_TIER_PROFILES[tier];
    const bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const config = {
      ...createDefaultGenerationConfig(),
      qualityTier: tier,
      minGlyphSize: bounds.minGlyphSize,
      maxGlyphSize: bounds.maxGlyphSize,
      fontFamily: 'Inter',
      fontWeight: 600,
      characterSource,
      characterSourceMode,
      preserveWordSpaces,
      exposureEV: 0,
      colorVibrance: 1.1,
      backgroundResidualStrength: 0.15,
      backgroundColor: '#07080B',
      seed: 104729,
      generationId: 1,
      animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
    };

    const pre = extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, profile.analysisMaxEdgePx, {
      closeBitmap: true, exposureEV: 0,
    });
    const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, {
      backgroundColor: config.backgroundColor, subjectFocusBias: config.subjectFocusBias,
    });
    const preflight = await computeTypographyMetricsPreflight(
      { characterSource: config.characterSource, fontFamily: config.fontFamily, fontWeight: config.fontWeight },
      64,
    );

    const t0 = performance.now();
    const solved = await solvePortraitTargets(grids, pre.aspectRatio, config, preflight);
    const solveMs = performance.now() - t0;

    // Determinism double-run check on first portrait
    let bufferHash = shaLike(new Uint8Array(solved.packedTargetsBuffer));
    const composition = decodeContractBToComposition({
      generationId: 1,
      seed: config.seed,
      aspectRatio: solved.aspectRatio,
      widthNorm: solved.widthNorm,
      heightNorm: solved.heightNorm,
      uniqueGraphemes: solved.uniqueGraphemes,
      targetCount: solved.targetCount,
      packedTargetsBuffer: solved.packedTargetsBuffer,
    });

    const inkByChar = new Map(preflight.metricsByGlyph.map(m => [m.char, m.inkMass ?? 0]));
    const aspectByChar = new Map(preflight.metricsByGlyph.map(m => [m.char, m.aspectRatio]));
    const hw = composition.widthNorm * 0.5;
    const hh = composition.heightNorm * 0.5;

    // Sequence check (non-space tokens in emitted reading order)
    const expectedNoSpace = buildReadingTokenSequence(characterSource, false, new Set(preflight.uniqueGraphemes));
    let exactSeqMatches = 0;
    const charStats = new Map();
    const masses = [], lumas = [];
    const bands = {
      dark: { count: 0, massSum: 0, lumSum: 0 },      // < 0.10
      mid: { count: 0, massSum: 0, lumSum: 0 },       // 0.10..0.40
      bright: { count: 0, massSum: 0, lumSum: 0 },    // >= 0.40
    };
    const sampleFirst36 = [];

    for (let i = 0; i < composition.targets.length; i += 1) {
      const t = composition.targets[i];
      if (i < 36) sampleFirst36.push(t.char);
      if (expectedNoSpace.length > 0 && t.char === expectedNoSpace[i % expectedNoSpace.length]) {
        exactSeqMatches += 1;
      }
      const px = Math.min(grids.width - 1, Math.max(0, Math.floor(((t.targetX + hw) / composition.widthNorm) * grids.width)));
      const py = Math.min(grids.height - 1, Math.max(0, Math.floor(((t.targetY + hh) / composition.heightNorm) * grids.height)));
      const lum = grids.luminanceSmooth[py * grids.width + px];
      const mass = inkByChar.get(t.char) ?? 0;
      masses.push(mass);
      lumas.push(lum);
      const band = lum < 0.10 ? bands.dark : lum < 0.40 ? bands.mid : bands.bright;
      band.count += 1; band.massSum += mass; band.lumSum += lum;

      let cs = charStats.get(t.char);
      if (!cs) { cs = { char: t.char, count: 0, lumSum: 0, alphaSum: 0, inkMass: mass }; charStats.set(t.char, cs); }
      cs.count += 1; cs.lumSum += lum; cs.alphaSum += t.targetAlpha;
    }

    // Optional strict SAT collision verification (on small sample or full)
    let collisionCount = null;
    if (checkCollisions) {
      const fps = composition.targets.map(t =>
        computeGlyphFootprint(t.targetSize, aspectByChar.get(t.char) ?? 0.8, t.targetRotation, config.spacingFactor),
      );
      let c = 0;
      for (let i = 0; i < fps.length; i += 1) {
        const a = composition.targets[i], fa = fps[i];
        for (let j = i + 1; j < fps.length; j += 1) {
          const b = composition.targets[j], fb = fps[j];
          const dx = b.targetX - a.targetX, dy = b.targetY - a.targetY;
          const bs = fa.broadRadius + fb.broadRadius;
          if (Math.abs(dx) > bs || Math.abs(dy) > bs) continue;
          if (doRotatedRectsCollide(a.targetX, a.targetY, fa, b.targetX, b.targetY, fb)) c += 1;
        }
      }
      collisionCount = c;
    }

    // Render WebGL2 0% & 15% residual
    let vis0 = 0, vis15 = 0, meanLum0 = 0, meanLum15 = 0, png0 = null, png15 = null;
    if (renderPng) {
      const longEdge = 960;
      const rw = pre.aspectRatio >= 1 ? longEdge : Math.round(longEdge * pre.aspectRatio);
      const rh = pre.aspectRatio >= 1 ? Math.round(longEdge / pre.aspectRatio) : longEdge;
      const canvas = document.createElement('canvas');
      canvas.width = rw; canvas.height = rh;
      document.body.appendChild(canvas);
      const builtAtlas = await buildSinglePageGlyphAtlas({
        uniqueGraphemes: composition.uniqueGraphemes,
        fontFamily: config.fontFamily,
        fontWeight: config.fontWeight,
        qualityTier: tier,
        preflightMetrics: preflight,
      });
      const sourceTex = await prepareCroppedSourceTexture({
        objectUrl, crop: { x: 0, y: 0, width: 1, height: 1 },
        naturalWidthPx: natW, naturalHeightPx: natH, maxTextureSizePx: 1024, exposureEV: 0,
      });
      const renderer = new WebGL2PortraitRenderer(canvas, {
        qualityTier: tier, backgroundColor: '#07080B', backgroundResidualStrength: 0,
        colorVibrance: config.colorVibrance, attachResizeObserver: false,
        contextAttributes: { preserveDrawingBuffer: true, antialias: true, alpha: true },
      });
      renderer.resize(rw, rh, 1.0);
      renderer.setSourceTexture(sourceTex);
      renderer.setColorVibrance(config.colorVibrance);
      renderer.setBackgroundResidualStrength(0);
      renderer.setCompositionAndAtlas(composition, builtAtlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
      renderer.render(false);
      const rc = document.createElement('canvas'); rc.width = rw; rc.height = rh;
      const rCtx = rc.getContext('2d', { willReadFrequently: true });
      rCtx.drawImage(canvas, 0, 0, rw, rh);
      const d0 = rCtx.getImageData(0, 0, rw, rh).data;
      png0 = rc.toDataURL('image/png');
      const bgLin = linearRgbToLuminance(srgbByteToLinear(7), srgbByteToLinear(8), srgbByteToLinear(11));
      let v0 = 0, ls0 = 0;
      for (let i = 0; i < rw * rh; i += 1) {
        const b = i * 4;
        const l = linearRgbToLuminance(srgbByteToLinear(d0[b]), srgbByteToLinear(d0[b+1]), srgbByteToLinear(d0[b+2]));
        ls0 += l; if (l - bgLin > 0.02) v0 += 1;
      }
      vis0 = v0 / (rw * rh); meanLum0 = ls0 / (rw * rh);

      renderer.setBackgroundResidualStrength(0.15);
      renderer.render(false);
      rCtx.clearRect(0, 0, rw, rh);
      rCtx.drawImage(canvas, 0, 0, rw, rh);
      const d15 = rCtx.getImageData(0, 0, rw, rh).data;
      png15 = rc.toDataURL('image/png');
      let v15 = 0, ls15 = 0;
      for (let i = 0; i < rw * rh; i += 1) {
        const b = i * 4;
        const l = linearRgbToLuminance(srgbByteToLinear(d15[b]), srgbByteToLinear(d15[b+1]), srgbByteToLinear(d15[b+2]));
        ls15 += l; if (l - bgLin > 0.02) v15 += 1;
      }
      vis15 = v15 / (rw * rh); meanLum15 = ls15 / (rw * rh);
      renderer.dispose();
      sourceTex.close();
      canvas.remove();
    }
    URL.revokeObjectURL(objectUrl);

    return {
      fileName,
      characterSource,
      characterSourceMode,
      preserveWordSpaces,
      targetCount: composition.targets.length,
      requestedTargetCount: solved.stats.requestedTargetCount,
      passCounts: solved.stats.passCounts,
      solveMs,
      serializationMs: solved.stats.serializationMs,
      bufferFnv1a: bufferHash,
      pearsonInkVsLum: pearson(masses, lumas),
      exactSeqMatchRate: composition.targets.length > 0 ? exactSeqMatches / composition.targets.length : 0,
      first36Chars: sampleFirst36.join(''),
      bands: {
        dark: { count: bands.dark.count, meanInkMass: bands.dark.count ? bands.dark.massSum / bands.dark.count : 0, meanLum: bands.dark.count ? bands.dark.lumSum / bands.dark.count : 0 },
        mid: { count: bands.mid.count, meanInkMass: bands.mid.count ? bands.mid.massSum / bands.mid.count : 0, meanLum: bands.mid.count ? bands.mid.lumSum / bands.mid.count : 0 },
        bright: { count: bands.bright.count, meanInkMass: bands.bright.count ? bands.bright.massSum / bands.bright.count : 0, meanLum: bands.bright.count ? bands.bright.lumSum / bands.bright.count : 0 },
      },
      charStats: Array.from(charStats.values()).map(c => ({
        char: c.char,
        count: c.count,
        share: c.count / Math.max(1, composition.targets.length),
        meanLum: c.lumSum / c.count,
        meanAlpha: c.alphaSum / c.count,
        inkMass: c.inkMass,
      })).sort((a, b) => b.count - a.count),
      collisionCount,
      vis0, meanLum0, vis15, meanLum15,
      png0, png15,
    };
  },

  async stitchComposite({ title, panels, cols, panelW, panelH }) {
    const rows = Math.ceil(panels.length / cols);
    const pad = 14, labelH = 24, titleH = title ? 36 : 0;
    const c = document.createElement('canvas');
    c.width = cols * panelW + (cols + 1) * pad;
    c.height = titleH + rows * (panelH + labelH) + (rows + 1) * pad;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0e1116'; ctx.fillRect(0, 0, c.width, c.height);
    if (title) { ctx.fillStyle = '#f1f5f9'; ctx.font = '600 16px Inter, sans-serif'; ctx.fillText(title, pad, 24); }
    for (let i = 0; i < panels.length; i += 1) {
      const p = panels[i];
      const x = pad + (i % cols) * (panelW + pad);
      const y = titleH + pad + Math.floor(i / cols) * (panelH + labelH + pad);
      const img = new Image(); img.src = p.dataUrl; await img.decode();
      if (p.crop) {
        ctx.drawImage(img, p.crop.x * img.width, p.crop.y * img.height, p.crop.w * img.width, p.crop.h * img.height, x, y, panelW, panelH);
      } else {
        ctx.drawImage(img, x, y, panelW, panelH);
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.strokeRect(x, y, panelW, panelH);
      ctx.fillStyle = '#e2e8f0'; ctx.font = '600 12px Inter, sans-serif'; ctx.fillText(p.label, x, y + panelH + 16);
    }
    return c.toDataURL('image/png');
  },
};
`;

const virtualPlugin = {
  name: 'phase12b1-virtual-harness',
  resolveId(id) {
    if (id === '/@phase12b1-harness.ts') return '\0phase12b1-harness.ts';
    return null;
  },
  load(id) {
    if (id === '\0phase12b1-harness.ts') return HARNESS_TS;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url === '/phase12b1.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(HARNESS_HTML);
        return;
      }
      next();
    });
  },
};

function saveDataUrl(dataUrl, outPath) {
  fs.writeFileSync(outPath, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
}

const server = await createServer({
  root: ROOT,
  logLevel: 'error',
  plugins: [virtualPlugin],
  server: { host: '127.0.0.1', port: 0 },
});
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const externalRequests = [];
const page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
page.on('request', (req) => {
  const u = req.url();
  if (!u.startsWith(baseUrl) && !u.startsWith('blob:') && !u.startsWith('data:')) externalRequests.push(u);
});

await page.goto(`${baseUrl}/phase12b1.html`, { waitUntil: 'networkidle' });
const fonts = await page.evaluate(() => window.__phase12b1.ensureFont());
const poolMetrics = await page.evaluate(() => window.__phase12b1.measurePoolMetrics('DIVYANSHUM0123456789'));

console.log(`[phase12b1:${MODE}] fonts=${fonts.join(',')}`);
const photoRuns = [];
for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const r = await page.evaluate((arg) => window.__phase12b1.runCase(arg), {
    jpegB64: b64, fileName: file, characterSource: 'DIVYANSHU', characterSourceMode: 'custom', renderPng: true,
    checkCollisions: file.includes('115916053'),
  });
  const stem = path.parse(file).name;
  saveDataUrl(r.png0, path.join(OUT_DIR, 'renders', `${stem}-${MODE}-custom-res0.png`));
  saveDataUrl(r.png15, path.join(OUT_DIR, 'renders', `${stem}-${MODE}-custom-res15.png`));
  const { png0, png15, ...sum } = r; void png0; void png15;
  photoRuns.push(sum);
  console.log(`  [custom] ${stem}: n=${sum.targetCount} seq=${(sum.exactSeqMatchRate*100).toFixed(1)}% r=${sum.pearsonInkVsLum.toFixed(3)} vis0=${(sum.vis0*100).toFixed(1)}% coll=${sum.collisionCount} ms=${Math.round(sum.solveMs)} first="${sum.first36Chars.slice(0,27)}"`);
}

// Mode matrix on IMG_20260915_115916053_HDR.jpg
const portraitB64 = fs.readFileSync(path.join(DEMO_DIR, 'IMG_20260915_115916053_HDR.jpg')).toString('base64');
const modeCases = [
  { characterSource: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', characterSourceMode: 'letters', preserveWordSpaces: false, tag: 'letters' },
  { characterSource: '0123456789', characterSourceMode: 'numbers', preserveWordSpaces: false, tag: 'numbers' },
  { characterSource: 'NUMORA PORTRAIT LIGHT', characterSourceMode: 'words', preserveWordSpaces: true, tag: 'words' },
];
const modeRuns = [];
for (const mc of modeCases) {
  const r = await page.evaluate((arg) => window.__phase12b1.runCase(arg), {
    jpegB64: portraitB64, fileName: 'IMG_20260915_115916053_HDR.jpg',
    characterSource: mc.characterSource, characterSourceMode: mc.characterSourceMode,
    preserveWordSpaces: mc.preserveWordSpaces, renderPng: true, checkCollisions: true,
  });
  saveDataUrl(r.png15, path.join(OUT_DIR, 'renders', `115916053-${MODE}-${mc.tag}-res15.png`));
  const { png0, png15, ...sum } = r; void png0; void png15;
  modeRuns.push(sum);
  console.log(`  [${mc.tag}] n=${sum.targetCount} seq=${(sum.exactSeqMatchRate*100).toFixed(1)}% r=${sum.pearsonInkVsLum.toFixed(3)} dk=${sum.bands.dark.meanInkMass.toFixed(3)} md=${sum.bands.mid.meanInkMass.toFixed(3)} br=${sum.bands.bright.meanInkMass.toFixed(3)} vis0=${(sum.vis0*100).toFixed(1)}% coll=${sum.collisionCount} first="${sum.first36Chars.slice(0,27)}"`);
}

// Stitch comparison sheets when --mode=after
if (MODE === 'after') {
  const p5 = [];
  for (const file of demoFiles) {
    const stem = path.parse(file).name;
    const short = stem.replace('IMG_202609', '').replace('_HDR', '');
    p5.push({ label: `${short} BEFORE (custom)`, dataUrl: 'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, 'renders', `${stem}-before-custom-res15.png`)).toString('base64') });
    p5.push({ label: `${short} AFTER (custom)`, dataUrl: 'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, 'renders', `${stem}-after-custom-res15.png`)).toString('base64') });
  }
  const sheet5 = await page.evaluate((a) => window.__phase12b1.stitchComposite(a), {
    title: 'NUMORA Phase 12B-1 — 5 Photos BEFORE vs AFTER (DIVYANSHU custom, HIGH, 15% res)',
    panels: p5, cols: 4, panelW: 260, panelH: 300,
  });
  saveDataUrl(sheet5, path.join(OUT_DIR, 'comparison-sheets', 'phase12b1-5-photos-before-after.png'));

  const faceCrop = { x: 0.22, y: 0.36, w: 0.14, h: 0.13 };
  const skyCrop = { x: 0.35, y: 0.05, w: 0.45, h: 0.25 };
  const stem = 'IMG_20260915_115916053_HDR';
  const load = (n) => 'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, 'renders', n)).toString('base64');
  const cropPanels = [
    { label: 'Face BEFORE (custom)', dataUrl: load(`${stem}-before-custom-res15.png`), crop: faceCrop },
    { label: 'Face AFTER (custom)', dataUrl: load(`${stem}-after-custom-res15.png`), crop: faceCrop },
    { label: 'Face BEFORE (letters A-Z)', dataUrl: load(`115916053-before-letters-res15.png`), crop: faceCrop },
    { label: 'Face AFTER (letters A-Z)', dataUrl: load(`115916053-after-letters-res15.png`), crop: faceCrop },
    { label: 'Sky BEFORE (numbers 0-9)', dataUrl: load(`115916053-before-numbers-res15.png`), crop: skyCrop },
    { label: 'Sky AFTER (numbers 0-9)', dataUrl: load(`115916053-after-numbers-res15.png`), crop: skyCrop },
    { label: 'Sky BEFORE (custom)', dataUrl: load(`${stem}-before-custom-res15.png`), crop: skyCrop },
    { label: 'Sky AFTER (custom)', dataUrl: load(`${stem}-after-custom-res15.png`), crop: skyCrop },
  ];
  const cropsSheet = await page.evaluate((a) => window.__phase12b1.stitchComposite(a), {
    title: 'NUMORA Phase 12B-1 — Regional Crops: Sequence Preservation & Tone Polarity',
    panels: cropPanels, cols: 4, panelW: 260, panelH: 250,
  });
  saveDataUrl(cropsSheet, path.join(OUT_DIR, 'regional-crops', 'phase12b1-crops-before-after.png'));

  const modePanels = [
    { label: 'letters A-Z BEFORE', dataUrl: load(`115916053-before-letters-res15.png`) },
    { label: 'letters A-Z AFTER', dataUrl: load(`115916053-after-letters-res15.png`) },
    { label: 'numbers 0-9 BEFORE', dataUrl: load(`115916053-before-numbers-res15.png`) },
    { label: 'numbers 0-9 AFTER', dataUrl: load(`115916053-after-numbers-res15.png`) },
  ];
  const modesSheet = await page.evaluate((a) => window.__phase12b1.stitchComposite(a), {
    title: 'NUMORA Phase 12B-1 — Tone-Aware Modes (letters & numbers): Polarity Reversal',
    panels: modePanels, cols: 4, panelW: 260, panelH: 345,
  });
  saveDataUrl(modesSheet, path.join(OUT_DIR, 'comparison-sheets', 'phase12b1-tone-modes-before-after.png'));
}

await browser.close();
await server.close();

fs.writeFileSync(
  path.join(OUT_DIR, 'data', `metrics-${MODE}.json`),
  JSON.stringify({ mode: MODE, generatedAt: new Date().toISOString(), externalRequestCount: externalRequests.length, fonts, demoHashes, poolMetrics, photoRuns, modeRuns }, null, 2),
);
console.log(`[phase12b1:${MODE}] saved metrics-${MODE}.json (externalRequests=${externalRequests.length})`);
