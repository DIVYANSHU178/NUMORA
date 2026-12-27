import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-8');
const DEMO_DIR = path.join(ROOT, 'demo');
const REGIONS = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, 'docs/audits/portrait-quality/phase-12a/data/verified-regions.json'),
    'utf8',
  ),
);
const CASCADE_B64 = fs.readFileSync(path.join(ROOT, 'public/models/facefinder')).toString('base64');

for (const sub of ['data', 'renders', 'comparison-sheets']) {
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

const SERVER = await createServer({
  root: ROOT,
  server: { port: 0, strictPort: false, host: '127.0.0.1' },
  logLevel: 'error',
});
await SERVER.listen();
const addr = SERVER.httpServer.address();
const baseUrl = `http://127.0.0.1:${addr.port}`;

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
await page.evaluate(async () => {
  await document.fonts.ready;
});

// Expose helper modules on window via dynamic Vite imports.
const result = {
  config: {
    seed: 104729,
    qualityTier: 'HIGH',
    exposureEV: 0,
    colorVibrance: 1.1,
    backgroundColor: '#07080B',
    backgroundResidualStrength: 0,
    fontFamily: 'Inter',
    fontWeight: 600,
    detectorBackend: 'local-pico',
    modelSha256: 'd8014993e7298c7b1865d1f8b855d6dbf4ec5c808bf879e2091ab6837abf90cd',
    modelBytes: 239632,
  },
  photos: [],
  modes: [],
};

const runCaseInPage = async (payload) => {
  return page.evaluate(async (p) => {
    const {
      imgB64,
      fileName,
      cascadeB64,
      mode,
      text,
      regions,
      renderSheet,
    } = p;

    const { analyzeImagePixels } = await import('/src/engine/image/imageAnalysis.ts');
    const { extractCroppedRgbaFromBitmap } = await import('/src/engine/image/imagePreprocess.ts');
    const { solvePortraitTargets } = await import('/src/engine/portrait/portraitGenerator.ts');
    const { decodeContractBToComposition } = await import('/src/engine/portrait/contractB.ts');
    const { computeTypographyMetricsPreflight } = await import('/src/engine/typography/typographyPreflight.ts');
    const { detectFaces } = await import('/src/engine/portrait/faceDetection.ts');
    const { computeGlyphFootprint, computeEffectiveRadius, footprintsOverlapSat, SpatialHashGrid } = await import('/src/engine/portrait/spatialHash.ts');
    const { isFootprintWithinBounds } = await import('/src/engine/portrait/portraitFitCoverage.ts');
    const { buildSinglePageGlyphAtlas } = await import('/src/engine/typography/glyphAtlas.ts');
    const { QUALITY_TIER_PROFILES } = await import('/src/types/contracts.ts');
    const { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } = await import('/src/state/studioConfig.ts');

    const imgBytes = Uint8Array.from(atob(imgB64), (c) => c.charCodeAt(0));
    const cascadeBytes = Uint8Array.from(atob(cascadeB64), (c) => c.charCodeAt(0));
    const blob = new Blob([imgBytes], { type: 'image/jpeg' });
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const profile = QUALITY_TIER_PROFILES.HIGH;
    const pre = extractCroppedRgbaFromBitmap(bmp, { x: 0, y: 0, width: 1, height: 1 }, profile.analysisMaxEdgePx, {
      closeBitmap: true,
      exposureEV: 0,
    });

    const detection = await detectFaces(
      { width: pre.width, height: pre.height, data: pre.rgbaPixels },
      { cascadeBytes, maxEdgePx: 480 },
    );

    const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });

    const bounds = TIER_RECOMMENDED_GLYPH_BOUNDS.HIGH;
    const baseCfg = {
      ...createDefaultGenerationConfig(),
      seed: 104729,
      qualityTier: 'HIGH',
      characterSource: text,
      characterSourceMode: mode,
      minGlyphSize: bounds.minGlyphSize,
      maxGlyphSize: bounds.maxGlyphSize,
      exposureEV: 0,
      colorVibrance: 1.1,
      backgroundColor: '#07080B',
      backgroundResidualStrength: 0,
      fontWeight: 600,
    };
    const pf = await computeTypographyMetricsPreflight(baseCfg);
    const aspectByChar = new Map(pf.metricsByGlyph.map((m) => [m.char, m.aspectRatio]));
    const inkMap = new Map(pf.metricsByGlyph.map((m) => [m.char, m.inkMass ?? 0.5]));

    const sha256Hex = async (buf) => {
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    };

    const measure = async (label, cfg) => {
      const t0 = performance.now();
      const solved = await solvePortraitTargets(grids, pre.aspectRatio, cfg, pf);
      const solveMs = performance.now() - t0;
      const hash = await sha256Hex(solved.packedTargetsBuffer);
      const comp = decodeContractBToComposition({
        generationId: 1,
        seed: cfg.seed,
        aspectRatio: solved.aspectRatio,
        widthNorm: solved.widthNorm,
        heightNorm: solved.heightNorm,
        uniqueGraphemes: solved.uniqueGraphemes,
        targetCount: solved.targetCount,
        packedTargetsBuffer: solved.packedTargetsBuffer,
      });

      const halfW = comp.widthNorm * 0.5;
      const halfH = comp.heightNorm * 0.5;
      const sUpper = Math.min(bounds.maxGlyphSize, 0.12 * Math.min(comp.widthNorm, comp.heightNorm));
      const rMax = computeEffectiveRadius(sUpper, pf.maxGlyphAspectRatio, 1);
      const sh = new SpatialHashGrid(comp.widthNorm, comp.heightNorm, rMax, comp.targets.length + 1);
      let cOOB = 0;
      let cornerOOB = 0;
      let satCollisions = 0;
      const satDetails = [];
      let sumArea = 0;
      const placed = [];
      const regionCounts = {};
      for (const reg of regions) regionCounts[reg.label] = 0;

      const longEdge = 480;
      const mw = comp.aspectRatio >= 1 ? longEdge : Math.max(16, Math.round(longEdge * comp.aspectRatio));
      const mh = comp.aspectRatio >= 1 ? Math.max(16, Math.round(longEdge / comp.aspectRatio)) : longEdge;
      const maskCanvas = new OffscreenCanvas(mw, mh);
      const mctx = maskCanvas.getContext('2d');
      mctx.clearRect(0, 0, mw, mh);
      mctx.fillStyle = '#fff';

      const sx = mw / comp.widthNorm;
      const sy = mh / comp.heightNorm;
      let seqMatches = 0;
      const seqStr = text.replace(/\s+/g, '');

      const xsLuma = [];
      const ysInk = [];

      for (let i = 0; i < comp.targets.length; i++) {
        const t = comp.targets[i];
        const asp = Math.min(pf.maxGlyphAspectRatio, aspectByChar.get(t.char) ?? pf.maxGlyphAspectRatio);
        const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1);
        sumArea += 4 * fp.halfWidth * fp.halfHeight;
        if (Math.abs(t.targetX) > halfW || Math.abs(t.targetY) > halfH) cOOB++;
        if (!isFootprintWithinBounds(t.targetX, t.targetY, fp, halfW, halfH, 0)) cornerOOB++;
        if (!sh.canPlaceFootprint(t.targetX, t.targetY, fp)) {
          satCollisions++;
          if (satDetails.length < 3) {
            satDetails.push({ i, char: t.char, x: t.targetX, y: t.targetY, size: t.targetSize, rot: t.targetRotation, asp });
          }
        } else {
          sh.insertFootprint(t.targetX, t.targetY, fp);
        }
        placed.push({ i, t, fp });

        const u = (t.targetX + halfW) / comp.widthNorm;
        const v = (t.targetY + halfH) / comp.heightNorm;
        for (const reg of regions) {
          if (u >= reg.x && u <= reg.x + reg.w && v >= reg.y && v <= reg.y + reg.h) {
            regionCounts[reg.label]++;
          }
        }
        if (mode === 'custom' || mode === 'words') {
          if (t.char === seqStr[i % seqStr.length]) seqMatches++;
        } else {
          const px = Math.min(grids.width - 1, Math.max(0, Math.floor(u * grids.width)));
          const py = Math.min(grids.height - 1, Math.max(0, Math.floor(v * grids.height)));
          xsLuma.push(grids.luminanceSmooth[py * grids.width + px] ?? 0);
          ysInk.push(inkMap.get(t.char) ?? 0.5);
        }

        mctx.save();
        mctx.translate((t.targetX + halfW) * sx, (t.targetY + halfH) * sy);
        mctx.rotate(t.targetRotation);
        mctx.fillRect(-fp.halfWidth * sx, -fp.halfHeight * sy, fp.halfWidth * 2 * sx, fp.halfHeight * 2 * sy);
        mctx.restore();
      }

      const maskData = mctx.getImageData(0, 0, mw, mh).data;
      let cov = 0;
      const regionGeom = {};
      for (const reg of regions) regionGeom[reg.label] = [0, 0];
      for (let y = 0; y < mh; y++) {
        const v = (y + 0.5) / mh;
        for (let x = 0; x < mw; x++) {
          const u = (x + 0.5) / mw;
          const on = maskData[(y * mw + x) * 4 + 3] >= 128;
          if (on) cov++;
          for (const reg of regions) {
            if (u >= reg.x && u <= reg.x + reg.w && v >= reg.y && v <= reg.y + reg.h) {
              regionGeom[reg.label][1]++;
              if (on) regionGeom[reg.label][0]++;
            }
          }
        }
      }
      const regionGeomPct = {};
      for (const [k, [on, tot]] of Object.entries(regionGeom)) {
        regionGeomPct[k] = tot > 0 ? on / tot : 0;
      }

      let toneCorr = null;
      if (xsLuma.length > 2) {
        const n = xsLuma.length;
        const mx = xsLuma.reduce((a, b) => a + b, 0) / n;
        const my = ysInk.reduce((a, b) => a + b, 0) / n;
        let num = 0, dx2 = 0, dy2 = 0;
        for (let i = 0; i < n; i++) {
          const dx = xsLuma[i] - mx, dy = ysInk[i] - my;
          num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
        }
        toneCorr = dx2 > 0 && dy2 > 0 ? num / Math.sqrt(dx2 * dy2) : 0;
      }

      // Visible ink share + optional portrait render data URL
      let ink6 = null;
      let renderPngB64 = null;
      if (renderSheet) {
        const rw = comp.aspectRatio >= 1 ? 480 : Math.round(480 * comp.aspectRatio);
        const rh = comp.aspectRatio >= 1 ? Math.round(480 / comp.aspectRatio) : 480;
        const canvas = new OffscreenCanvas(rw, rh);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#07080B';
        ctx.fillRect(0, 0, rw, rh);
        const builtAtlas = await buildSinglePageGlyphAtlas({
          uniqueGraphemes: comp.uniqueGraphemes,
          fontFamily: baseCfg.fontFamily,
          fontWeight: 600,
          qualityTier: 'HIGH',
          preflightMetrics: pf,
        });
        const rsx = rw / comp.widthNorm;
        const rsy = rh / comp.heightNorm;
        const entryByChar = (builtAtlas.atlas ?? builtAtlas).entries;
        for (const t of comp.targets) {
          const e = entryByChar.get(t.char);
          if (!e) continue;
          const drawH = t.targetSize * rsy;
          const drawW = drawH * e.aspectRatio;
          ctx.save();
          ctx.translate((t.targetX + halfW) * rsx, (t.targetY + halfH) * rsy);
          ctx.rotate(t.targetRotation);
          ctx.globalAlpha = t.targetAlpha;
          ctx.fillStyle = `rgb(${Math.round(t.colorR * 255)},${Math.round(t.colorG * 255)},${Math.round(t.colorB * 255)})`;
          ctx.font = `600 ${Math.max(2, drawH * 1.38).toFixed(2)}px Inter`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(t.char, 0, 0);
          ctx.restore();
        }
        const pxData = ctx.getImageData(0, 0, rw, rh).data;
        let vis = 0;
        for (let i = 0; i < rw * rh; i++) {
          const dr = pxData[i * 4] - 7;
          const dg = pxData[i * 4 + 1] - 8;
          const db = pxData[i * 4 + 2] - 11;
          if (Math.max(dr, dg, db) >= 6) vis++;
        }
        ink6 = vis / (rw * rh);
        const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
        const arr = new Uint8Array(await pngBlob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < arr.length; i += 8192) {
          bin += String.fromCharCode(...arr.subarray(i, i + 8192));
        }
        renderPngB64 = btoa(bin);
      }

      return {
        label,
        targetCount: comp.targets.length,
        hash,
        solveMs: +solveMs.toFixed(1),
        analyticCoverage: sumArea / (comp.widthNorm * comp.heightNorm),
        geomCoverage: cov / (mw * mh),
        ink6,
        cOOB,
        cornerOOB,
        satCollisions,
        satDetails,
        seqPct: mode === 'custom' || mode === 'words' ? seqMatches / Math.max(1, comp.targets.length) : null,
        toneCorr,
        regionCounts,
        regionGeomPct,
        renderPngB64,
      };
    };

    const off = await measure('off', { ...baseCfg, detectedFaces: detection.faces, faceAwareEnabled: false });
    const on = await measure('on', { ...baseCfg, detectedFaces: detection.faces, faceAwareEnabled: true });
    const onRepeat = await measure('onRepeat', { ...baseCfg, detectedFaces: detection.faces, faceAwareEnabled: true });
    const baselineRaw = await measure('baselineRaw', { ...baseCfg });

    return {
      fileName,
      mode,
      detection: {
        status: detection.status,
        backend: detection.backend,
        initTimeMs: +detection.initTimeMs.toFixed(1),
        inferenceTimeMs: +detection.inferenceTimeMs.toFixed(1),
        imageWidth: detection.imageWidth,
        imageHeight: detection.imageHeight,
        faces: detection.faces,
      },
      bitExactDisabledVsBaseline: off.hash === baselineRaw.hash,
      deterministicOn: on.hash === onRepeat.hash,
      off: { ...off, renderPngB64: undefined },
      on: { ...on, renderPngB64: undefined },
      offPngB64: off.renderPngB64,
      onPngB64: on.renderPngB64,
    };
  }, payload);
};

