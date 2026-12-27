import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const TAG = process.argv.includes('--mode=after') ? 'after' : 'before';
const ROOT = path.resolve(import.meta.dirname, '../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/phase-12b-9');
const DEMO_DIR = path.join(ROOT, 'demo');
const CASCADE_B64 = fs.readFileSync(path.join(ROOT, 'public/models/facefinder')).toString('base64');
const REGIONS = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, 'docs/audits/portrait-quality/phase-12a/data/verified-regions.json'),
    'utf8',
  ),
);

for (const sub of ['data', 'renders', 'comparison-sheets']) {
  fs.mkdirSync(path.join(OUT_DIR, sub), { recursive: true });
}

const demoFiles = fs
  .readdirSync(DEMO_DIR)
  .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
  .sort();
const PORTRAIT_FILE = 'IMG_20260915_115916053_HDR.jpg';

const server = await createServer({
  root: ROOT,
  server: { port: 0, strictPort: false, host: '127.0.0.1' },
  logLevel: 'error',
});
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => document.fonts.ready);

const auditData = {
  tag: TAG,
  config: {
    seed: 104729,
    qualityTier: 'HIGH',
    exposureEV: 0,
    colorVibrance: 1.1,
    backgroundColor: '#07080B',
    backgroundResidualStrength: 0.15,
    fontWeight: 600,
    characterSource: 'DIVYANSHU',
    characterSourceMode: 'custom',
  },
  photos: [],
  parity: null,
};

