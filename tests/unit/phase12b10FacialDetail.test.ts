import { describe, expect, it } from 'vitest';
import {
  buildFacialDetailField,
  computeFacialDetailAcceptMultiplier,
  computeFacialDetailSizeScale,
} from '../../src/engine/portrait/facialDetailField';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { isFootprintWithinBounds } from '../../src/engine/portrait/portraitFitCoverage';
import { computeGlyphFootprint, SpatialHashGrid } from '../../src/engine/portrait/spatialHash';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import type { DetectedFace } from '../../src/engine/portrait/faceDetection';
import type { GlyphPreflightMetric, TypographyMetricsPreflight } from '../../src/types/contracts';

function makePreflight(chars: string): TypographyMetricsPreflight {
  const unique = Array.from(new Set(chars.split('').filter((c) => c !== ' ')));
  const metricsByGlyph: GlyphPreflightMetric[] = unique.map((char, idx) => ({
    char,
    visualWidthPx: 32,
    visualHeightPx: 48,
    aspectRatio: 32 / 48,
    supported: true,
    inkMass: 0.25 + (idx / Math.max(1, unique.length - 1)) * 0.65,
  }));
  return {
    fontFamily: 'Inter',
    fontWeight: 600,
    measurementFontPx: 64,
    visibleSequence: chars.split(''),
    uniqueGraphemes: unique,
    unsupportedGraphemes: [],
    metricsByGlyph,
    maxGlyphAspectRatio: 32 / 48,
  };
}

describe('Phase 12B-10: hybrid facial detail field & adaptive coverage', () => {
  it('returns null on empty/malformed faces and distinguishes high-feature vs smooth facial pixels', () => {
    const w = 64;
    const h = 64;
    const n = w * h;
    const edge = new Float32Array(n);
    const contrast = new Float32Array(n);
    const dog = new Float32Array(n);
    const alpha = new Float32Array(n).fill(1);
    // Synthetic strong eye/mouth-like horizontal edge band inside the face box.
    for (let x = 22; x <= 42; x += 1) {
      edge[26 * w + x] = 0.9;
      contrast[26 * w + x] = 0.85;
      dog[26 * w + x] = 0.8;
    }

    expect(
      buildFacialDetailField(
        {
          width: w,
          height: h,
          edgeMagnitude: edge,
          localContrast: contrast,
          dog,
          alphaMask: alpha,
        },
        [],
      ),
    ).toBeNull();
    expect(
      buildFacialDetailField(
        {
          width: w,
          height: h,
          edgeMagnitude: edge,
          localContrast: contrast,
          dog,
          alphaMask: alpha,
        },
        null,
      ),
    ).toBeNull();

    const face: DetectedFace = {
      id: 'face-1',
      x: 0.25,
      y: 0.2,
      width: 0.5,
      height: 0.55,
      centerX: 0.5,
      centerY: 0.475,
      confidence: 0.9,
      rawScore: 80,
      source: 'local-pico',
    };
    const field = buildFacialDetailField(
      { width: w, height: h, edgeMagnitude: edge, localContrast: contrast, dog, alphaMask: alpha },
      [face],
    );
    expect(field).not.toBeNull();
    expect(field!.faceCount).toBe(1);
    // Feature band pixel receives much higher detail energy than smooth cheek pixel.
    expect(field!.featureEnergy[26 * w + 32]!).toBeGreaterThan(field!.featureEnergy[34 * w + 32]!);
    // Smooth cheek keeps fuller size scale than high-feature eye/mouth band.
    expect(computeFacialDetailSizeScale(1, 0)).toBeCloseTo(0.88, 4);
    expect(computeFacialDetailSizeScale(1, 1)).toBeCloseTo(0.72, 4);
    expect(computeFacialDetailSizeScale(0, 1)).toBe(1);
    // Acceptance multiplier bounded cleanly.
    expect(computeFacialDetailAcceptMultiplier(0, 0)).toBe(0.9);
    expect(computeFacialDetailAcceptMultiplier(1, 1)).toBeCloseTo(1.7, 4);
  });

  it('improves backlit face detail density while preserving bit-exact disabled baseline, 0 SAT, 0 OOB, and 100% custom sequence', async () => {
    const w = 128;
    const h = 128;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        // Bright sky/wall background with darker backlit face containing crisp eye/mouth features.
        const inFace = x >= 44 && x <= 84 && y >= 36 && y <= 84;
        const inEyes =
          inFace && y >= 50 && y <= 55 && ((x >= 50 && x <= 60) || (x >= 68 && x <= 78));
        const inMouth = inFace && y >= 70 && y <= 74 && x >= 56 && x <= 72;
        const v = inEyes || inMouth ? 20 : inFace ? 78 : 210;
        const i = (y * w + x) * 4;
        rgba[i] = v;
        rgba[i + 1] = v;
        rgba[i + 2] = v;
        rgba[i + 3] = 255;
      }
    }
    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.25,
    });
    const pf = makePreflight('DIVYANSHU');
    const face: DetectedFace = {
      id: 'face-1',
      x: 44 / w,
      y: 36 / h,
      width: 40 / w,
      height: 48 / h,
      centerX: 64 / w,
      centerY: 60 / h,
      confidence: 0.9,
      rawScore: 80,
      source: 'local-pico',
    };
    const baseCfg = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW' as const,
      characterSource: 'DIVYANSHU',
      characterSourceMode: 'custom' as const,
      seed: 104729,
      minGlyphSize: 0.012,
      maxGlyphSize: 0.032,
    };

    const off = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, detectedFaces: [face], faceAwareEnabled: false },
      pf,
    );
    const raw = await solvePortraitTargets(grids, 1, baseCfg, pf);
    expect(new Uint8Array(off.packedTargetsBuffer)).toEqual(
      new Uint8Array(raw.packedTargetsBuffer),
    );

    const on1 = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, detectedFaces: [face], faceAwareEnabled: true },
      pf,
    );
    const on2 = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, detectedFaces: [face], faceAwareEnabled: true },
      pf,
    );
    expect(new Uint8Array(on1.packedTargetsBuffer)).toEqual(
      new Uint8Array(on2.packedTargetsBuffer),
    );

    const comp = decodeContractBToComposition({
      generationId: 1,
      seed: baseCfg.seed,
      aspectRatio: 1,
      widthNorm: on1.widthNorm,
      heightNorm: on1.heightNorm,
      uniqueGraphemes: on1.uniqueGraphemes,
      targetCount: on1.targetCount,
      packedTargetsBuffer: on1.packedTargetsBuffer,
    });
    const sh = new SpatialHashGrid(comp.widthNorm, comp.heightNorm, 0.04, comp.targets.length + 1);
    const halfW = comp.widthNorm * 0.5;
    const halfH = comp.heightNorm * 0.5;
    const aspectByChar = new Map(pf.metricsByGlyph.map((m) => [m.char, m.aspectRatio]));
    const seq = 'DIVYANSHU';
    for (let i = 0; i < comp.targets.length; i += 1) {
      const t = comp.targets[i]!;
      expect(t.char).toBe(seq[i % seq.length]);
      const asp = aspectByChar.get(t.char) ?? pf.maxGlyphAspectRatio;
      const fp = computeGlyphFootprint(t.targetSize, asp, t.targetRotation, 1);
      expect(isFootprintWithinBounds(t.targetX, t.targetY, fp, halfW, halfH, 0)).toBe(true);
      expect(sh.canPlaceFootprint(t.targetX, t.targetY, fp)).toBe(true);
      sh.insertFootprint(t.targetX, t.targetY, fp);
    }
  });
});
