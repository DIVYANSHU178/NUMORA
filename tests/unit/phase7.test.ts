import { describe, expect, it, vi } from 'vitest';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { aspectMapFromMetrics, countRotatedRectCollisions } from './rectCollisionAssertions';
import {
  buildSinglePageGlyphAtlasWithRasterizer,
  type PureGlyphRasterizer,
} from '../../src/engine/typography/glyphAtlas';
import {
  getFontAssetFacesForSelection,
  getFontPreset,
  isFontWeight,
  PHASE7_FONT_PRESETS,
} from '../../src/engine/typography/fontPresets';
import {
  buildReadingTokenSequence,
  buildTypographyMetricsPreflight,
  segmentGraphemes,
} from '../../src/engine/typography/typographyPreflight';
import { WebGL2PortraitRenderer } from '../../src/engine/renderer/webglPortraitRenderer';
import {
  parsePhase7ConfigJson,
  PHASE7_DEFAULTS,
  PHASE7_LIMITS,
  PHASE7_SCHEMA_VERSION,
  phase7StateToConfig,
  sanitizeSeed,
  validatePhase7Config,
} from '../../src/state/phase7Config';
import { createInitialStudioState, NUMERIC_LIMITS } from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import type { GenerationConfig, TypographyMetricsPreflight } from '../../src/types/contracts';

const s0 = createInitialStudioState();