for (const fileName of demoFiles) {
  const imgB64 = fs.readFileSync(path.join(DEMO_DIR, fileName)).toString('base64');
  const res = await page.evaluate(
    async ({ imgB64, fileName, cascadeB64, regions, isPortrait }) => {
      const { analyzeImagePixels } = await import('/src/engine/image/imageAnalysis.ts');
      const { extractCroppedRgbaFromBitmap } = await import('/src/engine/image/imagePreprocess.ts');
      const { solvePortraitTargets } = await import('/src/engine/portrait/portraitGenerator.ts');
      const { decodeContractBToComposition } = await import('/src/engine/portrait/contractB.ts');
      const { computeTypographyMetricsPreflight } = await import('/src/engine/typography/typographyPreflight.ts');
      const { detectFaces } = await import('/src/engine/portrait/faceDetection.ts');
      const { createIsolatedExportSurface } = await import('/src/engine/export/exportRenderer.ts');
      const { QUALITY_TIER_PROFILES, CANONICAL_ANIMATION_DURATION_MS } = await import('/src/types/contracts.ts');
      const { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } = await import('/src/state/studioConfig.ts');

      const bytes = Uint8Array.from(atob(imgB64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: 'image/jpeg' });
      const objectUrl = URL.createObjectURL(blob);
      const tDecode0 = performance.now();
      const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      const decodeMs = performance.now() - tDecode0;
      const natW = bmp.width;
      const natH = bmp.height;
      const pre = extractCroppedRgbaFromBitmap(
        bmp,
        { x: 0, y: 0, width: 1, height: 1 },
        QUALITY_TIER_PROFILES.HIGH.analysisMaxEdgePx,
        { closeBitmap: true, exposureEV: 0 },
      );

      const cascadeBytes = Uint8Array.from(atob(cascadeB64), (c) => c.charCodeAt(0));
      const det = await detectFaces(
        { width: pre.width, height: pre.height, data: pre.rgbaPixels },
        { cascadeBytes, maxEdgePx: 480 },
      );

      const tAnalyze0 = performance.now();
      const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, {
        backgroundColor: '#07080B',
        subjectFocusBias: 0.25,
      });
      const analyzeMs = performance.now() - tAnalyze0;

      const bounds = TIER_RECOMMENDED_GLYPH_BOUNDS.HIGH;
      const cfg = {
        ...createDefaultGenerationConfig(),
        seed: 104729,
        qualityTier: 'HIGH',
        characterSource: 'DIVYANSHU',
        characterSourceMode: 'custom',
        minGlyphSize: bounds.minGlyphSize,
        maxGlyphSize: bounds.maxGlyphSize,
        exposureEV: 0,
        colorVibrance: 1.1,
        backgroundColor: '#07080B',
        backgroundResidualStrength: 0.15,
        detectedFaces: det.faces,
        faceAwareEnabled: true,
      };
      const pf = await computeTypographyMetricsPreflight(cfg);
      const tSolve0 = performance.now();
      const solved = await solvePortraitTargets(grids, pre.aspectRatio, cfg, pf);
      const solveMs = performance.now() - tSolve0;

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

      const outW = pre.aspectRatio >= 1 ? 640 : Math.round(640 * pre.aspectRatio);
      const outH = pre.aspectRatio >= 1 ? Math.round(640 / pre.aspectRatio) : 640;

      const compInput = {
        composition: comp,
        uniqueGraphemes: comp.uniqueGraphemes,
        fontFamily: cfg.fontFamily,
        fontWeight: cfg.fontWeight,
        qualityTier: 'HIGH',
        preflightMetrics: pf,
        sourceObjectUrl: objectUrl,
        sourceCrop: { x: 0, y: 0, width: 1, height: 1 },
        sourceNaturalWidthPx: natW,
        sourceNaturalHeightPx: natH,
        exposureEV: 0,
        colorVibrance: 1.1,
        backgroundResidualStrength: 0.15,
      };

      // Real production WebGL2 render!
      const glSurface = await createIsolatedExportSurface(compInput, {
        widthPx: outW,
        heightPx: outH,
        background: { mode: 'solid', hexColor: '#07080B' },
        forceBackend: 'webgl2',
      });
      const tGl0 = performance.now();
      const glRgba = await glSurface.renderFrameToRgba(CANONICAL_ANIMATION_DURATION_MS);
      const glRenderMs = performance.now() - tGl0;
      glSurface.dispose();

      // Pure typography metrics (residual = 0)
      const glZeroResSurface = await createIsolatedExportSurface(
        { ...compInput, backgroundResidualStrength: 0 },
        {
          widthPx: outW,
          heightPx: outH,
          background: { mode: 'solid', hexColor: '#07080B' },
          forceBackend: 'webgl2',
        },
      );
      const glZeroRgba = await glZeroResSurface.renderFrameToRgba(CANONICAL_ANIMATION_DURATION_MS);
      glZeroResSurface.dispose();

      const calcStats = (rgba) => {
        let sumLuma = 0;
        let vis6 = 0;
        let vis12 = 0;
        for (let i = 0; i < outW * outH; i++) {
          const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
          sumLuma += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          const d = Math.max(r - 7, g - 8, b - 11);
          if (d >= 6) vis6++;
          if (d >= 12) vis12++;
        }
        const regionStats = {};
        for (const reg of regions) {
          let rl = 0, rv6 = 0, rc = 0;
          const x0 = Math.max(0, Math.floor(reg.x * outW));
          const x1 = Math.min(outW, Math.ceil((reg.x + reg.w) * outW));
          const y0 = Math.max(0, Math.floor(reg.y * outH));
          const y1 = Math.min(outH, Math.ceil((reg.y + reg.h) * outH));
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const i = (y * outW + x) * 4;
              const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
              rl += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
              if (Math.max(r - 7, g - 8, b - 11) >= 6) rv6++;
              rc++;
            }
          }
          regionStats[reg.label] = rc > 0 ? { meanLuma: +(rl / rc).toFixed(4), vis6: +(rv6 / rc).toFixed(4) } : null;
        }
        return {
          meanLuma: +(sumLuma / (outW * outH)).toFixed(4),
          vis6: +(vis6 / (outW * outH)).toFixed(4),
          vis12: +(vis12 / (outW * outH)).toFixed(4),
          regionStats,
        };
      };

      const rgbaToPngB64 = async (rgba) => {
        const c = new OffscreenCanvas(outW, outH);
        const ctx = c.getContext('2d');
        ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), outW, outH), 0, 0);
        const png = await c.convertToBlob({ type: 'image/png' });
        const arr = new Uint8Array(await png.arrayBuffer());
        let bin = '';
        for (let i = 0; i < arr.length; i += 8192) bin += String.fromCharCode(...arr.subarray(i, i + 8192));
        return btoa(bin);
      };

      let parity = null;
      let c2dPngB64 = null;
      if (isPortrait) {
        // Real Canvas2D export surface (with residual = 0 so dark-glyph visibility lift is isolated cleanly!)
        const c2dZeroSurface = await createIsolatedExportSurface(
          { ...compInput, backgroundResidualStrength: 0 },
          {
            widthPx: outW,
            heightPx: outH,
            background: { mode: 'solid', hexColor: '#07080B' },
            forceBackend: 'canvas2d',
          },
        );
        const tC2d0 = performance.now();
        const c2dZeroRgba = await c2dZeroSurface.renderFrameToRgba(CANONICAL_ANIMATION_DURATION_MS);
        const c2dRenderMs = performance.now() - tC2d0;
        c2dZeroSurface.dispose();

        // Real Canvas2D export with residual = 0.15
        const c2dResSurface = await createIsolatedExportSurface(compInput, {
          widthPx: outW,
          heightPx: outH,
          background: { mode: 'solid', hexColor: '#07080B' },
          forceBackend: 'canvas2d',
        });
        const c2dResRgba = await c2dResSurface.renderFrameToRgba(CANONICAL_ANIMATION_DURATION_MS);
        c2dResSurface.dispose();

        // Measure parity specifically on DarkShirt (where P4 darkGlyphVisibility lives!) & whole frame
        const diffMetrics = (a, b, box) => {
          const x0 = box ? Math.floor(box.x * outW) : 0;
          const x1 = box ? Math.ceil((box.x + box.w) * outW) : outW;
          const y0 = box ? Math.floor(box.y * outH) : 0;
          const y1 = box ? Math.ceil((box.y + box.h) * outH) : outH;
          let sumAbs = 0, sumA = 0, sumB = 0, n = 0;
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const i = (y * outW + x) * 4;
              const la = 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
              const lb = 0.2126 * b[i] + 0.7152 * b[i + 1] + 0.0722 * b[i + 2];
              sumAbs += Math.abs(la - lb);
              sumA += la;
              sumB += lb;
              n++;
            }
          }
          return {
            glMeanLuma255: +(sumA / Math.max(1, n)).toFixed(2),
            c2dMeanLuma255: +(sumB / Math.max(1, n)).toFixed(2),
            deltaLuma255: +((sumB - sumA) / Math.max(1, n)).toFixed(2),
            maeLuma255: +(sumAbs / Math.max(1, n)).toFixed(2),
          };
        };

        const darkShirtBox = regions.find((r) => r.label === 'DarkShirt');
        const faceBox = regions.find((r) => r.label === 'Face');
        parity = {
          c2dRenderMs: +c2dRenderMs.toFixed(1),
          zeroResidualWholeFrame: diffMetrics(glZeroRgba, c2dZeroRgba, null),
          zeroResidualDarkShirt: diffMetrics(glZeroRgba, c2dZeroRgba, darkShirtBox),
          zeroResidualFace: diffMetrics(glZeroRgba, c2dZeroRgba, faceBox),
          defaultResidualWholeFrame: diffMetrics(glRgba, c2dResRgba, null),
          defaultResidualDarkShirt: diffMetrics(glRgba, c2dResRgba, darkShirtBox),
        };
        c2dPngB64 = await rgbaToPngB64(c2dZeroRgba);
      }

      const glPngB64 = await rgbaToPngB64(glRgba);
      const glZeroPngB64 = isPortrait ? await rgbaToPngB64(glZeroRgba) : null;
      URL.revokeObjectURL(objectUrl);

      return {
        fileName,
        natW,
        natH,
        outW,
        outH,
        targetCount: comp.targets.length,
        detStatus: det.status,
        detFaces: det.faces.length,
        detInferMs: +det.inferenceTimeMs.toFixed(1),
        decodeMs: +decodeMs.toFixed(1),
        analyzeMs: +analyzeMs.toFixed(1),
        solveMs: +solveMs.toFixed(1),
        glRenderMs: +glRenderMs.toFixed(1),
        statsWithResidual: calcStats(glRgba),
        statsZeroResidual: calcStats(glZeroRgba),
        parity,
        glPngB64,
        glZeroPngB64,
        c2dPngB64,
      };
    },
    {
      imgB64,
      fileName,
      cascadeB64: CASCADE_B64,
      regions: REGIONS[fileName] || [],
      isPortrait: fileName === PORTRAIT_FILE,
    },
  );

  const short = fileName.slice(13, 22);
  fs.writeFileSync(path.join(OUT_DIR, `renders/${TAG}-${short}-webgl2.png`), Buffer.from(res.glPngB64, 'base64'));
  if (res.glZeroPngB64) {
    fs.writeFileSync(path.join(OUT_DIR, `renders/${TAG}-${short}-webgl2-nores.png`), Buffer.from(res.glZeroPngB64, 'base64'));
  }
  if (res.c2dPngB64) {
    fs.writeFileSync(path.join(OUT_DIR, `renders/${TAG}-${short}-c2d-nores.png`), Buffer.from(res.c2dPngB64, 'base64'));
  }

  const { glPngB64, glZeroPngB64, c2dPngB64, ...clean } = res;
  auditData.photos.push(clean);
  if (clean.parity) auditData.parity = clean.parity;

  console.log(
    `[P9-${TAG}] ${short}: n=${clean.targetCount} det=${clean.detStatus}(${clean.detFaces}) dec=${clean.decodeMs}ms ana=${clean.analyzeMs}ms sol=${clean.solveMs}ms gl=${clean.glRenderMs}ms | res15 luma=${clean.statsWithResidual.meanLuma} vis6=${(clean.statsWithResidual.vis6 * 100).toFixed(1)}% | res0 luma=${clean.statsZeroResidual.meanLuma} vis6=${(clean.statsZeroResidual.vis6 * 100).toFixed(1)}%`,
  );
  if (clean.parity) {
    console.log(`[P9-${TAG}] PARITY:`, JSON.stringify(clean.parity));
  }
}

fs.writeFileSync(path.join(OUT_DIR, `data/visual-audit-${TAG}.json`), JSON.stringify(auditData, null, 2));

await browser.close();
await server.close();
console.log(`[P9-${TAG}] DONE.`);
