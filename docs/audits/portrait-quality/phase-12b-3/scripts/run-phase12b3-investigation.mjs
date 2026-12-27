import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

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
</head><body><script type="module" src="/@p12b3-inv.ts"></script></body></html>`;

const HARNESS_TS = `
import { QUALITY_TIER_PROFILES, CANONICAL_ANIMATION_DURATION_MS } from '/src/types/contracts.ts';
import { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } from '/src/state/studioConfig.ts';
import { extractCroppedRgbaFromBitmap } from '/src/engine/image/imagePreprocess.ts';
import { analyzeImagePixels } from '/src/engine/image/imageAnalysis.ts';
import { computeTypographyMetricsPreflight } from '/src/engine/typography/typographyPreflight.ts';
import { buildSubjectAnalysis, computeSubjectAllocationMultiplier } from '/src/engine/portrait/subjectAnalysis.ts';
import { SpatialHashGrid, computeEffectiveRadius, computeGlyphFootprint } from '/src/engine/portrait/spatialHash.ts';
import { OccupancyGrid, StratifiedProposalSampler, defaultOccupancyCellSize } from '/src/engine/portrait/occupancyGrid.ts';
import { buildToneAssignmentPool, selectToneAwareGlyph } from '/src/engine/portrait/toneAwareAssignment.ts';
import { isToneAwareAssignmentEnabled, computePass2BaseAcceptProb } from '/src/engine/portrait/portraitGenerator.ts';
import { createMulberry32 } from '/src/utils/prng.ts';

function b64ToU8(b64){const bin=atob(b64);const o=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)o[i]=bin.charCodeAt(i);return o;}
function clamp(v,lo,hi){return v<=lo?lo:v>=hi?hi:v;}
function wrapAngle(a){let x=a;while(x>Math.PI)x-=Math.PI*2;while(x<-Math.PI)x+=Math.PI*2;return x;}