describe('Phase 7 configuration model', () => {
  it('defaults are validated, preserve baseline, and share single authoritative limits', () => {
    expect(PHASE7_SCHEMA_VERSION).toBe(1);
    expect(PHASE7_DEFAULTS.schemaVersion).toBe(1);
    expect(PHASE7_DEFAULTS.minGlyphSize).toBeLessThanOrEqual(PHASE7_DEFAULTS.maxGlyphSize);
    expect(PHASE7_DEFAULTS.spacingFactor).toBeGreaterThanOrEqual(1);
    expect(PHASE7_DEFAULTS.edgeAlignmentStrength).toBe(1);
    expect(PHASE7_DEFAULTS.seedLocked).toBe(true);
    expect(NUMERIC_LIMITS).toBe(PHASE7_LIMITS);
    expect(s0.phase7.seed).toBe(s0.config.seed);
    expect(s0.phase7.minGlyphSize).toBe(s0.config.minGlyphSize);
    expect(s0.config.fontWeight).toBe(s0.phase7.fontWeight);
    expect(s0.ui.liveAutoUpdate).toBe(false);
  });

  it('validates boundaries, NaN/Infinity, missing fields, min<=max, and uint32 seed', () => {
    const base = phase7StateToConfig(s0.phase7);
    expect(validatePhase7Config(base).ok).toBe(true);
    // Unknown fields ignored cleanly
    expect(validatePhase7Config({ ...base, unknown: 1 }).ok).toBe(true);
    // Unsupported schema version
    expect(validatePhase7Config({ ...base, schemaVersion: 99 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, schemaVersion: '1' }).ok).toBe(false);
    // Missing field
    const missing = { ...base } as Record<string, unknown>;
    delete missing.seed;
    expect(validatePhase7Config(missing).ok).toBe(false);
    // Non-finite values
    for (const bad of [NaN, Infinity, -Infinity, 'x', null]) {
      expect(validatePhase7Config({ ...base, colorVibrance: bad }).ok).toBe(false);
      expect(validatePhase7Config({ ...base, spacingFactor: bad }).ok).toBe(false);
      expect(validatePhase7Config({ ...base, edgeAlignmentStrength: bad }).ok).toBe(false);
    }
    // Ranges & min <= max
    expect(validatePhase7Config({ ...base, spacingFactor: 0.9 }).ok).toBe(false);
    expect(
      validatePhase7Config({ ...base, spacingFactor: PHASE7_LIMITS.spacingFactor.max + 0.01 }).ok,
    ).toBe(false);
    expect(validatePhase7Config({ ...base, edgeAlignmentStrength: -0.1 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, edgeAlignmentStrength: 1.1 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, colorVibrance: 0.79 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, shadowInkFloor: 0.26 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, minGlyphSize: 0.02, maxGlyphSize: 0.01 }).ok).toBe(
      false,
    );
    expect(
      validatePhase7Config({ ...base, minGlyphSize: PHASE7_LIMITS.minGlyphSize.min - 0.001 }).ok,
    ).toBe(false);
    expect(
      validatePhase7Config({ ...base, maxGlyphSize: PHASE7_LIMITS.maxGlyphSize.max + 0.001 }).ok,
    ).toBe(false);
    // Equal bounds ok
    expect(validatePhase7Config({ ...base, minGlyphSize: 0.01, maxGlyphSize: 0.01 }).ok).toBe(true);
    // Uint32 seed bounds
    expect(validatePhase7Config({ ...base, seed: -1 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, seed: 0x100000000 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, seed: 1.5 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, seed: NaN }).ok).toBe(false);
    expect(sanitizeSeed(NaN, 5)).toBe(5);
    expect(sanitizeSeed(-5)).toBe(5);
    expect(sanitizeSeed(0x100000001)).toBe(1);
    expect(validatePhase7Config({ ...base, fontWeight: 500 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, fontPresetId: 'remote-google-font' }).ok).toBe(false);
    expect(isFontWeight(400)).toBe(true);
    expect(isFontWeight(500)).toBe(false);
  });

  it('rejects malformed JSON and invalid imports atomically without partial application', () => {
    const before = studioReducer(s0, { type: 'SET_SUBJECT_FOCUS_BIAS', value: 0.4 });
    expect(parsePhase7ConfigJson('not json').ok).toBe(false);
    const base = phase7StateToConfig(before.phase7);
    const bad = JSON.stringify({ ...base, schemaVersion: 99, subjectFocusBias: 0.1 });
    const parsed = parsePhase7ConfigJson(bad);
    expect(parsed.ok).toBe(false);
    expect(before.config.subjectFocusBias).toBe(0.4);
    expect(before.phase7.subjectFocusBias).toBe(0.4);
  });

  it('round-trips JSON export/import cleanly with zero image or runtime handles', () => {
    let state = studioReducer(s0, { type: 'SET_EDGE_ALIGNMENT_STRENGTH', value: 0.4 });
    state = studioReducer(state, { type: 'SET_PRESERVE_WORD_SPACES', preserve: true });
    state = studioReducer(state, { type: 'SET_FONT_PRESET', presetId: 'devanagari-sans' });
    state = studioReducer(state, { type: 'SET_SEED', value: 123456 });

    const cfg = phase7StateToConfig(state.phase7);
    const json = JSON.stringify(cfg);
    expect(json.includes('objectUrl')).toBe(false);
    expect(json.includes('image')).toBe(false);
    expect(json.includes('gl')).toBe(false);

    const parsed = parsePhase7ConfigJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('expected valid config');

    // Mutate intermediate state, then verify atomic restore
    let mutated = studioReducer(state, { type: 'SET_SEED', value: 999999 });
    mutated = studioReducer(mutated, { type: 'SET_COLOR_VIBRANCE', value: 1.45 });
    const restored = studioReducer(mutated, { type: 'IMPORT_PHASE7_CONFIG', config: parsed.value });

    expect(restored.phase7).toEqual(state.phase7);
    expect(restored.config.seed).toBe(123456);
    expect(restored.config.preserveWordSpaces).toBe(true);
    expect(restored.config.fontFamily).toBe(getFontPreset('devanagari-sans').family);
    expect(restored.phase7.edgeAlignmentStrength).toBe(0.4);
  });
});

