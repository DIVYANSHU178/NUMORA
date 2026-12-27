import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const MODE = process.argv.includes('--mode=after') ? 'after' : 'before';
const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-4');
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
</head><body><script type="module" src="/@p12b4-cmp.ts"></script></body></html>`;

const SWATCH_TEST_DECL =
  MODE === 'after'
    ? `import { computeDarkGlyphVisibility } from '/src/engine/renderer/darkGlyphVisibility.ts';`
    : `const computeDarkGlyphVisibility = (r, g, b, alpha) => ({ r, g, b, alpha });`;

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
import { Canvas2DFallbackPortraitRenderer } from '/src/engine/renderer/canvas2dFallbackRenderer.ts';
import { createPortraitShaderProgram } from '/src/engine/renderer/shaders.ts';
import {
  srgbByteToLinear,
  linearRgbToLuminance,
  linearToSrgbNorm,
  applyLuminancePreservingVibrance,
} from '/src/engine/image/colorMath.ts';
${SWATCH_TEST_DECL}

function b64ToU8(b64){const bin=atob(b64);const o=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)o[i]=bin.charCodeAt(i);return o;}
function wcagContrast(l1, l2){const a=Math.max(l1,l2), b=Math.min(l1,l2); return (a+0.05)/(b+0.05);}

const BG_R_BYTE = 7, BG_G_BYTE = 8, BG_B_BYTE = 11;
const BG_R_LIN = srgbByteToLinear(BG_R_BYTE);
const BG_G_LIN = srgbByteToLinear(BG_G_BYTE);
const BG_B_LIN = srgbByteToLinear(BG_B_BYTE);
const BG_LUM = linearRgbToLuminance(BG_R_LIN, BG_G_LIN, BG_B_LIN);

function rgbToHueDeg(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-6) return null;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

function measureCanvasRegions(canvas, regions) {
  const w = canvas.width, h = canvas.height;
  const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0);
  const px = ctx.getImageData(0, 0, w, h).data;

  const summarizeBox = (x0, y0, x1, y1) => {
    const lums = [];
    let sumR = 0, sumG = 0, sumB = 0, invis = 0, n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        const r = px[i], g = px[i + 1], b = px[i + 2];
        const l = linearRgbToLuminance(srgbByteToLinear(r), srgbByteToLinear(g), srgbByteToLinear(b));
        lums.push(l);
        sumR += r; sumG += g; sumB += b;
        if (Math.max(Math.abs(r - BG_R_BYTE), Math.abs(g - BG_G_BYTE), Math.abs(b - BG_B_BYTE)) < 6) {
          invis++;
        }
        n++;
      }
    }
    lums.sort((a, b) => a - b);
    const p50 = lums[Math.floor(n * 0.5)] ?? 0;
    const p90 = lums[Math.floor(n * 0.9)] ?? 0;
    const meanLum = lums.reduce((s, v) => s + v, 0) / Math.max(1, n);
    return {
      pixels: n,
      meanRgb: [sumR / Math.max(1, n), sumG / Math.max(1, n), sumB / Math.max(1, n)],
      meanLum,
      p50Lum: p50,
      p90Lum: p90,
      p90Contrast: wcagContrast(p90, BG_LUM),
      nearBgShare: invis / Math.max(1, n),
    };
  };

  const whole = summarizeBox(0, 0, w, h);
  const byRegion = {};
  for (const r of regions ?? []) {
    const x0 = Math.max(0, Math.floor(r.x * w));
    const y0 = Math.max(0, Math.floor(r.y * h));
    const x1 = Math.min(w, Math.ceil((r.x + r.w) * w));
    const y1 = Math.min(h, Math.ceil((r.y + r.h) * h));
    if (x1 > x0 && y1 > y0) {
      byRegion[r.label] = summarizeBox(x0, y0, x1, y1);
    }
  }
  tmp.width = 0; tmp.height = 0;
  return { whole, byRegion, rgba: px, width: w, height: h };
}

async function prepareCase({ jpegB64, tier, characterSource, characterSourceMode, seed = 104729 }) {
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
    seed,
    generationId: 1,
    animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
  };
  const pre = extractCroppedRgbaFromBitmap(
    bitmap,
    { x: 0, y: 0, width: 1, height: 1 },
    profile.analysisMaxEdgePx,
    { closeBitmap: true },
  );
  const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, {
    backgroundColor: config.backgroundColor,
    subjectFocusBias: config.subjectFocusBias,
  });
  const pf = await computeTypographyMetricsPreflight(
    { characterSource: config.characterSource, fontFamily: 'Inter', fontWeight: 600 },
    64,
  );
  const solved = await solvePortraitTargets(grids, pre.aspectRatio, config, pf);
  const comp = decodeContractBToComposition({
    generationId: 1,
    seed: config.seed,
    aspectRatio: solved.aspectRatio,
    widthNorm: solved.widthNorm,
    heightNorm: solved.heightNorm,
    uniqueGraphemes: solved.uniqueGraphemes,
    targetCount: solved.targetCount,
    packedTargetsBuffer: solved.packedTargetsBuffer,
  });
  const builtAtlas = await buildSinglePageGlyphAtlas({
    uniqueGraphemes: comp.uniqueGraphemes,
    fontFamily: 'Inter',
    fontWeight: 600,
    qualityTier: tier,
    preflightMetrics: pf,
  });
  const baseSrc = await prepareCroppedSourceTexture({
    objectUrl,
    crop: { x: 0, y: 0, width: 1, height: 1 },
    naturalWidthPx: natW,
    naturalHeightPx: natH,
    maxTextureSizePx: 1024,
    exposureEV: 0,
  });
  const longEdge = 960;
  const rw = pre.aspectRatio >= 1 ? longEdge : Math.round(longEdge * pre.aspectRatio);
  const rh = pre.aspectRatio >= 1 ? Math.round(longEdge / pre.aspectRatio) : longEdge;
  return {
    objectUrl,
    config,
    grids,
    comp,
    builtAtlas,
    baseSrc,
    rw,
    rh,
    dispose() {
      baseSrc.close();
      URL.revokeObjectURL(objectUrl);
    },
  };
}

function renderWebGL(prepared, residualStrength) {
  const { rw, rh, config, builtAtlas, baseSrc, comp } = prepared;
  const canvas = document.createElement('canvas');
  canvas.width = rw;
  canvas.height = rh;
  document.body.appendChild(canvas);
  const t0 = performance.now();
  const renderer = new WebGL2PortraitRenderer(canvas, {
    qualityTier: config.qualityTier,
    backgroundColor: '#07080B',
    backgroundResidualStrength: residualStrength,
    colorVibrance: 1.1,
    attachResizeObserver: false,
    contextAttributes: { preserveDrawingBuffer: true, antialias: true, alpha: true },
  });
  const initMs = performance.now() - t0;
  renderer.resize(rw, rh, 1.0);
  renderer.setSourceTexture(baseSrc);
  renderer.setColorVibrance(1.1);
  renderer.setBackgroundResidualStrength(residualStrength);
  renderer.setCompositionAndAtlas(comp, builtAtlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
  const r0 = performance.now();
  renderer.render(false);
  const gl = canvas.getContext('webgl2');
  gl?.finish();
  const renderMs = performance.now() - r0;
  // Warm 5-frame benchmark
  const times = [];
  for (let i = 0; i < 5; i++) {
    const ts = performance.now();
    renderer.render(false);
    gl?.finish();
    times.push(performance.now() - ts);
  }
  times.sort((a, b) => a - b);
  return {
    canvas,
    initMs,
    firstRenderMs: renderMs,
    medianRenderMs: times[2],
    p95RenderMs: times[4],
    dataUrl: canvas.toDataURL('image/png'),
    cleanup() {
      renderer.dispose();
      canvas.remove();
    },
  };
}

function renderCanvas2D(prepared, residualStrength) {
  const { rw, rh, config, builtAtlas, baseSrc, comp } = prepared;
  const canvas = document.createElement('canvas');
  canvas.width = rw;
  canvas.height = rh;
  document.body.appendChild(canvas);
  const renderer = new Canvas2DFallbackPortraitRenderer(canvas, {
    qualityTier: config.qualityTier,
    backgroundColor: '#07080B',
    backgroundResidualStrength: residualStrength,
    colorVibrance: 1.1,
    attachResizeObserver: false,
    chunkSize: 100000,
  });
  renderer.resize(rw, rh, 1.0);
  renderer.setSourceTexture(baseSrc.canvas);
  renderer.setColorVibrance(1.1);
  renderer.setBackgroundResidualStrength(residualStrength);
  renderer.setCompositionAndAtlas(comp, builtAtlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
  const r0 = performance.now();
  renderer.render();
  const renderMs = performance.now() - r0;
  return {
    canvas,
    renderMs,
    dataUrl: canvas.toDataURL('image/png'),
    cleanup() {
      renderer.dispose();
      canvas.remove();
    },
  };
}

function comparePixelBuffers(aRgba, bRgba, w, h, regions) {
  let absSum = 0, maxD = 0, lumAbsSum = 0, n = 0;
  for (let i = 0; i < aRgba.length; i += 4) {
    const dr = Math.abs(aRgba[i] - bRgba[i]);
    const dg = Math.abs(aRgba[i + 1] - bRgba[i + 1]);
    const db = Math.abs(aRgba[i + 2] - bRgba[i + 2]);
    absSum += (dr + dg + db) / 3;
    const mx = Math.max(dr, dg, db);
    if (mx > maxD) maxD = mx;
    const la = linearRgbToLuminance(srgbByteToLinear(aRgba[i]), srgbByteToLinear(aRgba[i + 1]), srgbByteToLinear(aRgba[i + 2]));
    const lb = linearRgbToLuminance(srgbByteToLinear(bRgba[i]), srgbByteToLinear(bRgba[i + 1]), srgbByteToLinear(bRgba[i + 2]));
    lumAbsSum += Math.abs(la - lb);
    n++;
  }
  const byRegion = {};
  for (const r of regions ?? []) {
    const x0 = Math.max(0, Math.floor(r.x * w));
    const y0 = Math.max(0, Math.floor(r.y * h));
    const x1 = Math.min(w, Math.ceil((r.x + r.w) * w));
    const y1 = Math.min(h, Math.ceil((r.y + r.h) * h));
    let rs = 0, rMax = 0, rn = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        const dr = Math.abs(aRgba[i] - bRgba[i]);
        const dg = Math.abs(aRgba[i + 1] - bRgba[i + 1]);
        const db = Math.abs(aRgba[i + 2] - bRgba[i + 2]);
        rs += (dr + dg + db) / 3;
        rMax = Math.max(rMax, dr, dg, db);
        rn++;
      }
    }
    byRegion[r.label] = { meanAbsRgb: rs / Math.max(1, rn), maxAbsRgb: rMax };
  }
  // Build 4x amplified visual diff image
  const diffC = document.createElement('canvas'); diffC.width = w; diffC.height = h;
  const ctx = diffC.getContext('2d');
  const id = ctx.createImageData(w, h);
  for (let i = 0; i < aRgba.length; i += 4) {
    id.data[i] = Math.min(255, Math.abs(aRgba[i] - bRgba[i]) * 4);
    id.data[i + 1] = Math.min(255, Math.abs(aRgba[i + 1] - bRgba[i + 1]) * 4);
    id.data[i + 2] = Math.min(255, Math.abs(aRgba[i + 2] - bRgba[i + 2]) * 4);
    id.data[i + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  const diffDataUrl = diffC.toDataURL('image/png');
  diffC.width = 0; diffC.height = 0;
  return { meanAbsRgb: absSum / Math.max(1, n), maxAbsRgb: maxD, meanAbsLum: lumAbsSum / Math.max(1, n), byRegion, diffDataUrl };
}

window.__p12b4cmp = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHU NUMORA PORTRAIT LIGHT');
    await document.fonts.ready;
  },
  async measureShaderCompile() {
    const c = document.createElement('canvas'); c.width = 16; c.height = 16;
    const gl = c.getContext('webgl2');
    const times = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const prog = createPortraitShaderProgram(gl);
      times.push(performance.now() - t0);
      gl.deleteProgram(prog.program);
    }
    times.sort((a, b) => a - b);
    return { medianMs: times[2], minMs: times[0], maxMs: times[4] };
  },
  async runPhoto({ jpegB64, fileName, regions, includeParity = false }) {
    const prep = await prepareCase({ jpegB64, tier: 'HIGH', characterSource: 'DIVYANSHU', characterSourceMode: 'custom' });
    const w0 = renderWebGL(prep, 0);
    const m0 = measureCanvasRegions(w0.canvas, regions);
    const w15 = renderWebGL(prep, 0.15);
    const m15 = measureCanvasRegions(w15.canvas, regions);

    // Check pure background corner pixels stay exact #07080B when residual=0
    const checkCorner = (rgba, w, h) => {
      let maxBgDrift = 0;
      for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) {
        const i = (y * w + x) * 4;
        maxBgDrift = Math.max(
          maxBgDrift,
          Math.abs(rgba[i] - BG_R_BYTE),
          Math.abs(rgba[i + 1] - BG_G_BYTE),
          Math.abs(rgba[i + 2] - BG_B_BYTE),
        );
      }
      return maxBgDrift;
    };

    const result = {
      fileName,
      targetCount: prep.comp.targets.length,
      rw: prep.rw,
      rh: prep.rh,
      res0: {
        whole: m0.whole,
        byRegion: m0.byRegion,
        cornerMaxDrift: checkCorner(m0.rgba, m0.width, m0.height),
        perf: { initMs: w0.initMs, firstRenderMs: w0.firstRenderMs, medianRenderMs: w0.medianRenderMs, p95RenderMs: w0.p95RenderMs },
        dataUrl: w0.dataUrl,
      },
      res15: {
        whole: m15.whole,
        byRegion: m15.byRegion,
        perf: { initMs: w15.initMs, firstRenderMs: w15.firstRenderMs, medianRenderMs: w15.medianRenderMs, p95RenderMs: w15.p95RenderMs },
        dataUrl: w15.dataUrl,
      },
    };

    if (includeParity) {
      const c0 = renderCanvas2D(prep, 0);
      const cm0 = measureCanvasRegions(c0.canvas, regions);
      const p0 = comparePixelBuffers(m0.rgba, cm0.rgba, m0.width, m0.height, regions);

      const c15 = renderCanvas2D(prep, 0.15);
      const cm15 = measureCanvasRegions(c15.canvas, regions);
      const p15 = comparePixelBuffers(m15.rgba, cm15.rgba, m15.width, m15.height, regions);

      result.parity = {
        res0: {
          meanAbsRgb: p0.meanAbsRgb,
          maxAbsRgb: p0.maxAbsRgb,
          meanAbsLum: p0.meanAbsLum,
          byRegion: p0.byRegion,
          canvas2dRenderMs: c0.renderMs,
          canvas2dDataUrl: c0.dataUrl,
          diffDataUrl: p0.diffDataUrl,
        },
        res15: {
          meanAbsRgb: p15.meanAbsRgb,
          maxAbsRgb: p15.maxAbsRgb,
          meanAbsLum: p15.meanAbsLum,
          byRegion: p15.byRegion,
          canvas2dRenderMs: c15.renderMs,
          canvas2dDataUrl: c15.dataUrl,
          diffDataUrl: p15.diffDataUrl,
        },
      };
      c0.cleanup();
      c15.cleanup();
    }

    w0.cleanup();
    w15.cleanup();
    prep.dispose();
    return result;
  },
  async runModeOrTier({ jpegB64, tier, characterSource, characterSourceMode, regions }) {
    const prep = await prepareCase({ jpegB64, tier, characterSource, characterSourceMode });
    const w15 = renderWebGL(prep, 0.15);
    const m15 = measureCanvasRegions(w15.canvas, regions);
    const out = {
      tier,
      mode: characterSourceMode,
      characterSource,
      targetCount: prep.comp.targets.length,
      whole: m15.whole,
      byRegion: m15.byRegion,
      perf: { initMs: w15.initMs, firstRenderMs: w15.firstRenderMs, medianRenderMs: w15.medianRenderMs, p95RenderMs: w15.p95RenderMs },
      dataUrl: w15.dataUrl,
    };
    w15.cleanup();
    prep.dispose();
    return out;
  },
  async testSwatchParity() {
    const swatches = [
      { name: 'pure_black', rgb: [0, 0, 0], alpha: 0.5 },
      { name: 'near_black_1', rgb: [1, 1, 1], alpha: 0.5 },
      { name: 'near_black_3', rgb: [3, 3, 3], alpha: 0.5 },
      { name: 'near_black_6', rgb: [6, 6, 6], alpha: 0.5 },
      { name: 'dark_charcoal_15', rgb: [15, 15, 17], alpha: 0.2 },
      { name: 'dark_shirt_26', rgb: [26, 28, 30], alpha: 0.2 },
      { name: 'dark_shirt_38', rgb: [38, 40, 44], alpha: 0.25 },
      { name: 'dark_grey_55', rgb: [55, 55, 55], alpha: 0.35 },
      { name: 'dark_blue', rgb: [12, 24, 58], alpha: 0.25 },
      { name: 'dark_green', rgb: [14, 38, 16], alpha: 0.25 },
      { name: 'dark_brown', rgb: [42, 28, 18], alpha: 0.25 },
      { name: 'dark_red', rgb: [48, 12, 14], alpha: 0.25 },
      { name: 'shadow_edge_85', rgb: [85, 85, 85], alpha: 0.5 },
      { name: 'mid_grey_128', rgb: [128, 128, 128], alpha: 0.7 },
      { name: 'skin_tone', rgb: [192, 138, 108], alpha: 0.85 },
      { name: 'bright_grey_190', rgb: [190, 190, 190], alpha: 0.9 },
      { name: 'sky_blue', rgb: [110, 168, 232], alpha: 0.92 },
      { name: 'pure_white', rgb: [255, 255, 255], alpha: 1.0 },
      { name: 'transparent_dark', rgb: [30, 32, 35], alpha: 0.0 },
      { name: 'tiny_alpha_dark', rgb: [30, 32, 35], alpha: 0.0005 },
      { name: 'full_alpha_dark', rgb: [30, 32, 35], alpha: 1.0 },
      { name: 'dark_sat_blue', rgb: [0, 0, 95], alpha: 0.4 },
      { name: 'dark_sat_green', rgb: [0, 80, 0], alpha: 0.4 },
      { name: 'dark_sat_red', rgb: [110, 0, 0], alpha: 0.4 },
    ];
    const c = document.createElement('canvas'); c.width = 4; c.height = 4;
    const gl = c.getContext('webgl2', { preserveDrawingBuffer: true, alpha: true, antialias: false });
    const prog = createPortraitShaderProgram(gl);
    gl.useProgram(prog.program);
    gl.disable(gl.BLEND);

    // Full-screen quad + solid 1x1 white glyph atlas + 1x1 source texture
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5,-0.5, 0.5,-0.5, -0.5,0.5, 0.5,0.5]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.vertexAttrib2f(1, 0, 0);
    gl.vertexAttrib2f(2, 0, 0);
    gl.vertexAttrib2f(3, 0, 0);
    gl.vertexAttrib4f(4, 0, 0, 1, 1);
    gl.vertexAttrib4f(5, 0, 0, 1, 2);
    gl.vertexAttrib4f(7, 1, 1, 1, 1);
    gl.vertexAttrib2f(8, 0, 0);

    const makeTex = (unit) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    const atlasTex = makeTex(0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    const srcTex = makeTex(1);

    gl.uniform2f(prog.uniforms.uViewportScale, 2, 2);
    gl.uniform2f(prog.uniforms.uViewportOffset, 0, 0);
    gl.uniform1i(prog.uniforms.uGlyphAtlas, 0);
    gl.uniform1i(prog.uniforms.uSourceTexture, 1);
    gl.uniform1f(prog.uniforms.uUseSourceTexture, 1.0);
    gl.uniform1f(prog.uniforms.uVibrance, 1.1);
    gl.uniform2f(prog.uniforms.uPortraitSize, 1, 1);
    gl.uniform1f(prog.uniforms.uElapsedMs, 6500);
    gl.uniform1f(prog.uniforms.uFinishingIntensity, 0);
    gl.uniform1f(prog.uniforms.uFinishingSweepOffset, 0);

    const rows = [];
    let maxChannelDiff = 0;
    const pixel = new Uint8Array(4);
    for (const s of swatches) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([s.rgb[0], s.rgb[1], s.rgb[2], 255]));
      gl.vertexAttrib4f(6, s.rgb[0] / 255, s.rgb[1] / 255, s.rgb[2] / 255, s.alpha);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
      gl.readPixels(2, 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);

      const vib = applyLuminancePreservingVibrance(
        srgbByteToLinear(s.rgb[0]),
        srgbByteToLinear(s.rgb[1]),
        srgbByteToLinear(s.rgb[2]),
        1.1,
      );
      const cpu = computeDarkGlyphVisibility(vib.r, vib.g, vib.b, s.alpha);
      const exp = s.alpha <= 0.001
        ? [0, 0, 0, 0]
        : [
            Math.round(linearToSrgbNorm(cpu.r) * cpu.alpha * 255),
            Math.round(linearToSrgbNorm(cpu.g) * cpu.alpha * 255),
            Math.round(linearToSrgbNorm(cpu.b) * cpu.alpha * 255),
            Math.round(cpu.alpha * 255),
          ];
      const act = [pixel[0], pixel[1], pixel[2], pixel[3]];
      const diff = Math.max(
        Math.abs(exp[0] - act[0]),
        Math.abs(exp[1] - act[1]),
        Math.abs(exp[2] - act[2]),
        Math.abs(exp[3] - act[3]),
      );
      if (diff > maxChannelDiff) maxChannelDiff = diff;
      rows.push({ name: s.name, inRgb: s.rgb, inAlpha: s.alpha, cpuPremul: exp, glslPremul: act, maxDiff: diff });
    }
    gl.deleteTexture(atlasTex);
    gl.deleteTexture(srcTex);
    gl.deleteBuffer(quadBuf);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(prog.program);
    return { maxChannelDiff, passed: maxChannelDiff <= 1, count: rows.length, rows };
  },
  async stitch({ title, panels, cols, panelW, panelH }) {
    const rows = Math.ceil(panels.length / cols), pad = 12, labelH = 24, titleH = 36;
    const c = document.createElement('canvas');
    c.width = cols * panelW + (cols + 1) * pad;
    c.height = titleH + rows * (panelH + labelH) + (rows + 1) * pad;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0e1116';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 15px Inter, sans-serif';
    ctx.fillText(title, pad, 24);
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      const x = pad + (i % cols) * (panelW + pad);
      const y = titleH + pad + Math.floor(i / cols) * (panelH + labelH + pad);
      const img = new Image();
      img.src = p.dataUrl;
      await img.decode();
      if (p.crop) {
        ctx.drawImage(
          img,
          p.crop.x * img.width,
          p.crop.y * img.height,
          p.crop.w * img.width,
          p.crop.h * img.height,
          x,
          y,
          panelW,
          panelH,
        );
      } else {
        ctx.drawImage(img, x, y, panelW, panelH);
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.strokeRect(x, y, panelW, panelH);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '600 12px Inter, sans-serif';
      ctx.fillText(p.label, x, y + panelH + 16);
    }
    return c.toDataURL('image/png');
  },
};
`;

