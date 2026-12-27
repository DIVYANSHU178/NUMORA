import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/phase-12b-10');
const DEMO_DIR = path.join(ROOT, 'demo');
const SAMPLES_DIR = path.join(ROOT, 'public/samples');
const P9_RENDERS = path.join(ROOT, 'docs/audits/phase-12b-9/renders');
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

const PORTRAIT_FILE = 'IMG_20260915_115916053_HDR.jpg';
const demoFiles = fs
  .readdirSync(DEMO_DIR)
  .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
  .sort()
  .map((fileName) => ({
    group: 'canonical',
    fileName,
    short: fileName.slice(13, 22),
    absPath: path.join(DEMO_DIR, fileName),
    mime: 'image/jpeg',
    p9Path: path.join(P9_RENDERS, `after-${fileName.slice(13, 22)}-webgl2.png`),
    p9NoResPath: path.join(P9_RENDERS, `after-${fileName.slice(13, 22)}-webgl2-nores.png`),
  }));

const sampleFiles = fs
  .readdirSync(SAMPLES_DIR)
  .filter((f) => /\.webp$/i.test(f))
  .sort()
  .map((fileName) => ({
    group: 'supplemental',
    fileName,
    short: fileName.replace(/\.webp$/i, ''),
    absPath: path.join(SAMPLES_DIR, fileName),
    mime: 'image/webp',
    p9Path: null,
    p9NoResPath: null,
  }));

const ALL_ITEMS = [...demoFiles, ...sampleFiles];

function readB64(p) {
  return p && fs.existsSync(p) ? fs.readFileSync(p).toString('base64') : null;
}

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

const results = {
  config: {
    seed: 104729,
    qualityTier: 'HIGH',
    exposureEV: 0,
    colorVibrance: 1.1,
    backgroundColor: '#07080B',
    fontFamily: 'Numora Inter',
    fontWeight: 600,
    characterSource: 'DIVYANSHU',
    characterSourceMode: 'custom',
  },
  items: [],
  modes115916053: [],
  multiFaceSynth: null,
};

