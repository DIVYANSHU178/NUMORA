import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_RESIDUAL_BLUR_PX,
  BACKGROUND_RESIDUAL_DEFAULT,
  BACKGROUND_RESIDUAL_HIGHLIGHT_DAMP,
  BACKGROUND_RESIDUAL_MAX,
  BACKGROUND_RESIDUAL_MAX_EDGE_PX,
  BACKGROUND_RESIDUAL_MIN,
  BACKGROUND_RESIDUAL_STEP,
  computeResidualEffectiveStrength,
  computeResidualSurfaceDimensions,
  normalizeBackgroundResidualStrength,
  smoothstep01,
} from '../../src/engine/renderer/backgroundResidual';
import { buildSvgDocument } from '../../src/engine/export/svgEncoder';
import type { ExportCompositionInput, ExportRequest } from '../../src/engine/export/exportTypes';
import {
  PHASE7_DEFAULTS,
  PHASE7_LIMITS,
  phase7StateToConfig,
  validatePhase7Config,
} from '../../src/state/phase7Config';
import {
  createDefaultGenerationConfig,
  createInitialStudioState,
} from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import type { CharacterTarget } from '../../src/types/contracts';

function makeTarget(overrides: Partial<CharacterTarget> = {}): CharacterTarget {
  return {
    id: 1,
    char: 'D',
    glyphIndex: 0,
    targetX: 0,
    targetY: 0,
    colorR: 0.8,
    colorG: 0.6,
    colorB: 0.3,
    targetAlpha: 1,
    targetSize: 0.1,
    targetRotation: 0,
    priority: 0,
    ...overrides,
  };
}

describe('CF-04B Background Residual constants & math', () => {
  it('defines canonical bounds, step, default, damping, and surface limits', () => {
    expect(BACKGROUND_RESIDUAL_MIN).toBe(0);
    expect(BACKGROUND_RESIDUAL_MAX).toBe(0.25);
    expect(BACKGROUND_RESIDUAL_STEP).toBe(0.01);
    expect(BACKGROUND_RESIDUAL_DEFAULT).toBe(0.15);
    expect(BACKGROUND_RESIDUAL_HIGHLIGHT_DAMP).toBe(0.42);
    expect(BACKGROUND_RESIDUAL_MAX_EDGE_PX).toBe(512);
    expect(BACKGROUND_RESIDUAL_BLUR_PX).toBe(4);
  });

  it('normalizes finite, out-of-range, and non-finite strengths safely', () => {
    expect(normalizeBackgroundResidualStrength(0)).toBe(0);
    expect(normalizeBackgroundResidualStrength(0.15)).toBe(0.15);
    expect(normalizeBackgroundResidualStrength(0.25)).toBe(0.25);
    expect(normalizeBackgroundResidualStrength(-0.2)).toBe(0);
    expect(normalizeBackgroundResidualStrength(0.9)).toBe(0.25);
    expect(normalizeBackgroundResidualStrength(NaN)).toBe(BACKGROUND_RESIDUAL_DEFAULT);
    expect(normalizeBackgroundResidualStrength(Infinity)).toBe(BACKGROUND_RESIDUAL_DEFAULT);
    expect(normalizeBackgroundResidualStrength(undefined)).toBe(BACKGROUND_RESIDUAL_DEFAULT);
    expect(normalizeBackgroundResidualStrength('0.2')).toBe(BACKGROUND_RESIDUAL_DEFAULT);
  });

  it('implements exact clamped cubic smoothstep and E1 highlight damping', () => {
    expect(smoothstep01(0.3, 0.9, 0.2)).toBe(0);
    expect(smoothstep01(0.3, 0.9, 0.3)).toBe(0);
    expect(smoothstep01(0.3, 0.9, 0.6)).toBeCloseTo(0.5, 10);
    expect(smoothstep01(0.3, 0.9, 0.9)).toBe(1);
    expect(smoothstep01(0.3, 0.9, 1.0)).toBe(1);

    // Zero strength and zero alpha strictly produce 0.
    expect(computeResidualEffectiveStrength(0, 0.2, 1)).toBe(0);
    expect(computeResidualEffectiveStrength(0.15, 0.2, 0)).toBe(0);

    // Dark/mid pixels (luma <= 0.30) receive full residual strength.
    expect(computeResidualEffectiveStrength(0.15, 0, 1)).toBeCloseTo(0.15, 10);
    expect(computeResidualEffectiveStrength(0.15, 0.25, 1)).toBeCloseTo(0.15, 10);

    // Mid-highlight transition (luma = 0.60 => smoothstep = 0.5 => damp = 0.79).
    expect(computeResidualEffectiveStrength(0.15, 0.6, 1)).toBeCloseTo(0.15 * 0.79, 10);

    // Bright clouds/white (luma >= 0.90) are damped by 42% (0.58×).
    expect(computeResidualEffectiveStrength(0.15, 0.9, 1)).toBeCloseTo(0.15 * 0.58, 10);
    expect(computeResidualEffectiveStrength(0.15, 1.0, 1)).toBeCloseTo(0.15 * 0.58, 10);

    // Partial source alpha scales linearly once.
    expect(computeResidualEffectiveStrength(0.2, 0.1, 0.5)).toBeCloseTo(0.1, 10);
  });

  it('computes aspect-preserving residual surface dimensions capped at 512px', () => {
    expect(computeResidualSurfaceDimensions(3072, 4096)).toEqual({ widthPx: 384, heightPx: 512 });
    expect(computeResidualSurfaceDimensions(4096, 3072)).toEqual({ widthPx: 512, heightPx: 384 });
    expect(computeResidualSurfaceDimensions(240, 180)).toEqual({ widthPx: 240, heightPx: 180 });
    expect(computeResidualSurfaceDimensions(0, -10)).toEqual({ widthPx: 1, heightPx: 1 });
  });
});

