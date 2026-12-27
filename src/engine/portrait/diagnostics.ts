import type { PortraitComposition } from '../../types/contracts';
import type { ImageAnalysisGrids } from '../image/imageAnalysis';
import { linearRgbToLuminance, srgbNormToLinear } from '../image/colorMath';
import { computeEffectiveRadius, SpatialHashGrid } from './spatialHash';
import {
  normalizeEffectiveGlyphAspectRatio,
  validateAnalysisDimensionsInt,
  validateSpacingFactor,
} from './validation';

export interface PlacementDiagnostics {
  readonly requestedTargetCount: number;
  readonly actualTargetCount: number;
  readonly rejectedCandidateCount: number;
  readonly budgetLimitedByCollision: boolean;
  readonly collisionCount: number;
  readonly invalidGeometryCount: number;
  readonly diagnosticsValid: boolean;
  readonly outOfBoundsCount: number;
  readonly coarseLuminanceCosineSimilarity: number;
  readonly meanColorDelta: number;
  readonly edgeAnchorShare: number;
  readonly highSaliencyDensityRatio: number;
  readonly highSaliencyShare: number;
  readonly saliencyThresholdUsed: number;
}

interface ValidatedDiagEntry {
  readonly targetIndex: number;
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/**
 * Evaluates spatial, chromatic, structural edge, and complete all-target collision invariants
 * of a Phase 3 PortraitComposition against source ImageAnalysisGrids using an 8x8 blurred block metric
 * and complete O(N) spatial-hash neighbor pair counting (zero target-count truncation).
 */
export function evaluatePlacementDiagnostics(
  composition: PortraitComposition,
  grids: ImageAnalysisGrids,
  maxGlyphAspectRatio: number,
  spacingFactor: number,
  requestedTargetCount: number,
  rejectedCandidateCount: number,
): PlacementDiagnostics {
  const { widthNorm, heightNorm, targets } = composition;

  let safeAspect = 1.0;
  let safeSpacing = 1.0;
  let globalValid =
    Number.isFinite(widthNorm) && Number.isFinite(heightNorm) && widthNorm > 0 && heightNorm > 0;

  try {
    validateAnalysisDimensionsInt(grids.width, grids.height);
    safeAspect = normalizeEffectiveGlyphAspectRatio(maxGlyphAspectRatio);
    safeSpacing = validateSpacingFactor(spacingFactor);
  } catch {
    globalValid = false;
  }

  const pixelCount =
    Number.isInteger(grids.width) &&
    Number.isInteger(grids.height) &&
    grids.width > 0 &&
    grids.height > 0
      ? grids.width * grids.height
      : 0;
  if (
    pixelCount === 0 ||
    grids.saliency.length !== pixelCount ||
    grids.luminanceSmooth.length !== pixelCount ||
    grids.rgbaPixels.length !== pixelCount * 4
  ) {
    globalValid = false;
  }

  if (!globalValid) {
    return {
      requestedTargetCount,
      actualTargetCount: targets.length,
      rejectedCandidateCount,
      budgetLimitedByCollision: targets.length < requestedTargetCount,
      collisionCount: -1,
      invalidGeometryCount: Math.max(1, targets.length),
      diagnosticsValid: false,
      outOfBoundsCount: targets.length,
      coarseLuminanceCosineSimilarity: 0,
      meanColorDelta: 0,
      edgeAnchorShare: 0,
      highSaliencyDensityRatio: 0,
      highSaliencyShare: 0,
      saliencyThresholdUsed: 0,
    };
  }

  const halfW = widthNorm * 0.5;
  const halfH = heightNorm * 0.5;

  let invalidGeometryCount = 0;
  let outOfBoundsCount = 0;
  let edgeAnchors = 0;
  let maxEffectiveRadius = 0;
  let maxAbsX = halfW;
  let maxAbsY = halfH;

  const validEntries: ValidatedDiagEntry[] = [];
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i]!;
    if (
      !Number.isFinite(t.targetX) ||
      !Number.isFinite(t.targetY) ||
      !Number.isFinite(t.targetSize) ||
      t.targetSize <= 0
    ) {
      invalidGeometryCount += 1;
      continue;
    }

    if (
      t.targetX < -halfW - 1e-6 ||
      t.targetX > halfW + 1e-6 ||
      t.targetY < -halfH - 1e-6 ||
      t.targetY > halfH + 1e-6
    ) {
      outOfBoundsCount += 1;
    }
    if (t.priority === 0) {
      edgeAnchors += 1;
    }

