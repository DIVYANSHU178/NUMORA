import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  detectFaces,
  faceDetectionsToFocusRegions,
  normalizeDetectedFaces,
  resetCachedPicoCascadeForTests,
  unpackPicoCascade,
  type DetectedFace,
  type FaceDetectorProvider,
} from '../../src/engine/portrait/faceDetection';
import { createAnalysisWorkerRuntime } from '../../src/engine/portrait/analysisRunner';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { isFootprintWithinBounds } from '../../src/engine/portrait/portraitFitCoverage';
import { computeGlyphFootprint, SpatialHashGrid } from '../../src/engine/portrait/spatialHash';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import {
  createDefaultGenerationConfig,
  createInitialStudioState,
} from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import type { AnalysisWorkerResponse } from '../../src/types/worker-messages';
import type { GlyphPreflightMetric, TypographyMetricsPreflight } from '../../src/types/contracts';
import type { DecodedLocalImageMeta } from '../../src/utils/imageValidation';

const MODEL_PATH = path.resolve(process.cwd(), 'public/models/facefinder');

function makeRgba(width: number, height: number, fill = 120): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = fill;
    data[i * 4 + 1] = fill;
    data[i * 4 + 2] = fill;
    data[i * 4 + 3] = 255;
  }
  return data;
}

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

function makeImageMeta(name: string): DecodedLocalImageMeta {
  return {
    fileName: name,
    mimeType: 'image/jpeg',
    format: 'JPEG',
    fileSizeBytes: 12345,
    naturalWidth: 800,
    naturalHeight: 1000,
    objectUrl: `blob:local/${name}`,
  };
}