function simulateP3({ grids, aspectRatio, config, preflight, regions, mode }) {
  const { width, height } = grids;
  const widthNorm = aspectRatio >= 1 ? 1 : aspectRatio;
  const heightNorm = aspectRatio >= 1 ? 1 / aspectRatio : 1;
  const halfW = widthNorm * 0.5, halfH = heightNorm * 0.5;
  const sUpper = Math.min(config.maxGlyphSize, 0.12 * Math.min(widthNorm, heightNorm));
  const sMin = Math.min(config.minGlyphSize, 0.85 * sUpper);
  const sMid = 0.5 * (sMin + sUpper);
  const aMax = preflight.maxGlyphAspectRatio;
  const spacing = config.spacingFactor;
  const requested = QUALITY_TIER_PROFILES[config.qualityTier].maxParticles;
  const pxStepX = widthNorm / width, pxStepY = heightNorm / height;

  const aspMap = new Map(preflight.metricsByGlyph.map(m => [m.char, m.aspectRatio]));
  const toneEnabled = isToneAwareAssignmentEnabled(config.characterSourceMode);
  const tokens = [...preflight.visibleSequence];
  const gIdxMap = new Map(preflight.uniqueGraphemes.map((c, i) => [c, i]));
  const tonePool = buildToneAssignmentPool(tokens, preflight.uniqueGraphemes, preflight.metricsByGlyph, gIdxMap);
  let seqMaxAsp = 0;
  if (!toneEnabled) {
    for (const ch of tokens) seqMaxAsp = Math.max(seqMaxAsp, Math.min(aMax, aspMap.get(ch) ?? aMax));
    if (seqMaxAsp <= 0) seqMaxAsp = aMax;
  }
  let pCursor = 0;
  const resolveAsp = (cx, cy, seedIdx) => {
    if (toneEnabled && tonePool.weighted.length > 0) {
      const gx = clamp(Math.floor(((cx + halfW) / widthNorm) * width), 0, width - 1);
      const gy = clamp(Math.floor(((cy + halfH) / heightNorm) * height), 0, height - 1);
      const chosen = selectToneAwareGlyph(tonePool, grids.luminanceSmooth[gy * width + gx], seedIdx);
      if (chosen) return Math.min(aMax, aspMap.get(chosen.char) ?? aMax);
    }
    const ch = tokens[pCursor++ % tokens.length];
    return toneEnabled ? Math.min(aMax, aspMap.get(ch) ?? aMax) : seqMaxAsp;
  };

  const spatialHash = new SpatialHashGrid(widthNorm, heightNorm, computeEffectiveRadius(sUpper, aMax, spacing), requested);
  const prng = createMulberry32(config.seed);
  const occ = new OccupancyGrid(widthNorm, heightNorm, defaultOccupancyCellSize(widthNorm, heightNorm));
  const sampler = new StratifiedProposalSampler(occ, prng);
  const sub = buildSubjectAnalysis(grids);
  const subMult = (x, y) => {
    const gx = Math.min(width - 1, Math.floor(clamp((x + halfW) / widthNorm, 0, 1) * (width - 1)));
    const gy = Math.min(height - 1, Math.floor(clamp((y + halfH) / heightNorm, 0, 1) * (height - 1)));
    return computeSubjectAllocationMultiplier(sub.map.data[gy * width + gx], sub.confidence);
  };

  let count = 0;
  // Pass 1
  const p1Cap = Math.floor(0.3 * requested);
  let maxSal = 0; for (let i = 0; i < grids.saliency.length; i++) if (grids.saliency[i] > maxSal) maxSal = grids.saliency[i];
  const ridge = [];
  if (maxSal > 0.02) {
    const sorted = Float32Array.from(grids.saliency).sort();
    const tau = clamp(sorted[Math.floor(0.8 * (sorted.length - 1))], Math.min(0.25, maxSal * 0.55), 0.65);
    for (let i = 0; i < width * height; i++) if (grids.alphaMask[i] >= 0.1 && grids.saliency[i] >= tau) ridge.push(i);
  }
  ridge.sort((a, b) => Math.abs(grids.saliency[b] - grids.saliency[a]) > 1e-6 ? grids.saliency[b] - grids.saliency[a] : a - b);
  let p1 = 0;
  for (let i = 0; i < ridge.length && count < p1Cap; i++) {
    const idx = ridge[i], py = Math.floor(idx / width), px = idx - py * width;
    const eMag = grids.edgeMagnitude[idx];
    const cx = clamp(((px + 0.5) / width - 0.5) * widthNorm + (prng.next() - 0.5) * 0.7 * pxStepX, -halfW, halfW);
    const cy = clamp(((py + 0.5) / height - 0.5) * heightNorm + (prng.next() - 0.5) * 0.7 * pxStepY, -halfH, halfH);
    const size = clamp(sMin + (0.5 * (sMin + sUpper) - sMin) * 0.55 * (1 - eMag), sMin, sUpper);
    const rot = eMag > 0.05 ? wrapAngle(grids.edgeAngle[idx] + Math.PI * 0.5) : 0;
    for (let alt = 0; alt < 4; alt++) {
      let ax = cx, ay = cy, asz = alt === 1 ? sMin : size;
      if (alt === 2) { ax = clamp(cx + (prng.next() - 0.5) * pxStepX * 2, -halfW, halfW); ay = clamp(cy + (prng.next() - 0.5) * pxStepY * 2, -halfH, halfH); }
      if (alt === 3) { ax = clamp(cx + (prng.next() - 0.5) * pxStepX * 4, -halfW, halfW); ay = clamp(cy + (prng.next() - 0.5) * pxStepY * 4, -halfH, halfH); }
      const fp = computeGlyphFootprint(clamp(asz, sMin, sUpper), resolveAsp(ax, ay, count), rot, spacing);
      if (spatialHash.canPlaceFootprint(ax, ay, fp)) { spatialHash.insertFootprint(ax, ay, fp); occ.registerFootprint(ax, ay, fp); count++; p1++; break; }
    }
  }
  // Pass 2
  const p2Cap = Math.floor(0.78 * requested);
  const maxP2 = Math.min(requested * 4, 140_000);
  const maxConsec = Math.max(4000, Math.min(12000, requested));
  let consec = 0, p2 = 0;
  for (let att = 0; att < maxP2 && count < p2Cap && consec < maxConsec; att++) {
    const prop = sampler.nextCenter();
    const px = clamp(Math.floor(((prop.cx + halfW) / widthNorm) * width), 0, width - 1);
    const py = clamp(Math.floor(((prop.cy + halfH) / heightNorm) * height), 0, height - 1);
    const idx = py * width + px;
    if (grids.alphaMask[idx] < 0.05) continue;
    const lum = grids.luminanceSmooth[idx], sal = grids.saliency[idx], eMag = grids.edgeMagnitude[idx];
    const accP = clamp(computePass2BaseAcceptProb(lum, sal, config.backgroundFillBias) * subMult(prop.cx, prop.cy), 0, 1);
    if (prng.next() > accP) continue;
    const size = clamp(sMin + (sUpper - sMin) * Math.pow(1 - clamp(0.75 * sal + 0.25 * lum, 0, 1), 1.35), sMin, sUpper);
    const rot = eMag > 0.12 ? wrapAngle(grids.edgeAngle[idx] + Math.PI * 0.5) : 0;
    let ok = false;
    for (let alt = 0; alt < 5 && !ok; alt++) {
      let ax = prop.cx, ay = prop.cy, asz = size;
      if (alt === 1) { ax = clamp(prop.cx + (prng.next() - 0.5) * pxStepX * 3, -halfW, halfW); ay = clamp(prop.cy + (prng.next() - 0.5) * pxStepY * 3, -halfH, halfH); asz = Math.max(sMin, size * 0.72); }
      else if (alt === 2) { ax = clamp(prop.cx + (prng.next() - 0.5) * pxStepX * 6, -halfW, halfW); ay = clamp(prop.cy + (prng.next() - 0.5) * pxStepY * 6, -halfH, halfH); asz = sMin; }
      else if (alt === 3) { const ap = sampler.nextCenter(); ax = ap.cx; ay = ap.cy; asz = Math.max(sMin, size * 0.58); }
      else if (alt === 4) { const ap = sampler.nextCenter(); ax = ap.cx; ay = ap.cy; asz = sMin; }
      const fp = computeGlyphFootprint(clamp(asz, sMin, sUpper), resolveAsp(ax, ay, count), rot, spacing);
      if (spatialHash.canPlaceFootprint(ax, ay, fp)) { spatialHash.insertFootprint(ax, ay, fp); occ.registerFootprint(ax, ay, fp); count++; p2++; consec = 0; ok = true; }
    }
    if (!ok) consec++;
  }

  // Pass 3 strategy comparison!
  const t3 = performance.now();
  const roundStats = [];
  let p3 = 0, satRej = 0, bndRej = 0, filtRej = 0;
  const occSnapshot = Float32Array.from(occ.data);
  const subCellOffsets = [
    [0, 0],
    [-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25],
    [-0.4, 0], [0.4, 0], [0, -0.4], [0, 0.4],
  ];

  if (mode === 'baseline') {
    const gaps = occ.findGaps(Math.min((requested - count) * 3, 16000), { maxCellOccupancy: 1.01, freeWindowThreshold: 0.85, suppressWithinCells: 0 });
    let rAtt = 0, rOk = 0;
    for (const gap of gaps) {
      if (count >= requested) break;
      const cx = clamp(gap.cx + (prng.next() - 0.5) * gap.freeRadius * 0.8, -halfW, halfW);
      const cy = clamp(gap.cy + (prng.next() - 0.5) * gap.freeRadius * 0.8, -halfH, halfH);
      const idx = clamp(Math.floor(((cy + halfH) / heightNorm) * height), 0, height - 1) * width + clamp(Math.floor(((cx + halfW) / widthNorm) * width), 0, width - 1);
      if (grids.alphaMask[idx] < 0.05) { filtRej++; continue; }
      if (grids.luminanceSmooth[idx] < 0.035 && grids.saliency[idx] < 0.1 && prng.next() >= clamp(config.backgroundFillBias * subMult(cx, cy), 0, 1)) { filtRej++; continue; }
      const size = clamp(Math.max(sMin * 1.5 * (1 + 0.25 * prng.next()), Math.min(gap.freeRadius * 1.5, grids.edgeMagnitude[idx] > 0.5 ? sMid : sUpper)), sMin, sUpper);
      let ok = false;
      for (let alt = 0; alt < 4 && !ok; alt++) {
        rAtt++;
        let ax = cx, ay = cy, asz = alt === 0 ? size : sMin;
        if (alt === 1) { ax = clamp(cx + (prng.next() - 0.5) * occ.cellW * 0.8, -halfW, halfW); ay = clamp(cy + (prng.next() - 0.5) * occ.cellH * 0.8, -halfH, halfH); asz = Math.max(sMin, size * 0.72); }
        else if (alt === 2) { ax = clamp(cx + (prng.next() - 0.5) * occ.cellW * 1.6, -halfW, halfW); ay = clamp(cy + (prng.next() - 0.5) * occ.cellH * 1.6, -halfH, halfH); }
        else if (alt === 3) { const ap = sampler.nextCenter(); ax = ap.cx; ay = ap.cy; }
        const fp = computeGlyphFootprint(clamp(asz, sMin, sUpper), resolveAsp(ax, ay, count), 0, spacing);
        if (spatialHash.canPlaceFootprint(ax, ay, fp)) { spatialHash.insertFootprint(ax, ay, fp); occ.registerFootprint(ax, ay, fp); count++; p3++; rOk++; ok = true; }
        else satRej++;
      }
    }
    roundStats.push({ round: 0, gaps: gaps.length, attempts: rAtt, placed: rOk });
  } else {
    // Multi-round rotation-aware Pass 3 (3 rounds!)
    const MAX_ROUNDS = mode === 'mr_2' ? 2 : 3;
    const totalCells = occ.cols * occ.rows;
    const cellFailVersion = new Int32Array(totalCells).fill(-1);
    let version = 0;
    const rots = [0, 0.5 * Math.PI, 0.25 * Math.PI, -0.25 * Math.PI];

    for (let round = 0; round < MAX_ROUNDS && count < requested; round++) {
      const rem = requested - count;
      const gaps = occ.findGaps(Math.min(Math.max(rem * 2, totalCells), 24000), {
        maxCellOccupancy: 1.01, freeWindowThreshold: round === 0 ? 0.85 : 0.95, suppressWithinCells: 0,
      });
      let rAtt = 0, rOk = 0, rSkip = 0;
      const maxRoundAtt = round === 0 ? 40000 : round === 1 ? 60000 : 80000;
      for (let gi = 0; gi < gaps.length && count < requested && rAtt < maxRoundAtt; gi++) {
        const gap = gaps[gi];
        // Skip cell if unchanged since last round exhaustion
        if (round > 0 && cellFailVersion[gap.cellIndex] === version - 1) { rSkip++; continue; }
        const idx0 = clamp(Math.floor(((gap.cy + halfH) / heightNorm) * height), 0, height - 1) * width + clamp(Math.floor(((gap.cx + halfW) / widthNorm) * width), 0, width - 1);
        if (grids.alphaMask[idx0] < 0.05) { filtRej++; continue; }
        if (grids.luminanceSmooth[idx0] < 0.035 && grids.saliency[idx0] < 0.1 && prng.next() >= clamp(config.backgroundFillBias * subMult(gap.cx, gap.cy), 0, 1)) { filtRej++; continue; }

        const eAngle = wrapAngle(grids.edgeAngle[idx0] + Math.PI * 0.5);
        const eMag = grids.edgeMagnitude[idx0];
        const szList = round === 0
          ? [clamp(Math.max(sMin * 1.35, Math.min(gap.freeRadius * 1.3, eMag > 0.5 ? sMid : sUpper)), sMin, sUpper), sMin]
          : round === 1
            ? [sMin]
            : [sMin];
        const rotList = round === 0
          ? (eMag > 0.12 ? [eAngle, 0] : [0, Math.PI * 0.5])
          : rots;

        let cellPlaced = 0;
        const maxPerCell = round === 0 ? 2 : round === 1 ? 3 : 2;
        const offs = round === 0 ? subCellOffsets.slice(0, 5) : subCellOffsets;
        for (let oi = 0; oi < offs.length && cellPlaced < maxPerCell && count < requested; oi++) {
          const [ox, oy] = offs[oi];
          const ax = clamp(gap.cx + ox * occ.cellW, -halfW, halfW);
          const ay = clamp(gap.cy + oy * occ.cellH, -halfH, halfH);
          const asz = szList[Math.min(oi, szList.length - 1)];
          for (let ri = 0; ri < rotList.length && cellPlaced < maxPerCell; ri++) {
            rAtt++;
            const rot = rotList[ri];
            const fp = computeGlyphFootprint(asz, resolveAsp(ax, ay, count), rot, spacing);
            if (!spatialHash.isWithinBounds(ax, ay)) { bndRej++; continue; }
            if (spatialHash.canPlaceFootprint(ax, ay, fp)) {
              spatialHash.insertFootprint(ax, ay, fp);
              occ.registerFootprint(ax, ay, fp);
              count++; p3++; rOk++; cellPlaced++;
              break;
            } else satRej++;
          }
        }
        if (cellPlaced === 0) cellFailVersion[gap.cellIndex] = version;
      }
      version++;
      roundStats.push({ round, gaps: gaps.length, skipped: rSkip, attempts: rAtt, placed: rOk });
      if (rOk === 0) break;
    }
  }
  const p3Ms = performance.now() - t3;
  void occSnapshot;
  return { mode, occCells: occ.cols + 'x' + occ.rows, p1, p2, p3, total: count, req: requested, satRej, bndRej, filtRej, p3Ms, roundStats };
}