// 1) All 5 demo photos (custom HIGH)
for (const fileName of demoFiles) {
  const imgB64 = fs.readFileSync(path.join(DEMO_DIR, fileName)).toString('base64');
  const res = await runCaseInPage({
    imgB64,
    fileName,
    cascadeB64: CASCADE_B64,
    mode: 'custom',
    text: 'DIVYANSHU',
    regions: REGIONS[fileName] || [],
    renderSheet: true,
  });
  if (fileName === PORTRAIT_FILE && res.offPngB64 && res.onPngB64) {
    fs.writeFileSync(path.join(OUT_DIR, 'renders/115916053-face-off.png'), Buffer.from(res.offPngB64, 'base64'));
    fs.writeFileSync(path.join(OUT_DIR, 'renders/115916053-face-on.png'), Buffer.from(res.onPngB64, 'base64'));
  }
  const { offPngB64, onPngB64, ...clean } = res;
  result.photos.push(clean);
  const f = clean.detection.faces[0];
  console.log(
    `[P8] ${fileName.slice(13, 22)}: det=${clean.detection.status} faces=${clean.detection.faces.length}${f ? ` (${(f.confidence * 100).toFixed(0)}%)` : ''} infer=${clean.detection.inferenceTimeMs}ms | n=${clean.off.targetCount}->${clean.on.targetCount} geom=${(clean.off.geomCoverage * 100).toFixed(1)}%->${(clean.on.geomCoverage * 100).toFixed(1)}% off==raw:${clean.bitExactDisabledVsBaseline} detOn:${clean.deterministicOn} sat=${clean.on.satCollisions} cOOB=${clean.on.cOOB} cornerOOB=${clean.on.cornerOOB}`,
  );
}