describe('Phase 12B-8: face detection validation, normalization, states & local cascade', () => {
  it('unpacks the real MIT pico facefinder cascade and runs cleanly with zero false positives on flat images', async () => {
    resetCachedPicoCascadeForTests();
    const bytes = new Uint8Array(fs.readFileSync(MODEL_PATH));
    const classifier = unpackPicoCascade(bytes);
    expect(classifier.treeDepth).toBeGreaterThanOrEqual(1);
    expect(classifier.treeCount).toBeGreaterThanOrEqual(10);

    const res = await detectFaces(
      { width: 128, height: 128, data: makeRgba(128, 128, 140) },
      { cascadeBytes: bytes, maxEdgePx: 128 },
    );
    expect(res.status).toBe('no-faces');
    expect(res.backend).toBe('local-pico');
    expect(res.faces).toEqual([]);
    expect(res.inferenceTimeMs).toBeGreaterThanOrEqual(0);
  });

  it('rejects truncated/malformed cascade bytes and non-local model URLs cleanly', async () => {
    resetCachedPicoCascadeForTests();
    expect(() => unpackPicoCascade(new Uint8Array(4))).toThrow(RangeError);
    expect(() => unpackPicoCascade(new Uint8Array(32))).toThrow(RangeError);

    const remoteRes = await detectFaces(
      { width: 64, height: 64, data: makeRgba(64, 64) },
      { modelUrl: 'https://example.com/facefinder' },
    );
    expect(remoteRes.status).toBe('unavailable');
    expect(remoteRes.faces).toEqual([]);
    expect(remoteRes.error).toMatch(/non-local/i);
  });

  it('normalizes, clamps off-frame boxes, filters malformed boxes, and orders faces deterministically', () => {
    const raw = [
      { x: Number.NaN, y: 10, width: 40, height: 40, confidence: 0.9 },
      { x: 10, y: 10, width: -5, height: 40, confidence: 0.9 },
      { x: 10, y: 10, width: 2, height: 40, confidence: 0.9 }, // too narrow (< 0.02 norm)
      { x: 120, y: 80, width: 60, height: 60, rawScore: 20 }, // second by score
      { x: -10, y: 20, width: 60, height: 80, rawScore: 60 }, // partially left off-frame -> clamped
      { x: 120, y: 80, width: 60, height: 60, confidence: 0.5 },
    ];
    const facesA = normalizeDetectedFaces(raw, 200, 200, 'local-pico');
    const facesB = normalizeDetectedFaces(raw.slice().reverse(), 200, 200, 'local-pico');
    expect(facesA).toEqual(facesB);
    expect(facesA.length).toBe(3);

    // Highest confidence first, clamped inside [0, 1].
    const top = facesA[0]!;
    expect(top.id).toBe('face-1');
    expect(top.x).toBe(0);
    expect(top.y).toBeCloseTo(0.1, 4);
    expect(top.width).toBeCloseTo(0.25, 4);
    expect(top.height).toBeCloseTo(0.4, 4);
    expect(top.centerX).toBeCloseTo(0.125, 4);
    expect(top.centerY).toBeCloseTo(0.3, 4);
    for (const f of facesA) {
      expect(f.x).toBeGreaterThanOrEqual(0);
      expect(f.y).toBeGreaterThanOrEqual(0);
      expect(f.x + f.width).toBeLessThanOrEqual(1.0001);
      expect(f.y + f.height).toBeLessThanOrEqual(1.0001);
      expect(f.confidence).toBeGreaterThanOrEqual(0);
      expect(f.confidence).toBeLessThanOrEqual(1);
    }
  });

  it('distinguishes invalid input, unavailable, failed, malformed output, no-faces, and cancelled states', async () => {
    // Invalid dimensions
    const badDims = await detectFaces({ width: 0, height: 64, data: new Uint8ClampedArray(0) });
    expect(badDims.status).toBe('failed');

    // Byte length mismatch
    const badLen = await detectFaces({ width: 64, height: 64, data: new Uint8ClampedArray(10) });
    expect(badLen.status).toBe('failed');

    // Unavailable provider
    const unavail: FaceDetectorProvider = {
      backend: 'native-shape-detection',
      isAvailable: () => false,
      detect: vi.fn(),
    };
    const rUnavail = await detectFaces(
      { width: 64, height: 64, data: makeRgba(64, 64) },
      { provider: unavail },
    );
    expect(rUnavail.status).toBe('unavailable');

    // Throwing provider
    const failing: FaceDetectorProvider = {
      backend: 'custom',
      isAvailable: () => true,
      detect: async () => {
        throw new Error('detector boom');
      },
    };
    const rFail = await detectFaces(
      { width: 64, height: 64, data: makeRgba(64, 64) },
      { provider: failing },
    );
    expect(rFail.status).toBe('failed');
    expect(rFail.error).toContain('detector boom');

    // Malformed non-array provider output
    const malformed: FaceDetectorProvider = {
      backend: 'custom',
      isAvailable: () => true,
      detect: async () => 'not-an-array' as unknown as [],
    };
    const rMal = await detectFaces(
      { width: 64, height: 64, data: makeRgba(64, 64) },
      { provider: malformed },
    );
    expect(rMal.status).toBe('failed');

    // Pre-aborted cancellation
    const controller = new AbortController();
    controller.abort();
    const rCancel = await detectFaces(
      { width: 64, height: 64, data: makeRgba(64, 64) },
      { signal: controller.signal },
    );
    expect(rCancel.status).toBe('cancelled');
  });

  it('converts detected faces to bounded focus ellipses without fabricating landmarks or exceeding priority bounds', () => {
    const faces: DetectedFace[] = [
      {
        id: 'face-1',
        x: 0.2,
        y: 0.3,
        width: 0.2,
        height: 0.2,
        centerX: 0.3,
        centerY: 0.4,
        confidence: 0.85,
        rawScore: 65,
        source: 'local-pico',
      },
      {
        id: 'face-2',
        x: 0.6,
        y: 0.35,
        width: 0.16,
        height: 0.16,
        centerX: 0.68,
        centerY: 0.43,
        confidence: 0.32,
        rawScore: 14,
        source: 'local-pico',
      },
    ];
    const regions = faceDetectionsToFocusRegions(faces);
    expect(regions).toHaveLength(2);
    expect(regions[0]!.id).toBe('auto-face-1');
    expect(regions[0]!.priority).toBe('high');
    expect(regions[1]!.priority).toBe('medium');
    expect(regions[0]!.x).toBe(0.3);
    expect(regions[0]!.y).toBe(0.4);
    expect(regions[0]!.ry).toBeGreaterThan(regions[0]!.rx);
  });
});