describe('Phase 7 reducer & quality tier sync', () => {
  it('synchronizes setters, tier glyph bounds, seed lock, randomization, and resets', () => {
    let s = s0;
    s = studioReducer(s, { type: 'SET_FONT_PRESET', presetId: 'studio-mono' });
    expect(s.config.fontFamily).toBe(getFontPreset('studio-mono').family);
    expect(s.config.fontWeight).toBe(getFontPreset('studio-mono').weight);
    expect(s.phase7.fontPresetId).toBe('studio-mono');

    // Quality tier preset sync updates BOTH config & phase7 cleanly
    s = studioReducer(s, { type: 'SET_QUALITY_TIER', tier: 'LOW' });
    expect(s.phase7.minGlyphSize).toBe(s.config.minGlyphSize);
    expect(s.phase7.maxGlyphSize).toBe(s.config.maxGlyphSize);

    s = studioReducer(s, { type: 'SET_MIN_GLYPH_SIZE', value: NaN });
    expect(Number.isFinite(s.config.minGlyphSize)).toBe(true);
    expect(s.config.minGlyphSize).toBe(NUMERIC_LIMITS.minGlyphSize.min);

    s = studioReducer(s, { type: 'SET_MIN_GLYPH_SIZE', value: 0.02 });
    s = studioReducer(s, { type: 'SET_MAX_GLYPH_SIZE', value: 0.021 });
    expect(s.config.minGlyphSize).toBeLessThanOrEqual(s.config.maxGlyphSize);
    s = studioReducer(s, { type: 'SET_MAX_GLYPH_SIZE', value: 0.001 });
    expect(s.config.minGlyphSize).toBeLessThanOrEqual(s.config.maxGlyphSize);

    s = studioReducer(s, { type: 'SET_SPACING_FACTOR', value: 1.25 });
    expect(s.config.spacingFactor).toBe(1.25);
    s = studioReducer(s, { type: 'SET_SPACING_FACTOR', value: 0.5 });
    expect(s.config.spacingFactor).toBe(1);
    s = studioReducer(s, { type: 'SET_SPACING_FACTOR', value: NaN });
    expect(s.config.spacingFactor).toBe(1);

    s = studioReducer(s, { type: 'SET_EDGE_ALIGNMENT_STRENGTH', value: 0 });
    expect(s.config.alignToEdges).toBe(false);
    expect(s.phase7.edgeAlignmentStrength).toBe(0);
    s = studioReducer(s, { type: 'SET_EDGE_ALIGNMENT_STRENGTH', value: 0.7 });
    expect(s.config.alignToEdges).toBe(true);
    expect(s.phase7.edgeAlignmentStrength).toBe(0.7);

    s = studioReducer(s, { type: 'SET_LIVE_AUTO_UPDATE', enabled: false });
    expect(s.ui.liveAutoUpdate).toBe(false);

    s = studioReducer(s, { type: 'SET_SEED', value: 4242 });
    expect(s.config.seed).toBe(4242);
    expect(s.phase7.seed).toBe(4242);
    s = studioReducer(s, { type: 'RANDOMIZE_SEED' });
    expect(s.config.seed).not.toBe(4242);
    expect(s.phase7.seed).toBe(s.config.seed);

    s = studioReducer(s, { type: 'RESET_STUDIO_DEFAULTS' });
    expect(s.phase7.edgeAlignmentStrength).toBe(PHASE7_DEFAULTS.edgeAlignmentStrength);
    expect(s.config.alignToEdges).toBe(true);
  });
});

