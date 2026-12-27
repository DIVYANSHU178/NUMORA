import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12b-2');
const DEMO_DIR = path.join(ROOT, 'demo');
const REGIONS_PATH = path.join(ROOT, 'docs/audits/portrait-quality/phase-12a/data/verified-regions.json');
const REGIONS = JSON.parse(fs.readFileSync(REGIONS_PATH, 'utf8'));

for (const sub of ['data', 'renders', 'comparison-sheets', 'regional-crops']) {
  fs.mkdirSync(path.join(OUT_DIR, sub), { recursive: true });
}

const demoFiles = fs.readdirSync(DEMO_DIR).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();

const HARNESS_HTML = `<!doctype html><html><head><meta charset="UTF-8" />
<style>@font-face{font-family:'Inter';font-style:normal;font-weight:600;font-display:block;src:url('/fonts/inter-latin-600-normal.woff2') format('woff2');}html,body{margin:0;background:#07080B;}</style>
</head><body><script type="module" src="/@phase12b2-ablation.ts"></script></body></html>`;

const HARNESS_TS = `
import { QUALITY_TIER_PROFILES, CANONICAL_ANIMATION_DURATION_MS } from '/src/types/contracts.ts';
import { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } from '/src/state/studioConfig.ts';
import { extractCroppedRgbaFromBitmap } from '/src/engine/image/imagePreprocess.ts';
import { analyzeImagePixels } from '/src/engine/image/imageAnalysis.ts';
import { buildSubjectAnalysis, computeSubjectAllocationMultiplier } from '/src/engine/portrait/subjectAnalysis.ts';
import { computeTypographyMetricsPreflight } from '/src/engine/typography/typographyPreflight.ts';
import { solvePortraitTargets } from '/src/engine/portrait/portraitGenerator.ts';
import { decodeContractBToComposition } from '/src/engine/portrait/contractB.ts';
import { SpatialHashGrid, computeEffectiveRadius, computeGlyphFootprint } from '/src/engine/portrait/spatialHash.ts';
import { OccupancyGrid, StratifiedProposalSampler, defaultOccupancyCellSize } from '/src/engine/portrait/occupancyGrid.ts';
import { createMulberry32 } from '/src/utils/prng.ts';

function b64ToU8(b64){const bin=atob(b64);const o=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)o[i]=bin.charCodeAt(i);return o;}
function clamp(v,lo,hi){return v<=lo?lo:v>=hi?hi:v;}
function smoothstep(e0,e1,x){const t=clamp((x-e0)/Math.max(1e-6,e1-e0),0,1);return t*t*(3-2*t);}

function buildNoLumSaliency(grids, focusBias, normalize) {
  const { width, height, edgeMagnitude, dog, localContrast, alphaMask } = grids;
  const n = width * height;
  const out = new Float32Array(n);
  const wEdge = normalize ? 0.42 / 0.90 : 0.42;
  const wDog = normalize ? 0.28 / 0.90 : 0.28;
  const wCon = normalize ? 0.20 / 0.90 : 0.20;
  for (let y = 0; y < height; y++) {
    const ny = ((y + 0.5) / height) * 2 - 1;
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) / width) * 2 - 1;
      const i = y * width + x;
      const base = wEdge * edgeMagnitude[i] + wDog * dog[i] + wCon * localContrast[i];
      const mFocus = 1.0 - focusBias * smoothstep(0.25, 0.85, Math.hypot(nx, ny));
      out[i] = clamp(base * mFocus * alphaMask[i], 0, 1);
    }
  }
  return out;
}

function measureSaliencyContribution(grids, focusBias, regions) {
  const { width, height, edgeMagnitude, dog, localContrast, luminanceSmooth, saliency, alphaMask } = grids;
  const band = () => ({ px: 0, salSum: 0, lumTermSum: 0, structSum: 0, salNoLumSum: 0 });
  const bands = { dark: band(), mid: band(), bright: band() };
  let flatBrightSalSum = 0, flatBrightPx = 0, totalSalSum = 0, totalLumTermSum = 0;
  for (let y = 0; y < height; y++) {
    const ny = ((y + 0.5) / height) * 2 - 1;
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) / width) * 2 - 1;
      const i = y * width + x;
      const mFocus = 1.0 - focusBias * smoothstep(0.25, 0.85, Math.hypot(nx, ny));
      const a = alphaMask[i];
      const lum = luminanceSmooth[i];
      const lumTerm = 0.1 * lum * mFocus * a;
      const structTerm = (0.42 * edgeMagnitude[i] + 0.28 * dog[i] + 0.2 * localContrast[i]) * mFocus * a;
      const sal = saliency[i];
      const b = lum < 0.10 ? bands.dark : lum < 0.40 ? bands.mid : bands.bright;
      b.px++; b.salSum += sal; b.lumTermSum += lumTerm; b.structSum += structTerm; b.salNoLumSum += structTerm;
      totalSalSum += sal; totalLumTermSum += lumTerm;
      if (lum >= 0.40 && edgeMagnitude[i] < 0.08 && localContrast[i] < 0.08) {
        flatBrightPx++; flatBrightSalSum += sal;
      }
    }
  }
  const regionSaliency = {};
  if (regions) {
    for (const r of regions) {
      let s = 0, lt = 0, st = 0, c = 0;
      const x0 = Math.max(0, Math.floor(r.x * width)), x1 = Math.min(width, Math.ceil((r.x + r.w) * width));
      const y0 = Math.max(0, Math.floor(r.y * height)), y1 = Math.min(height, Math.ceil((r.y + r.h) * height));
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = y * width + x;
        const ny = ((y + 0.5) / height) * 2 - 1, nx = ((x + 0.5) / width) * 2 - 1;
        const mFocus = 1.0 - focusBias * smoothstep(0.25, 0.85, Math.hypot(nx, ny));
        s += saliency[i];
        lt += 0.1 * luminanceSmooth[i] * mFocus * alphaMask[i];
        st += (0.42 * edgeMagnitude[i] + 0.28 * dog[i] + 0.2 * localContrast[i]) * mFocus * alphaMask[i];
        c++;
      }
      regionSaliency[r.label] = {
        meanSal: c ? s / c : 0,
        meanLumTerm: c ? lt / c : 0,
        meanStructTerm: c ? st / c : 0,
        lumShareOfSal: s > 0 ? lt / s : 0,
      };
    }
  }
  const fmt = (b) => ({ px: b.px, meanSal: b.px ? b.salSum / b.px : 0, meanLumTerm: b.px ? b.lumTermSum / b.px : 0, lumShare: b.salSum > 0 ? b.lumTermSum / b.salSum : 0 });
  return {
    totalLumShareOfSal: totalSalSum > 0 ? totalLumTermSum / totalSalSum : 0,
    flatBrightShare: flatBrightPx / (width * height),
    flatBrightMeanSal: flatBrightPx ? flatBrightSalSum / flatBrightPx : 0,
    bands: { dark: fmt(bands.dark), mid: fmt(bands.mid), bright: fmt(bands.bright) },
    regionSaliency,
  };
}

// Instrument exact Pass 2/3 proposal & rejection funnel matching production portraitGenerator.ts
function tracePass23({ grids, aspectRatio, config, preflight, regions, salOverride, variant }) {
  const { width, height } = grids;
  const salGrid = salOverride ?? grids.saliency;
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

  const spatialHash = new SpatialHashGrid(widthNorm, heightNorm, computeEffectiveRadius(sUpper, aMax, spacing), requested);
  const prng = createMulberry32(config.seed);
  const occupancy = new OccupancyGrid(widthNorm, heightNorm, defaultOccupancyCellSize(widthNorm, heightNorm));
  const sampler = new StratifiedProposalSampler(occupancy, prng);
  const subjectRes = buildSubjectAnalysis(grids);
  const subMult = (x, y) => {
    const u = clamp((x + halfW) / widthNorm, 0, 1), v = clamp((y + halfH) / heightNorm, 0, 1);
    const gx = Math.min(width - 1, Math.floor(u * (width - 1)));
    const gy = Math.min(height - 1, Math.floor(v * (height - 1)));
    return computeSubjectAllocationMultiplier(subjectRes.map.data[gy * width + gx], subjectRes.confidence);
  };
  const shadowCutoff = 0.035;
  const fillBias = config.backgroundFillBias;

  // Approximate reading aspect reservation matching 12B-1 custom mode or tone-aware
  const aspectFor = (cx, cy) => aMax * 0.92;
  let placedCount = 0;

  // Pass 1 (identical structure to measure exact funnel entering Pass 2!)
  const pass1Cap = Math.floor(0.3 * requested);
  let maxSal = 0;
  for (let i = 0; i < salGrid.length; i++) if (salGrid[i] > maxSal) maxSal = salGrid[i];
  const ridge = [];
  if (maxSal > 0.02) {
    const sorted = Float32Array.from(salGrid).sort();
    const p80 = sorted[Math.floor(0.8 * (sorted.length - 1))];
    const tau = clamp(p80, Math.min(0.25, maxSal * 0.55), 0.65);
    for (let i = 0; i < width * height; i++) if (grids.alphaMask[i] >= 0.1 && salGrid[i] >= tau) ridge.push(i);
  }
  ridge.sort((a, b) => Math.abs(salGrid[b] - salGrid[a]) > 1e-6 ? salGrid[b] - salGrid[a] : a - b);
  let p1Placed = 0;
  const p1Reg = {};
  const addReg = (map, u, v, key) => {
    if (!regions) return;
    for (const r of regions) if (u >= r.x && u < r.x + r.w && v >= r.y && v < r.y + r.h) {
      map[r.label] = (map[r.label] || 0) + 1;
    }
  };
  for (let i = 0; i < ridge.length && placedCount < pass1Cap; i++) {
    const idx = ridge[i], py = Math.floor(idx / width), px = idx - py * width;
    const eMag = grids.edgeMagnitude[idx];
    const cx = clamp(((px + 0.5) / width - 0.5) * widthNorm + (prng.next() - 0.5) * 0.7 * pxStepX, -halfW, halfW);
    const cy = clamp(((py + 0.5) / height - 0.5) * heightNorm + (prng.next() - 0.5) * 0.7 * pxStepY, -halfH, halfH);
    const size = clamp(sMin + (sMid - sMin) * 0.55 * (1 - eMag), sMin, sUpper);
    const rot = eMag > 0.05 ? grids.edgeAngle[idx] + Math.PI * 0.5 : 0;
    for (let alt = 0; alt < 4; alt++) {
      let ax = cx, ay = cy, asz = alt === 1 ? sMin : size;
      if (alt === 2) { ax = clamp(cx + (prng.next() - 0.5) * pxStepX * 2, -halfW, halfW); ay = clamp(cy + (prng.next() - 0.5) * pxStepY * 2, -halfH, halfH); }
      if (alt === 3) { ax = clamp(cx + (prng.next() - 0.5) * pxStepX * 4, -halfW, halfW); ay = clamp(cy + (prng.next() - 0.5) * pxStepY * 4, -halfH, halfH); }
      const fp = computeGlyphFootprint(clamp(asz, sMin, sUpper), aspectFor(ax, ay), rot, spacing);
      if (spatialHash.canPlaceFootprint(ax, ay, fp)) {
        spatialHash.insertFootprint(ax, ay, fp);
        occupancy.registerFootprint(ax, ay, fp);
        placedCount++; p1Placed++;
        addReg(p1Reg, (ax + halfW) / widthNorm, (ay + halfH) / heightNorm);
        break;
      }
    }
  }

  // Pass 2 instrumented funnel
  const mkBand = () => ({ proposed: 0, alphaRej: 0, probRej: 0, probRejShadowCutoff: 0, collExhaust: 0, accepted: 0, acceptProbSum: 0, lumSum: 0, salSum: 0 });
  const p2 = { dark: mkBand(), mid: mkBand(), bright: mkBand() };
  const p2Reg = {};
  const pass2Cap = Math.floor(0.78 * requested);
  const maxAttempts = Math.min(requested * 4, 140_000);
  const maxConsec = Math.max(4_000, Math.min(12_000, requested));
  let consec = 0, p2Placed = 0, p2Attempts = 0;

  const evalPass2Prob = (lum, sal, mult) => {
    let base;
    if (variant === 'baseline' || variant === 's1_only') {
      base = lum >= shadowCutoff || sal >= 0.14
        ? clamp(0.18 + 0.55 * sal + 0.42 * lum, 0.12, 1.0)
        : fillBias;
    } else if (variant === 'a1_bal_lum' || variant === 's1_a1') {
      base = lum >= shadowCutoff || sal >= 0.14
        ? clamp(0.24 + 0.60 * sal + 0.20 * lum, 0.12, 1.0)
        : fillBias;
    } else if (variant === 'a2_flat_sal' || variant === 's1_a2') {
      base = lum >= shadowCutoff || sal >= 0.14
        ? clamp(0.22 + 0.68 * sal + 0.10 * lum, 0.12, 1.0)
        : fillBias;
    } else if (variant === 'a3_soft_shadow') {
      // Smooth continuous transition around shadowCutoff instead of hard cliff; equalized bright slope
      const lumGate = smoothstep(0.0, 0.08, lum);
      const salGate = smoothstep(0.06, 0.18, sal);
      const eligible = Math.max(lumGate, salGate);
      const target = clamp(0.26 + 0.58 * sal + 0.16 * lum, 0.12, 1.0);
      base = fillBias + (target - fillBias) * eligible;
    }
    return clamp(base * mult, 0, 1);
  };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (placedCount >= pass2Cap || consec >= maxConsec) break;
    p2Attempts++;
    const prop = sampler.nextCenter();
    const px = clamp(Math.floor(((prop.cx + halfW) / widthNorm) * width), 0, width - 1);
    const py = clamp(Math.floor(((prop.cy + halfH) / heightNorm) * height), 0, height - 1);
    const idx = py * width + px;
    const lum = grids.luminanceSmooth[idx], sal = salGrid[idx], eMag = grids.edgeMagnitude[idx];
    const b = lum < 0.10 ? p2.dark : lum < 0.40 ? p2.mid : p2.bright;
    b.proposed++; b.lumSum += lum; b.salSum += sal;
    if (grids.alphaMask[idx] < 0.05) { b.alphaRej++; continue; }
    const mult = subMult(prop.cx, prop.cy);
    const accProb = evalPass2Prob(lum, sal, mult);
    b.acceptProbSum += accProb;
    if (prng.next() > accProb) {
      b.probRej++;
      if (lum < shadowCutoff && sal < 0.14) b.probRejShadowCutoff++;
      continue;
    }
    const detailDrive = clamp(0.75 * sal + 0.25 * lum, 0, 1);
    const size = clamp(sMin + (sUpper - sMin) * Math.pow(1 - detailDrive, 1.35), sMin, sUpper);
    const rot = eMag > 0.12 ? grids.edgeAngle[idx] + Math.PI * 0.5 : 0;
    let ok = false;
    for (let alt = 0; alt < 5 && !ok; alt++) {
      let ax = prop.cx, ay = prop.cy, asz = size;
      if (alt === 1) { ax = clamp(prop.cx + (prng.next() - 0.5) * pxStepX * 3, -halfW, halfW); ay = clamp(prop.cy + (prng.next() - 0.5) * pxStepY * 3, -halfH, halfH); asz = Math.max(sMin, size * 0.72); }
      else if (alt === 2) { ax = clamp(prop.cx + (prng.next() - 0.5) * pxStepX * 6, -halfW, halfW); ay = clamp(prop.cy + (prng.next() - 0.5) * pxStepY * 6, -halfH, halfH); asz = sMin; }
      else if (alt === 3) { const ap = sampler.nextCenter(); ax = ap.cx; ay = ap.cy; asz = Math.max(sMin, size * 0.58); }
      else if (alt === 4) { const ap = sampler.nextCenter(); ax = ap.cx; ay = ap.cy; asz = sMin; }
      const fp = computeGlyphFootprint(clamp(asz, sMin, sUpper), aspectFor(ax, ay), rot, spacing);
      if (spatialHash.canPlaceFootprint(ax, ay, fp)) {
        spatialHash.insertFootprint(ax, ay, fp);
        occupancy.registerFootprint(ax, ay, fp);
        placedCount++; p2Placed++; consec = 0; ok = true;
        b.accepted++;
        addReg(p2Reg, (ax + halfW) / widthNorm, (ay + halfH) / heightNorm);
      }
    }
    if (!ok) { b.collExhaust++; consec++; }
  }

  // Pass 3 instrumented funnel
  const p3 = { dark: mkBand(), mid: mkBand(), bright: mkBand() };
  const p3Reg = {};
  let p3Placed = 0, p3Gaps = 0;
  if (placedCount < requested) {
    const gaps = occupancy.findGaps(Math.min((requested - placedCount) * 3, 16000), {
      maxCellOccupancy: 1.01, freeWindowThreshold: 0.85, suppressWithinCells: 0,
    });
    p3Gaps = gaps.length;
    for (let gi = 0; gi < gaps.length && placedCount < requested; gi++) {
      const gap = gaps[gi];
      const cx = clamp(gap.cx + (prng.next() - 0.5) * gap.freeRadius * 0.8, -halfW, halfW);
      const cy = clamp(gap.cy + (prng.next() - 0.5) * gap.freeRadius * 0.8, -halfH, halfH);
      const px = clamp(Math.floor(((cx + halfW) / widthNorm) * width), 0, width - 1);
      const py = clamp(Math.floor(((cy + halfH) / heightNorm) * height), 0, height - 1);
      const idx = py * width + px;
      const lum = grids.luminanceSmooth[idx], sal = salGrid[idx], eMag = grids.edgeMagnitude[idx];
      const b = lum < 0.10 ? p3.dark : lum < 0.40 ? p3.mid : p3.bright;
      b.proposed++; b.lumSum += lum; b.salSum += sal;
      if (grids.alphaMask[idx] < 0.05) { b.alphaRej++; continue; }
      if (lum < shadowCutoff && sal < 0.1) {
        const eb = clamp(fillBias * subMult(cx, cy), 0, 1);
        b.acceptProbSum += eb;
        if (prng.next() >= eb) { b.probRej++; b.probRejShadowCutoff++; continue; }
      } else {
        b.acceptProbSum += 1;
      }
      const baseSize = clamp(sMin * 1.5 * (1 + 0.25 * prng.next()), sMin, sUpper);
      const gapSize = clamp(gap.freeRadius * 1.5, sMin, sUpper);
      const size = clamp(Math.max(baseSize, Math.min(gapSize, eMag > 0.5 ? sMid : sUpper)), sMin, sUpper);
      let ok = false;
      for (let alt = 0; alt < 4 && !ok; alt++) {
        let ax = cx, ay = cy, asz = alt === 0 ? size : sMin;
        if (alt === 1) { ax = clamp(cx + (prng.next() - 0.5) * occupancy.cellW * 0.8, -halfW, halfW); ay = clamp(cy + (prng.next() - 0.5) * occupancy.cellH * 0.8, -halfH, halfH); asz = Math.max(sMin, size * 0.72); }
        else if (alt === 2) { ax = clamp(cx + (prng.next() - 0.5) * occupancy.cellW * 1.6, -halfW, halfW); ay = clamp(cy + (prng.next() - 0.5) * occupancy.cellH * 1.6, -halfH, halfH); }
        else if (alt === 3) { const ap = sampler.nextCenter(); ax = ap.cx; ay = ap.cy; }
        const fp = computeGlyphFootprint(clamp(asz, sMin, sUpper), aspectFor(ax, ay), 0, spacing);
        if (spatialHash.canPlaceFootprint(ax, ay, fp)) {
          spatialHash.insertFootprint(ax, ay, fp);
          occupancy.registerFootprint(ax, ay, fp);
          placedCount++; p3Placed++; ok = true;
          b.accepted++;
          addReg(p3Reg, (ax + halfW) / widthNorm, (ay + halfH) / heightNorm);
        }
      }
      if (!ok) b.collExhaust++;
    }
  }

  return {
    variant,
    totalPlaced: placedCount,
    p1Placed, p2Placed, p3Placed,
    p2Attempts, p3Gaps,
    p1Reg, p2Reg, p3Reg,
    p2, p3,
  };
}

window.__phase12b2 = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHU');
    await document.fonts.ready;
  },
  async investigatePhoto({ jpegB64, fileName, regions }) {
    const blob = new Blob([b64ToU8(jpegB64)], { type: 'image/jpeg' });
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const tier = 'HIGH';
    const profile = QUALITY_TIER_PROFILES[tier];
    const bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const config = {
      ...createDefaultGenerationConfig(),
      qualityTier: tier, minGlyphSize: bounds.minGlyphSize, maxGlyphSize: bounds.maxGlyphSize,
      fontFamily: 'Inter', fontWeight: 600, characterSource: 'DIVYANSHU', characterSourceMode: 'custom',
      seed: 104729, generationId: 1,
    };
    const pre = extractCroppedRgbaFromBitmap(bitmap, { x: 0, y: 0, width: 1, height: 1 }, profile.analysisMaxEdgePx, { closeBitmap: true });
    const { grids } = await analyzeImagePixels(pre.rgbaPixels, pre.width, pre.height, {
      backgroundColor: config.backgroundColor, subjectFocusBias: config.subjectFocusBias,
    });
    const preflight = await computeTypographyMetricsPreflight({ characterSource: config.characterSource, fontFamily: 'Inter', fontWeight: 600 }, 64);

    const salContrib = measureSaliencyContribution(grids, config.subjectFocusBias, regions);
    const salNoLumNorm = buildNoLumSaliency(grids, config.subjectFocusBias, true);

    const variants = ['baseline', 's1_only', 'a1_bal_lum', 'a2_flat_sal', 's1_a1', 's1_a2', 'a3_soft_shadow'];
    const traces = {};
    for (const v of variants) {
      const useNoLum = v.startsWith('s1_');
      traces[v] = tracePass23({
        grids, aspectRatio: pre.aspectRatio, config, preflight, regions,
        salOverride: useNoLum ? salNoLumNorm : null, variant: v,
      });
    }
    return { fileName, analysisSize: [grids.width, grids.height], salContrib, traces };
  },
};
`;