    const r = computeEffectiveRadius(t.targetSize, safeAspect, safeSpacing);
    if (r > maxEffectiveRadius) {
      maxEffectiveRadius = r;
    }
    maxAbsX = Math.max(maxAbsX, Math.abs(t.targetX));
    maxAbsY = Math.max(maxAbsY, Math.abs(t.targetY));
    validEntries.push({ targetIndex: i, x: t.targetX, y: t.targetY, r });
  }

  // Complete O(N) spatial-bucket collision scan over ALL valid targets (zero 8,000-target truncation)
  let detectedCollisions = 0;
  if (validEntries.length >= 2 && maxEffectiveRadius > 0) {
    const diagW = Math.max(widthNorm, 2 * maxAbsX + 2 * maxEffectiveRadius);
    const diagH = Math.max(heightNorm, 2 * maxAbsY + 2 * maxEffectiveRadius);
    const diagGrid = new SpatialHashGrid(diagW, diagH, maxEffectiveRadius, validEntries.length);

    for (let i = 0; i < validEntries.length; i += 1) {
      const entry = validEntries[i]!;
      detectedCollisions += diagGrid.countOverlappingNeighbors(entry.x, entry.y, entry.r);
      diagGrid.insert(entry.x, entry.y, entry.r);
    }
  }

  // Scan pixel grids to detect non-finite saliency/luminance & derive adaptive saliency split
  let minSaliency = Infinity;
  let maxSaliency = -Infinity;
  let nonFiniteGridCount = 0;
  let maxEdge = 0;
  let maxDog = 0;
  let maxContrast = 0;

  for (let idx = 0; idx < pixelCount; idx += 1) {
    const s = grids.saliency[idx] ?? 0;
    const l = grids.luminanceSmooth[idx] ?? 0;
    const e = grids.edgeMagnitude[idx] ?? 0;
    const d = grids.dog[idx] ?? 0;
    const c = grids.localContrast[idx] ?? 0;

    if (!Number.isFinite(s) || !Number.isFinite(l)) {
      nonFiniteGridCount += 1;
      continue;
    }
    if (s < minSaliency) minSaliency = s;
    if (s > maxSaliency) maxSaliency = s;
    if (Number.isFinite(e) && e > maxEdge) maxEdge = e;
    if (Number.isFinite(d) && d > maxDog) maxDog = d;
    if (Number.isFinite(c) && c > maxContrast) maxContrast = c;
  }

  const validGridStats = nonFiniteGridCount === 0 && Number.isFinite(maxSaliency);
  const safeMinSal = validGridStats ? minSaliency : 0;
  const safeMaxSal = validGridStats ? maxSaliency : 0;
  const salRange = safeMaxSal - safeMinSal;
  const isFlatSolidImage =
    validGridStats &&
    maxEdge <= 1e-5 &&
    maxDog <= 1e-5 &&
    maxContrast <= 2e-3 &&
    (salRange <= 1e-6 || safeMinSal >= 0.49 * safeMaxSal);
  const hasMeaningfulSaliency =
    validGridStats && safeMaxSal > 1e-6 && salRange > 1e-6 && !isFlatSolidImage;

  const saliencyThresholdUsed = hasMeaningfulSaliency
    ? Math.min(
        0.3,
        safeMinSal <= safeMaxSal * 0.25 ? safeMaxSal * 0.55 : safeMinSal + salRange * 0.55,
      )
    : 0;

  // 8x8 block grid luminance correlation + adaptive saliency bin density
  const blockCount = 8;
  const srcLumSum = new Float64Array(blockCount * blockCount);
  const srcLumCnt = new Int32Array(blockCount * blockCount);
  const dstLumSum = new Float64Array(blockCount * blockCount);
  const dstLumCnt = new Int32Array(blockCount * blockCount);

  let highSalHits = 0;
  let highSalPixels = 0;
  let lowSalHits = 0;
  let lowSalPixels = 0;

  for (let y = 0; y < grids.height; y += 1) {
    const by = Math.min(blockCount - 1, Math.floor((y / grids.height) * blockCount));
    for (let x = 0; x < grids.width; x += 1) {
      const bx = Math.min(blockCount - 1, Math.floor((x / grids.width) * blockCount));
      const idx = y * grids.width + x;
      const bIdx = by * blockCount + bx;
      const lumVal = grids.luminanceSmooth[idx] ?? 0;
      const salVal = grids.saliency[idx] ?? 0;

      if (Number.isFinite(lumVal)) {
        srcLumSum[bIdx] = (srcLumSum[bIdx] ?? 0) + lumVal;
        srcLumCnt[bIdx] = (srcLumCnt[bIdx] ?? 0) + 1;
      }
      if (hasMeaningfulSaliency && Number.isFinite(salVal) && salVal >= saliencyThresholdUsed) {
        highSalPixels += 1;
      } else {
        lowSalPixels += 1;
      }
    }
  }

  let colorDeltaAccum = 0;
  for (const entry of validEntries) {
    const t = targets[entry.targetIndex]!;
    const u = Math.min(1, Math.max(0, (t.targetX + halfW) / widthNorm));
    const v = Math.min(1, Math.max(0, (t.targetY + halfH) / heightNorm));
    const bx = Math.min(blockCount - 1, Math.floor(u * blockCount));
    const by = Math.min(blockCount - 1, Math.floor(v * blockCount));
    const bIdx = by * blockCount + bx;

    const lTarget = linearRgbToLuminance(
      srgbNormToLinear(t.colorR),
      srgbNormToLinear(t.colorG),
      srgbNormToLinear(t.colorB),
    );
    dstLumSum[bIdx] = (dstLumSum[bIdx] ?? 0) + lTarget;
    dstLumCnt[bIdx] = (dstLumCnt[bIdx] ?? 0) + 1;

    const px = Math.min(grids.width - 1, Math.floor(u * grids.width));
    const py = Math.min(grids.height - 1, Math.floor(v * grids.height));
    const gIdx = py * grids.width + px;
    const gSal = grids.saliency[gIdx] ?? 0;
    if (hasMeaningfulSaliency && Number.isFinite(gSal) && gSal >= saliencyThresholdUsed) {
      highSalHits += 1;
    } else {
      lowSalHits += 1;
    }

    const base = gIdx * 4;
    const sr = (grids.rgbaPixels[base] ?? 0) / 255;
    const sg = (grids.rgbaPixels[base + 1] ?? 0) / 255;
    const sb = (grids.rgbaPixels[base + 2] ?? 0) / 255;
    colorDeltaAccum += Math.hypot(t.colorR - sr, t.colorG - sg, t.colorB - sb) / Math.sqrt(3);
  }

  let dot = 0;
  let normSrcSq = 0;
  let normDstSq = 0;
  for (let b = 0; b < blockCount * blockCount; b += 1) {
    const sMean = srcLumCnt[b]! > 0 ? srcLumSum[b]! / srcLumCnt[b]! : 0;
    const dMean = dstLumCnt[b]! > 0 ? dstLumSum[b]! / dstLumCnt[b]! : 0;
    dot += sMean * dMean;
    normSrcSq += sMean * sMean;
    normDstSq += dMean * dMean;
  }

  const denom = Math.sqrt(normSrcSq) * Math.sqrt(normDstSq);
  const coarseLuminanceCosineSimilarity = denom > 1e-8 ? Math.min(1, Math.max(0, dot / denom)) : 1;

  let highSaliencyDensityRatio = 0;
  if (hasMeaningfulSaliency && highSalPixels > 0) {
    const highDensity = highSalHits / highSalPixels;
    const lowDensity = lowSalPixels > 0 ? lowSalHits / lowSalPixels : 0;
    highSaliencyDensityRatio =
      lowDensity > 1e-6 ? highDensity / lowDensity : highDensity > 0 ? 2 : 0;
  }

  const highSaliencyShare =
    hasMeaningfulSaliency && validEntries.length > 0 ? highSalHits / validEntries.length : 0;

  const diagnosticsValid = invalidGeometryCount === 0 && nonFiniteGridCount === 0;
  const reportedCollisionCount =
    invalidGeometryCount > 0
      ? detectedCollisions > 0
        ? detectedCollisions
        : -1
      : detectedCollisions;

  return {
    requestedTargetCount,
    actualTargetCount: targets.length,
    rejectedCandidateCount,
    budgetLimitedByCollision: targets.length < requestedTargetCount,
    collisionCount: reportedCollisionCount,
    invalidGeometryCount,
    diagnosticsValid,
    outOfBoundsCount,
    coarseLuminanceCosineSimilarity,
    meanColorDelta: validEntries.length > 0 ? colorDeltaAccum / validEntries.length : 0,
    edgeAnchorShare: validEntries.length > 0 ? edgeAnchors / validEntries.length : 0,
    highSaliencyDensityRatio,
    highSaliencyShare,
    saliencyThresholdUsed,
  };
}
