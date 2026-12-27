import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/phase-12b-10');
const CASCADE_B64 = fs.readFileSync(path.join(ROOT, 'public/models/facefinder')).toString('base64');
const REGIONS = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, 'docs/audits/portrait-quality/phase-12a/data/verified-regions.json'),
    'utf8',
  ),
);

const CORPUS = [
  ...fs
    .readdirSync(path.join(ROOT, 'demo'))
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    .sort()
    .map((f) => ({
      group: 'canonical',
      fileName: f,
      mime: 'image/jpeg',
      fullPath: path.join(ROOT, 'demo', f),
    })),
  ...fs
    .readdirSync(path.join(ROOT, 'public/samples'))
    .filter((f) => /\.webp$/i.test(f))
    .sort()
    .map((f) => ({
      group: 'supplemental',
      fileName: f,
      mime: 'image/webp',
      fullPath: path.join(ROOT, 'public/samples', f),
    })),
];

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

const results = [];
for (const item of CORPUS) {
  const b64 = fs.readFileSync(item.fullPath).toString('base64');
  const res = await page.evaluate(
    async ({ b64, mime, fileName, group, cascadeB64, regions }) => {
      const { analyzeImagePixels } = await import('/src/engine/image/imageAnalysis.ts');
      const { extractCroppedRgbaFromBitmap } = await import('/src/engine/image/imagePreprocess.ts');
      const { solvePortraitTargets } = await import('/src/engine/portrait/portraitGenerator.ts');
      const { decodeContractBToComposition } = await import('/src/engine/portrait/contractB.ts');
      const { computeTypographyMetricsPreflight } = await import('/src/engine/typography/typographyPreflight.ts');
      const { detectFaces } = await import('/src/engine/portrait/faceDetection.ts');
      const { computeGlyphFootprint, computeEffectiveRadius, SpatialHashGrid } = await import('/src/engine/portrait/spatialHash.ts');
      const { isFootprintWithinBounds } = await import('/src/engine/portrait/portraitFitCoverage.ts');
      const { QUALITY_TIER_PROFILES } = await import('/src/types/contracts.ts');
      const { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } = await import('/src/state/studioConfig.ts');

      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: mime });
      const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      const natW = bmp.width;
      const natH = bmp.height;
      const pre = extractCroppedRgbaFromBitmap(
        bmp,
        { x: 0, y: 0, width: 1, height: 1 },
        QUALITY_TIER_PROFILES.HIGH.analysisMaxEdgePx,
        { closeBitmap: true, exposureEV: 0 },
      );

      const det = await detectFaces(
        { width: pre.width, height: pre.height, data: pre.rgbaPixels },
        { cascadeBytes: Uint8Array.from(atob(cascadeB64), (c) => c.charCodeAt(0)), maxEdgePx: 480 },
      );

      const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, {
        backgroundColor: '#07080B',
        subjectFocusBias: 0.25,
      });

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

      const halfW = comp.widthNorm * 0.5;
      const halfH = comp.heightNorm * 0.5;
      const aspectByChar = new Map(pf.metricsByGlyph.map((m) => [m.char, m.aspectRatio]));
      const sUpper = Math.min(bounds.maxGlyphSize, 0.12 * Math.min(comp.widthNorm, comp.heightNorm));
      const rMax = computeEffectiveRadius(sUpper, pf.maxGlyphAspectRatio, 1);
      const sh = new SpatialHashGrid(comp.widthNorm, comp.heightNorm, rMax, comp.targets.length + 1);

      let sat = 0, cOOB = 0, cornerOOB = 0;
      const longEdge = 320;
      const mw = comp.aspectRatio >= 1 ? longEdge : Math.round(longEdge * comp.aspectRatio);
      const mh = comp.aspectRatio >= 1 ? Math.round(longEdge / comp.aspectRatio) : longEdge;
      const mc = new OffscreenCanvas(mw, mh);
      const mctx = mc.getContext('2d');
      mctx.clearRect(0, 0, mw, mh);
      mctx.fillStyle = '#fff';
      const sx = mw / comp.widthNorm;
      const sy = mh / comp.heightNorm;

      let sumArea = 0;
      const passCounts = [0, 0, 0];
      const regStats = {};
      for (const r of regions) regStats[r.label] = { cnt: 0, sumSize: 0, sumArea: 0 };

      // Also track detected face box stats directly!
      const detBox = det.faces[0] ?? null;
      const detStats = { cnt: 0, sumSize: 0, sumArea: 0, meanLum: 0, meanEdge: 0, meanDog: 0, meanContrast: 0, pxCount: 0 };
      if (detBox) {
        const x0 = Math.floor(detBox.x * grids.width);
        const x1 = Math.ceil((detBox.x + detBox.width) * grids.width);
        const y0 = Math.floor(detBox.y * grids.height);
        const y1 = Math.ceil((detBox.y + detBox.height) * grids.height);
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = y * grids.width + x;
            detStats.meanLum += grids.luminanceSmooth[idx] ?? 0;
            detStats.meanEdge += grids.edgeMagnitude[idx] ?? 0;
            detStats.meanDog += grids.dog[idx] ?? 0;
            detStats.meanContrast += grids.localContrast[idx] ?? 0;
            detStats.pxCount++;
          }
        }
        if (detStats.pxCount > 0) {
          detStats.meanLum = +(detStats.meanLum / detStats.pxCount).toFixed(4);
          detStats.meanEdge = +(detStats.meanEdge / detStats.pxCount).toFixed(4);
          detStats.meanDog = +(detStats.meanDog / detStats.pxCount).toFixed(4);
          detStats.meanContrast = +(detStats.meanContrast / detStats.pxCount).toFixed(4);
        }
      }

      for (const t of comp.targets) {
        passCounts[t.priority]++;
        const asp = Math.min(pf.maxGlyphAspectRatio, aspectByChar.get(t.char) ?? pf.maxGlyphAspectRatio);
        const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1);
        const area = 4 * fp.halfWidth * fp.halfHeight;
        sumArea += area;
        if (Math.abs(t.targetX) > halfW || Math.abs(t.targetY) > halfH) cOOB++;
        if (!isFootprintWithinBounds(t.targetX, t.targetY, fp, halfW, halfH, 0)) cornerOOB++;
        if (!sh.canPlaceFootprint(t.targetX, t.targetY, fp)) sat++;
        sh.insertFootprint(t.targetX, t.targetY, fp);

        const u = (t.targetX + halfW) / comp.widthNorm;
        const v = (t.targetY + halfH) / comp.heightNorm;
        for (const r of regions) {
          if (u >= r.x && u <= r.x + r.w && v >= r.y && v <= r.y + r.h) {
            regStats[r.label].cnt++;
            regStats[r.label].sumSize += t.targetSize;
            regStats[r.label].sumArea += area;
          }
        }
        if (detBox && u >= detBox.x && u <= detBox.x + detBox.width && v >= detBox.y && v <= detBox.y + detBox.height) {
          detStats.cnt++;
          detStats.sumSize += t.targetSize;
          detStats.sumArea += area;
        }

        mctx.save();
        mctx.translate((t.targetX + halfW) * sx, (t.targetY + halfH) * sy);
        mctx.rotate(t.targetRotation);
        mctx.fillRect(-fp.halfWidth * sx, -fp.halfHeight * sy, fp.halfWidth * 2 * sx, fp.halfHeight * 2 * sy);
        mctx.restore();
      }

      const md = mctx.getImageData(0, 0, mw, mh).data;
      let cov = 0;
      const regCov = {};
      for (const r of regions) regCov[r.label] = [0, 0];
      let detCov = [0, 0];
      for (let y = 0; y < mh; y++) {
        const v = (y + 0.5) / mh;
        for (let x = 0; x < mw; x++) {
          const u = (x + 0.5) / mw;
          const on = md[(y * mw + x) * 4 + 3] >= 128;
          if (on) cov++;
          for (const r of regions) {
            if (u >= r.x && u <= r.x + r.w && v >= r.y && v <= r.y + r.h) {
              regCov[r.label][1]++;
              if (on) regCov[r.label][0]++;
            }
          }
          if (detBox && u >= detBox.x && u <= detBox.x + detBox.width && v >= detBox.y && v <= detBox.y + detBox.height) {
            detCov[1]++;
            if (on) detCov[0]++;
          }
        }
      }
      const regSummary = {};
      for (const r of regions) {
        const s = regStats[r.label];
        regSummary[r.label] = {
          cnt: s.cnt,
          meanSize: s.cnt > 0 ? +(s.sumSize / s.cnt).toFixed(5) : 0,
          geomPct: regCov[r.label][1] > 0 ? +(regCov[r.label][0] / regCov[r.label][1]).toFixed(4) : 0,
        };
      }
      return {
        group,
        fileName,
        natW,
        natH,
        detStatus: det.status,
        detCount: det.faces.length,
        detFaces: det.faces,
        n: comp.targets.length,
        passCounts,
        solveMs: +solveMs.toFixed(1),
        analyticCov: +(sumArea / (comp.widthNorm * comp.heightNorm)).toFixed(4),
        geomCov: +(cov / (mw * mh)).toFixed(4),
        sat,
        cOOB,
        cornerOOB,
        detFaceStats: detBox ? {
          cnt: detStats.cnt,
          meanSize: detStats.cnt > 0 ? +(detStats.sumSize / detStats.cnt).toFixed(5) : 0,
          geomPct: detCov[1] > 0 ? +(detCov[0] / detCov[1]).toFixed(4) : 0,
          meanLum: detStats.meanLum,
          meanEdge: detStats.meanEdge,
          meanDog: detStats.meanDog,
          meanContrast: detStats.meanContrast,
        } : null,
        regSummary,
      };
    },
    { b64, mime: item.mime, fileName: item.fileName, group: item.group, cascadeB64: CASCADE_B64, regions: REGIONS[item.fileName] || [] },
  );
  results.push(res);
  console.log(
    `[DIAG] ${item.group.padEnd(12)} ${item.fileName.padEnd(32)} det=${res.detStatus}(${res.detCount}) n=${res.n} P=${res.passCounts.join('/')} geom=${(res.geomCov * 100).toFixed(1)}%${res.detFaceStats ? ` faceCnt=${res.detFaceStats.cnt} faceGeom=${(res.detFaceStats.geomPct * 100).toFixed(1)}% faceSz=${res.detFaceStats.meanSize}` : ''} sat=${res.sat} oob=${res.cOOB}/${res.cornerOOB}`,
  );
}

const OUT_NAME = process.argv.includes('--after') ? 'data/diagnosis-after.json' : 'data/diagnosis-baseline.json';
fs.writeFileSync(path.join(OUT_DIR, OUT_NAME), JSON.stringify(results, null, 2));
await browser.close();
await server.close();
console.log('[DIAG] DONE.');