window.__p12b3inv = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHU');
    await document.fonts.ready;
  },
  async run({ jpegB64, fileName, characterSource, characterSourceMode, tier = 'HIGH' }) {
    const blob = new Blob([b64ToU8(jpegB64)], { type: 'image/jpeg' });
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const profile = QUALITY_TIER_PROFILES[tier], bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const config = {
      ...createDefaultGenerationConfig(), qualityTier: tier,
      minGlyphSize: bounds.minGlyphSize, maxGlyphSize: bounds.maxGlyphSize,
      fontFamily: 'Inter', fontWeight: 600, characterSource, characterSourceMode, seed: 104729, generationId: 1,
    };
    const pre = extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, profile.analysisMaxEdgePx, { closeBitmap: true });
    const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, { backgroundColor: config.backgroundColor, subjectFocusBias: config.subjectFocusBias });
    const pf = await computeTypographyMetricsPreflight({ characterSource, fontFamily: 'Inter', fontWeight: 600 }, 64);
    const bl = simulateP3({ grids, aspectRatio: pre.aspectRatio, config, preflight: pf, regions: REGIONS_JS[fileName] || null, mode: 'baseline' });
    const mr3 = simulateP3({ grids, aspectRatio: pre.aspectRatio, config, preflight: pf, regions: REGIONS_JS[fileName] || null, mode: 'mr_3' });
    return { fileName, characterSourceMode, tier, bl, mr3 };
  },
};
const REGIONS_JS = {};
`;

const virtualPlugin = {
  name: 'p12b3-inv',
  resolveId(id) { return id === '/@p12b3-inv.ts' ? '\0p12b3-inv.ts' : null; },
  load(id) { return id === '\0p12b3-inv.ts' ? HARNESS_TS : null; },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url === '/inv.html') { res.setHeader('Content-Type', 'text/html'); res.end(HARNESS_HTML); return; }
      next();
    });
  },
};

const server = await createServer({ root: ROOT, logLevel: 'error', plugins: [virtualPlugin], server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/inv.html`, { waitUntil: 'networkidle' });
await page.evaluate(() => window.__p12b3inv.ensureFont());