describe('CF-04B studio config, Phase 7 persistence, and reducer', () => {
  it('defaults GenerationConfig and Phase7 defaults to calibrated 0.15', () => {
    const gen = createDefaultGenerationConfig();
    expect(gen.backgroundResidualStrength).toBe(0.15);
    expect(PHASE7_DEFAULTS.backgroundResidualStrength).toBe(0.15);
    expect(PHASE7_LIMITS.backgroundResidualStrength).toEqual({ min: 0, max: 0.25, step: 0.01 });
  });

  it('migrates legacy Phase 7 configs missing backgroundResidualStrength to 0.15', () => {
    const legacy = { ...phase7StateToConfig(PHASE7_DEFAULTS) } as Record<string, unknown>;
    delete legacy.backgroundResidualStrength;
    const res = validatePhase7Config(legacy);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.backgroundResidualStrength).toBe(0.15);
    }
  });

  it('accepts valid boundary values and rejects invalid/out-of-range values', () => {
    const base = phase7StateToConfig(PHASE7_DEFAULTS);
    expect(validatePhase7Config({ ...base, backgroundResidualStrength: 0 }).ok).toBe(true);
    expect(validatePhase7Config({ ...base, backgroundResidualStrength: 0.25 }).ok).toBe(true);
    expect(validatePhase7Config({ ...base, backgroundResidualStrength: -0.01 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, backgroundResidualStrength: 0.26 }).ok).toBe(false);
    expect(validatePhase7Config({ ...base, backgroundResidualStrength: Number.NaN }).ok).toBe(
      false,
    );
    expect(validatePhase7Config({ ...base, backgroundResidualStrength: 'bad' }).ok).toBe(false);
  });

  it('updates live strength without marking generation stale and clamps bounds', () => {
    const initial = createInitialStudioState();
    const withComp = {
      ...initial,
      generation: {
        ...initial.generation,
        staleSinceEdit: false,
        composition: {
          generationId: 1,
          seed: 10,
          aspectRatio: 1,
          widthNorm: 1,
          heightNorm: 1,
          uniqueGraphemes: ['D'],
          targets: [makeTarget()],
        },
      },
    };
    const updated = studioReducer(withComp, {
      type: 'SET_BACKGROUND_RESIDUAL_STRENGTH',
      value: 0.18,
    });
    expect(updated.config.backgroundResidualStrength).toBe(0.18);
    expect(updated.phase7.backgroundResidualStrength).toBe(0.18);
    expect(updated.generation.staleSinceEdit).toBe(false);

    const clampedHigh = studioReducer(updated, {
      type: 'SET_BACKGROUND_RESIDUAL_STRENGTH',
      value: 0.9,
    });
    expect(clampedHigh.config.backgroundResidualStrength).toBe(0.25);

    const clampedLow = studioReducer(updated, {
      type: 'SET_BACKGROUND_RESIDUAL_STRENGTH',
      value: -0.5,
    });
    expect(clampedLow.config.backgroundResidualStrength).toBe(0);

    const resetNaN = studioReducer(updated, {
      type: 'SET_BACKGROUND_RESIDUAL_STRENGTH',
      value: Number.NaN,
    });
    expect(resetNaN.config.backgroundResidualStrength).toBe(0.18);

    const resetAll = studioReducer(clampedHigh, { type: 'RESET_STUDIO_DEFAULTS' });
    expect(resetAll.config.backgroundResidualStrength).toBe(0.15);
  });
});

describe('CF-04B SVG residual export integration', () => {
  it('omits residual filter/use cleanly when transparent or strength is 0', async () => {
    const input: ExportCompositionInput = {
      qualityTier: 'HIGH',
      fontFamily: 'Numora Inter',
      fontWeight: 600,
      uniqueGraphemes: ['D'],
      backgroundResidualStrength: 0,
      composition: {
        generationId: 1,
        seed: 1,
        aspectRatio: 1,
        widthNorm: 1,
        heightNorm: 1,
        uniqueGraphemes: ['D'],
        targets: [makeTarget()],
      },
    };
    const reqSolid: ExportRequest = {
      format: 'SVG',
      widthPx: 400,
      heightPx: 400,
      background: { mode: 'solid', hexColor: '#07080B' },
      animated: false,
    };
    const svg = await buildSvgDocument({ compositionInput: input, request: reqSolid });
    expect(svg).not.toContain('numora-residual-filter');
    expect(svg).not.toContain('numora-background-residual');
  });
});