// 2) All 4 typography modes on the portrait photo
const portraitB64 = fs.readFileSync(path.join(DEMO_DIR, PORTRAIT_FILE)).toString('base64');
for (const mc of MODE_CASES) {
  const res = await runCaseInPage({
    imgB64: portraitB64,
    fileName: PORTRAIT_FILE,
    cascadeB64: CASCADE_B64,
    mode: mc.mode,
    text: mc.text,
    regions: REGIONS[PORTRAIT_FILE] || [],
    renderSheet: false,
  });
  const { offPngB64, onPngB64, ...clean } = res;
  result.modes.push(clean);
  console.log(
    `[P8] mode ${mc.mode}: n=${clean.off.targetCount}->${clean.on.targetCount} FaceCnt=${clean.off.regionCounts.Face}->${clean.on.regionCounts.Face} EyesCnt=${clean.off.regionCounts.EyesGlasses}->${clean.on.regionCounts.EyesGlasses} geom=${(clean.off.geomCoverage * 100).toFixed(1)}%->${(clean.on.geomCoverage * 100).toFixed(1)}% seq=${clean.on.seqPct ?? '-'} corr=${clean.off.toneCorr != null ? `${clean.off.toneCorr.toFixed(4)}->${clean.on.toneCorr.toFixed(4)}` : '-'} sat=${clean.on.satCollisions} cornerOOB=${clean.on.cornerOOB}`,
  );
}

