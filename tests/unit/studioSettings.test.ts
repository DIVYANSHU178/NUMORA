import { describe, expect, it } from 'vitest';
import {
  countUnicodeGraphemes,
  createInitialStudioState,
  MAX_CHARACTER_SOURCE_LENGTH,
  validateCharacterSource,
} from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  DEFAULT_BACKGROUND_COLOR,
  DEFAULT_SPACING_FACTOR,
  MIN_SPACING_FACTOR,
  QUALITY_TIERS,
} from '../../src/types/contracts';

describe('Phase 2 studio settings and reducer state transitions', () => {
  it('initializes canonical GenerationConfig defaults cleanly separated from UI state', () => {
    const initial = createInitialStudioState();
    expect(initial.config.characterSource).toBe('DIVYANSHU');
    expect(initial.config.qualityTier).toBe('HIGH');
    expect(initial.config.spacingFactor).toBe(DEFAULT_SPACING_FACTOR);
    expect(initial.config.backgroundColor).toBe(DEFAULT_BACKGROUND_COLOR);
    expect(initial.config.animationDurationMs).toBe(CANONICAL_ANIMATION_DURATION_MS);
    expect(initial.engine).toEqual({
      portraitEngineAvailable: true,
      animationEngineAvailable: true,
      exportEngineAvailable: true,
    });
  });

  it('supports character presets and Unicode-safe grapheme validation', () => {
    let state = createInitialStudioState();
    state = studioReducer(state, { type: 'SET_CHARACTER_SOURCE_MODE', mode: 'numbers' });
    expect(state.config.characterSource).toBe('0123456789');

    state = studioReducer(state, { type: 'SET_CHARACTER_SOURCE_MODE', mode: 'words' });
    expect(state.config.characterSource).toBe('NUMORA PORTRAIT LIGHT');

    const unicodeSample = 'NUMORA 🎨 देवनागरी';
    expect(countUnicodeGraphemes(unicodeSample)).toBeGreaterThan(10);
    expect(validateCharacterSource(unicodeSample, true).valid).toBe(true);
    expect(validateCharacterSource('   ', true).valid).toBe(false);
    expect(validateCharacterSource('A'.repeat(MAX_CHARACTER_SOURCE_LENGTH + 1), false).valid).toBe(
      false,
    );
  });

  it('enforces minGlyphSize <= maxGlyphSize and strict spacingFactor >= 1.0', () => {
    let state = createInitialStudioState();

    // Raising minGlyphSize above maxGlyphSize raises maxGlyphSize cleanly
    state = studioReducer(state, { type: 'SET_MAX_GLYPH_SIZE', value: 0.015 });
    state = studioReducer(state, { type: 'SET_MIN_GLYPH_SIZE', value: 0.024 });
    expect(state.config.minGlyphSize).toBeLessThanOrEqual(state.config.maxGlyphSize);
    expect(state.config.maxGlyphSize).toBe(0.024);

    // Lowering maxGlyphSize below minGlyphSize lowers minGlyphSize cleanly
    state = studioReducer(state, { type: 'SET_MAX_GLYPH_SIZE', value: 0.01 });
    expect(state.config.minGlyphSize).toBe(0.01);
    expect(state.config.maxGlyphSize).toBe(0.01);

    // spacingFactor cannot drop below MIN_SPACING_FACTOR (1.0)
    state = studioReducer(state, { type: 'SET_SPACING_FACTOR', value: 0.4 });
    expect(state.config.spacingFactor).toBe(MIN_SPACING_FACTOR);
  });

  it('supports all four quality tiers, color clamping, and honest Phase 2 generation gating', () => {
    let state = createInitialStudioState();

    for (const tier of QUALITY_TIERS) {
      state = studioReducer(state, { type: 'SET_QUALITY_TIER', tier });
      expect(state.config.qualityTier).toBe(tier);
    }

    state = studioReducer(state, { type: 'SET_COLOR_VIBRANCE', value: 2.0 });
    expect(state.config.colorVibrance).toBe(1.5);

    state = studioReducer(state, { type: 'SET_BACKGROUND_COLOR', hex: 'invalid-color' });
    expect(state.config.backgroundColor).toBe(DEFAULT_BACKGROUND_COLOR);

    // Without image: generationId does not advance
    const beforeId = state.config.generationId;
    state = studioReducer(state, { type: 'REQUEST_GENERATION' });
    expect(state.config.generationId).toBe(beforeId);

    // With local image: generation request validates config & displays honest Phase 2 notice
    state = studioReducer(state, {
      type: 'SET_IMAGE_SOURCE',
      image: {
        fileName: 'portrait.png',
        mimeType: 'image/png',
        format: 'PNG',
        fileSizeBytes: 2048,
        naturalWidth: 800,
        naturalHeight: 1000,
        objectUrl: 'blob:local-test-portrait',
      },
    });
    state = studioReducer(state, { type: 'REQUEST_GENERATION' });
    expect(state.config.generationId).toBe(beforeId + 1);
    expect(state.ui.generationNotice).toContain('Phase 3');
  });
});
