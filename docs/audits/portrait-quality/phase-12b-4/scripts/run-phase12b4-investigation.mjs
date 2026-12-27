import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-4');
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
</head><body><script type="module" src="/@p12b4-inv.ts"></script></body></html>`;

const HARNESS_TS = `
import { QUALITY_TIER_PROFILES, CANONICAL_ANIMATION_DURATION_MS } from '/src/types/contracts.ts';
import { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } from '/src/state/studioConfig.ts';
import { extractCroppedRgbaFromBitmap } from '/src/engine/image/imagePreprocess.ts';
import { analyzeImagePixels } from '/src/engine/image/imageAnalysis.ts';
import { solvePortraitTargets } from '/src/engine/portrait/portraitGenerator.ts';
import { decodeContractBToComposition } from '/src/engine/portrait/contractB.ts';
import { computeTypographyMetricsPreflight } from '/src/engine/typography/typographyPreflight.ts';
import { buildSinglePageGlyphAtlas } from '/src/engine/typography/glyphAtlas.ts';
import { prepareCroppedSourceTexture } from '/src/engine/renderer/sourceTextureResource.ts';
import { WebGL2PortraitRenderer } from '/src/engine/renderer/webglPortraitRenderer.ts';
import { srgbByteToLinear, linearRgbToLuminance, linearToSrgbNorm, applyLuminancePreservingVibrance } from '/src/engine/image/colorMath.ts';

function b64ToU8(b64){const bin=atob(b64);const o=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)o[i]=bin.charCodeAt(i);return o;}
function clamp01(x){return x<=0?0:x>=1?1:x;}
function smoothstep(e0,e1,x){const t=clamp01((x-e0)/Math.max(1e-6,e1-e0));return t*t*(3-2*t);}
function wcagContrast(l1, l2){const a=Math.max(l1,l2), b=Math.min(l1,l2); return (a+0.05)/(b+0.05);}

function applyCandidate(rLin, gLin, bLin, alpha, variant) {
  const luma = linearRgbToLuminance(rLin, gLin, bLin);
  if (variant === 'baseline' || luma <= 0) return { r: rLin, g: gLin, b: bLin, a: alpha };
  let targetLuma = luma;
  let outA = alpha;
  if (variant === 'rgb_030') {
    const t = smoothstep(0.0005, 0.006, luma) * (1 - smoothstep(0.025, 0.14, luma));
    targetLuma = luma + 0.030 * t;
  } else if (variant === 'rgb_050') {
    const t = smoothstep(0.0005, 0.006, luma) * (1 - smoothstep(0.025, 0.16, luma));
    targetLuma = luma + 0.050 * t;
  } else if (variant === 'rgb_080') {
    const t = smoothstep(0.0005, 0.006, luma) * (1 - smoothstep(0.03, 0.18, luma));
    targetLuma = luma + 0.080 * t;
  } else if (variant === 'rgb_035_alpha_soft') {
    const t = smoothstep(0.0005, 0.006, luma) * (1 - smoothstep(0.025, 0.15, luma));
    targetLuma = luma + 0.035 * t;
    // Controlled monotonic alpha lift strictly inside shadow band (pure black stays 0)
    const aGate = smoothstep(0.001, 0.008, luma) * (1 - smoothstep(0.03, 0.16, luma));
    outA = clamp01(alpha + 0.30 * aGate * (1 - alpha));
  } else if (variant === 'rgb_022_alpha_25') {
    const t = smoothstep(0.0005, 0.006, luma) * (1 - smoothstep(0.02, 0.14, luma));
    targetLuma = luma + 0.022 * t;
    const aGate = smoothstep(0.001, 0.008, luma) * (1 - smoothstep(0.025, 0.14, luma));
    outA = clamp01(alpha + 0.25 * aGate * (1 - alpha));
  }
  const scale = luma > 1e-6 ? targetLuma / luma : 1;
  const maxC = Math.max(rLin, gLin, bLin) * scale;
  const safeScale = maxC > 1 ? scale / maxC : scale;
  return {
    r: clamp01(rLin * safeScale),
    g: clamp01(gLin * safeScale),
    b: clamp01(bLin * safeScale),
    a: outA,
  };
}

