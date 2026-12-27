import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const OUT_DIR = path.join(ROOT, 'docs/audits/portrait-quality/phase-12a');
const DEMO_DIR = path.join(ROOT, 'demo');

const EXPECTED_DEMO_HASHES = {
  'IMG_20260915_115916053_HDR.jpg': 'dfa5efa36f613d5d2a40fb1a88c71d785671ab3453ce7e58d91dd418630051aa',
  'IMG_20260915_150253971_HDR.jpg': 'c5c28d38246b504ebf067642b27af0a78e42347b406d3f5549290aaf444c8195',
  'IMG_20260916_055300025_HDR.jpg': '4c8787739e30bc81c37a72365a4533a9c7d9b010a2160b1b72b442593138a82a',
  'IMG_20260916_144118461_HDR.jpg': '807efe80aacc6e1ffb2fa50abc6fcc5fe3f5726e8d6cfbe119397bda004a4c3c',
  'IMG_20260917_165004180_HDR.jpg': 'ee345b9ccf4e2afbfbb7ade7ba2e5d8576215a85d229059025180901f673d2d6',
};

const TIERS = ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'];

for (const sub of ['data', 'renders', 'originals', 'comparison-sheets', 'regional-crops', 'heatmaps']) {
  fs.mkdirSync(path.join(OUT_DIR, sub), { recursive: true });
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

// 1. Verify original demo files byte-for-byte
const demoFiles = fs
  .readdirSync(DEMO_DIR)
  .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
  .sort();

const demoIntegrity = [];
for (const file of demoFiles) {
  const full = path.join(DEMO_DIR, file);
  const hash = sha256File(full);
  const expected = EXPECTED_DEMO_HASHES[file];
  if (hash !== expected) {
    throw new Error(`Demo SHA-256 mismatch for ${file}: got ${hash}, expected ${expected}`);
  }
  demoIntegrity.push({ file, bytes: fs.statSync(full).size, sha256: hash, match: true });
}
console.log(`[phase12a] Verified ${demoIntegrity.length}/5 demo photos byte-for-byte.`);

// 2. Virtual Vite plugin exposing the isolated Phase 12A browser harness (zero src/ edits)
const HARNESS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>NUMORA Phase 12A Diagnostic Harness</title>
  <style>
    @font-face {
      font-family: 'Inter';
      font-style: normal;
      font-weight: 600;
      font-display: block;
      src: url('/fonts/inter-latin-600-normal.woff2') format('woff2');
    }
    html, body { margin: 0; padding: 0; background: #07080B; color: #eee; font-family: Inter, sans-serif; }
  </style>
</head>
<body>
  <script type="module" src="/@phase12a-harness.ts"></script>
</body>
</html>`;

const HARNESS_TS = `
import { QUALITY_TIER_PROFILES, CANONICAL_ANIMATION_DURATION_MS } from '/src/types/contracts.ts';
import { TIER_RECOMMENDED_GLYPH_BOUNDS, createDefaultGenerationConfig } from '/src/state/studioConfig.ts';
import { extractCroppedRgbaFromBitmap } from '/src/engine/image/imagePreprocess.ts';
import { analyzeImagePixels } from '/src/engine/image/imageAnalysis.ts';
import { solvePortraitTargets } from '/src/engine/portrait/portraitGenerator.ts';
import { decodeContractBToComposition } from '/src/engine/portrait/contractB.ts';
import { buildSubjectAnalysis, computeSubjectAllocationMultiplier } from '/src/engine/portrait/subjectAnalysis.ts';
import { computeTypographyMetricsPreflight } from '/src/engine/typography/typographyPreflight.ts';
import { buildSinglePageGlyphAtlas } from '/src/engine/typography/glyphAtlas.ts';
import { prepareCroppedSourceTexture } from '/src/engine/renderer/sourceTextureResource.ts';
import { WebGL2PortraitRenderer } from '/src/engine/renderer/webglPortraitRenderer.ts';
import { srgbByteToLinear, linearRgbToLuminance } from '/src/engine/image/colorMath.ts';
import { buildToneAssignmentPool, selectToneAwareGlyph } from '/src/engine/portrait/toneAwareAssignment.ts';

function loadImageDataToCanvas(rgba, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const id = new ImageData(new Uint8ClampedArray(rgba), w, h);
  ctx.putImageData(id, 0, 0);
  return c;
}

function bytesToBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function base64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function quantileFromSorted(sorted, q) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  return sorted[idx];
}

function colorRampHeat(t) {
  // Perceptually clear dark-indigo -> cyan -> yellow -> red ramp
  const v = Math.max(0, Math.min(1, t));
  if (v < 0.25) {
    const k = v / 0.25;
    return [Math.round(8 + 20 * k), Math.round(12 + 70 * k), Math.round(32 + 120 * k)];
  } else if (v < 0.5) {
    const k = (v - 0.25) / 0.25;
    return [Math.round(28 + 10 * k), Math.round(82 + 130 * k), Math.round(152 + 40 * k)];
  } else if (v < 0.75) {
    const k = (v - 0.5) / 0.25;
    return [Math.round(38 + 210 * k), Math.round(212 + 25 * k), Math.round(192 - 140 * k)];
  }
  const k = (v - 0.75) / 0.25;
  return [Math.round(248 - 10 * k), Math.round(237 - 170 * k), Math.round(52 - 20 * k)];
}

function computeGapMetrics(renderRgba, origRgba, w, h, bgLin) {
  const n = w * h;
  const lumRender = new Float32Array(n);
  const lumOrig = new Float32Array(n);
  const deltaBg = new Float32Array(n);
  const isGap = new Uint8Array(n);
  let gapCount = 0;
  let origDarkCount = 0;
  let lostImageGapCount = 0;
  let visible02 = 0, visible05 = 0, visible10 = 0;
  let glyphLumSum = 0, glyphLumCount = 0;
  let origLumSum = 0, renderLumSum = 0;

  for (let i = 0; i < n; i += 1) {
    const b = i * 4;
    const rl = linearRgbToLuminance(
      srgbByteToLinear(renderRgba[b]),
      srgbByteToLinear(renderRgba[b + 1]),
      srgbByteToLinear(renderRgba[b + 2]),
    );
    const ol = linearRgbToLuminance(
      srgbByteToLinear(origRgba[b]),
      srgbByteToLinear(origRgba[b + 1]),
      srgbByteToLinear(origRgba[b + 2]),
    );
    const d = rl - bgLin;
    lumRender[i] = rl;
    lumOrig[i] = ol;
    deltaBg[i] = d;
    origLumSum += ol;
    renderLumSum += rl;

    if (d > 0.02) { visible02 += 1; glyphLumSum += rl; glyphLumCount += 1; }
    if (d > 0.05) visible05 += 1;
    if (d > 0.10) visible10 += 1;

    const origIsDark = ol < 0.025;
    if (origIsDark) origDarkCount += 1;

    // Gap pixel = render nearly indistinguishable from background (#07080B)
    const bgDist =
      Math.max(
        Math.abs(renderRgba[b] - 7),
        Math.abs(renderRgba[b + 1] - 8),
        Math.abs(renderRgba[b + 2] - 11),
      ) / 255;
    if (bgDist <= 0.03) {
      isGap[i] = 1;
      gapCount += 1;
      if (!origIsDark) lostImageGapCount += 1;
    }
  }

  // 4-connected components over isGap
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const compAreas = [];
  for (let i = 0; i < n; i += 1) {
    if (!isGap[i] || visited[i]) continue;
    let head = 0, tail = 0;
    queue[tail++] = i;
    visited[i] = 1;
    while (head < tail) {
      const idx = queue[head++];
      const y = (idx / w) | 0;
      const x = idx - y * w;
      if (x > 0 && isGap[idx - 1] && !visited[idx - 1]) { visited[idx - 1] = 1; queue[tail++] = idx - 1; }
      if (x + 1 < w && isGap[idx + 1] && !visited[idx + 1]) { visited[idx + 1] = 1; queue[tail++] = idx + 1; }
      if (y > 0 && isGap[idx - w] && !visited[idx - w]) { visited[idx - w] = 1; queue[tail++] = idx - w; }
      if (y + 1 < h && isGap[idx + w] && !visited[idx + w]) { visited[idx + w] = 1; queue[tail++] = idx + w; }
    }
    compAreas.push(tail);
  }
  compAreas.sort((a, b) => a - b);
  const meanComp = compAreas.length > 0 ? gapCount / compAreas.length : 0;
  const maxComp = compAreas.length > 0 ? compAreas[compAreas.length - 1] : 0;
  const meanGlyphLum = glyphLumCount > 0 ? glyphLumSum / glyphLumCount : 0;

  return {
    width: w,
    height: h,
    meanOrigLum: origLumSum / n,
    meanRenderLum: renderLumSum / n,
    visibleCoverage_d02: visible02 / n,
    visibleCoverage_d05: visible05 / n,
    visibleCoverage_d10: visible10 / n,
    gapFraction: gapCount / n,
    origDarkFraction: origDarkCount / n,
    lostImageGapFraction: lostImageGapCount / n,
    gapComponentCount: compAreas.length,
    largestGapFraction: maxComp / n,
    largestGapPx: maxComp,
    meanGapComponentPx: meanComp,
    p50GapComponentPx: quantileFromSorted(compAreas, 0.5),
    p90GapComponentPx: quantileFromSorted(compAreas, 0.9),
    p99GapComponentPx: quantileFromSorted(compAreas, 0.99),
    meanVisibleGlyphLum: meanGlyphLum,
    glyphToBgContrastRatio: (meanGlyphLum + 0.05) / (bgLin + 0.05),
    glyphToBgLumDiff: meanGlyphLum - bgLin,
  };
}

function rasterizeBboxOccupancy(composition, aspectByChar, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#ffffff';
  const hw = composition.widthNorm * 0.5;
  const hh = composition.heightNorm * 0.5;
  const scaleX = w / composition.widthNorm;
  const scaleY = h / composition.heightNorm;
  let sumBboxAreaNorm = 0;
  for (const t of composition.targets) {
    const ar = aspectByChar.get(t.char) ?? 0.7;
    const gh = t.targetSize;
    const gw = gh * ar;
    sumBboxAreaNorm += (gw * gh) / (composition.widthNorm * composition.heightNorm);
    const px = (t.targetX + hw) * scaleX;
    const py = (t.targetY + hh) * scaleY;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(t.targetRotation);
    ctx.fillRect(-gw * scaleX * 0.5, -gh * scaleY * 0.5, gw * scaleX, gh * scaleY);
    ctx.restore();
  }
  const d = ctx.getImageData(0, 0, w, h).data;
  let covered = 0;
  for (let i = 0; i < w * h; i += 1) {
    if (d[i * 4] > 127) covered += 1;
  }
  return { bboxUnionCoverage: covered / (w * h), bboxSumAreaRatio: sumBboxAreaNorm };
}

function buildHeatmapPng(values, w, h, maxVal = 1) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i += 1) {
    const [r, g, b] = colorRampHeat((values[i] ?? 0) / Math.max(1e-6, maxVal));
    id.data[i * 4] = r;
    id.data[i * 4 + 1] = g;
    id.data[i * 4 + 2] = b;
    id.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

function buildTargetDensityGrid(composition, gridW, gridH) {
  const counts = new Float32Array(gridW * gridH);
  const hw = composition.widthNorm * 0.5;
  const hh = composition.heightNorm * 0.5;
  for (const t of composition.targets) {
    const gx = Math.min(gridW - 1, Math.max(0, Math.floor(((t.targetX + hw) / composition.widthNorm) * gridW)));
    const gy = Math.min(gridH - 1, Math.max(0, Math.floor(((t.targetY + hh) / composition.heightNorm) * gridH)));
    counts[gy * gridW + gx] += 1;
  }
  // Smooth with 3x3 box for visual readability
  const sm = new Float32Array(gridW * gridH);
  let maxV = 0;
  for (let y = 0; y < gridH; y += 1) {
    for (let x = 0; x < gridW; x += 1) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= gridH) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= gridW) continue;
          s += counts[ny * gridW + nx];
          c += 1;
        }
      }
      const v = s / c;
      sm[y * gridW + x] = v;
      if (v > maxV) maxV = v;
    }
  }
  return { raw: counts, smooth: sm, maxV };
}