const virtualPlugin = {
  name: 'p12b4-cmp',
  resolveId(id) {
    if (id.includes('p12b4-cmp.ts')) return '\0p12b4-cmp.ts';
    return null;
  },
  load(id) {
    if (id === '\0p12b4-cmp.ts') return HARNESS_TS;
    return null;
  },
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url === '/cmp.html') {
        res.setHeader('Content-Type', 'text/html');
        res.end(HARNESS_HTML);
        return;
      }
      if (req.url === '/@p12b4-cmp.ts') {
        try {
          const transformed = await server.transformRequest('/@p12b4-cmp.ts');
          res.setHeader('Content-Type', 'application/javascript');
          res.end(transformed?.code ?? '');
        } catch (err) {
          console.error('[transformRequest error]', err);
          res.statusCode = 500;
          res.end(String(err));
        }
        return;
      }
      next();
    });
  },
};

function savePng(relPath, dataUrl) {
  fs.writeFileSync(
    path.join(OUT_DIR, relPath),
    Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'),
  );
}

const server = await createServer({
  root: ROOT,
  logLevel: 'warn',
  plugins: [virtualPlugin],
  server: { host: '127.0.0.1', port: 0 },
});
await server.listen();
const browser = await chromium.launch({
  headless: true,
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader',
  ],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
page.on('response', (res) => {
  if (res.status() >= 400) console.error('[http]', res.status(), res.url());
});
page.on('pageerror', (err) => console.error('[pageerror]', err.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') console.error('[console.error]', msg.text());
});
const externalRequests = [];
page.on('request', (req) => {
  const u = req.url();
  if (!u.startsWith('http://127.0.0.1') && !u.startsWith('blob:') && !u.startsWith('data:')) {
    externalRequests.push(u);
  }
});
await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/cmp.html`, {
  waitUntil: 'networkidle',
});
await page.evaluate(() => window.__p12b4cmp.ensureFont());

const shaderCompile = await page.evaluate(() => window.__p12b4cmp.measureShaderCompile());
console.log(`[${MODE}] Shader compile:`, shaderCompile);

const photos = [];
for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const isP = file === PORTRAIT_FILE;
  const r = await page.evaluate((a) => window.__p12b4cmp.runPhoto(a), {
    jpegB64: b64,
    fileName: file,
    regions: REGIONS[file] ?? null,
    includeParity: isP,
  });
  const stem = file.replace(/\..+$/, '');
  savePng(`renders/${MODE}-${stem}-res0.png`, r.res0.dataUrl);
  savePng(`renders/${MODE}-${stem}-res15.png`, r.res15.dataUrl);
  if (r.parity) {
    savePng(`renders/${MODE}-${stem}-canvas2d-res0.png`, r.parity.res0.canvas2dDataUrl);
    savePng(`renders/${MODE}-${stem}-canvas2d-res15.png`, r.parity.res15.canvas2dDataUrl);
    savePng(`renders/${MODE}-${stem}-diff-res0.png`, r.parity.res0.diffDataUrl);
    savePng(`renders/${MODE}-${stem}-diff-res15.png`, r.parity.res15.diffDataUrl);
  }
  const clean = {
    fileName: r.fileName,
    targetCount: r.targetCount,
    rw: r.rw,
    rh: r.rh,
    res0: {
      whole: r.res0.whole,
      byRegion: r.res0.byRegion,
      cornerMaxDrift: r.res0.cornerMaxDrift,
      perf: r.res0.perf,
    },
    res15: {
      whole: r.res15.whole,
      byRegion: r.res15.byRegion,
      perf: r.res15.perf,
    },
    parity: r.parity
      ? {
          res0: {
            meanAbsRgb: r.parity.res0.meanAbsRgb,
            maxAbsRgb: r.parity.res0.maxAbsRgb,
            meanAbsLum: r.parity.res0.meanAbsLum,
            byRegion: r.parity.res0.byRegion,
            canvas2dRenderMs: r.parity.res0.canvas2dRenderMs,
          },
          res15: {
            meanAbsRgb: r.parity.res15.meanAbsRgb,
            maxAbsRgb: r.parity.res15.maxAbsRgb,
            meanAbsLum: r.parity.res15.meanAbsLum,
            byRegion: r.parity.res15.byRegion,
            canvas2dRenderMs: r.parity.res15.canvas2dRenderMs,
          },
        }
      : null,
  };
  photos.push(clean);
  console.log(
    `[${MODE}] ${file}: n=${clean.targetCount} wholeLum0=${clean.res0.whole.meanLum.toFixed(4)} wholeLum15=${clean.res15.whole.meanLum.toFixed(4)} cornerDrift=${clean.res0.cornerMaxDrift} medMs=${clean.res15.perf.medianRenderMs.toFixed(1)}`,
  );
  if (clean.parity) {
    console.log(
      `  parity res0 meanAbsRgb=${clean.parity.res0.meanAbsRgb.toFixed(2)} res15 meanAbsRgb=${clean.parity.res15.meanAbsRgb.toFixed(2)}`,
    );
  }
}

const pB64 = fs.readFileSync(path.join(DEMO_DIR, PORTRAIT_FILE)).toString('base64');
const pRegions = REGIONS[PORTRAIT_FILE];

const modes = [];
for (const mc of MODE_CASES) {
  const r = await page.evaluate((a) => window.__p12b4cmp.runModeOrTier(a), {
    jpegB64: pB64,
    tier: 'HIGH',
    characterSource: mc.text,
    characterSourceMode: mc.mode,
    regions: pRegions,
  });
  savePng(`renders/${MODE}-mode-${mc.mode}.png`, r.dataUrl);
  const { dataUrl, ...clean } = r;
  void dataUrl;
  modes.push(clean);
  console.log(
    `[${MODE}] mode=${mc.mode}: n=${clean.targetCount} DarkShirtLum=${clean.byRegion.DarkShirt.meanLum.toFixed(4)} p90CR=${clean.byRegion.DarkShirt.p90Contrast.toFixed(2)}:1`,
  );
}

const tiers = [];
for (const t of TIER_CASES) {
  const r = await page.evaluate((a) => window.__p12b4cmp.runModeOrTier(a), {
    jpegB64: pB64,
    tier: t,
    characterSource: 'DIVYANSHU',
    characterSourceMode: 'custom',
    regions: pRegions,
  });
  savePng(`renders/${MODE}-tier-${t}.png`, r.dataUrl);
  const { dataUrl, ...clean } = r;
  void dataUrl;
  tiers.push(clean);
  console.log(
    `[${MODE}] tier=${t}: n=${clean.targetCount} DarkShirtLum=${clean.byRegion.DarkShirt.meanLum.toFixed(4)} p90CR=${clean.byRegion.DarkShirt.p90Contrast.toFixed(2)}:1 medMs=${clean.perf.medianRenderMs.toFixed(1)}`,
  );
}

let swatchParity = null;
if (MODE === 'after') {
  swatchParity = await page.evaluate(() => window.__p12b4cmp.testSwatchParity());
  console.log(
    `[after] CPU-vs-GLSL swatch parity: maxChannelDiff=${swatchParity.maxChannelDiff} passed=${swatchParity.passed}`,
  );
  fs.writeFileSync(
    path.join(OUT_DIR, 'data', 'cpu-glsl-parity.json'),
    JSON.stringify(swatchParity, null, 2),
  );

  // Build visual comparison sheets from saved before/after renders
  const loadDataUrl = (rel) =>
    'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, rel)).toString('base64');

  // 1. 5 photos before/after at 15% and 0% residual
  for (const resKey of ['res15', 'res0']) {
    const panels = [];
    for (const file of demoFiles) {
      const stem = file.replace(/\..+$/, '');
      const short = stem.split('_')[2];
      panels.push({ label: `${short} BEFORE (${resKey})`, dataUrl: loadDataUrl(`renders/before-${stem}-${resKey}.png`) });
      panels.push({ label: `${short} AFTER (${resKey})`, dataUrl: loadDataUrl(`renders/after-${stem}-${resKey}.png`) });
    }
    const sheet = await page.evaluate((a) => window.__p12b4cmp.stitch(a), {
      title: `Phase 12B-4 Before vs After — 5 Demo Photos (${resKey === 'res15' ? '15% Residual' : '0% Residual / Pure #07080B'})`,
      panels,
      cols: 2,
      panelW: 360,
      panelH: 480,
    });
    savePng(`comparison-sheets/before-after-5-photos-${resKey}.png`, sheet);
  }

  // 2. DarkShirt res0 & res15 zoomed
  const pStem = PORTRAIT_FILE.replace(/\..+$/, '');
  const shirtBox = pRegions.find((r) => r.label === 'DarkShirt');
  const shirtSheet = await page.evaluate((a) => window.__p12b4cmp.stitch(a), {
    title: 'Phase 12B-4 DarkShirt Before vs After (115916053, HIGH, 0% & 15% Residual)',
    panels: [
      { label: 'BEFORE (0% residual)', dataUrl: loadDataUrl(`renders/before-${pStem}-res0.png`), crop: shirtBox },
      { label: 'AFTER (0% residual)', dataUrl: loadDataUrl(`renders/after-${pStem}-res0.png`), crop: shirtBox },
      { label: 'BEFORE (15% residual)', dataUrl: loadDataUrl(`renders/before-${pStem}-res15.png`), crop: shirtBox },
      { label: 'AFTER (15% residual)', dataUrl: loadDataUrl(`renders/after-${pStem}-res15.png`), crop: shirtBox },
    ],
    cols: 2,
    panelW: 340,
    panelH: 420,
  });
  savePng('regional-crops/before-after-darkshirt-res0-res15.png', shirtSheet);

  // 3. 7 regional crops of 115916053 (res15)
  const regionLabels = ['Face', 'EyesGlasses', 'Hair', 'DarkShirt', 'SkyClouds', 'GreenTree', 'OchreLedge'];
  const regPanels = [];
  for (const lbl of regionLabels) {
    const box = pRegions.find((r) => r.label === lbl);
    regPanels.push({ label: `${lbl} BEFORE`, dataUrl: loadDataUrl(`renders/before-${pStem}-res15.png`), crop: box });
    regPanels.push({ label: `${lbl} AFTER`, dataUrl: loadDataUrl(`renders/after-${pStem}-res15.png`), crop: box });
  }
  const regSheet = await page.evaluate((a) => window.__p12b4cmp.stitch(a), {
    title: 'Phase 12B-4 Regional Crops Before vs After (115916053, HIGH, 15% Residual)',
    panels: regPanels,
    cols: 2,
    panelW: 320,
    panelH: 220,
  });
  savePng('regional-crops/before-after-regions-115916053.png', regSheet);

  // 4. Dark foliage crops on landscapes
  const dfPanels = [];
  for (const [f, lbl] of [
    ['IMG_20260915_150253971_HDR.jpg', 'DarkFoliage'],
    ['IMG_20260916_055300025_HDR.jpg', 'DarkFoliage'],
    ['IMG_20260916_144118461_HDR.jpg', 'DenseTrees'],
  ]) {
    const stem = f.replace(/\..+$/, '');
    const short = stem.split('_')[2];
    const box = REGIONS[f].find((r) => r.label === lbl);
    dfPanels.push({ label: `${short} ${lbl} BEFORE`, dataUrl: loadDataUrl(`renders/before-${stem}-res15.png`), crop: box });
    dfPanels.push({ label: `${short} ${lbl} AFTER`, dataUrl: loadDataUrl(`renders/after-${stem}-res15.png`), crop: box });
  }
  const dfSheet = await page.evaluate((a) => window.__p12b4cmp.stitch(a), {
    title: 'Phase 12B-4 Dark Foliage Crops Before vs After (15% Residual)',
    panels: dfPanels,
    cols: 2,
    panelW: 340,
    panelH: 260,
  });
  savePng('regional-crops/before-after-darkfoliage-landscapes.png', dfSheet);

  // 5. 4 modes sheet
  const modePanels = [];
  for (const mc of MODE_CASES) {
    modePanels.push({ label: `${mc.mode} BEFORE`, dataUrl: loadDataUrl(`renders/before-mode-${mc.mode}.png`), crop: shirtBox });
    modePanels.push({ label: `${mc.mode} AFTER`, dataUrl: loadDataUrl(`renders/after-mode-${mc.mode}.png`), crop: shirtBox });
  }
  const modeSheet = await page.evaluate((a) => window.__p12b4cmp.stitch(a), {
    title: 'Phase 12B-4 Four Character Modes — DarkShirt Before vs After (115916053, HIGH)',
    panels: modePanels,
    cols: 2,
    panelW: 300,
    panelH: 360,
  });
  savePng('comparison-sheets/before-after-4-modes-115916053.png', modeSheet);

  // 6. 4 tiers sheet
  const tierPanels = [];
  for (const t of TIER_CASES) {
    tierPanels.push({ label: `${t} BEFORE`, dataUrl: loadDataUrl(`renders/before-tier-${t}.png`), crop: shirtBox });
    tierPanels.push({ label: `${t} AFTER`, dataUrl: loadDataUrl(`renders/after-tier-${t}.png`), crop: shirtBox });
  }
  const tierSheet = await page.evaluate((a) => window.__p12b4cmp.stitch(a), {
    title: 'Phase 12B-4 Four Quality Tiers — DarkShirt Before vs After (115916053, custom)',
    panels: tierPanels,
    cols: 2,
    panelW: 300,
    panelH: 360,
  });
  savePng('comparison-sheets/before-after-4-tiers-115916053.png', tierSheet);

  // 7. WebGL2 vs Canvas2D parity sheet (after)
  const parSheet = await page.evaluate((a) => window.__p12b4cmp.stitch(a), {
    title: 'Phase 12B-4 WebGL2 vs Canvas2D Parity After (115916053, HIGH, 15% Residual)',
    panels: [
      { label: 'WebGL2 Full (15% res)', dataUrl: loadDataUrl(`renders/after-${pStem}-res15.png`) },
      { label: 'Canvas2D Full (15% res)', dataUrl: loadDataUrl(`renders/after-${pStem}-canvas2d-res15.png`) },
      { label: '4× Abs Diff Full (15% res)', dataUrl: loadDataUrl(`renders/after-${pStem}-diff-res15.png`) },
      { label: 'WebGL2 DarkShirt (15% res)', dataUrl: loadDataUrl(`renders/after-${pStem}-res15.png`), crop: shirtBox },
      { label: 'Canvas2D DarkShirt (15% res)', dataUrl: loadDataUrl(`renders/after-${pStem}-canvas2d-res15.png`), crop: shirtBox },
      { label: '4× Abs Diff DarkShirt', dataUrl: loadDataUrl(`renders/after-${pStem}-diff-res15.png`), crop: shirtBox },
    ],
    cols: 3,
    panelW: 300,
    panelH: 380,
  });
  savePng('comparison-sheets/webgl2-vs-canvas2d-parity-after.png', parSheet);
}

await browser.close();
await server.close();

fs.writeFileSync(
  path.join(OUT_DIR, 'data', `metrics-${MODE}.json`),
  JSON.stringify(
    {
      mode: MODE,
      externalRequestCount: externalRequests.length,
      shaderCompile,
      photos,
      modes,
      tiers,
      swatchParityPassed: swatchParity?.passed ?? null,
    },
    null,
    2,
  ),
);
console.log(`[${MODE}] DONE. externalRequestCount=${externalRequests.length}`);