// Render preview via modifying a temporary copy of sourceTex + targetAlpha ONLY for read-only visual ablation
window.__p12b4 = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHU');
    await document.fonts.ready;
  },
  async measureAndCompare({ jpegB64, fileName, regions, renderVariants = false }) {
    const blob = new Blob([b64ToU8(jpegB64)], { type: 'image/jpeg' });
    const objectUrl = URL.createObjectURL(blob);
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const natW = bitmap.width, natH = bitmap.height;
    const tier = 'HIGH';
    const profile = QUALITY_TIER_PROFILES[tier], bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const config = {
      ...createDefaultGenerationConfig(), qualityTier: tier,
      minGlyphSize: bounds.minGlyphSize, maxGlyphSize: bounds.maxGlyphSize,
      fontFamily: 'Inter', fontWeight: 600, characterSource: 'DIVYANSHU', characterSourceMode: 'custom',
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

    const bgR = srgbByteToLinear(7), bgG = srgbByteToLinear(8), bgB = srgbByteToLinear(11);
    const bgLum = linearRgbToLuminance(bgR, bgG, bgB);
    const hw = comp.widthNorm * 0.5, hh = comp.heightNorm * 0.5;

    // Measure every glyph's exact source RGB, vibranced RGB, targetAlpha, composited RGB over #07080B, contrast!
    const variants = ['baseline', 'rgb_030', 'rgb_050', 'rgb_080', 'rgb_022_alpha_25', 'rgb_035_alpha_soft'];
    const stats = {};
    for (const v of variants) {
      let darkCount = 0, invisCount = 0, shirtCount = 0, shirtInvis = 0, shirtContrastSum = 0, shirtCompLumSum = 0, meanLumAll = 0;
      let brightDiffMax = 0, darkMaxSrgbDelta = 0;
      for (const t of comp.targets) {
        const u = (t.targetX + hw) / comp.widthNorm, vv = (t.targetY + hh) / comp.heightNorm;
        const px = Math.min(grids.width - 1, Math.max(0, Math.floor(u * grids.width)));
        const py = Math.min(grids.height - 1, Math.max(0, Math.floor(vv * grids.height)));
        const base = (py * grids.width + px) * 4;
        const rL0 = srgbByteToLinear(grids.rgbaPixels[base]);
        const gL0 = srgbByteToLinear(grids.rgbaPixels[base + 1]);
        const bL0 = srgbByteToLinear(grids.rgbaPixels[base + 2]);
        const vib = applyLuminancePreservingVibrance(rL0, gL0, bL0, 1.1);
        const out = applyCandidate(vib.r, vib.g, vib.b, t.targetAlpha, v);
        const cR = out.r * out.a + bgR * (1 - out.a);
        const cG = out.g * out.a + bgG * (1 - out.a);
        const cB = out.b * out.a + bgB * (1 - out.a);
        const cLum = linearRgbToLuminance(cR, cG, cB);
        const contrast = wcagContrast(cLum, bgLum);
        const sR = linearToSrgbNorm(cR) * 255, sG = linearToSrgbNorm(cG) * 255, sB = linearToSrgbNorm(cB) * 255;
        const bgDist = Math.max(Math.abs(sR - 7), Math.abs(sG - 8), Math.abs(sB - 11));
        const isInvis = bgDist < 6; // < 6/255 channel diff from #07080B = effectively invisible
        const srcLum = linearRgbToLuminance(vib.r, vib.g, vib.b);
        meanLumAll += cLum;
        if (srcLum < 0.04) {
          darkCount++;
          if (isInvis) invisCount++;
          const d = Math.max(Math.abs(sR - (linearToSrgbNorm(vib.r * t.targetAlpha + bgR * (1 - t.targetAlpha)) * 255)));
          if (d > darkMaxSrgbDelta) darkMaxSrgbDelta = d;
        }
        if (srcLum >= 0.40) {
          const d = Math.abs(cLum - linearRgbToLuminance(vib.r * t.targetAlpha + bgR * (1 - t.targetAlpha), vib.g * t.targetAlpha + bgG * (1 - t.targetAlpha), vib.b * t.targetAlpha + bgB * (1 - t.targetAlpha)));
          if (d > brightDiffMax) brightDiffMax = d;
        }
        if (regions) {
          const sr = regions.find(r => r.label === 'DarkShirt' || r.label === 'DarkFoliage');
          if (sr && u >= sr.x && u < sr.x + sr.w && vv >= sr.y && vv < sr.y + sr.h) {
            shirtCount++; if (isInvis) shirtInvis++; shirtContrastSum += contrast; shirtCompLumSum += cLum;
          }
        }
      }
      stats[v] = {
        darkCount, invisCount, invisShare: darkCount ? invisCount / darkCount : 0,
        meanCompLum: meanLumAll / Math.max(1, comp.targets.length),
        brightDiffMax,
        shirtCount, shirtInvis, shirtInvisShare: shirtCount ? shirtInvis / shirtCount : 0,
        shirtMeanContrast: shirtCount ? shirtContrastSum / shirtCount : 0,
        shirtMeanCompLum: shirtCount ? shirtCompLumSum / shirtCount : 0,
      };
    }

    // Visual ablation renders on portrait!
    const renders = {};
    if (renderVariants) {
      const longEdge = 960;
      const rw = pre.aspectRatio >= 1 ? longEdge : Math.round(longEdge * pre.aspectRatio);
      const rh = pre.aspectRatio >= 1 ? Math.round(longEdge / pre.aspectRatio) : longEdge;
      const builtAtlas = await buildSinglePageGlyphAtlas({ uniqueGraphemes: comp.uniqueGraphemes, fontFamily: 'Inter', fontWeight: 600, qualityTier: tier, preflightMetrics: pf });
      const baseSrc = await prepareCroppedSourceTexture({ objectUrl, crop: { x: 0, y: 0, width: 1, height: 1 }, naturalWidthPx: natW, naturalHeightPx: natH, maxTextureSizePx: 1024, exposureEV: 0 });
      const baseW = baseSrc.canvas.width, baseH = baseSrc.canvas.height;
      const baseCtx = baseSrc.canvas.getContext('2d', { willReadFrequently: true });
      const basePixels = baseCtx.getImageData(0, 0, baseW, baseH).data;

      for (const v of variants) {
        const modCanvas = document.createElement('canvas'); modCanvas.width = baseW; modCanvas.height = baseH;
        const mCtx = modCanvas.getContext('2d');
        const id = mCtx.createImageData(baseW, baseH);
        for (let i = 0; i < basePixels.length; i += 4) {
          const rL = srgbByteToLinear(basePixels[i]), gL = srgbByteToLinear(basePixels[i+1]), bL = srgbByteToLinear(basePixels[i+2]);
          const o = applyCandidate(rL, gL, bL, 1, v);
          id.data[i] = Math.round(linearToSrgbNorm(o.r) * 255);
          id.data[i+1] = Math.round(linearToSrgbNorm(o.g) * 255);
          id.data[i+2] = Math.round(linearToSrgbNorm(o.b) * 255);
          id.data[i+3] = basePixels[i+3];
        }
        mCtx.putImageData(id, 0, 0);
        const modComp = {
          ...comp,
          targets: comp.targets.map(t => {
            const u = (t.targetX + hw) / comp.widthNorm, vv = (t.targetY + hh) / comp.heightNorm;
            const px = Math.min(grids.width - 1, Math.max(0, Math.floor(u * grids.width)));
            const py = Math.min(grids.height - 1, Math.max(0, Math.floor(vv * grids.height)));
            const base = (py * grids.width + px) * 4;
            const o = applyCandidate(srgbByteToLinear(grids.rgbaPixels[base]), srgbByteToLinear(grids.rgbaPixels[base+1]), srgbByteToLinear(grids.rgbaPixels[base+2]), t.targetAlpha, v);
            return { ...t, targetAlpha: o.a };
          }),
        };
        const canvas = document.createElement('canvas'); canvas.width = rw; canvas.height = rh; document.body.appendChild(canvas);
        const renderer = new WebGL2PortraitRenderer(canvas, { qualityTier: tier, backgroundColor: '#07080B', backgroundResidualStrength: 0, colorVibrance: 1.1, attachResizeObserver: false, contextAttributes: { preserveDrawingBuffer: true, antialias: true, alpha: true } });
        renderer.resize(rw, rh, 1.0);
        renderer.setSourceTexture({ ...baseSrc, canvas: modCanvas, close() {} });
        renderer.setColorVibrance(1.1);
        renderer.setBackgroundResidualStrength(0.15);
        renderer.setCompositionAndAtlas(modComp, builtAtlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
        renderer.render(false);
        renders[v] = canvas.toDataURL('image/png');
        renderer.dispose(); canvas.remove(); modCanvas.width = 0; modCanvas.height = 0;
      }
      baseSrc.close();
    }
    URL.revokeObjectURL(objectUrl);
    return { fileName, targetCount: comp.targets.length, stats, renders };
  },
  async stitch({ title, panels, cols, panelW, panelH }) {
    const rows = Math.ceil(panels.length / cols), pad = 12, labelH = 22, titleH = 34;
    const c = document.createElement('canvas'); c.width = cols * panelW + (cols + 1) * pad; c.height = titleH + rows * (panelH + labelH) + (rows + 1) * pad;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#0e1116'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#f1f5f9'; ctx.font = '600 15px Inter, sans-serif'; ctx.fillText(title, pad, 23);
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i], x = pad + (i % cols) * (panelW + pad), y = titleH + pad + Math.floor(i / cols) * (panelH + labelH + pad);
      const img = new Image(); img.src = p.dataUrl; await img.decode();
      if (p.crop) ctx.drawImage(img, p.crop.x * img.width, p.crop.y * img.height, p.crop.w * img.width, p.crop.h * img.height, x, y, panelW, panelH);
      else ctx.drawImage(img, x, y, panelW, panelH);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.strokeRect(x, y, panelW, panelH);
      ctx.fillStyle = '#e2e8f0'; ctx.font = '600 12px Inter, sans-serif'; ctx.fillText(p.label, x, y + panelH + 15);
    }
    return c.toDataURL('image/png');
  },
};
`;

const virtualPlugin = {
  name: 'p12b4-inv',
  resolveId(id) { return id === '/@p12b4-inv.ts' ? '\0p12b4-inv.ts' : null; },
  load(id) { return id === '\0p12b4-inv.ts' ? HARNESS_TS : null; },
  configureServer(server) { server.middlewares.use((req, res, next) => { if (req.url === '/inv.html') { res.setHeader('Content-Type', 'text/html'); res.end(HARNESS_HTML); return; } next(); }); },
};

const server = await createServer({ root: ROOT, logLevel: 'error', plugins: [virtualPlugin], server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/inv.html`, { waitUntil: 'networkidle' });
await page.evaluate(() => window.__p12b4.ensureFont());