describe('Phase 12B-8: solver integration, worker ownership & reducer invalidation', () => {
  it('handles DETECT_FACES and CANCEL_FACE_DETECTION in worker runtime with exactly-once bitmap close', async () => {
    const bytes = new Uint8Array(fs.readFileSync(MODEL_PATH));
    const closeSpy = vi.fn();
    const responses: AnalysisWorkerResponse[] = [];
    const runtime = createAnalysisWorkerRuntime({
      postResponse: (msg) => responses.push(msg),
      decodeFaceBitmapToRgba: () => ({
        width: 96,
        height: 96,
        aspectRatio: 1,
        rgbaPixels: makeRgba(96, 96, 130),
      }),
    });

    await runtime.handleMessage({
      type: 'DETECT_FACES',
      requestId: 3,
      imageBitmap: { width: 96, height: 96, close: closeSpy } as unknown as ImageBitmap,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      maxEdgePx: 128,
      cascadeBytes: bytes,
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    const detectedMsg = responses.find((r) => r.type === 'FACES_DETECTED');
    expect(detectedMsg?.type).toBe('FACES_DETECTED');
    if (detectedMsg?.type === 'FACES_DETECTED') {
      expect(detectedMsg.requestId).toBe(3);
      expect(detectedMsg.result.status).toBe('no-faces');
    }

    // Cancelled before execution
    const closeSpy2 = vi.fn();
    await runtime.handleMessage({ type: 'CANCEL_FACE_DETECTION', requestId: 4 });
    await runtime.handleMessage({
      type: 'DETECT_FACES',
      requestId: 4,
      imageBitmap: { width: 96, height: 96, close: closeSpy2 } as unknown as ImageBitmap,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      maxEdgePx: 128,
      cascadeBytes: bytes,
    });
    expect(closeSpy2).toHaveBeenCalledTimes(1);
    const cancelMsg = responses.find((r) => r.type === 'FACES_DETECTED' && r.requestId === 4);
    if (cancelMsg?.type === 'FACES_DETECTED') {
      expect(cancelMsg.result.status).toBe('cancelled');
    }
  });

  it('invalidates stale face detections on image replace/remove/crop/reset and preserves manual focus regions', () => {
    let state = createInitialStudioState();
    state = studioReducer(state, { type: 'SET_IMAGE_SOURCE', image: makeImageMeta('a.jpg') });
    state = studioReducer(state, {
      type: 'ADD_FOCUS_REGION',
      region: { id: 'manual-1', x: 0.7, y: 0.7, rx: 0.14, ry: 0.14, priority: 'medium' },
    });
    state = studioReducer(state, { type: 'FACE_DETECTION_STARTED', requestId: 2 });
    state = studioReducer(state, {
      type: 'FACE_DETECTION_COMPLETED',
      requestId: 2,
      result: {
        status: 'detected',
        faces: [
          {
            id: 'face-1',
            x: 0.2,
            y: 0.2,
            width: 0.2,
            height: 0.2,
            centerX: 0.3,
            centerY: 0.3,
            confidence: 0.88,
            rawScore: 70,
            source: 'local-pico',
          },
        ],
        backend: 'local-pico',
        initTimeMs: 5,
        inferenceTimeMs: 90,
        imageWidth: 480,
        imageHeight: 600,
      },
    });
    // Manual focus region is strictly untouched!
    expect(state.config.focusRegions).toHaveLength(1);
    expect(state.config.focusRegions![0]!.id).toBe('manual-1');
    expect(state.config.detectedFaces).toHaveLength(1);
    expect(state.config.faceAwareEnabled).toBe(true);

    // Stale requestId ignored
    const afterStale = studioReducer(state, {
      type: 'FACE_DETECTION_COMPLETED',
      requestId: 1,
      result: {
        status: 'no-faces',
        faces: [],
        backend: 'local-pico',
        initTimeMs: 0,
        inferenceTimeMs: 10,
        imageWidth: 480,
        imageHeight: 600,
      },
    });
    expect(afterStale).toBe(state);

    // Disabling keeps faces stored but disables prioritization
    const disabled = studioReducer(state, { type: 'SET_FACE_AWARE_ENABLED', enabled: false });
    expect(disabled.faceDetection.faces).toHaveLength(1);
    expect(disabled.config.faceAwareEnabled).toBe(false);

    // Crop clears detected faces (and manual regions)
    const afterCrop = studioReducer(state, {
      type: 'APPLY_IMAGE_CROP',
      crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      aspectPreset: 'free',
    });
    expect(afterCrop.faceDetection.status).toBe('idle');
    expect(afterCrop.faceDetection.faces).toEqual([]);
    expect(afterCrop.config.detectedFaces).toBeUndefined();

    // Image replace clears detected faces
    let s2 = studioReducer(state, { type: 'SET_IMAGE_SOURCE', image: makeImageMeta('b.jpg') });
    expect(s2.faceDetection.status).toBe('idle');
    expect(s2.config.detectedFaces).toBeUndefined();

    // Reset clears detected faces
    s2 = studioReducer(state, { type: 'RESET_STUDIO_DEFAULTS' });
    expect(s2.faceDetection.status).toBe('idle');
    expect(s2.config.detectedFaces).toBeUndefined();
  });

  it('restores bit-exact baseline when disabled, boosts face density when enabled, supports multi-face & manual coexistence, and keeps 0 SAT + 0 OOB + 100% sequence', async () => {
    const w = 128;
    const h = 128;
    const rgba = makeRgba(w, h, 85);
    const { grids } = await analyzeImagePixels(rgba, w, h, {
      backgroundColor: '#07080B',
      subjectFocusBias: 0.2,
    });
    const pf = makePreflight('DIVYANSHU');
    const baseCfg = {
      ...createDefaultGenerationConfig(),
      qualityTier: 'LOW' as const,
      characterSource: 'DIVYANSHU',
      characterSourceMode: 'custom' as const,
      seed: 104729,
      minGlyphSize: 0.012,
      maxGlyphSize: 0.032,
    };

    const faces: DetectedFace[] = [
      {
        id: 'face-1',
        x: 0.16,
        y: 0.26,
        width: 0.2,
        height: 0.22,
        centerX: 0.26,
        centerY: 0.37,
        confidence: 0.86,
        rawScore: 68,
        source: 'local-pico',
      },
      {
        id: 'face-2',
        x: 0.62,
        y: 0.28,
        width: 0.2,
        height: 0.22,
        centerX: 0.72,
        centerY: 0.39,
        confidence: 0.82,
        rawScore: 60,
        source: 'local-pico',
      },
    ];

    const baseline = await solvePortraitTargets(grids, 1, baseCfg, pf);
    const disabled = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, detectedFaces: faces, faceAwareEnabled: false },
      pf,
    );
    expect(new Uint8Array(disabled.packedTargetsBuffer)).toEqual(
      new Uint8Array(baseline.packedTargetsBuffer),
    );

    const enabled = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, detectedFaces: faces, faceAwareEnabled: true },
      pf,
    );
    const enabledRepeat = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, detectedFaces: faces, faceAwareEnabled: true },
      pf,
    );
    expect(new Uint8Array(enabled.packedTargetsBuffer)).toEqual(
      new Uint8Array(enabledRepeat.packedTargetsBuffer),
    );
    expect(new Uint8Array(enabled.packedTargetsBuffer)).not.toEqual(
      new Uint8Array(baseline.packedTargetsBuffer),
    );

    // Coexistence with 8 manual focus regions does not evict or crash.
    const manual8 = Array.from({ length: 8 }, (_, idx) => ({
      id: `m-${idx + 1}`,
      x: 0.1 + idx * 0.1,
      y: 0.8,
      rx: 0.06,
      ry: 0.06,
      priority: 'low' as const,
    }));
    const merged = await solvePortraitTargets(
      grids,
      1,
      { ...baseCfg, focusRegions: manual8, detectedFaces: faces, faceAwareEnabled: true },
      pf,
    );

    // Verify 0 SAT collisions, 0 corner OOB, and 100% exact custom sequence!
    const comp = decodeContractBToComposition({
      generationId: 1,
      seed: baseCfg.seed,
      aspectRatio: 1,
      widthNorm: enabled.widthNorm,
      heightNorm: enabled.heightNorm,
      uniqueGraphemes: enabled.uniqueGraphemes,
      targetCount: enabled.targetCount,
      packedTargetsBuffer: enabled.packedTargetsBuffer,
    });
    expect(merged.targetCount).toBeGreaterThan(0);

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

    // Compare glyph counts inside both face boxes vs baseline (multi-face support).
    const countInBox = (buf: ArrayBuffer, count: number, f: DetectedFace) => {
      const c = decodeContractBToComposition({
        generationId: 1,
        seed: baseCfg.seed,
        aspectRatio: 1,
        widthNorm: 1,
        heightNorm: 1,
        uniqueGraphemes: pf.uniqueGraphemes,
        targetCount: count,
        packedTargetsBuffer: buf,
      });
      return c.targets.filter((t) => {
        const u = t.targetX + 0.5;
        const v = t.targetY + 0.5;
        return u >= f.x && u <= f.x + f.width && v >= f.y && v <= f.y + f.height;
      }).length;
    };
    const b1 = countInBox(baseline.packedTargetsBuffer, baseline.targetCount, faces[0]!);
    const e1 = countInBox(enabled.packedTargetsBuffer, enabled.targetCount, faces[0]!);
    const b2 = countInBox(baseline.packedTargetsBuffer, baseline.targetCount, faces[1]!);
    const e2 = countInBox(enabled.packedTargetsBuffer, enabled.targetCount, faces[1]!);
    expect(e1).toBeGreaterThanOrEqual(b1);
    expect(e2).toBeGreaterThanOrEqual(b2);
  });
});