const virtualPlugin = {
  name: 'phase12b2-ablation',
  resolveId(id) { return id === '/@phase12b2-ablation.ts' ? '\0phase12b2-ablation.ts' : null; },
  load(id) { return id === '\0phase12b2-ablation.ts' ? HARNESS_TS : null; },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url === '/ablation.html') { res.setHeader('Content-Type', 'text/html'); res.end(HARNESS_HTML); return; }
      next();
    });
  },
};

const server = await createServer({ root: ROOT, logLevel: 'error', plugins: [virtualPlugin], server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`${baseUrl}/ablation.html`, { waitUntil: 'networkidle' });
await page.evaluate(() => window.__phase12b2.ensureFont());

const out = [];
for (const file of demoFiles) {
  const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const r = await page.evaluate((a) => window.__phase12b2.investigatePhoto(a), {
    jpegB64: b64, fileName: file, regions: REGIONS[file] ?? null,
  });
  out.push(r);
  const bl = r.traces.baseline;
  console.log(`\n=== ${file} (lumShareOfSal=${(r.salContrib.totalLumShareOfSal*100).toFixed(1)}%, flatBright=${(r.salContrib.flatBrightShare*100).toFixed(1)}% meanSal=${r.salContrib.flatBrightMeanSal.toFixed(3)}) ===`);
  console.log(`  BASELINE P1=${bl.p1Placed} P2=${bl.p2Placed} (${bl.p2Attempts} att) P3=${bl.p3Placed} (${bl.p3Gaps} gaps) TOT=${bl.totalPlaced}`);
  for (const band of ['dark', 'mid', 'bright']) {
    const b2 = bl.p2[band], b3 = bl.p3[band];
    console.log(`    P2.${band.padEnd(6)}: prop=${b2.proposed} acc=${b2.accepted} (${(b2.accepted/Math.max(1,b2.proposed)*100).toFixed(1)}%) probRej=${b2.probRej} (shadow=${b2.probRejShadowCutoff}) collEx=${b2.collExhaust} meanProb=${(b2.acceptProbSum/Math.max(1,b2.proposed-b2.alphaRej)).toFixed(3)}`);
    console.log(`    P3.${band.padEnd(6)}: prop=${b3.proposed} acc=${b3.accepted} (${(b3.accepted/Math.max(1,b3.proposed)*100).toFixed(1)}%) probRej=${b3.probRej} collEx=${b3.collExhaust}`);
  }
}

await browser.close();
await server.close();
fs.writeFileSync(path.join(OUT_DIR, 'data', 'ablation-investigation.json'), JSON.stringify(out, null, 2));
console.log('\nSaved ablation-investigation.json');
