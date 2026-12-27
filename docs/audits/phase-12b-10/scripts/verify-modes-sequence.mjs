import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/phase-12b-10');
const PORTRAIT = path.join(ROOT, 'demo/IMG_20260915_115916053_HDR.jpg');
const CASCADE_B64 = fs.readFileSync(path.join(ROOT, 'public/models/facefinder')).toString('base64');
const IMG_B64 = fs.readFileSync(PORTRAIT).toString('base64');

const server = await createServer({
  root: ROOT,
  server: { port: 0, strictPort: false, host: '127.0.0.1' },
  logLevel: 'error',
});
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => document.fonts.ready);

const report = await page.evaluate(async ({ imgB64, cascadeB64 }) => {
  const { analyzeImagePixels } = await import('/src/engine/image/imageAnalysis.ts');
  const { extractCroppedRgbaFromBitmap } = await import('/src/engine/image/imagePreprocess.ts');
  const { solvePortraitTargets } = await import('/src/engine/portrait/portraitGenerator.ts');
  const { decodeContractBToComposition } = await import('/src/engine/portrait/contractB.ts');
  const { computeTypographyMetricsPreflight } = await import('/src/engine/typography/typographyPreflight.ts');
  const { detectFaces } = await import('/src/engine/portrait/faceDetection.ts');
  const { SpatialHashGrid, computeGlyphFootprint } = await import('/src/engine/portrait/spatialHash.ts');
  const { isFootprintWithinBounds, computeRotatedFootprintExtents } = await import('/src/engine/portrait/portraitFitCoverage.ts');
  const { QUALITY_TIER_PROFILES } = await import('/src/types/contracts.ts');
  const { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } = await import('/src/state/studioConfig.ts');

  const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([b64ToBytes(imgB64)], { type: 'image/jpeg' }), {
    imageOrientation: 'from-image',
  });
  const pre = extractCroppedRgbaFromBitmap(
    bmp,
    { x: 0, y: 0, width: 1, height: 1 },
    QUALITY_TIER_PROFILES.HIGH.analysisMaxEdgePx,
    { closeBitmap: true, exposureEV: 0 },
  );
  const det = await detectFaces(
    { width: pre.width, height: pre.height, data: pre.rgbaPixels },
    { cascadeBytes: b64ToBytes(cascadeB64), maxEdgePx: 480 },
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
    minGlyphSize: bounds.minGlyphSize,
    maxGlyphSize: bounds.maxGlyphSize,
    exposureEV: 0,
    colorVibrance: 1.1,
    backgroundColor: '#07080B',
    detectedFaces: det.faces,
    faceAwareEnabled: true,
  };

  const modes = [
    { mode: 'custom', text: 'DIVYANSHU', checkSeq: true },
    { mode: 'words', text: 'NUMORA PORTRAIT LIGHT', checkSeq: true },
    { mode: 'letters', text: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', checkSeq: false },
    { mode: 'numbers', text: '0123456789', checkSeq: false },
  ];

  const out = [];
  for (const m of modes) {
    const cfg = { ...baseCfg, characterSourceMode: m.mode, characterSource: m.text };
    const pf = await computeTypographyMetricsPreflight(cfg);
    const s1 = await solvePortraitTargets(grids, pre.aspectRatio, cfg, pf);
    const s2 = await solvePortraitTargets(grids, pre.aspectRatio, cfg, pf);
    const b1 = new Uint8Array(s1.packedTargetsBuffer);
    const b2 = new Uint8Array(s2.packedTargetsBuffer);
    let deterministicExact = b1.length === b2.length;
    if (deterministicExact) {
      for (let i = 0; i < b1.length; i++) {
        if (b1[i] !== b2[i]) { deterministicExact = false; break; }
      }
    }
    const comp = decodeContractBToComposition({
      generationId: 1,
      seed: cfg.seed,
      aspectRatio: s1.aspectRatio,
      widthNorm: s1.widthNorm,
      heightNorm: s1.heightNorm,
      uniqueGraphemes: s1.uniqueGraphemes,
      targetCount: s1.targetCount,
      packedTargetsBuffer: s1.packedTargetsBuffer,
    });
    const aspectByChar = new Map(pf.metricsByGlyph.map((mm) => [mm.char, mm.aspectRatio]));
    const sh = new SpatialHashGrid(comp.widthNorm, comp.heightNorm, 0.04, comp.targets.length + 1);
    const halfW = comp.widthNorm * 0.5;
    const halfH = comp.heightNorm * 0.5;
    let satCollisions = 0;
    let cornerOOB = 0;
    let maxOvershoot = 0;
    let seqMismatches = 0;
    const expected = m.checkSeq ? Array.from(m.text.replace(/\s+/g, '')) : [];
    for (let i = 0; i < comp.targets.length; i++) {
      const t = comp.targets[i];
      if (m.checkSeq && t.char !== expected[i % expected.length]) seqMismatches++;
      const asp = aspectByChar.get(t.char) ?? pf.maxGlyphAspectRatio;
      const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1);
      const { extX, extY } = computeRotatedFootprintExtents(fp);
      const ov = Math.max(Math.abs(t.targetX) + extX - halfW, Math.abs(t.targetY) + extY - halfH);
      if (ov > maxOvershoot) maxOvershoot = ov;
      if (!isFootprintWithinBounds(t.targetX, t.targetY, fp, halfW, halfH, 0)) {
        cornerOOB++;
      }
      if (!sh.canPlaceFootprint(t.targetX, t.targetY, fp)) satCollisions++;
      else sh.insertFootprint(t.targetX, t.targetY, fp);
    }
    out.push({
      mode: m.mode,
      targetCount: comp.targets.length,
      deterministicExact,
      satCollisions,
      cornerOOB,
      maxOvershoot: +maxOvershoot.toExponential(3),
      seqChecked: m.checkSeq,
      seqMismatches,
      sequenceExact: m.checkSeq ? seqMismatches === 0 : null,
    });
  }
  return out;
}, { imgB64: IMG_B64, cascadeB64: CASCADE_B64 });

fs.writeFileSync(path.join(OUT_DIR, 'data/modes-sequence-verified.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

await browser.close();
await server.close();
