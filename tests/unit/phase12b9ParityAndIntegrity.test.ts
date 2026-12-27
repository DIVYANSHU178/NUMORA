import { describe, expect, it } from 'vitest';
import {
  applyDarkVisibilityToRgbaInPlace,
  computeDarkGlyphAlphaLift,
  computeDarkGlyphVisibility,
} from '../../src/engine/renderer/darkGlyphVisibility';
import {
  linearRgbToLuminance,
  srgbByteToLinear,
  srgbNormToLinear,
} from '../../src/engine/image/colorMath';
import { createInitialStudioState } from '../../src/state/studioConfig';
import { buildSvgDocument } from '../../src/engine/export/svgEncoder';

describe('Phase 12B-9: export parity, engine availability & security regression tests', () => {
  it('reports exportEngineAvailable truthfully now that all 6 Phase 8 export formats are active', () => {
    const state = createInitialStudioState();
    expect(state.engine).toEqual({
      portraitEngineAvailable: true,
      animationEngineAvailable: true,
      exportEngineAvailable: true,
    });
  });

  it('keeps dark-neutral RGB and alpha lifts consistent between CPU export helpers and GLSL specification', () => {
    // Pure black stays exact 0, bright white stays exact 255, alpha untouched.
    const rgba = new Uint8ClampedArray([0, 0, 0, 128, 28, 30, 36, 200, 255, 255, 255, 255]);
    applyDarkVisibilityToRgbaInPlace(rgba);
    expect([rgba[0], rgba[1], rgba[2], rgba[3]]).toEqual([0, 0, 0, 128]);
    // Dark neutral shirt pixel (28,30,36) receives bounded lift while alpha byte stays 200.
    expect(rgba[4]).toBeGreaterThan(28);
    expect(rgba[5]).toBeGreaterThan(30);
    expect(rgba[6]).toBeGreaterThan(36);
    expect(rgba[7]).toBe(200);
    // Pure white untouched.
    expect([rgba[8], rgba[9], rgba[10], rgba[11]]).toEqual([255, 255, 255, 255]);

    const darkLuma = linearRgbToLuminance(
      srgbByteToLinear(28),
      srgbByteToLinear(30),
      srgbByteToLinear(36),
    );
    const liftedAlpha = computeDarkGlyphAlphaLift(darkLuma, 0.25);
    expect(liftedAlpha).toBeGreaterThan(0.25);
    expect(liftedAlpha).toBeLessThanOrEqual(1);

    const combined = computeDarkGlyphVisibility(
      srgbNormToLinear(28 / 255),
      srgbNormToLinear(30 / 255),
      srgbNormToLinear(36 / 255),
      0.25,
    );
    expect(combined.alpha).toBeCloseTo(liftedAlpha, 10);
    expect(computeDarkGlyphAlphaLift(0, 0.25)).toBe(0.25);
    expect(computeDarkGlyphAlphaLift(0.5, 0.25)).toBe(0.25);
  });

  it('produces valid, self-contained SVG output with zero external links and proper XML escaping', async () => {
    const svg = await buildSvgDocument({
      request: {
        format: 'SVG',
        widthPx: 320,
        heightPx: 400,
        background: { mode: 'solid', hexColor: '#07080B' },
        animated: false,
        filename: 'test.svg',
      },
      compositionInput: {
        composition: {
          generationId: 1,
          seed: 104729,
          aspectRatio: 0.8,
          widthNorm: 0.8,
          heightNorm: 1,
          uniqueGraphemes: ['<', '&'],
          targets: [
            {
              id: 0,
              char: '<',
              glyphIndex: 0,
              targetX: 0,
              targetY: 0,
              colorR: 0.2,
              colorG: 0.4,
              colorB: 0.8,
              targetAlpha: 0.9,
              targetSize: 0.02,
              targetRotation: 0,
              priority: 0,
            },
            {
              id: 1,
              char: '&',
              glyphIndex: 1,
              targetX: 0.05,
              targetY: 0.05,
              colorR: 0.8,
              colorG: 0.4,
              colorB: 0.2,
              targetAlpha: 0.8,
              targetSize: 0.02,
              targetRotation: 0.2,
              priority: 1,
            },
          ],
        },
        uniqueGraphemes: ['<', '&'],
        fontFamily: 'Numora Inter',
        fontWeight: 600,
        qualityTier: 'HIGH',
      },
    });
    expect(svg).toContain('&lt;');
    expect(svg).toContain('&amp;');
    expect(svg).not.toMatch(/href="https?:/i);
    expect(svg).not.toContain('<script');
  });
});