for (const item of ALL_ITEMS) {
  const imgB64 = readB64(item.absPath);
  const p9B64 = readB64(item.p9Path);
  const p9NoResB64 = readB64(item.p9NoResPath);

  const res = await page.evaluate(
    async ({ imgB64, mime, fileName, cascadeB64, regions, p9B64, p9NoResB64, isCanonicalPortrait, isSample }) => {
      const { analyzeImagePixels } = await import('/src/engine/image/imageAnalysis.ts');
      const { extractCroppedRgbaFromBitmap } = await import('/src/engine/image/imagePreprocess.ts');
      const { solvePortraitTargets } = await import('/src/engine/portrait/portraitGenerator.ts');
      const { decodeContractBToComposition } = await import('/src/engine/portrait/contractB.ts');
      const { computeTypographyMetricsPreflight } = await import('/src/engine/typography/typographyPreflight.ts');
      const { detectFaces } = await import('/src/engine/portrait/faceDetection.ts');
      const { createIsolatedExportSurface } = await import('/src/engine/export/exportRenderer.ts');
      const { QUALITY_TIER_PROFILES, CANONICAL_ANIMATION_DURATION_MS } = await import('/src/types/contracts.ts');
      const { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } = await import('/src/state/studioConfig.ts');

      const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const rgbaToPngB64 = async (rgba, w, h) => {
        const c = new OffscreenCanvas(w, h);
        c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
        const blob = await c.convertToBlob({ type: 'image/png' });
        const arr = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < arr.length; i += 8192) bin += String.fromCharCode(...arr.subarray(i, i + 8192));
        return btoa(bin);
      };
      const pngB64ToRgba = async (b64, w, h) => {
        const blob = new Blob([b64ToBytes(b64)], { type: 'image/png' });
        const bmp = await createImageBitmap(blob);
        const c = new OffscreenCanvas(w, h);
        const ctx = c.getContext('2d');
        ctx.drawImage(bmp, 0, 0, w, h);
        bmp.close();
        return ctx.getImageData(0, 0, w, h).data;
      };

      const bytes = b64ToBytes(imgB64);
      const blob = new Blob([bytes], { type: mime });
      const objectUrl = URL.createObjectURL(blob);
      const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      const natW = bmp.width;
      const natH = bmp.height;
      const aspectRatio = natW / natH;
      const outW = aspectRatio >= 1 ? 640 : Math.round(640 * aspectRatio);
      const outH = aspectRatio >= 1 ? Math.round(640 / aspectRatio) : 640;

      // Capture resized source image for side-by-side sheets
      const srcCanvas = new OffscreenCanvas(outW, outH);
      const srcCtx = srcCanvas.getContext('2d');
      srcCtx.drawImage(bmp, 0, 0, outW, outH);
      const srcRgba = srcCtx.getImageData(0, 0, outW, outH).data;

      const pre = extractCroppedRgbaFromBitmap(
        bmp,
        { x: 0, y: 0, width: 1, height: 1 },
        QUALITY_TIER_PROFILES.HIGH.analysisMaxEdgePx,
        { closeBitmap: true, exposureEV: 0 },
      );

      const cascadeBytes = b64ToBytes(cascadeB64);
      const det = await detectFaces(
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
      const pf = await computeTypographyMetricsPreflight(baseCfg);

      const renderWebgl = async (cfg, residualStrength) => {
        const t0 = performance.now();
        const solved = await solvePortraitTargets(grids, pre.aspectRatio, cfg, pf);
        const solveMs = performance.now() - t0;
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
        const surface = await createIsolatedExportSurface(
          {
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
            backgroundResidualStrength: residualStrength,
          },
          {
            widthPx: outW,
            heightPx: outH,
            background: { mode: 'solid', hexColor: '#07080B' },
            forceBackend: 'webgl2',
          },
        );
        const t1 = performance.now();
        const rgba = await surface.renderFrameToRgba(CANONICAL_ANIMATION_DURATION_MS);
        const glRenderMs = performance.now() - t1;
        surface.dispose();
        return { rgba, comp, solveMs, glRenderMs };
      };

      const computeColourStats = (rgba, box) => {
        const x0 = box ? Math.max(0, Math.floor(box.x * outW)) : 0;
        const x1 = box ? Math.min(outW, Math.ceil((box.x + box.w) * outW)) : outW;
        const y0 = box ? Math.max(0, Math.floor(box.y * outH)) : 0;
        const y1 = box ? Math.min(outH, Math.ceil((box.y + box.h) * outH)) : outH;
        let sumLuma = 0, sumChroma = 0, vis6 = 0, vis12 = 0, n = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * outW + x) * 4;
            const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
            sumLuma += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
            const mx = Math.max(r, g, b);
            const mn = Math.min(r, g, b);
            sumChroma += (mx - mn) / 255;
            const d = Math.max(r - 7, g - 8, b - 11);
            if (d >= 6) vis6++;
            if (d >= 12) vis12++;
            n++;
          }
        }
        if (n === 0) return null;
        return {
          meanLuma: +(sumLuma / n).toFixed(4),
          meanChroma: +(sumChroma / n).toFixed(4),
          vis6: +(vis6 / n).toFixed(4),
          vis12: +(vis12 / n).toFixed(4),
        };
      };

      const computeDiffStats = (a, b, box) => {
        const x0 = box ? Math.max(0, Math.floor(box.x * outW)) : 0;
        const x1 = box ? Math.min(outW, Math.ceil((box.x + box.w) * outW)) : outW;
        const y0 = box ? Math.max(0, Math.floor(box.y * outH)) : 0;
        const y1 = box ? Math.min(outH, Math.ceil((box.y + box.h) * outH)) : outH;
        let diffPx = 0, maxDelta = 0, sumAbsLuma = 0, n = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * outW + x) * 4;
            const dr = Math.abs(a[i] - b[i]);
            const dg = Math.abs(a[i + 1] - b[i + 1]);
            const db = Math.abs(a[i + 2] - b[i + 2]);
            const mx = Math.max(dr, dg, db);
            if (mx > 0) diffPx++;
            if (mx > maxDelta) maxDelta = mx;
            const la = 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
            const lb = 0.2126 * b[i] + 0.7152 * b[i + 1] + 0.0722 * b[i + 2];
            sumAbsLuma += Math.abs(la - lb);
            n++;
          }
        }
        return { diffPx, totalPx: n, maxDelta, maeLuma255: +(sumAbsLuma / Math.max(1, n)).toFixed(3) };
      };

      const buildFaceBox = (face) => {
        if (!face) return null;
        const padX = face.width * 0.22;
        const padY = face.height * 0.26;
        const x = Math.max(0, face.x - padX);
        const y = Math.max(0, face.y - padY);
        const w = Math.min(1 - x, face.width + padX * 2);
        const h = Math.min(1 - y, face.height + padY * 2);
        return { x, y, w, h };
      };

      const p10Res = await renderWebgl(baseCfg, 0.15);
      const p10NoRes = det.faces.length > 0 || isCanonicalPortrait ? await renderWebgl(baseCfg, 0) : null;
      const disabledRes = isSample
        ? await renderWebgl({ ...baseCfg, detectedFaces: [], faceAwareEnabled: false }, 0.15)
        : null;

      const faceBox = buildFaceBox(det.faces[0]);
      const p9Rgba = p9B64 ? await pngB64ToRgba(p9B64, outW, outH) : null;
      const p9NoResRgba = p9NoResB64 ? await pngB64ToRgba(p9NoResB64, outW, outH) : null;

      const regStatsP10Res = {};
      const regStatsP10NoRes = {};
      for (const reg of regions) {
        regStatsP10Res[reg.label] = computeColourStats(p10Res.rgba, reg);
        if (p10NoRes) regStatsP10NoRes[reg.label] = computeColourStats(p10NoRes.rgba, reg);
      }

      const sheetHelperDraw = (ctx, rgba, dx, dy, dw, dh, crop) => {
        const tmp = new OffscreenCanvas(outW, outH);
        tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), outW, outH), 0, 0);
        if (crop) {
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(
            tmp,
            crop.x * outW,
            crop.y * outH,
            crop.w * outW,
            crop.h * outH,
            dx,
            dy,
            dw,
            dh,
          );
          ctx.imageSmoothingEnabled = true;
        } else {
          ctx.drawImage(tmp, dx, dy, dw, dh);
        }
      };

      const makeDiffRgba = (a, b, gain = 4) => {
        const out = new Uint8ClampedArray(outW * outH * 4);
        for (let i = 0; i < outW * outH * 4; i += 4) {
          out[i] = Math.min(255, Math.abs(a[i] - b[i]) * gain);
          out[i + 1] = Math.min(255, Math.abs(a[i + 1] - b[i + 1]) * gain);
          out[i + 2] = Math.min(255, Math.abs(a[i + 2] - b[i + 2]) * gain);
          out[i + 3] = 255;
        }
        return out;
      };

      const drawLabel = (ctx, text, x, y, w) => {
        ctx.fillStyle = 'rgba(0,0,0,0.72)';
        ctx.fillRect(x, y, w, 24);
        ctx.fillStyle = '#F2F5FA';
        ctx.font = '600 13px sans-serif';
        ctx.fillText(text, x + 8, y + 16);
      };

      let sheetB64 = null;
      let noResSheetB64 = null;
      let faceCropSheetB64 = null;
      if (isCanonicalPortrait && p9Rgba && faceBox) {
        // Full 4-panel sheet: Source | P9/P8 Before | P10 After | 4x Diff
        const gap = 8;
        const sw = outW * 4 + gap * 5;
        const sh = outH + gap * 2;
        const sc = new OffscreenCanvas(sw, sh);
        const sctx = sc.getContext('2d');
        sctx.fillStyle = '#0B0E14';
        sctx.fillRect(0, 0, sw, sh);
        const diffRgba = makeDiffRgba(p9Rgba, p10Res.rgba, 4);
        sheetHelperDraw(sctx, srcRgba, gap, gap, outW, outH);
        drawLabel(sctx, 'Source Photograph', gap, gap, outW);
        sheetHelperDraw(sctx, p9Rgba, gap * 2 + outW, gap, outW, outH);
        drawLabel(sctx, 'P9/P8 Before (res=0.15)', gap * 2 + outW, gap, outW);
        sheetHelperDraw(sctx, p10Res.rgba, gap * 3 + outW * 2, gap, outW, outH);
        drawLabel(sctx, 'P10 Hybrid (res=0.15)', gap * 3 + outW * 2, gap, outW);
        sheetHelperDraw(sctx, diffRgba, gap * 4 + outW * 3, gap, outW, outH);
        drawLabel(sctx, '4x Abs Diff (P9 vs P10)', gap * 4 + outW * 3, gap, outW);
        const b = await sc.convertToBlob({ type: 'image/png' });
        const arr = new Uint8Array(await b.arrayBuffer());
        let bin = '';
        for (let i = 0; i < arr.length; i += 8192) bin += String.fromCharCode(...arr.subarray(i, i + 8192));
        sheetB64 = btoa(bin);

        // High-magnification Face Crop sheet (Source | P9 res=0.15 | P10 res=0.15 | P9 res=0 | P10 res=0)
        const cw = 320;
        const ch = Math.round(cw * (faceBox.h * outH) / (faceBox.w * outW));
        const fc = new OffscreenCanvas(cw * 5 + gap * 6, ch + gap * 2);
        const fctx = fc.getContext('2d');
        fctx.fillStyle = '#0B0E14';
        fctx.fillRect(0, 0, fc.width, fc.height);
        const panels = [
          ['Source Face', srcRgba],
          ['P9/P8 (res=0.15)', p9Rgba],
          ['P10 (res=0.15)', p10Res.rgba],
          ['P9/P8 (res=0)', p9NoResRgba],
          ['P10 (res=0)', p10NoRes.rgba],
        ];
        panels.forEach(([label, rgba], idx) => {
          const px = gap + idx * (cw + gap);
          if (rgba) sheetHelperDraw(fctx, rgba, px, gap, cw, ch, faceBox);
          drawLabel(fctx, label, px, gap, cw);
        });
        const fb = await fc.convertToBlob({ type: 'image/png' });
        const farr = new Uint8Array(await fb.arrayBuffer());
        let fbin = '';
        for (let i = 0; i < farr.length; i += 8192) fbin += String.fromCharCode(...farr.subarray(i, i + 8192));
        faceCropSheetB64 = btoa(fbin);

        // Pure-typography full sheet (res=0)
        if (p9NoResRgba && p10NoRes) {
          const nc = new OffscreenCanvas(outW * 3 + gap * 4, outH + gap * 2);
          const nctx = nc.getContext('2d');
          nctx.fillStyle = '#0B0E14';
          nctx.fillRect(0, 0, nc.width, nc.height);
          sheetHelperDraw(nctx, p9NoResRgba, gap, gap, outW, outH);
          drawLabel(nctx, 'P9/P8 Pure Type (res=0)', gap, gap, outW);
          sheetHelperDraw(nctx, p10NoRes.rgba, gap * 2 + outW, gap, outW, outH);
          drawLabel(nctx, 'P10 Pure Type (res=0)', gap * 2 + outW, gap, outW);
          sheetHelperDraw(nctx, makeDiffRgba(p9NoResRgba, p10NoRes.rgba, 4), gap * 3 + outW * 2, gap, outW, outH);
          drawLabel(nctx, '4x Abs Diff (res=0)', gap * 3 + outW * 2, gap, outW);
          const nb = await nc.convertToBlob({ type: 'image/png' });
          const narr = new Uint8Array(await nb.arrayBuffer());
          let nbin = '';
          for (let i = 0; i < narr.length; i += 8192) nbin += String.fromCharCode(...narr.subarray(i, i + 8192));
          noResSheetB64 = btoa(nbin);
        }
      }

      // Source-mode sweep for 115916053
      const modeResults = [];
      let modeSheetB64 = null;
      if (isCanonicalPortrait) {
        const modes = [
          { mode: 'custom', text: 'DIVYANSHU' },
          { mode: 'words', text: 'NUMORA PORTRAIT LIGHT' },
          { mode: 'letters', text: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
          { mode: 'numbers', text: '0123456789' },
        ];
        const modeImgs = [];
        for (const m of modes) {
          const mCfg = { ...baseCfg, characterSourceMode: m.mode, characterSource: m.text };
          const mPf = await computeTypographyMetricsPreflight(mCfg);
          const t0 = performance.now();
          const solved = await solvePortraitTargets(grids, pre.aspectRatio, mCfg, mPf);
          const mSolveMs = performance.now() - t0;
          const comp = decodeContractBToComposition({
            generationId: 1,
            seed: mCfg.seed,
            aspectRatio: solved.aspectRatio,
            widthNorm: solved.widthNorm,
            heightNorm: solved.heightNorm,
            uniqueGraphemes: solved.uniqueGraphemes,
            targetCount: solved.targetCount,
            packedTargetsBuffer: solved.packedTargetsBuffer,
          });
          const surface = await createIsolatedExportSurface(
            {
              composition: comp,
              uniqueGraphemes: comp.uniqueGraphemes,
              fontFamily: mCfg.fontFamily,
              fontWeight: mCfg.fontWeight,
              qualityTier: 'HIGH',
              preflightMetrics: mPf,
              sourceObjectUrl: objectUrl,
              sourceCrop: { x: 0, y: 0, width: 1, height: 1 },
              sourceNaturalWidthPx: natW,
              sourceNaturalHeightPx: natH,
              exposureEV: 0,
              colorVibrance: 1.1,
              backgroundResidualStrength: 0.15,
            },
            {
              widthPx: outW,
              heightPx: outH,
              background: { mode: 'solid', hexColor: '#07080B' },
              forceBackend: 'webgl2',
            },
          );
          const mRgba = await surface.renderFrameToRgba(CANONICAL_ANIMATION_DURATION_MS);
          surface.dispose();

          let seqOk = true;
          if (m.mode === 'custom' || m.mode === 'words') {
            const expected = Array.from(m.text.replace(/\s+/g, ''));
            for (let i = 0; i < comp.targets.length; i++) {
              if (comp.targets[i].char !== expected[i % expected.length]) {
                seqOk = false;
                break;
              }
            }
          }
          modeResults.push({
            mode: m.mode,
            targetCount: comp.targets.length,
            solveMs: +mSolveMs.toFixed(1),
            sequenceExact: seqOk,
            stats: computeColourStats(mRgba, null),
            faceStats: computeColourStats(mRgba, faceBox),
          });
          modeImgs.push({ label: `${m.mode} (n=${comp.targets.length})`, rgba: mRgba });
        }

        const gap = 8;
        const mc = new OffscreenCanvas(outW * 4 + gap * 5, outH + gap * 2);
        const mctx = mc.getContext('2d');
        mctx.fillStyle = '#0B0E14';
        mctx.fillRect(0, 0, mc.width, mc.height);
        modeImgs.forEach((mi, idx) => {
          const px = gap + idx * (outW + gap);
          sheetHelperDraw(mctx, mi.rgba, px, gap, outW, outH);
          drawLabel(mctx, mi.label, px, gap, outW);
        });
        const mb = await mc.convertToBlob({ type: 'image/png' });
        const marr = new Uint8Array(await mb.arrayBuffer());
        let mbin = '';
        for (let i = 0; i < marr.length; i += 8192) mbin += String.fromCharCode(...marr.subarray(i, i + 8192));
        modeSheetB64 = btoa(mbin);
      }

      const resPngB64 = await rgbaToPngB64(p10Res.rgba, outW, outH);
      const noResPngB64 = p10NoRes ? await rgbaToPngB64(p10NoRes.rgba, outW, outH) : null;
      const disabledPngB64 = disabledRes ? await rgbaToPngB64(disabledRes.rgba, outW, outH) : null;
      const srcPngB64 = isSample ? await rgbaToPngB64(srcRgba, outW, outH) : null;

      URL.revokeObjectURL(objectUrl);

      return {
        fileName,
        natW,
        natH,
        outW,
        outH,
        detStatus: det.status,
        detFaces: det.faces,
        faceBox,
        targetCount: p10Res.comp.targets.length,
        disabledTargetCount: disabledRes ? disabledRes.comp.targets.length : null,
        solveMs: +p10Res.solveMs.toFixed(1),
        glRenderMs: +p10Res.glRenderMs.toFixed(1),
        sourceStats: computeColourStats(srcRgba, null),
        sourceFaceStats: computeColourStats(srcRgba, faceBox),
        p10ResStats: computeColourStats(p10Res.rgba, null),
        p10ResFaceStats: computeColourStats(p10Res.rgba, faceBox),
        p10NoResStats: p10NoRes ? computeColourStats(p10NoRes.rgba, null) : null,
        p10NoResFaceStats: p10NoRes ? computeColourStats(p10NoRes.rgba, faceBox) : null,
        disabledResStats: disabledRes ? computeColourStats(disabledRes.rgba, null) : null,
        disabledResFaceStats: disabledRes ? computeColourStats(disabledRes.rgba, faceBox) : null,
        p9DiffWhole: p9Rgba ? computeDiffStats(p9Rgba, p10Res.rgba, null) : null,
        p9DiffFace: p9Rgba && faceBox ? computeDiffStats(p9Rgba, p10Res.rgba, faceBox) : null,
        regStatsP10Res,
        regStatsP10NoRes,
        modeResults,
        resPngB64,
        noResPngB64,
        disabledPngB64,
        srcPngB64,
        sheetB64,
        noResSheetB64,
        faceCropSheetB64,
        modeSheetB64,
      };
    },
    {
      imgB64,
      mime: item.mime,
      fileName: item.fileName,
      cascadeB64: CASCADE_B64,
      regions: REGIONS[item.fileName] || [],
      p9B64,
      p9NoResB64,
      isCanonicalPortrait: item.fileName === PORTRAIT_FILE,
      isSample: item.group === 'supplemental',
    },
  );

  fs.writeFileSync(path.join(OUT_DIR, `renders/p10-${item.short}-webgl2.png`), Buffer.from(res.resPngB64, 'base64'));
  if (res.noResPngB64) {
    fs.writeFileSync(path.join(OUT_DIR, `renders/p10-${item.short}-webgl2-nores.png`), Buffer.from(res.noResPngB64, 'base64'));
  }
  if (res.disabledPngB64) {
    fs.writeFileSync(path.join(OUT_DIR, `renders/nofa-${item.short}-webgl2.png`), Buffer.from(res.disabledPngB64, 'base64'));
  }
  if (res.srcPngB64) {
    fs.writeFileSync(path.join(OUT_DIR, `renders/src-${item.short}.png`), Buffer.from(res.srcPngB64, 'base64'));
  }
  if (res.sheetB64) {
    fs.writeFileSync(path.join(OUT_DIR, 'comparison-sheets/sheet-115916053-p9-vs-p10.png'), Buffer.from(res.sheetB64, 'base64'));
  }
  if (res.faceCropSheetB64) {
    fs.writeFileSync(path.join(OUT_DIR, 'comparison-sheets/sheet-115916053-face-crops.png'), Buffer.from(res.faceCropSheetB64, 'base64'));
  }
  if (res.noResSheetB64) {
    fs.writeFileSync(path.join(OUT_DIR, 'comparison-sheets/sheet-115916053-nores-p9-vs-p10.png'), Buffer.from(res.noResSheetB64, 'base64'));
  }
  if (res.modeSheetB64) {
    fs.writeFileSync(path.join(OUT_DIR, 'comparison-sheets/sheet-115916053-modes.png'), Buffer.from(res.modeSheetB64, 'base64'));
    results.modes115916053 = res.modeResults;
  }

  const {
    resPngB64,
    noResPngB64,
    disabledPngB64,
    srcPngB64,
    sheetB64,
    noResSheetB64,
    faceCropSheetB64,
    modeSheetB64,
    modeResults,
    ...clean
  } = res;
  results.items.push({ group: item.group, short: item.short, ...clean });

  const diffTag = clean.p9DiffWhole ? ` p9DiffPx=${clean.p9DiffWhole.diffPx}(max=${clean.p9DiffWhole.maxDelta})` : '';
  const faceTag = clean.p10ResFaceStats
    ? ` faceLuma=${clean.p10ResFaceStats.meanLuma} faceVis6=${(clean.p10ResFaceStats.vis6 * 100).toFixed(1)}%`
    : '';
  console.log(
    `[P10-VIS] ${item.group.padEnd(12)} ${item.short.padEnd(18)} n=${clean.targetCount} det=${clean.detStatus}(${clean.detFaces.length}) sol=${clean.solveMs}ms gl=${clean.glRenderMs}ms luma=${clean.p10ResStats.meanLuma} vis6=${(clean.p10ResStats.vis6 * 100).toFixed(1)}%${faceTag}${diffTag}`,
  );
}

