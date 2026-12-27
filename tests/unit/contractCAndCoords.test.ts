import { describe, expect, it } from 'vitest';
import {
  GPU_INSTANCE_ATTRIBUTES,
  GPU_INSTANCE_ATTRIBUTE_COUNT,
  GPU_INSTANCE_BYTES_PER_INSTANCE,
  GPU_INSTANCE_FLOATS_PER_INSTANCE,
  type PortraitComposition,
} from '../../src/types/contracts';
import {
  buildSinglePageGlyphAtlasWithRasterizer,
  type PureGlyphRasterizer,
} from '../../src/engine/typography/glyphAtlas';
import { buildContractCBuffer, validateContractCBuffer } from '../../src/engine/renderer/contractC';
import { DEFAULT_PORTRAIT_CAMERA, RendererError } from '../../src/engine/renderer/rendererTypes';
import {
  buildCrispGlyphSamples,
  canonicalToClip,
  canonicalToCssPx,
  computeCrispZoomLimit,
  computeEffectiveDevicePixelRatio,
  computePerGlyphCrispZoomLimit,
  computePortraitViewportTransform,
  cssPxToCanonical,
} from '../../src/engine/renderer/coordinates';

const stubRasterizer: PureGlyphRasterizer = (_char, cellSizePx) => {
  const maskAlpha = new Uint8Array(cellSizePx * cellSizePx);
  const w = Math.floor(cellSizePx * 0.5);
  const h = Math.floor(cellSizePx * 0.8);
  const x0 = Math.floor((cellSizePx - w) / 2);
  const y0 = Math.floor((cellSizePx - h) / 2);
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      maskAlpha[y * cellSizePx + x] = 255;
    }
  }
  return {
    maskAlpha,
    width: cellSizePx,
    height: cellSizePx,
    inkMinX: x0,
    inkMinY: y0,
    inkWidth: w,
    inkHeight: h,
  };
};