function renderInkCoverageHeatmap(inkAlphaGrid, w, h, gw, gh) {
  const cells = new Float32Array(gw * gh);
  const counts = new Uint32Array(gw * gh);
  for (let y = 0; y < h; y += 1) {
    const gy = Math.min(gh - 1, Math.floor((y / h) * gh));
    for (let x = 0; x < w; x += 1) {
      const gx = Math.min(gw - 1, Math.floor((x / w) * gw));
      const gi = gy * gw + gx;
      cells[gi] += inkAlphaGrid[y * w + x];
      counts[gi] += 1;
    }
  }
  let maxV = 0;
  for (let i = 0; i < gw * gh; i += 1) {
    if (counts[i] > 0) cells[i] /= counts[i];
    if (cells[i] > maxV) maxV = cells[i];
  }
  return { cells, maxV };
}

function computeRegionStats(composition, grids, subjectMap, inkMask, render0Rgba, render15Rgba, rw, rh, aspectByChar, regions) {
  const hw = composition.widthNorm * 0.5;
  const hh = composition.heightNorm * 0.5;
  const out = [];
  const totalTargets = composition.targets.length;

  for (const reg of regions) {
    const x0 = Math.max(0, Math.floor(reg.x * rw));
    const y0 = Math.max(0, Math.floor(reg.y * rh));
    const x1 = Math.min(rw, Math.ceil((reg.x + reg.w) * rw));
    const y1 = Math.min(rh, Math.ceil((reg.y + reg.h) * rh));
    const pxArea = Math.max(1, (x1 - x0) * (y1 - y0));
    const areaFrac = pxArea / (rw * rh);

    let inkSum = 0, vis0Sum = 0, vis15Sum = 0, gap0Count = 0;
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const i = y * rw + x;
        const b = i * 4;
        if (inkMask[i] > 0.05) inkSum += 1;
        const d0 = Math.max(Math.abs(render0Rgba[b] - 7), Math.abs(render0Rgba[b + 1] - 8), Math.abs(render0Rgba[b + 2] - 11)) / 255;
        if (d0 <= 0.03) gap0Count += 1;
        if (d0 > 0.05) vis0Sum += 1;
        const d15 = Math.max(Math.abs(render15Rgba[b] - 7), Math.abs(render15Rgba[b + 1] - 8), Math.abs(render15Rgba[b + 2] - 11)) / 255;
        if (d15 > 0.05) vis15Sum += 1;
      }
    }

    // Analysis grid mean lum, sal, subject weight
    const ax0 = Math.max(0, Math.floor(reg.x * grids.width));
    const ay0 = Math.max(0, Math.floor(reg.y * grids.height));
    const ax1 = Math.min(grids.width, Math.ceil((reg.x + reg.w) * grids.width));
    const ay1 = Math.min(grids.height, Math.ceil((reg.y + reg.h) * grids.height));
    let lumSum = 0, salSum = 0, edgeSum = 0, subSum = 0, ac = 0;
    for (let y = ay0; y < ay1; y += 1) {
      for (let x = ax0; x < ax1; x += 1) {
        const i = y * grids.width + x;
        lumSum += grids.luminanceSmooth[i];
        salSum += grids.saliency[i];
        edgeSum += grids.edgeMagnitude[i];
        subSum += subjectMap.data[i];
        ac += 1;
      }
    }

    // Targets inside region
    let tCount = 0, p1 = 0, p2 = 0, p3 = 0, aSum = 0, szSum = 0, bboxSum = 0;
    for (const t of composition.targets) {
      const u = (t.targetX + hw) / composition.widthNorm;
      const v = (t.targetY + hh) / composition.heightNorm;
      if (u >= reg.x && u < reg.x + reg.w && v >= reg.y && v < reg.y + reg.h) {
        tCount += 1;
        if (t.priority === 0) p1 += 1;
        else if (t.priority === 1) p2 += 1;
        else p3 += 1;
        aSum += t.targetAlpha;
        szSum += t.targetSize;
        const ar = aspectByChar.get(t.char) ?? 0.7;
        bboxSum += (t.targetSize * ar * t.targetSize) / (composition.widthNorm * composition.heightNorm);
      }
    }

    const shareTargets = totalTargets > 0 ? tCount / totalTargets : 0;
    out.push({
      label: reg.label,
      rect: { x: reg.x, y: reg.y, w: reg.w, h: reg.h },
      areaFrac,
      targetCount: tCount,
      targetShare: shareTargets,
      allocationRatio: areaFrac > 0 ? shareTargets / areaFrac : 0,
      densityPerPctArea: areaFrac > 0 ? tCount / (areaFrac * 100) : 0,
      passSplit: [p1, p2, p3],
      meanTargetAlpha: tCount > 0 ? aSum / tCount : 0,
      meanTargetSize: tCount > 0 ? szSum / tCount : 0,
      meanTargetPxH: tCount > 0 ? (szSum / tCount) * (Math.max(rw, rh)) : 0,
      bboxSumCoverageInRegion: areaFrac > 0 ? bboxSum / areaFrac : 0,
      rasterInkCoverage: inkSum / pxArea,
      visible0Coverage_d05: vis0Sum / pxArea,
      visible15Coverage_d05: vis15Sum / pxArea,
      gap0Fraction: gap0Count / pxArea,
      meanOrigLum: ac > 0 ? lumSum / ac : 0,
      meanSaliency: ac > 0 ? salSum / ac : 0,
      meanEdge: ac > 0 ? edgeSum / ac : 0,
      meanSubjectWeight: ac > 0 ? subSum / ac : 0,
    });
  }
  return out;
}