// Build combined supplemental portraits comparison sheet (Source | No-Face-Aware | P10 res=0.15 | Face Crop res=0.15 | Face Crop res=0)
const sampleMeta = results.items.filter((x) => x.group === 'supplemental').map((it) => ({
  short: it.short,
  faceBox: it.faceBox,
  srcB64: readB64(path.join(OUT_DIR, `renders/src-${it.short}.png`)),
  nofaB64: readB64(path.join(OUT_DIR, `renders/nofa-${it.short}-webgl2.png`)),
  p10B64: readB64(path.join(OUT_DIR, `renders/p10-${it.short}-webgl2.png`)),
  p10NoResB64: readB64(path.join(OUT_DIR, `renders/p10-${it.short}-webgl2-nores.png`)),
}));

const sampleSheetB64 = await page.evaluate(async (rows) => {
  const b64ToBmp = async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  };
  const gap = 8;
  const cellW = 280;
  const cellH = 373;
  const cropW = 280;
  const c = new OffscreenCanvas(cellW * 5 + gap * 6, rows.length * (cellH + gap) + gap);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0B0E14';
  ctx.fillRect(0, 0, c.width, c.height);
  const drawLabel = (text, x, y, w) => {
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(x, y, w, 22);
    ctx.fillStyle = '#F2F5FA';
    ctx.font = '600 12px sans-serif';
    ctx.fillText(text, x + 6, y + 15);
  };

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const y = gap + r * (cellH + gap);
    const src = await b64ToBmp(row.srcB64);
    const nofa = await b64ToBmp(row.nofaB64);
    const p10 = await b64ToBmp(row.p10B64);
    const p10nr = await b64ToBmp(row.p10NoResB64);

    ctx.drawImage(src, gap, y, cellW, cellH);
    drawLabel(`${row.short}: Source`, gap, y, cellW);
    ctx.drawImage(nofa, gap * 2 + cellW, y, cellW, cellH);
    drawLabel(`No-Face-Aware (res=0.15)`, gap * 2 + cellW, y, cellW);
    ctx.drawImage(p10, gap * 3 + cellW * 2, y, cellW, cellH);
    drawLabel(`P10 Hybrid (res=0.15)`, gap * 3 + cellW * 2, y, cellW);

    const fb = row.faceBox;
    if (fb) {
      const sx = fb.x * p10.width, sy = fb.y * p10.height, sw = fb.w * p10.width, sh = fb.h * p10.height;
      const ch = Math.min(cellH, Math.round(cropW * sh / sw));
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(p10, sx, sy, sw, sh, gap * 4 + cellW * 3, y + Math.floor((cellH - ch) / 2), cropW, ch);
      ctx.drawImage(p10nr, sx, sy, sw, sh, gap * 5 + cellW * 4, y + Math.floor((cellH - ch) / 2), cropW, ch);
      ctx.imageSmoothingEnabled = true;
      drawLabel(`Face Crop (res=0.15)`, gap * 4 + cellW * 3, y, cropW);
      drawLabel(`Face Crop (res=0)`, gap * 5 + cellW * 4, y, cropW);
    }
    src.close();
    nofa.close();
    p10.close();
    p10nr.close();
  }
  const blob = await c.convertToBlob({ type: 'image/png' });
  const arr = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < arr.length; i += 8192) bin += String.fromCharCode(...arr.subarray(i, i + 8192));
  return btoa(bin);
}, sampleMeta);

fs.writeFileSync(path.join(OUT_DIR, 'comparison-sheets/sheet-samples-p10.png'), Buffer.from(sampleSheetB64, 'base64'));
fs.writeFileSync(path.join(OUT_DIR, 'data/visual-comparison.json'), JSON.stringify(results, null, 2));

await browser.close();
await server.close();
console.log('[P10-VIS] DONE.');