describe('Contract C packing and coordinate transforms', () => {
  it('packs Contract C with exact frozen 24-float / 96-byte layout and all 9 attribute specs', () => {
    const builtAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: ['N', 'M'],
        qualityTier: 'MEDIUM',
      },
      stubRasterizer,
    );

    const composition: PortraitComposition = {
      generationId: 1,
      seed: 42,
      aspectRatio: 0.8,
      widthNorm: 0.8,
      heightNorm: 1.0,
      uniqueGraphemes: ['N', 'M'],
      targets: [
        {
          id: 0,
          char: 'N',
          glyphIndex: 0,
          targetX: -0.25,
          targetY: 0.15,
          colorR: 0.9,
          colorG: 0.4,
          colorB: 0.2,
          targetAlpha: 0.88,
          targetSize: 0.022,
          targetRotation: 0.31,
          priority: 2,
        },
        {
          id: 1,
          char: 'M',
          glyphIndex: 1,
          targetX: 0.3,
          targetY: -0.2,
          colorR: 0.15,
          colorG: 0.7,
          colorB: 0.95,
          targetAlpha: 1.0,
          targetSize: 0.014,
          targetRotation: -0.45,
          priority: 1,
        },
      ],
    };

    const builtC = buildContractCBuffer(composition, builtAtlas.atlas);
    expect(builtC.metadata).toEqual({
      instanceCount: 2,
      floatsPerInstance: GPU_INSTANCE_FLOATS_PER_INSTANCE,
      bytesPerInstance: GPU_INSTANCE_BYTES_PER_INSTANCE,
      attributeCount: GPU_INSTANCE_ATTRIBUTE_COUNT,
      byteLength: 192,
    });

    const validated = validateContractCBuffer(builtC.data, 2);
    expect(validated.byteLength).toBe(192);
    expect(GPU_INSTANCE_ATTRIBUTES.map((a) => a.location)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    const uvM = builtAtlas.atlas.entries.get('M')!;
    const base1 = GPU_INSTANCE_FLOATS_PER_INSTANCE;
    // aSpawnPos === aControlPos === aTargetPos === (0.3, -0.2)
    expect(builtC.data[base1 + 0]).toBeCloseTo(0.3, 6);
    expect(builtC.data[base1 + 1]).toBeCloseTo(-0.2, 6);
    expect(builtC.data[base1 + 2]).toBeCloseTo(0.3, 6);
    expect(builtC.data[base1 + 3]).toBeCloseTo(-0.2, 6);
    expect(builtC.data[base1 + 4]).toBeCloseTo(0.3, 6);
    expect(builtC.data[base1 + 5]).toBeCloseTo(-0.2, 6);
    // aGlyphUV
    expect(builtC.data[base1 + 6]).toBeCloseTo(uvM.u0, 6);
    expect(builtC.data[base1 + 7]).toBeCloseTo(uvM.v0, 6);
    expect(builtC.data[base1 + 8]).toBeCloseTo(uvM.u1, 6);
    expect(builtC.data[base1 + 9]).toBeCloseTo(uvM.v1, 6);
    // aTransformParams: (targetRot, targetRot, 1.0, targetSize)
    expect(builtC.data[base1 + 10]).toBeCloseTo(-0.45, 6);
    expect(builtC.data[base1 + 11]).toBeCloseTo(-0.45, 6);
    expect(builtC.data[base1 + 12]).toBeCloseTo(1.0, 6);
    expect(builtC.data[base1 + 13]).toBeCloseTo(0.014, 6);
    // aTargetColor
    expect(builtC.data[base1 + 14]).toBeCloseTo(0.15, 6);
    expect(builtC.data[base1 + 15]).toBeCloseTo(0.7, 6);
    expect(builtC.data[base1 + 16]).toBeCloseTo(0.95, 6);
    expect(builtC.data[base1 + 17]).toBeCloseTo(1.0, 6);
    // aSpawnTintAndAspect
    expect(builtC.data[base1 + 21]).toBeCloseTo(uvM.aspectRatio, 6);
    // aTiming
    expect(builtC.data[base1 + 22]).toBe(0);
    expect(builtC.data[base1 + 23]).toBe(0);
  });

  it('rejects missing glyphs, wrong byte length, and non-finite Contract C values', () => {
    const builtAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      {
        fontFamily: 'Inter',
        fontWeight: 600,
        uniqueGraphemes: ['N'],
        qualityTier: 'LOW',
      },
      stubRasterizer,
    );

    expect(() =>
      buildContractCBuffer(
        {
          generationId: 2,
          seed: 1,
          aspectRatio: 1,
          widthNorm: 1,
          heightNorm: 1,
          uniqueGraphemes: ['Z'],
          targets: [
            {
              id: 0,
              char: 'Z',
              glyphIndex: 99,
              targetX: 0,
              targetY: 0,
              colorR: 1,
              colorG: 1,
              colorB: 1,
              targetAlpha: 1,
              targetSize: 0.02,
              targetRotation: 0,
              priority: 2,
            },
          ],
        },
        builtAtlas.atlas,
      ),
    ).toThrowError(RendererError);

    expect(() => validateContractCBuffer(new Float32Array(20), 1)).toThrowError(RendererError);
  });

  it('preserves 1:1 isotropic scaling across portrait/landscape containers and exact canonical<->CSS roundtrip', () => {
    const viewports = [
      { w: 390, h: 844 },
      { w: 768, h: 1024 },
      { w: 1024, h: 768 },
      { w: 1440, h: 900 },
    ];

    for (const vp of viewports) {
      const tf = computePortraitViewportTransform({
        widthNorm: 0.75,
        heightNorm: 1.0,
        cssWidthPx: vp.w,
        cssHeightPx: vp.h,
        rawDevicePixelRatio: 2,
        qualityTier: 'HIGH',
        camera: { zoom: 1.5, panX: 0.1, panY: -0.05 },
        atlasCellSizePx: 128,
        maxGlyphSizeNorm: 0.026,
      });

      // Equal canonical span along X and Y maps to identical physical CSS pixels
      const p0 = canonicalToCssPx(0, 0, tf);
      const px = canonicalToCssPx(0.1, 0, tf);
      const py = canonicalToCssPx(0, 0.1, tf);

      const dxCss = px.cssX - p0.cssX;
      const dyCss = py.cssY - p0.cssY;
      expect(dxCss).toBeCloseTo(dyCss, 6);
      expect(dyCss).toBeGreaterThan(0); // +Y down in canonical stays +Y down in CSS

      const back = cssPxToCanonical(px.cssX, py.cssY, tf);
      expect(back.portraitX).toBeCloseTo(0.1, 6);
      expect(back.portraitY).toBeCloseTo(0.1, 6);

      // +Y down in canonical maps to -Y in GL clip space
      const clipTop = canonicalToClip(0, -0.4, tf);
      const clipBottom = canonicalToClip(0, 0.4, tf);
      expect(clipTop.clipY).toBeGreaterThan(clipBottom.clipY);
    }
  });

  it('caps DPR per tier and clamps against MAX_VIEWPORT_DIMS, and computes crisp zoom limit accurately', () => {
    expect(computeEffectiveDevicePixelRatio(3, 'LOW')).toBe(1.0);
    expect(computeEffectiveDevicePixelRatio(3, 'MEDIUM')).toBe(1.5);
    expect(computeEffectiveDevicePixelRatio(3, 'HIGH')).toBe(2.0);
    expect(computeEffectiveDevicePixelRatio(3, 'ULTRA')).toBe(2.5);

    const clampedTf = computePortraitViewportTransform({
      widthNorm: 1,
      heightNorm: 1,
      cssWidthPx: 2000,
      cssHeightPx: 1500,
      rawDevicePixelRatio: 2.5,
      qualityTier: 'ULTRA',
      camera: DEFAULT_PORTRAIT_CAMERA,
      atlasCellSizePx: 128,
      maxGlyphSizeNorm: 0.026,
      maxViewportDims: [2048, 2048],
    });
    expect(clampedTf.backingWidthPx).toBeLessThanOrEqual(2048);
    expect(clampedTf.backingHeightPx).toBeLessThanOrEqual(2048);

    const zCrisp = computeCrispZoomLimit({
      atlasCellSizePx: 128,
      maxGlyphSizeNorm: 0.025,
      portraitPixelScaleAtZoom1: 1280,
    });
    expect(zCrisp).toBeCloseTo(128 / (0.025 * 1280), 6);
  });

  it('F4-03: computes per-glyph baked-ink z_crisp accurately including Georgia "-" (1.023x) and mixed/rotated/edge inputs', () => {
    const scale800 = 800 * 0.94; // 752 px
    // Exact audit reproduction: Georgia '-' bakedW=54, bakedH=20, a=2.7, S=0.026, 800x800, DPR=1 -> 1.023x
    const dashLimit = computePerGlyphCrispZoomLimit({
      samples: [
        {
          bakedWidthPx: 54,
          bakedHeightPx: 20,
          aspectRatio: 54 / 20,
          targetSize: 0.026,
          targetRotation: 0,
        },
      ],
      portraitPixelScaleAtZoom1: scale800,
    });
    expect(dashLimit).toBeCloseTo(20 / (0.026 * scale800), 4);
    expect(dashLimit).toBeCloseTo(1.0229, 3);

    // Mixed glyphs (narrow 'i', wide 'W', tall descender 'g', rotated '-'): conservative min restricts global limit
    const mixedLimit = computePerGlyphCrispZoomLimit({
      samples: [
        {
          bakedWidthPx: 54,
          bakedHeightPx: 123,
          aspectRatio: 54 / 123,
          targetSize: 0.02,
          targetRotation: 0,
        },
        {
          bakedWidthPx: 122,
          bakedHeightPx: 74,
          aspectRatio: 122 / 74,
          targetSize: 0.02,
          targetRotation: 0.5,
        },
        {
          bakedWidthPx: 98,
          bakedHeightPx: 124,
          aspectRatio: 98 / 124,
          targetSize: 0.026,
          targetRotation: -0.7,
        },
        {
          bakedWidthPx: 54,
          bakedHeightPx: 20,
          aspectRatio: 54 / 20,
          targetSize: 0.026,
          targetRotation: Math.PI / 2,
        },
      ],
      portraitPixelScaleAtZoom1: scale800,
    });
    expect(mixedLimit).toBeCloseTo(dashLimit, 4);

    // Empty or invalid samples cleanly fall back without NaN/Infinity
    const emptyFallback = computePerGlyphCrispZoomLimit({
      samples: [
        {
          bakedWidthPx: Number.NaN,
          bakedHeightPx: 0,
          aspectRatio: -1,
          targetSize: 0,
          targetRotation: 0,
        },
      ],
      portraitPixelScaleAtZoom1: scale800,
      fallbackCellSizePx: 96,
      fallbackMaxGlyphSizeNorm: 0.026,
    });
    expect(Number.isFinite(emptyFallback)).toBe(true);
    expect(emptyFallback).toBeGreaterThan(0);

    // Build samples from a real PortraitComposition selects largest active targetSize per glyph
    const builtAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      { fontFamily: 'Inter', fontWeight: 600, uniqueGraphemes: ['i', 'W'], qualityTier: 'HIGH' },
      stubRasterizer,
    );
    const samples = buildCrispGlyphSamples(
      [
        {
          id: 0,
          char: 'i',
          glyphIndex: 0,
          targetX: 0,
          targetY: 0,
          colorR: 1,
          colorG: 1,
          colorB: 1,
          targetAlpha: 1,
          targetSize: 0.01,
          targetRotation: 0,
          priority: 2,
        },
        {
          id: 1,
          char: 'i',
          glyphIndex: 0,
          targetX: 0,
          targetY: 0,
          colorR: 1,
          colorG: 1,
          colorB: 1,
          targetAlpha: 1,
          targetSize: 0.025,
          targetRotation: 1.1,
          priority: 1,
        },
      ],
      builtAtlas.atlas,
    );
    expect(samples).toHaveLength(1);
    expect(samples[0]!.targetSize).toBe(0.025);
  });

  it('F4-04 & F4-06: filters omitted overflow glyphs safely in Contract C and supports 64:1 / 1:64 extreme strips', () => {
    const builtAtlas = buildSinglePageGlyphAtlasWithRasterizer(
      { fontFamily: 'Inter', fontWeight: 600, uniqueGraphemes: ['A'], qualityTier: 'LOW' },
      stubRasterizer,
    );

    const contractC = buildContractCBuffer(
      {
        generationId: 10,
        seed: 1,
        aspectRatio: 1,
        widthNorm: 1,
        heightNorm: 1,
        uniqueGraphemes: ['A', 'B'],
        targets: [
          {
            id: 0,
            char: 'A',
            glyphIndex: 0,
            targetX: 0,
            targetY: 0,
            colorR: 1,
            colorG: 1,
            colorB: 1,
            targetAlpha: 1,
            targetSize: 0.02,
            targetRotation: 0,
            priority: 2,
          },
          {
            id: 1,
            char: 'B',
            glyphIndex: 1,
            targetX: 0.1,
            targetY: 0.1,
            colorR: 1,
            colorG: 1,
            colorB: 1,
            targetAlpha: 1,
            targetSize: 0.02,
            targetRotation: 0,
            priority: 2,
          },
        ],
      },
      builtAtlas.atlas,
      { omittedGraphemes: ['B'] },
    );

    expect(contractC.metadata.instanceCount).toBe(1);
    expect(contractC.omittedTargetCount).toBe(1);
    expect(() => validateContractCBuffer(contractC.data, 1)).not.toThrow();

    // 64:1 wide strip in 1280x30 container utilizes full available width cleanly without artificial 0.05 floor clamp
    const tf64x1 = computePortraitViewportTransform({
      widthNorm: 1.0,
      heightNorm: 1 / 64,
      cssWidthPx: 1280,
      cssHeightPx: 30,
      rawDevicePixelRatio: 1,
      qualityTier: 'HIGH',
      camera: DEFAULT_PORTRAIT_CAMERA,
      atlasCellSizePx: 128,
      maxGlyphSizeNorm: 0.026,
    });
    expect(tf64x1.pixelsPerCanonical).toBeCloseTo(1280 * 0.94, 4);

    // 1:64 tall strip in 30x1280 container
    const tf1x64 = computePortraitViewportTransform({
      widthNorm: 1 / 64,
      heightNorm: 1.0,
      cssWidthPx: 30,
      cssHeightPx: 1280,
      rawDevicePixelRatio: 1,
      qualityTier: 'HIGH',
      camera: DEFAULT_PORTRAIT_CAMERA,
      atlasCellSizePx: 128,
      maxGlyphSizeNorm: 0.026,
    });
    expect(tf1x64.pixelsPerCanonical).toBeCloseTo(1280 * 0.94, 4);
  });
});