const results = [];
for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const r = await page.evaluate((a) => window.__p12b3inv.run(a), { jpegB64: b64, fileName: file, characterSource: 'DIVYANSHU', characterSourceMode: 'custom', tier: 'HIGH' });
  results.push(r);
  console.log(`${file} [custom HIGH, grid=${r.bl.occCells}]:`);
  console.log(`  BASELINE: P1=${r.bl.p1} P2=${r.bl.p2} P3=${r.bl.p3} TOT=${r.bl.total} satRej=${r.bl.satRej} p3Ms=${Math.round(r.bl.p3Ms)}ms`);
  console.log(`  MR_3    : P1=${r.mr3.p1} P2=${r.mr3.p2} P3=${r.mr3.p3} TOT=${r.mr3.total} (+${r.mr3.total - r.bl.total}, ${((r.mr3.total - r.bl.total)/r.bl.total*100).toFixed(1)}%) satRej=${r.mr3.satRej} p3Ms=${Math.round(r.mr3.p3Ms)}ms`);
  console.log(`    rounds:`, JSON.stringify(r.mr3.roundStats));
}
// Also test letters & numbers & ULTRA on portrait
const pB64 = fs.readFileSync(path.join(DEMO_DIR, portraitFile)).toString('base64');
for (const [src, mode, tier] of [['ABCDEFGHIJKLMNOPQRSTUVWXYZ','letters','HIGH'],['0123456789','numbers','HIGH'],['DIVYANSHU','custom','ULTRA']]) {
  const r = await page.evaluate((a) => window.__p12b3inv.run(a), { jpegB64: pB64, fileName: portraitFile, characterSource: src, characterSourceMode: mode, tier });
  results.push(r);
  console.log(`${portraitFile} [${mode} ${tier}]: BASE P3=${r.bl.p3} TOT=${r.bl.total} -> MR_3 P3=${r.mr3.p3} TOT=${r.mr3.total} (+${r.mr3.total - r.bl.total}, ${((r.mr3.total - r.bl.total)/r.bl.total*100).toFixed(1)}%) p3Ms=${Math.round(r.mr3.p3Ms)}ms`);
  console.log(`    rounds:`, JSON.stringify(r.mr3.roundStats));
}

await browser.close();
await server.close();
fs.writeFileSync(path.join(OUT_DIR, 'data', 'p3-investigation.json'), JSON.stringify(results, null, 2));