fs.writeFileSync(path.join(OUT_DIR, 'data/benchmark-results.json'), JSON.stringify(result, null, 2));

// Build side-by-side comparison sheet for 115916053 (original w/ detected box | face OFF | face ON)
const offB64 = fs.readFileSync(path.join(OUT_DIR, 'renders/115916053-face-off.png')).toString('base64');
const onB64 = fs.readFileSync(path.join(OUT_DIR, 'renders/115916053-face-on.png')).toString('base64');
const faceBox = result.photos[0].detection.faces[0];
const sheetB64 = await page.evaluate(async ({ portraitB64, offB64, onB64, faceBox }) => {
  const load = async (b64, type) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return createImageBitmap(new Blob([bytes], { type }), { imageOrientation: 'from-image' });
  };
  const src = await load(portraitB64, 'image/jpeg');
  const off = await load(offB64, 'image/png');
  const on = await load(onB64, 'image/png');
  const W = 360, H = 480, PAD = 16, HEAD = 44;
  const c = new OffscreenCanvas(W * 3 + PAD * 4, H + HEAD + PAD);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#07080B';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.font = '600 15px Inter';
  ctx.fillStyle = '#F1F2F4';
  const labels = [
    'Source + Local Pico Face Box',
    'Face Detection OFF (Baseline)',
    'Face Detection ON (Prioritized)',
  ];
  [src, off, on].forEach((img, idx) => {
    const x = PAD + idx * (W + PAD);
    ctx.fillText(labels[idx], x, 28);
    ctx.drawImage(img, x, HEAD, W, H);
    if (idx === 0 && faceBox) {
      ctx.strokeStyle = '#34D399';
      ctx.lineWidth = 3;
      ctx.strokeRect(x + faceBox.x * W, HEAD + faceBox.y * H, faceBox.width * W, faceBox.height * H);
      ctx.fillStyle = '#34D399';
      ctx.fillRect(x + faceBox.x * W, HEAD + faceBox.y * H - 18, 66, 18);
      ctx.fillStyle = '#07080B';
      ctx.font = '700 11px Inter';
      ctx.fillText(`F1 ${Math.round(faceBox.confidence * 100)}%`, x + faceBox.x * W + 4, HEAD + faceBox.y * H - 5);
      ctx.font = '600 15px Inter';
      ctx.fillStyle = '#F1F2F4';
    }
    img.close();
  });
  const blob = await c.convertToBlob({ type: 'image/png' });
  const arr = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < arr.length; i += 8192) bin += String.fromCharCode(...arr.subarray(i, i + 8192));
  return btoa(bin);
}, { portraitB64, offB64, onB64, faceBox });
fs.writeFileSync(path.join(OUT_DIR, 'comparison-sheets/115916053-face-off-vs-on.png'), Buffer.from(sheetB64, 'base64'));

await browser.close();
await SERVER.close();
console.log('[P8] DONE.');