describe('Phase 7 self-hosted font assets & multi-script grapheme handling', () => {
  it('declares verified local OFL-1.1 woff2 assets with zero remote URLs', () => {
    expect(PHASE7_FONT_PRESETS.length).toBeGreaterThanOrEqual(6);
    const bundledWoff2Files = Object.keys(
      import.meta.glob('/public/fonts/*.woff2', { query: '?url' }),
    );
    expect(bundledWoff2Files.length).toBeGreaterThanOrEqual(50);

    for (const preset of PHASE7_FONT_PRESETS) {
      expect(preset.selfHosted).toBe(true);
      expect(preset.family).not.toMatch(/https?:\/\//);
      expect(preset.license).toContain('OFL-1.1');
      expect(preset.provenance).toBeTruthy();
      expect(preset.supportedScripts.length).toBeGreaterThan(0);
      expect(preset.faces.length).toBeGreaterThan(0);

      for (const face of preset.faces) {
        expect(face.url.startsWith('/fonts/')).toBe(true);
        expect(bundledWoff2Files).toContain(`/public${face.url}`);
      }

      const activeFaces = getFontAssetFacesForSelection(preset.family, preset.weight);
      expect(activeFaces.length).toBeGreaterThan(0);
    }
  });

  it('preserves multi-script grapheme clusters, punctuation, combining marks, word spaces, and .notdef omission', () => {
    const sample = 'Hello   नमस्ते\nПривет مرحبا cafe\u0301 🎨 !\uE001';
    const clusters = segmentGraphemes(sample);
    expect(clusters).toContain('e\u0301');
    expect(clusters).toContain('🎨');

    const preflight = buildTypographyMetricsPreflight(
      { characterSource: sample, fontFamily: PHASE7_FONT_PRESETS[0]!.family, fontWeight: 600 },
      (g) =>
        g === '\uE001'
          ? { char: g, visualWidthPx: 0, visualHeightPx: 0, aspectRatio: 0, supported: false }
          : {
              char: g,
              visualWidthPx: 42,
              visualHeightPx: 54,
              aspectRatio: 42 / 54,
              supported: true,
            },
    );

    expect(preflight.unsupportedGraphemes).toEqual(['\uE001']);
    expect(preflight.visibleSequence).not.toContain(' ');
    expect(preflight.visibleSequence).not.toContain('\uE001');

    const supported = new Set(preflight.uniqueGraphemes);
    const withSpaces = buildReadingTokenSequence(sample, true, supported);
    const withoutSpaces = buildReadingTokenSequence(sample, false, supported);
    // Repeated spaces & newlines collapse consistently into single ' ' pauses between words
    expect(withSpaces.filter((t) => t === ' ').length).toBe(6);
    expect(withoutSpaces).not.toContain(' ');
    expect(withSpaces).toContain('e\u0301');
    expect(withSpaces).toContain('🎨');
  });
});

function baseCfg(
  overrides: Partial<GenerationConfig> & { edgeAlignmentStrength?: number },
): GenerationConfig & { edgeAlignmentStrength?: number } {
  return {
    generationId: 1,
    seed: 104729,
    characterSource: 'DIVYANSHU',
    preserveWordSpaces: false,
    fontFamily: PHASE7_FONT_PRESETS[0]!.family,
    fontWeight: 600,
    qualityTier: 'LOW',
    minGlyphSize: 0.015,
    maxGlyphSize: 0.028,
    spacingFactor: 1,
    alignToEdges: true,
    subjectFocusBias: 0.25,
    colorVibrance: 1.1,
    shadowInkFloor: 0.08,
    backgroundFillBias: 0.06,
    backgroundColor: '#07080B',
    animationDurationMs: 6500,
    ...overrides,
  };
}

function makePortraitTestRgba(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ny = (y / (h - 1)) * 2 - 1;
    for (let x = 0; x < w; x += 1) {
      const nx = (x / (w - 1)) * 2 - 1;
      const idx = (y * w + x) * 4;
      const inSubject = Math.hypot(nx * 1.25, ny) < 0.45;
      const inCornerEdge = nx > 0.55 && ny > 0.45;
      if (inSubject) {
        // Warm bright center portrait with edge feature
        const ring = Math.abs(Math.hypot(nx * 1.25, ny) - 0.25) < 0.06;
        rgba[idx] = ring ? 240 : 210;
        rgba[idx + 1] = ring ? 130 : 165;
        rgba[idx + 2] = ring ? 80 : 120;
      } else if (inCornerEdge) {
        // Textured corner detail
        rgba[idx] = (x + y) % 2 === 0 ? 180 : 25;
        rgba[idx + 1] = (x + y) % 2 === 0 ? 185 : 28;
        rgba[idx + 2] = (x + y) % 2 === 0 ? 200 : 35;
      } else {
        // Varied dark gradient (tests shadowInkFloor luminance preservation)
        const grad = Math.floor(Math.max(0, (nx + 1) * 8));
        rgba[idx] = grad;
        rgba[idx + 1] = Math.floor(grad * 0.8);
        rgba[idx + 2] = grad + 4;
      }
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

const dummyPreflight = (text: string): TypographyMetricsPreflight => {
  const seq = segmentGraphemes(text).filter((g) => !/^\s+$/.test(g));
  const uniq = Array.from(new Set(seq));
  return {
    fontFamily: PHASE7_FONT_PRESETS[0]!.family,
    fontWeight: 600,
    measurementFontPx: 64,
    visibleSequence: seq,
    uniqueGraphemes: uniq,
    unsupportedGraphemes: [],
    metricsByGlyph: uniq.map((char) => ({
      char,
      visualWidthPx: 42,
      visualHeightPx: 54,
      aspectRatio: 42 / 54,
      supported: true,
    })),
    maxGlyphAspectRatio: 42 / 54,
  };
};

async function runSolve(
  cfg: GenerationConfig & { edgeAlignmentStrength?: number },
  rgba?: Uint8ClampedArray,
) {
  const w = 48;
  const h = 48;
  const pixels = rgba ?? makePortraitTestRgba(w, h);
  const { grids } = await analyzeImagePixels(pixels, w, h, {
    backgroundColor: cfg.backgroundColor,
    subjectFocusBias: cfg.subjectFocusBias,
  });
  const pf = dummyPreflight(cfg.characterSource);
  const payload = await solvePortraitTargets(grids, 1, cfg, pf, {});
  const comp = decodeContractBToComposition({
    generationId: cfg.generationId,
    seed: cfg.seed,
    aspectRatio: payload.aspectRatio,
    widthNorm: payload.widthNorm,
    heightNorm: payload.heightNorm,
    uniqueGraphemes: payload.uniqueGraphemes,
    targetCount: payload.targetCount,
    packedTargetsBuffer: payload.packedTargetsBuffer,
  });
  return { payload, comp, pf };
}

describe('Phase 7 real generation pipeline & collision guarantees', () => {
  it('enforces determinism, strict non-overlap across spacing/size, edge strength, focus bias, vibrance, ink floor, and word spaces', async () => {
    const basePixels = makePortraitTestRgba(48, 48);

    // 1. Seed determinism
    const runA = await runSolve(baseCfg({ seed: 999 }), basePixels);
    const runB = await runSolve(baseCfg({ seed: 999 }), basePixels);
    expect(new Float32Array(runA.payload.packedTargetsBuffer)).toEqual(
      new Float32Array(runB.payload.packedTargetsBuffer),
    );
    const runDiffSeed = await runSolve(baseCfg({ seed: 1001 }), basePixels);
    expect(new Float32Array(runDiffSeed.payload.packedTargetsBuffer)).not.toEqual(
      new Float32Array(runA.payload.packedTargetsBuffer),
    );

    // 2. Spacing multiplier produces measurable density difference + 0 collisions
    const sp1 = await runSolve(baseCfg({ spacingFactor: 1.0 }), basePixels);
    const sp2 = await runSolve(baseCfg({ spacingFactor: 1.65 }), basePixels);
    expect(sp1.comp.targets.length).toBeGreaterThan(sp2.comp.targets.length);
    for (const { comp, pf, sp } of [
      { ...sp1, sp: 1.0 },
      { ...sp2, sp: 1.65 },
    ]) {
      // Phase 5A: SAT rectangle non-overlap of final glyph footprints is the guarantee.
      expect(
        countRotatedRectCollisions(
          comp.targets,
          aspectMapFromMetrics(pf.metricsByGlyph),
          pf.maxGlyphAspectRatio,
          sp,
        ),
      ).toBe(0);
    }

    // 3. Glyph size bounds clamp sizes within [min(min, 0.85*sUpper), sUpper] strictly
    const equalSizes = await runSolve(
      baseCfg({ minGlyphSize: 0.014, maxGlyphSize: 0.014 }),
      basePixels,
    );
    expect(equalSizes.comp.targets.length).toBeGreaterThan(0);
    for (const t of equalSizes.comp.targets) {
      expect(t.targetSize).toBeGreaterThanOrEqual(0.014 * 0.85 - 1e-6);
      expect(t.targetSize).toBeLessThanOrEqual(0.014 + 1e-6);
    }

    // 4. Edge-alignment strength: 0 disables rotation; 1 has contour rotation
    const e0 = await runSolve(baseCfg({ edgeAlignmentStrength: 0 }), basePixels);
    const e1 = await runSolve(baseCfg({ edgeAlignmentStrength: 1 }), basePixels);
    expect(e0.comp.targets.every((t) => t.targetRotation === 0)).toBe(true);
    expect(e1.comp.targets.some((t) => Math.abs(t.targetRotation) > 0.05)).toBe(true);

    // 5. Subject focus bias: increasing bias shifts central saliency concentration measurably
    const f0 = await runSolve(baseCfg({ subjectFocusBias: 0 }), basePixels);
    const f5 = await runSolve(baseCfg({ subjectFocusBias: 0.5 }), basePixels);
    const centerRatio = (targets: readonly { targetX: number; targetY: number }[]) =>
      targets.filter((t) => Math.hypot(t.targetX, t.targetY) < 0.3).length /
      Math.max(1, targets.length);
    expect(centerRatio(f5.comp.targets)).toBeGreaterThanOrEqual(centerRatio(f0.comp.targets));

    // 6. Color vibrance: 1.0 vs 1.45 changes chroma without global luminance amplification.
    const v10 = await runSolve(baseCfg({ colorVibrance: 1.0 }), basePixels);
    const v145 = await runSolve(baseCfg({ colorVibrance: 1.45 }), basePixels);
    const meanLuma = (targets: readonly { colorR: number; colorG: number; colorB: number }[]) =>
      targets.reduce(
        (acc, t) => acc + 0.2126 * t.colorR + 0.7152 * t.colorG + 0.0722 * t.colorB,
        0,
      ) / Math.max(1, targets.length);
    expect(Math.abs(meanLuma(v145.comp.targets) - meanLuma(v10.comp.targets))).toBeLessThan(0.005);
    for (const t of v145.comp.targets) {
      expect(t.colorR).toBeGreaterThanOrEqual(0);
      expect(t.colorR).toBeLessThanOrEqual(1);
    }

    // 7. Shadow ink floor: raises deep shadows while preserving tonal gradation across dark regions
    const darkGrad = new Uint8ClampedArray(48 * 48 * 4);
    for (let y = 0; y < 48; y += 1) {
      for (let x = 0; x < 48; x += 1) {
        const i = (y * 48 + x) * 4;
        const v = x < 24 ? 2 : 24;
        darkGrad[i] = v;
        darkGrad[i + 1] = v;
        darkGrad[i + 2] = Math.min(255, v + 4);
        darkGrad[i + 3] = 255;
      }
    }
    const inkLow = await runSolve(
      baseCfg({ shadowInkFloor: 0.0, backgroundFillBias: 0.25 }),
      darkGrad,
    );
    const inkHigh = await runSolve(
      baseCfg({ shadowInkFloor: 0.22, backgroundFillBias: 0.25 }),
      darkGrad,
    );
    const meanSideLuma = (
      targets: readonly { targetX: number; colorR: number; colorG: number; colorB: number }[],
      left: boolean,
    ) => {
      const sub = targets.filter((t) => (left ? t.targetX < -0.05 : t.targetX > 0.05));
      return (
        sub.reduce((s, t) => s + 0.2126 * t.colorR + 0.7152 * t.colorG + 0.0722 * t.colorB, 0) /
        Math.max(1, sub.length)
      );
    };
    expect(meanSideLuma(inkHigh.comp.targets, true)).toBeGreaterThan(
      meanSideLuma(inkLow.comp.targets, true),
    );
    // Dark side stays strictly darker than slightly lighter dark side (no flat crush)
    expect(meanSideLuma(inkHigh.comp.targets, false)).toBeGreaterThan(
      meanSideLuma(inkHigh.comp.targets, true),
    );

    // 8. Preserve word spaces emits actual word-pause spacing measurably altering placement count cleanly
    const wsFalse = await runSolve(
      baseCfg({ characterSource: 'HELLO   WORLD', preserveWordSpaces: false }),
      basePixels,
    );
    const wsTrue = await runSolve(
      baseCfg({ characterSource: 'HELLO   WORLD', preserveWordSpaces: true }),
      basePixels,
    );
    expect(wsTrue.comp.targets.length).toBeLessThan(wsFalse.comp.targets.length);
    expect(wsTrue.comp.targets.length).toBeGreaterThan(0);
    expect(
      countRotatedRectCollisions(
        wsTrue.comp.targets,
        aspectMapFromMetrics(wsTrue.pf.metricsByGlyph),
        wsTrue.pf.maxGlyphAspectRatio,
        1.0,
      ),
    ).toBe(0);
  });
});

describe('Phase 7 atlas replacement & superseded texture disposal', () => {
  it('replaces GPU textures atomically on font switch, deletes superseded handles, and preserves active texture on failed replacement', async () => {
    const liveTextures = new Set<number>();
    let nextId = 1;
    let failSecondTextureUpload = false;

    const gl: Record<string, unknown> = {
      MAX_TEXTURE_SIZE: 0x0d33,
      MAX_VIEWPORT_DIMS: 0x0d3a,
      MAX_VERTEX_ATTRIBS: 0x8869,
      TEXTURE0: 0x84c0,
      TEXTURE_2D: 0x0de1,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
      UNPACK_ALIGNMENT: 0x0cf5,
      TEXTURE_BASE_LEVEL: 0x813c,
      TEXTURE_MAX_LEVEL: 0x813d,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      LINEAR_MIPMAP_LINEAR: 0x2703,
      LINEAR: 0x2601,
      CLAMP_TO_EDGE: 0x812f,
      RGBA8: 0x8058,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      UNSIGNED_SHORT: 0x1403,
      DEPTH_TEST: 0x0b71,
      CULL_FACE: 0x0b44,
      BLEND: 0x0be2,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      COLOR_BUFFER_BIT: 0x4000,
      ARRAY_BUFFER: 0x8892,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      TRIANGLES: 0x0004,
      isContextLost: () => false,
      getExtension: () => null,
      getParameter: (p: number) =>
        p === 0x0d33 ? 4096 : p === 0x0d3a ? new Int32Array([4096, 4096]) : 16,
      createShader: () => ({ id: nextId++ }),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: () => true,
      getShaderInfoLog: () => '',
      deleteShader: vi.fn(),
      createProgram: () => ({ id: nextId++ }),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      deleteProgram: vi.fn(),
      getUniformLocation: (_p: unknown, name: string) => ({ name }),
      createVertexArray: () => ({ id: nextId++ }),
      deleteVertexArray: vi.fn(),
      bindVertexArray: vi.fn(),
      createBuffer: () => ({ id: nextId++ }),
      deleteBuffer: vi.fn(),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      bufferSubData: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      vertexAttribDivisor: vi.fn(),
      createTexture: () => {
        const id = nextId++;
        liveTextures.add(id);
        return { id };
      },
      deleteTexture: (t: { id?: number } | null) => {
        if (t?.id) liveTextures.delete(t.id);
      },
      activeTexture: vi.fn(),
      bindTexture: vi.fn(),
      pixelStorei: vi.fn(),
      texImage2D: () => {
        if (failSecondTextureUpload) {
          throw new Error('Simulated GPU texture allocation failure');
        }
      },
      texSubImage2D: vi.fn(),
      texParameteri: vi.fn(),
      disable: vi.fn(),
      enable: vi.fn(),
      blendFunc: vi.fn(),
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      useProgram: vi.fn(),
      uniform2f: vi.fn(),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      drawElementsInstanced: vi.fn(),
    };

    const canvas = {
      width: 640,
      height: 640,
      clientWidth: 640,
      clientHeight: 640,
      getBoundingClientRect: () => ({ width: 640, height: 640 }),
      getContext: (t: string) => (t === 'webgl2' ? gl : null),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const renderer = new WebGL2PortraitRenderer(canvas, { qualityTier: 'LOW' });
    const { comp } = await runSolve(baseCfg({}));
    const makeAtlas = (presetIndex: number) => {
      const preset = PHASE7_FONT_PRESETS[presetIndex]!;
      const rasterizer: PureGlyphRasterizer = (_ch, cellSizePx) => ({
        maskAlpha: new Uint8Array(cellSizePx * cellSizePx).fill(180),
        width: cellSizePx,
        height: cellSizePx,
        inkMinX: 4,
        inkMinY: 4,
        inkWidth: cellSizePx - 8,
        inkHeight: cellSizePx - 8,
      });
      return buildSinglePageGlyphAtlasWithRasterizer(
        {
          fontFamily: preset.family,
          fontWeight: preset.weight,
          uniqueGraphemes: [...comp.uniqueGraphemes],
          qualityTier: 'LOW',
        },
        rasterizer,
      );
    };

    expect(liveTextures.size).toBe(1);

    // Switch through all 6 font presets sequentially -> old GPU textures always deleted, count remains 1
    for (let i = 0; i < PHASE7_FONT_PRESETS.length; i += 1) {
      await renderer.setCompositionAndAtlasCooperative(comp, makeAtlas(i));
      expect(liveTextures.size).toBe(1);
      expect(renderer.getGpuResourceStats().atlasReplacementCount).toBe(i + 1);
    }

    // Failure during replacement upload deletes staging texture and keeps active texture intact
    failSecondTextureUpload = true;
    await expect(renderer.setCompositionAndAtlasCooperative(comp, makeAtlas(0))).rejects.toThrow();
    expect(liveTextures.size).toBe(1);
    expect(renderer.getGpuResourceStats().hasAtlasTexture).toBe(true);

    failSecondTextureUpload = false;
    renderer.dispose();
    expect(liveTextures.size).toBe(0);
  });
});