window.__phase12a = {
  async ensureFont() {
    await document.fonts.load('600 64px "Inter"', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789DIVYANSHU');
    await document.fonts.ready;
    const loaded = [];
    for (const f of document.fonts) {
      if (f.status === 'loaded') loaded.push(\`\${f.family}:\${f.weight}\`);
    }
    return loaded;
  },

  async runSingle({ jpegB64, fileName, tier, crop = { x: 0, y: 0, width: 1, height: 1 }, overrides = {}, renderOutPng = false, renderMaps = false, regions = null, probeId = null }) {
    const rawBytes = base64ToUint8(jpegB64);
    const blob = new Blob([rawBytes], { type: 'image/jpeg' });
    const objectUrl = URL.createObjectURL(blob);
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const natW = bitmap.width;
    const natH = bitmap.height;

    const profile = QUALITY_TIER_PROFILES[tier];
    const bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[tier];
    const baseCfg = createDefaultGenerationConfig();
    const config = {
      ...baseCfg,
      qualityTier: tier,
      minGlyphSize: overrides.minGlyphSize ?? bounds.minGlyphSize,
      maxGlyphSize: overrides.maxGlyphSize ?? bounds.maxGlyphSize,
      fontFamily: 'Inter',
      fontWeight: 600,
      characterSource: overrides.characterSource ?? 'DIVYANSHU',
      shadowInkFloor: overrides.shadowInkFloor ?? 0.08,
      backgroundFillBias: overrides.backgroundFillBias ?? 0.06,
      subjectFocusBias: overrides.subjectFocusBias ?? 0.25,
      colorVibrance: overrides.colorVibrance ?? 1.1,
      exposureEV: overrides.exposureEV ?? 0,
      backgroundResidualStrength: overrides.backgroundResidualStrength ?? 0.15,
      backgroundColor: '#07080B',
      seed: 104729,
      generationId: 1,
      animationDurationMs: CANONICAL_ANIMATION_DURATION_MS,
    };

    // 1. Extract analysis buffer
    const tA0 = performance.now();
    const pre = extractCroppedRgbaFromBitmap(bitmap, crop, profile.analysisMaxEdgePx, {
      closeBitmap: true,
      exposureEV: config.exposureEV,
    });
    const { grids, timings: analysisTimings } = await analyzeImagePixels(
      pre.rgbaPixels,
      pre.width,
      pre.height,
      {
        backgroundColor: config.backgroundColor,
        subjectFocusBias: config.subjectFocusBias,
      },
    );
    const analysisMs = performance.now() - tA0;

    // Subject analysis (for heatmaps + regional stats)
    const subjectRes = buildSubjectAnalysis(grids);

    // 2. Preflight & Atlas
    const preflight = await computeTypographyMetricsPreflight(
      { characterSource: config.characterSource, fontFamily: config.fontFamily, fontWeight: config.fontWeight },
      64,
    );
    const aspectByChar = new Map(preflight.metricsByGlyph.map((m) => [m.char, m.aspectRatio]));

    // 3. Solve portrait targets (actual production solver!)
    const tS0 = performance.now();
    const solved = await solvePortraitTargets(grids, pre.aspectRatio, config, preflight);
    const solveWallMs = performance.now() - tS0;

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

    // 4. Glyph distribution & tone stats
    const glyphStatsMap = new Map();
    let alphaZero = 0, alphaLt005 = 0, alphaLt015 = 0, alphaLt030 = 0, alphaGt060 = 0;
    let sizeSum = 0, sizeMinObs = Infinity, sizeMaxObs = 0;
    let p1AlphaSum = 0, p1Count = 0, p2AlphaSum = 0, p2Count = 0, p3AlphaSum = 0, p3Count = 0;
    let targetLumSum = 0;
    const hw = composition.widthNorm * 0.5;
    const hh = composition.heightNorm * 0.5;

    for (const t of composition.targets) {
      let g = glyphStatsMap.get(t.char);
      if (!g) {
        g = { char: t.char, count: 0, alphaSum: 0, sizeSum: 0, lumSum: 0 };
        glyphStatsMap.set(t.char, g);
      }
      const gx = Math.min(grids.width - 1, Math.max(0, Math.floor(((t.targetX + hw) / composition.widthNorm) * grids.width)));
      const gy = Math.min(grids.height - 1, Math.max(0, Math.floor(((t.targetY + hh) / composition.heightNorm) * grids.height)));
      const l = grids.luminanceSmooth[gy * grids.width + gx];
      g.count += 1;
      g.alphaSum += t.targetAlpha;
      g.sizeSum += t.targetSize;
      g.lumSum += l;
      targetLumSum += l;
      sizeSum += t.targetSize;
      if (t.targetSize < sizeMinObs) sizeMinObs = t.targetSize;
      if (t.targetSize > sizeMaxObs) sizeMaxObs = t.targetSize;
      if (t.targetAlpha <= 0.001) alphaZero += 1;
      if (t.targetAlpha < 0.05) alphaLt005 += 1;
      if (t.targetAlpha < 0.15) alphaLt015 += 1;
      if (t.targetAlpha < 0.30) alphaLt030 += 1;
      if (t.targetAlpha >= 0.60) alphaGt060 += 1;
      if (t.priority === 0) { p1AlphaSum += t.targetAlpha; p1Count += 1; }
      else if (t.priority === 1) { p2AlphaSum += t.targetAlpha; p2Count += 1; }
      else { p3AlphaSum += t.targetAlpha; p3Count += 1; }
    }

    const glyphDistribution = Array.from(glyphStatsMap.values()).map((g) => ({
      char: g.char,
      count: g.count,
      share: composition.targets.length > 0 ? g.count / composition.targets.length : 0,
      meanAlpha: g.count > 0 ? g.alphaSum / g.count : 0,
      meanSize: g.count > 0 ? g.sizeSum / g.count : 0,
      meanLum: g.count > 0 ? g.lumSum / g.count : 0,
      aspectRatio: aspectByChar.get(g.char) ?? null,
    }));

    // 5. Render via real WebGL2PortraitRenderer at canonical portrait resolution (long edge = 960px)
    const longEdge = 960;
    const rw = pre.aspectRatio >= 1 ? longEdge : Math.round(longEdge * pre.aspectRatio);
    const rh = pre.aspectRatio >= 1 ? Math.round(longEdge / pre.aspectRatio) : longEdge;

    const canvas = document.createElement('canvas');
    canvas.width = rw;
    canvas.height = rh;
    canvas.style.width = rw + 'px';
    canvas.style.height = rh + 'px';
    document.body.appendChild(canvas);

    const builtAtlas = await buildSinglePageGlyphAtlas({
      uniqueGraphemes: composition.uniqueGraphemes,
      fontFamily: config.fontFamily,
      fontWeight: config.fontWeight,
      qualityTier: tier,
      preflightMetrics: preflight,
    });

    const sourceTex = await prepareCroppedSourceTexture({
      objectUrl,
      crop,
      naturalWidthPx: natW,
      naturalHeightPx: natH,
      maxTextureSizePx: 1024,
      exposureEV: config.exposureEV,
    });

    const renderer = new WebGL2PortraitRenderer(canvas, {
      qualityTier: tier,
      backgroundColor: '#07080B',
      backgroundResidualStrength: 0,
      colorVibrance: config.colorVibrance,
      attachResizeObserver: false,
      contextAttributes: { preserveDrawingBuffer: true, antialias: true, alpha: true },
    });
    renderer.resize(rw, rh, 1.0);
    renderer.setSourceTexture(sourceTex);
    renderer.setColorVibrance(config.colorVibrance);
    renderer.setBackgroundResidualStrength(0);
    renderer.setCompositionAndAtlas(composition, builtAtlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
    renderer.render(false);

    // Read 0% residual WebGL2 render
    const readCanvas = document.createElement('canvas');
    readCanvas.width = rw; readCanvas.height = rh;
    const rCtx = readCanvas.getContext('2d', { willReadFrequently: true });
    rCtx.drawImage(canvas, 0, 0, rw, rh);
    const render0Rgba = rCtx.getImageData(0, 0, rw, rh).data;
    const render0Png = renderOutPng ? readCanvas.toDataURL('image/png') : null;

    // Render 15% residual WebGL2 render
    renderer.setBackgroundResidualStrength(config.backgroundResidualStrength ?? 0.15);
    renderer.render(false);
    rCtx.clearRect(0, 0, rw, rh);
    rCtx.drawImage(canvas, 0, 0, rw, rh);
    const render15Rgba = rCtx.getImageData(0, 0, rw, rh).data;
    const render15Png = renderOutPng ? readCanvas.toDataURL('image/png') : null;

    // Render pure glyph INK mask (disable source texture, force all target alpha=1, white color) to measure exact rasterized glyph ink independent of source darkness/alpha!
    const maskComp = {
      ...composition,
      targets: composition.targets.map((t) => ({
        ...t,
        colorR: 1, colorG: 1, colorB: 1, targetAlpha: 1,
      })),
    };
    renderer.setSourceTexture(null);
    renderer.setBackgroundResidualStrength(0);
    renderer.setCompositionAndAtlas(maskComp, builtAtlas, { elapsedMs: CANONICAL_ANIMATION_DURATION_MS });
    renderer.render(false);
    rCtx.clearRect(0, 0, rw, rh);
    rCtx.drawImage(canvas, 0, 0, rw, rh);
    const inkMaskRgba = rCtx.getImageData(0, 0, rw, rh).data;
    const inkAlphaGrid = new Float32Array(rw * rh);
    let rasterInkPx05 = 0, rasterInkPx20 = 0, rasterInkSum = 0;
    for (let i = 0; i < rw * rh; i += 1) {
      const a = inkMaskRgba[i * 4] / 255; // on #07080B bg, subtract bg R=7/255 safely
      const pure = Math.max(0, (inkMaskRgba[i * 4] - 7) / (255 - 7));
      inkAlphaGrid[i] = pure;
      rasterInkSum += pure;
      if (pure > 0.05) rasterInkPx05 += 1;
      if (pure > 0.20) rasterInkPx20 += 1;
      void a;
    }

    // Also measure tight ink fill per glyph inside the preflight box for reference
    const origScaledCanvas = document.createElement('canvas');
    origScaledCanvas.width = rw; origScaledCanvas.height = rh;
    const oCtx = origScaledCanvas.getContext('2d', { willReadFrequently: true });
    oCtx.drawImage(sourceTex.canvas, 0, 0, rw, rh);
    const origRgba = oCtx.getImageData(0, 0, rw, rh).data;
    const origPng = renderMaps ? origScaledCanvas.toDataURL('image/png') : null;

    // 6. Metrics: bbox union, raster ink, visible coverage, gap CC analysis (at half resolution for crisp fast CC)
    const bboxStats = rasterizeBboxOccupancy(composition, aspectByChar, rw, rh);
    const bgLin = linearRgbToLuminance(srgbByteToLinear(7), srgbByteToLinear(8), srgbByteToLinear(11));

    const cw = Math.round(rw / 2);
    const ch = Math.round(rh / 2);
    const dsCanvas = document.createElement('canvas');
    dsCanvas.width = cw; dsCanvas.height = ch;
    const dsCtx = dsCanvas.getContext('2d', { willReadFrequently: true });

    dsCtx.drawImage(loadImageDataToCanvas(origRgba, rw, rh), 0, 0, cw, ch);
    const origDs = dsCtx.getImageData(0, 0, cw, ch).data;
    dsCtx.clearRect(0, 0, cw, ch);
    dsCtx.drawImage(loadImageDataToCanvas(render0Rgba, rw, rh), 0, 0, cw, ch);
    const r0Ds = dsCtx.getImageData(0, 0, cw, ch).data;
    dsCtx.clearRect(0, 0, cw, ch);
    dsCtx.drawImage(loadImageDataToCanvas(render15Rgba, rw, rh), 0, 0, cw, ch);
    const r15Ds = dsCtx.getImageData(0, 0, cw, ch).data;

    const gap0 = computeGapMetrics(r0Ds, origDs, cw, ch, bgLin);
    const gap15 = computeGapMetrics(r15Ds, origDs, cw, ch, bgLin);

    // 7. Theoretical Pass 2 acceptance probability map & SubjectWeightMap heatmap
    const acceptProbGrid = new Float32Array(grids.width * grids.height);
    let pass2DarkPixels = 0, pass2BrightPixels = 0, darkAcceptSum = 0, brightAcceptSum = 0;
    let lumHistDark = 0, lumHistLowMid = 0, lumHistMid = 0, lumHistBright = 0;
    for (let i = 0; i < grids.width * grids.height; i += 1) {
      const lum = grids.luminanceSmooth[i];
      const sal = grids.saliency[i];
      const sw = subjectRes.map.data[i];
      const mult = computeSubjectAllocationMultiplier(sw, subjectRes.confidence);
      const baseP = lum >= 0.035 || sal >= 0.14
        ? Math.min(1, Math.max(0.12, 0.18 + 0.55 * sal + 0.42 * lum))
        : config.backgroundFillBias;
      const p = Math.min(1, Math.max(0, baseP * mult));
      acceptProbGrid[i] = p;
      if (lum < 0.035) { lumHistDark += 1; pass2DarkPixels += 1; darkAcceptSum += p; }
      else if (lum < 0.15) { lumHistLowMid += 1; }
      else if (lum < 0.50) { lumHistMid += 1; }
      else { lumHistBright += 1; pass2BrightPixels += 1; brightAcceptSum += p; }
    }
    const gN = grids.width * grids.height;

    // 8. Region metrics
    const regionStats = regions
      ? computeRegionStats(composition, grids, subjectRes.map, inkAlphaGrid, render0Rgba, render15Rgba, rw, rh, aspectByChar, regions)
      : null;

    // 9. Heatmaps PNGs (only when requested)
    let heatmaps = null;
    if (renderMaps) {
      const dGrid = buildTargetDensityGrid(composition, 48, Math.round(48 / pre.aspectRatio));
      const dCanvas = buildHeatmapPng(dGrid.smooth, 48, Math.round(48 / pre.aspectRatio), dGrid.maxV);
      const dUp = document.createElement('canvas'); dUp.width = rw; dUp.height = rh;
      const duCtx = dUp.getContext('2d'); duCtx.imageSmoothingEnabled = false; duCtx.drawImage(dCanvas, 0, 0, rw, rh);

      const inkGrid = renderInkCoverageHeatmap(inkAlphaGrid, rw, rh, 48, Math.round(48 / pre.aspectRatio));
      const iCanvas = buildHeatmapPng(inkGrid.cells, 48, Math.round(48 / pre.aspectRatio), Math.max(0.5, inkGrid.maxV));
      const iUp = document.createElement('canvas'); iUp.width = rw; iUp.height = rh;
      const iuCtx = iUp.getContext('2d'); iuCtx.imageSmoothingEnabled = false; iuCtx.drawImage(iCanvas, 0, 0, rw, rh);

      const swCanvas = buildHeatmapPng(subjectRes.map.data, grids.width, grids.height, 1.0);
      const salCanvas = buildHeatmapPng(grids.saliency, grids.width, grids.height, 1.0);
      const accCanvas = buildHeatmapPng(acceptProbGrid, grids.width, grids.height, 1.0);

      heatmaps = {
        densityPng: dUp.toDataURL('image/png'),
        inkPng: iUp.toDataURL('image/png'),
        subjectPng: swCanvas.toDataURL('image/png'),
        saliencyPng: salCanvas.toDataURL('image/png'),
        acceptProbPng: accCanvas.toDataURL('image/png'),
      };
    }

    // 10. Cleanup GPU resources
    renderer.dispose();
    sourceTex.close();
    canvas.remove();
    URL.revokeObjectURL(objectUrl);

    return {
      fileName,
      tier,
      probeId,
      naturalSize: { width: natW, height: natH },
      analysisSize: { width: grids.width, height: grids.height },
      renderSize: { width: rw, height: rh },
      aspectRatio: pre.aspectRatio,
      analysisMs,
      analysisTimings,
      solveWallMs,
      solverStats: solved.stats,
      subjectAnalysis: {
        confidence: subjectRes.confidence,
        reliable: subjectRes.reliable,
        neutralFallback: subjectRes.neutralFallback,
        stats: subjectRes.stats,
      },
      preflightMetrics: preflight.metricsByGlyph.map((m) => ({
        char: m.char,
        visualWidthPx: m.visualWidthPx,
        visualHeightPx: m.visualHeightPx,
        aspectRatio: m.aspectRatio,
        inkMass: m.inkMass,
        // approximate tight-box area ratio vs boxSize^2 (128x128)
        inkMassTightEst: m.inkMass != null && m.visualWidthPx > 0 && m.visualHeightPx > 0
          ? Math.min(1, (m.inkMass * 128 * 128) / (m.visualWidthPx * m.visualHeightPx))
          : null,
      })),
      glyphDistribution,
      targetSummary: {
        count: composition.targets.length,
        meanSizeNorm: composition.targets.length > 0 ? sizeSum / composition.targets.length : 0,
        meanSizePxAt960: composition.targets.length > 0 ? (sizeSum / composition.targets.length) * 960 : 0,
        minSizeNorm: sizeMinObs,
        maxSizeNorm: sizeMaxObs,
        meanTargetLum: composition.targets.length > 0 ? targetLumSum / composition.targets.length : 0,
        alphaZero,
        alphaLt005,
        alphaLt015,
        alphaLt030,
        alphaGt060,
        p1MeanAlpha: p1Count > 0 ? p1AlphaSum / p1Count : 0,
        p2MeanAlpha: p2Count > 0 ? p2AlphaSum / p2Count : 0,
        p3MeanAlpha: p3Count > 0 ? p3AlphaSum / p3Count : 0,
      },
      coverage: {
        bboxUnionCoverage: bboxStats.bboxUnionCoverage,
        bboxSumAreaRatio: bboxStats.bboxSumAreaRatio,
        rasterInkCoverage_a05: rasterInkPx05 / (rw * rh),
        rasterInkCoverage_a20: rasterInkPx20 / (rw * rh),
        rasterInkMeanAlpha: rasterInkSum / (rw * rh),
      },
      gap0,
      gap15,
      sourceDistribution: {
        darkLt0035: lumHistDark / gN,
        lowMid0035_015: lumHistLowMid / gN,
        mid015_050: lumHistMid / gN,
        brightGt050: lumHistBright / gN,
        meanPass2AcceptDark: pass2DarkPixels > 0 ? darkAcceptSum / pass2DarkPixels : 0,
        meanPass2AcceptBright: pass2BrightPixels > 0 ? brightAcceptSum / pass2BrightPixels : 0,
        brightVsDarkAcceptRatio:
          pass2DarkPixels > 0 && darkAcceptSum > 0
            ? (brightAcceptSum / pass2BrightPixels) / (darkAcceptSum / pass2DarkPixels)
            : null,
      },
      regionStats,
      origPng,
      render0Png,
      render15Png,
      heatmaps,
    };
  },

  async buildGridOverlayPng({ jpegB64 }) {
    const rawBytes = base64ToUint8(jpegB64);
    const blob = new Blob([rawBytes], { type: 'image/jpeg' });
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const w = 720;
    const h = Math.round(w * (bitmap.height / bitmap.width));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    ctx.strokeStyle = 'rgba(0, 255, 200, 0.55)';
    ctx.fillStyle = 'rgba(0, 255, 200, 0.95)';
    ctx.font = 'bold 12px monospace';
    ctx.lineWidth = 1;
    for (let i = 1; i < 10; i += 1) {
      const gx = (i / 10) * w;
      const gy = (i / 10) * h;
      ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
      ctx.fillText((i / 10).toFixed(1), gx + 2, 13);
      ctx.fillText((i / 10).toFixed(1), 2, gy - 2);
    }
    return c.toDataURL('image/png');
  },

  async stitchComposite({ title, panels, cols, panelW, panelH, cropBoxes = null }) {
    const rows = Math.ceil(panels.length / cols);
    const pad = 14;
    const labelH = 24;
    const titleH = title ? 36 : 0;
    const c = document.createElement('canvas');
    c.width = cols * panelW + (cols + 1) * pad;
    c.height = titleH + rows * (panelH + labelH) + (rows + 1) * pad;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0e1116';
    ctx.fillRect(0, 0, c.width, c.height);
    if (title) {
      ctx.fillStyle = '#f1f5f9';
      ctx.font = '600 16px Inter, sans-serif';
      ctx.fillText(title, pad, 24);
    }
    for (let i = 0; i < panels.length; i += 1) {
      const p = panels[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = pad + col * (panelW + pad);
      const y = titleH + pad + row * (panelH + labelH + pad);
      const img = new Image();
      img.src = p.dataUrl;
      await img.decode();
      if (p.crop) {
        const sx = p.crop.x * img.width;
        const sy = p.crop.y * img.height;
        const sw = p.crop.w * img.width;
        const sh = p.crop.h * img.height;
        ctx.drawImage(img, sx, sy, sw, sh, x, y, panelW, panelH);
      } else {
        ctx.drawImage(img, x, y, panelW, panelH);
      }
      if (cropBoxes && p.drawBoxes) {
        for (const box of cropBoxes) {
          ctx.strokeStyle = box.color || '#22d3ee';
          ctx.lineWidth = 2;
          ctx.strokeRect(x + box.x * panelW, y + box.y * panelH, box.w * panelW, box.h * panelH);
          ctx.fillStyle = box.color || '#22d3ee';
          ctx.font = 'bold 10px monospace';
          ctx.fillText(box.label, x + box.x * panelW + 2, y + box.y * panelH + 11);
        }
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1;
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
  name: 'phase12a-virtual-harness',
  resolveId(id) {
    if (id === '/@phase12a-harness.ts') return '\0phase12a-harness.ts';
    return null;
  },
  load(id) {
    if (id === '\0phase12a-harness.ts') return HARNESS_TS;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url === '/phase12a.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(HARNESS_HTML);
        return;
      }
      next();
    });
  },
};

function saveDataUrl(dataUrl, outPath) {
  const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(outPath, Buffer.from(b64, 'base64'));
}

const server = await createServer({
  root: ROOT,
  logLevel: 'error',
  plugins: [virtualPlugin],
  server: { host: '127.0.0.1', port: 0, strictPort: false },
});

await server.listen();
const addr = server.httpServer.address();
const baseUrl = `http://127.0.0.1:${addr.port}`;
console.log(`[phase12a] Local Vite server listening on ${baseUrl}`);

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

const externalRequests = [];
const consoleErrors = [];
const pageErrors = [];

const context = await browser.newContext({ viewport: { width: 1280, height: 1024 } });
const page = await context.newPage();
page.on('request', (req) => {
  const url = req.url();
  if (!url.startsWith(baseUrl) && !url.startsWith('blob:') && !url.startsWith('data:')) {
    externalRequests.push(url);
  }
});
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => pageErrors.push(String(err)));

await page.goto(`${baseUrl}/phase12a.html`, { waitUntil: 'networkidle' });
const loadedFonts = await page.evaluate(() => window.__phase12a.ensureFont());
console.log('[phase12a] Loaded fonts:', loadedFonts);

// Save upright 10x10 coordinate grid for IMG_20260915_115916053_HDR.jpg FIRST so we can double-check every region box visually!
const portraitFile = 'IMG_20260915_115916053_HDR.jpg';
const portraitB64 = fs.readFileSync(path.join(DEMO_DIR, portraitFile)).toString('base64');
const gridOverlayUrl = await page.evaluate(
  (jpegB64) => window.__phase12a.buildGridOverlayPng({ jpegB64 }),
  portraitB64,
);
saveDataUrl(gridOverlayUrl, path.join(OUT_DIR, 'originals', '115916053-upright-grid.png'));

// Check mode: if --grid-only, stop right after saving the grid so we can inspect exact face boxes
if (process.argv.includes('--grid-only')) {
  for (const file of demoFiles) {
    const b64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
    const url = await page.evaluate(
      (jpegB64) => window.__phase12a.buildGridOverlayPng({ jpegB64 }),
      b64,
    );
    saveDataUrl(url, path.join(OUT_DIR, 'originals', `${path.parse(file).name}-grid.png`));
  }
  await browser.close();
  await server.close();
  console.log('[phase12a] Grid-only complete.');
  process.exit(0);
}

// Region definitions (upright normalized coordinates verified visually against grid overlays)
// Update from exact grid inspection before final run!
const REGIONS_FILE = path.join(OUT_DIR, 'data', 'verified-regions.json');
const regionMap = fs.existsSync(REGIONS_FILE) ? JSON.parse(fs.readFileSync(REGIONS_FILE, 'utf8')) : {};

const results = [];
const highCaptures = {};

for (const file of demoFiles) {
  const jpegB64 = fs.readFileSync(path.join(DEMO_DIR, file)).toString('base64');
  const regions = regionMap[file] ?? null;

  for (const tier of TIERS) {
    const isHigh = tier === 'HIGH';
    const isPortraitTier = file === portraitFile;
    const renderOutPng = isHigh || isPortraitTier;
    const renderMaps = isHigh;

    console.log(`[phase12a] Running ${file} @ ${tier}...`);
    const r = await page.evaluate(
      (arg) => window.__phase12a.runSingle(arg),
      { jpegB64, fileName: file, tier, renderOutPng, renderMaps, regions },
    );

    const stem = path.parse(file).name;
    if (isHigh) {
      saveDataUrl(r.origPng, path.join(OUT_DIR, 'originals', `${stem}-upright.png`));
      saveDataUrl(r.render0Png, path.join(OUT_DIR, 'renders', `${stem}-HIGH-res0.png`));
      saveDataUrl(r.render15Png, path.join(OUT_DIR, 'renders', `${stem}-HIGH-res15.png`));
      saveDataUrl(r.heatmaps.densityPng, path.join(OUT_DIR, 'heatmaps', `${stem}-HIGH-density.png`));
      saveDataUrl(r.heatmaps.inkPng, path.join(OUT_DIR, 'heatmaps', `${stem}-HIGH-ink.png`));
      saveDataUrl(r.heatmaps.subjectPng, path.join(OUT_DIR, 'heatmaps', `${stem}-HIGH-subject.png`));
      saveDataUrl(r.heatmaps.saliencyPng, path.join(OUT_DIR, 'heatmaps', `${stem}-HIGH-saliency.png`));
      saveDataUrl(r.heatmaps.acceptProbPng, path.join(OUT_DIR, 'heatmaps', `${stem}-HIGH-acceptprob.png`));
      highCaptures[file] = {
        origPng: r.origPng,
        render0Png: r.render0Png,
        render15Png: r.render15Png,
        heatmaps: r.heatmaps,
      };
    } else if (isPortraitTier) {
      saveDataUrl(r.render0Png, path.join(OUT_DIR, 'renders', `${stem}-${tier}-res0.png`));
      saveDataUrl(r.render15Png, path.join(OUT_DIR, 'renders', `${stem}-${tier}-res15.png`));
    }

    const { origPng, render0Png, render15Png, heatmaps, ...summary } = r;
    void origPng; void render0Png; void render15Png; void heatmaps;
    results.push(summary);
    console.log(
      `  -> placed ${summary.solverStats.actualTargetCount}/${summary.solverStats.requestedTargetCount}` +
      ` pass=[${summary.solverStats.passCounts.join(',')}]` +
      ` bbox=${(summary.coverage.bboxUnionCoverage * 100).toFixed(1)}%` +
      ` ink=${(summary.coverage.rasterInkCoverage_a05 * 100).toFixed(1)}%` +
      ` vis0=${(summary.gap0.visibleCoverage_d02 * 100).toFixed(1)}%` +
      ` vis15=${(summary.gap15.visibleCoverage_d02 * 100).toFixed(1)}%` +
      ` gap0=${(summary.gap0.gapFraction * 100).toFixed(1)}%` +
      ` lostGap=${(summary.gap0.lostImageGapFraction * 100).toFixed(1)}%` +
      ` subConf=${summary.subjectAnalysis.confidence.toFixed(2)}` +
      ` t=${Math.round(summary.solveWallMs)}ms`,
    );
  }
}

// Controlled config & pool probes on IMG_20260915_115916053_HDR.jpg @ HIGH
const portraitRegions = regionMap[portraitFile] ?? null;
const probes = [
  { id: 'floor_025_bias_025', overrides: { shadowInkFloor: 0.25, backgroundFillBias: 0.25 }, label: 'floor=0.25, fillBias=0.25' },
  { id: 'focus_000', overrides: { subjectFocusBias: 0.0 }, label: 'subjectFocusBias=0.0' },
  { id: 'pool_AZ', overrides: { characterSource: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' }, label: 'Pool: A-Z' },
  { id: 'pool_09', overrides: { characterSource: '0123456789' }, label: 'Pool: 0-9' },
  { id: 'pool_M', overrides: { characterSource: 'M' }, label: 'Pool: M (wide)' },
  { id: 'pool_I', overrides: { characterSource: 'I' }, label: 'Pool: I (narrow)' },
  { id: 'face_crop', crop: { x: 0.16, y: 0.32, width: 0.28, height: 0.26 }, overrides: {}, label: 'Face Crop (28%x26%)' },
];
const probeResults = [];
const probePanels = [];
for (const pr of probes) {
  console.log(`[phase12a] Probe ${pr.id}...`);
  const useRegions = pr.id === 'face_crop' ? null : portraitRegions;
  const r = await page.evaluate(
    (arg) => window.__phase12a.runSingle(arg),
    {
      jpegB64: portraitB64,
      fileName: portraitFile,
      tier: 'HIGH',
      crop: pr.crop ?? { x: 0, y: 0, width: 1, height: 1 },
      overrides: pr.overrides,
      renderOutPng: true,
      renderMaps: false,
      regions: useRegions,
      probeId: pr.id,
    },
  );
  saveDataUrl(r.render15Png, path.join(OUT_DIR, 'renders', `probe-${pr.id}-res15.png`));
  saveDataUrl(r.render0Png, path.join(OUT_DIR, 'renders', `probe-${pr.id}-res0.png`));
  probePanels.push({ label: pr.label, dataUrl: r.render15Png });
  const { origPng, render0Png, render15Png, heatmaps, ...summary } = r;
  void origPng; void render0Png; void render15Png; void heatmaps;
  probeResults.push(summary);
  console.log(
    `  -> placed ${summary.solverStats.actualTargetCount}/${summary.solverStats.requestedTargetCount}` +
    ` bbox=${(summary.coverage.bboxUnionCoverage * 100).toFixed(1)}%` +
    ` ink=${(summary.coverage.rasterInkCoverage_a05 * 100).toFixed(1)}%` +
    ` vis0=${(summary.gap0.visibleCoverage_d02 * 100).toFixed(1)}%` +
    ` gap0=${(summary.gap0.gapFraction * 100).toFixed(1)}%` +
    ` lostGap=${(summary.gap0.lostImageGapFraction * 100).toFixed(1)}%`,
  );
}

// Stitch comparison sheets!
// 1. 5-photo overview: Original | WebGL2 HIGH (0% res) | WebGL2 HIGH (15% res) | Density | Ink | SubjectWeight
const overviewPanels = [];
for (const file of demoFiles) {
  const hc = highCaptures[file];
  const short = file.replace('IMG_202609', '').replace('_HDR.jpg', '');
  overviewPanels.push({ label: `${short} Orig`, dataUrl: hc.origPng });
  overviewPanels.push({ label: `HIGH 0% res`, dataUrl: hc.render0Png });
  overviewPanels.push({ label: `HIGH 15% res`, dataUrl: hc.render15Png });
  overviewPanels.push({ label: `Target Density`, dataUrl: hc.heatmaps.densityPng });
  overviewPanels.push({ label: `Ink Coverage`, dataUrl: hc.heatmaps.inkPng });
  overviewPanels.push({ label: `SubjectWeight`, dataUrl: hc.heatmaps.subjectPng });
}
const overviewUrl = await page.evaluate(
  (arg) => window.__phase12a.stitchComposite(arg),
  { title: 'NUMORA Phase 12A — 5-Photo HIGH Quality Diagnostic Overview (0 EV, Vibrance 1.1, DIVYANSHU)', panels: overviewPanels, cols: 6, panelW: 210, panelH: 240 },
);
saveDataUrl(overviewUrl, path.join(OUT_DIR, 'comparison-sheets', 'phase12a-5-photos-overview.png'));

// 2. Portrait analysis maps sheet (Original with region boxes, Saliency, SubjectWeight, Pass2 AcceptProb, 0% res, 15% res)
const pHigh = highCaptures[portraitFile];
const pBoxes = (regionMap[portraitFile] ?? []).map((r, i) => ({
  ...r,
  color: ['#22d3ee', '#f59e0b', '#a855f7', '#34d399', '#f43f5e', '#fbbf24', '#60a5fa'][i % 7],
}));
const portraitMapsUrl = await page.evaluate(
  (arg) => window.__phase12a.stitchComposite(arg),
  {
    title: 'NUMORA Phase 12A — 115916053 Portrait Signal & Allocation Maps (HIGH)',
    panels: [
      { label: 'Original + Regions', dataUrl: pHigh.origPng, drawBoxes: true },
      { label: 'Saliency (inc. 10% lum)', dataUrl: pHigh.heatmaps.saliencyPng },
      { label: 'SubjectWeightMap (5B)', dataUrl: pHigh.heatmaps.subjectPng },
      { label: 'Pass 2 Accept Prob', dataUrl: pHigh.heatmaps.acceptProbPng },
      { label: 'Target Density', dataUrl: pHigh.heatmaps.densityPng },
      { label: 'WebGL2 0% Residual', dataUrl: pHigh.render0Png },
      { label: 'WebGL2 15% Residual', dataUrl: pHigh.render15Png },
      { label: 'Rasterized Ink Mask', dataUrl: pHigh.heatmaps.inkPng },
    ],
    cols: 4,
    panelW: 280,
    panelH: 373,
    cropBoxes: pBoxes,
  },
);
saveDataUrl(portraitMapsUrl, path.join(OUT_DIR, 'comparison-sheets', 'phase12a-115916053-signals.png'));

// 3. 4-Tier comparison for IMG_20260915_115916053_HDR.jpg (full + face crop!)
const faceReg = (regionMap[portraitFile] ?? []).find((r) => r.label === 'Face') ?? { x: 0.30, y: 0.30, w: 0.25, h: 0.22 };
const tierPanels = [];
for (const tier of TIERS) {
  const stem = path.parse(portraitFile).name;
  const r0Url = 'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, 'renders', `${stem}-${tier}-res0.png`)).toString('base64');
  const r15Url = 'data:image/png;base64,' + fs.readFileSync(path.join(OUT_DIR, 'renders', `${stem}-${tier}-res15.png`)).toString('base64');
  tierPanels.push({ label: `${tier} Full (15% res)`, dataUrl: r15Url });
  tierPanels.push({ label: `${tier} Full (0% res)`, dataUrl: r0Url });
  tierPanels.push({ label: `${tier} Face (15% res)`, dataUrl: r15Url, crop: faceReg });
  tierPanels.push({ label: `${tier} Face (0% res)`, dataUrl: r0Url, crop: faceReg });
}
const tiersUrl = await page.evaluate(
  (arg) => window.__phase12a.stitchComposite(arg),
  { title: 'NUMORA Phase 12A — Quality Tier Comparison (115916053, 0 EV, Vibrance 1.1)', panels: tierPanels, cols: 4, panelW: 260, panelH: 300 },
);
saveDataUrl(tiersUrl, path.join(OUT_DIR, 'comparison-sheets', 'phase12a-4-tiers-115916053.png'));

// 4. Regional crops sheet for IMG_20260915_115916053_HDR.jpg (Original | 0% res | 15% res for Face, Dark Shirt, Sky, Tree)
const cropTargets = (regionMap[portraitFile] ?? []).filter((r) =>
  ['Face', 'EyesGlasses', 'DarkShirt', 'GreenTree', 'SkyClouds'].includes(r.label),
);
const cropPanels = [];
for (const reg of cropTargets) {
  cropPanels.push({ label: `${reg.label} Orig`, dataUrl: pHigh.origPng, crop: reg });
  cropPanels.push({ label: `${reg.label} HIGH 0%`, dataUrl: pHigh.render0Png, crop: reg });
  cropPanels.push({ label: `${reg.label} HIGH 15%`, dataUrl: pHigh.render15Png, crop: reg });
}
if (cropPanels.length > 0) {
  const cropsUrl = await page.evaluate(
    (arg) => window.__phase12a.stitchComposite(arg),
    { title: 'NUMORA Phase 12A — Regional Crops (115916053 @ HIGH)', panels: cropPanels, cols: 3, panelW: 280, panelH: 260 },
  );
  saveDataUrl(cropsUrl, path.join(OUT_DIR, 'regional-crops', 'phase12a-115916053-face-and-dark-crops.png'));
}

// 5. Probes comparison sheet
const probesUrl = await page.evaluate(
  (arg) => window.__phase12a.stitchComposite(arg),
  {
    title: 'NUMORA Phase 12A — Controlled Causal Probes (115916053 @ HIGH, 15% res)',
    panels: [{ label: 'Baseline HIGH', dataUrl: pHigh.render15Png }, ...probePanels],
    cols: 4,
    panelW: 260,
    panelH: 340,
  },
);
saveDataUrl(probesUrl, path.join(OUT_DIR, 'comparison-sheets', 'phase12a-probes-115916053.png'));

await browser.close();
await server.close();

const summary = {
  generatedAt: new Date().toISOString(),
  externalRequestCount: externalRequests.length,
  externalRequests,
  consoleErrors,
  pageErrors,
  loadedFonts,
  demoIntegrity,
  runs: results,
  probes: probeResults,
};
fs.writeFileSync(path.join(OUT_DIR, 'PHASE_12A_METRICS_SUMMARY.json'), JSON.stringify(summary, null, 2));
console.log(`[phase12a] Done! externalRequests=${externalRequests.length} consoleErrors=${consoleErrors.length} pageErrors=${pageErrors.length}`);