const summary = [];
for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const isP = file === portraitFile;
  const r = await page.evaluate((a) => window.__p12b4.measureAndCompare(a), { jpegB64: b64, fileName: file, regions: REGIONS[file] ?? null, renderVariants: isP });
  if (isP) {
    const vars = Object.keys(r.renders);
    const shirtCrop = { x: 0.13, y: 0.51, w: 0.29, h: 0.39 };
    const fullPanels = vars.map(v => ({ label: v, dataUrl: r.renders[v] }));
    const shirtPanels = vars.map(v => ({ label: `DarkShirt: ${v}`, dataUrl: r.renders[v], crop: shirtCrop }));
    const s1 = await page.evaluate((a) => window.__p12b4.stitch(a), { title: 'Phase 12B-4 Ablation — Full Portrait (115916053, HIGH, 15% res)', panels: fullPanels, cols: 3, panelW: 280, panelH: 373 });
    const s2 = await page.evaluate((a) => window.__p12b4.stitch(a), { title: 'Phase 12B-4 Ablation — DarkShirt Crop (115916053, HIGH, 15% res)', panels: shirtPanels, cols: 3, panelW: 280, panelH: 300 });
    fs.writeFileSync(path.join(OUT_DIR, 'comparison-sheets', 'ablation-full-115916053.png'), Buffer.from(s1.replace(/^data:image\/png;base64,/, ''), 'base64'));
    fs.writeFileSync(path.join(OUT_DIR, 'regional-crops', 'ablation-darkshirt-115916053.png'), Buffer.from(s2.replace(/^data:image\/png;base64,/, ''), 'base64'));
  }
  const { renders, ...clean } = r; void renders;
  summary.push(clean);
  console.log(`\n=== ${file} (n=${clean.targetCount}) ===`);
  console.table(Object.entries(clean.stats).map(([v, s]) => ({
    variant: v,
    darkN: s.darkCount,
    invis: s.invisCount,
    invisPct: (s.invisShare * 100).toFixed(1) + '%',
    shirtInvis: s.shirtCount ? (s.shirtInvisShare * 100).toFixed(1) + '%' : '-',
    shirtCR: s.shirtCount ? s.shirtMeanContrast.toFixed(2) + ':1' : '-',
    meanLum: s.meanCompLum.toFixed(4),
    brightMaxD: s.brightDiffMax.toFixed(6),
  })));
}

await browser.close();
await server.close();
fs.writeFileSync(path.join(OUT_DIR, 'data', 'p4-ablation.json'), JSON.stringify(summary, null, 2));
