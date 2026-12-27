import { describe, expect, it, vi } from 'vitest';
import { createDefaultGenerationConfig } from '../../src/state/studioConfig';
import { analyzeImagePixels } from '../../src/engine/image/imageAnalysis';
import {
  computeAnalysisDimensions,
  computeCanonicalPortraitDimensions,
  cropAndResizeRgbaBuffer,
} from '../../src/engine/image/imagePreprocess';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { createGenerationCoordinator } from '../../src/engine/portrait/generationCoordinator';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { aspectMapFromMetrics, countRotatedRectCollisions } from './rectCollisionAssertions';
import { buildTypographyMetricsPreflight } from '../../src/engine/typography/typographyPreflight';
import {
  initiateBlobDownload,
  sanitizeDownloadFilename,
  validateDownloadBlob,
} from '../../src/engine/export/exportDownload';
import {
  calculate64MpReferenceMemory,
  estimateExportMemoryAndLimits,
} from '../../src/engine/export/exportMemory';
import {
  computeAspectFittedDimensions,
  computeLockedAspectDimensionPair,
} from '../../src/engine/export/exportResolution';
import {
  assertValidSvgDocumentPayload,
  resolveSvgFontFamilyStack,
  sanitizeXmlString,
} from '../../src/engine/export/svgEncoder';
import { createExportCoordinator } from '../../src/engine/export/exportCoordinator';
import { FULL_CROP_RECT } from '../../src/utils/cropMath';
import {
  MAX_IMAGE_FILE_BYTES,
  validateAndDecodeLocalImage,
  validateImageCandidate,
} from '../../src/utils/imageValidation';
import { WORKER_TRANSFER_BYTES_PER_TARGET } from '../../src/types/contracts';

function createSyntheticSceneRgba(
  width: number,
  height: number,
  kind:
    | 'portrait'
    | 'landscape'
    | 'square'
    | 'high-contrast'
    | 'low-contrast'
    | 'dark'
    | 'bright'
    | 'grayscale'
    | 'fine-detail'
    | 'uniform-subject'
    | 'transparent'
    | 'wide-strip'
    | 'tall-strip'
    | 'small',
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const ny = height <= 1 ? 0 : (y / (height - 1)) * 2 - 1;
    for (let x = 0; x < width; x += 1) {
      const nx = width <= 1 ? 0 : (x / (width - 1)) * 2 - 1;
      const idx = (y * width + x) * 4;
      let r = 128;
      let g = 128;
      let b = 128;
      let a = 255;

      switch (kind) {
        case 'portrait':
        case 'landscape':
        case 'square':
        case 'small': {
          const inSubject = Math.hypot(nx * 1.2, ny * 1.1) < 0.6;
          r = inSubject ? 215 : 22;
          g = inSubject ? 168 : 28;
          b = inSubject ? 142 : 40;
          break;
        }
        case 'high-contrast': {
          const block = (Math.floor(x / 6) + Math.floor(y / 6)) % 2 === 0;
          r = g = b = block ? 250 : 8;
          break;
        }
        case 'low-contrast': {
          const slight = Math.hypot(nx, ny) < 0.5 ? 118 : 108;
          r = g = b = slight;
          break;
        }
        case 'dark': {
          r = 6;
          g = 7;
          b = Math.hypot(nx, ny) < 0.4 ? 20 : 8;
          break;
        }
        case 'bright': {
          r = 250;
          g = Math.hypot(nx, ny) < 0.4 ? 210 : 248;
          b = 245;
          break;
        }
        case 'grayscale': {
          const lum = Math.round(40 + 180 * (0.5 + 0.5 * Math.cos(nx * Math.PI)));
          r = g = b = lum;
          break;
        }
        case 'fine-detail': {
          const stripe = (x + y) % 2 === 0;
          r = stripe ? 235 : 35;
          g = stripe ? 185 : 55;
          b = stripe ? 95 : 145;
          break;
        }
        case 'uniform-subject': {
          const inCorner = nx > 0.25 && ny > 0.25;
          r = inCorner ? 240 : 120;
          g = inCorner ? 110 : 120;
          b = inCorner ? 90 : 120;
          break;
        }
        case 'transparent': {
          const inOpaque = Math.hypot(nx, ny) < 0.55;
          r = inOpaque ? 220 : 0;
          g = inOpaque ? 180 : 0;
          b = inOpaque ? 160 : 0;
          a = inOpaque ? 255 : 0;
          break;
        }
        case 'wide-strip':
        case 'tall-strip': {
          const feature = Math.abs(nx) < 0.35 && Math.abs(ny) < 0.65;
          r = feature ? 230 : 30;
          g = feature ? 160 : 40;
          b = feature ? 120 : 50;
          break;
        }
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
    }
  }
  return rgba;
}

describe('Phase 10 Stage B & Stage E: Synthetic Image Dataset & Preprocessing Validation', () => {
  const dataset = [
    { kind: 'portrait', w: 96, h: 128 },
    { kind: 'landscape', w: 128, h: 96 },
    { kind: 'square', w: 96, h: 96 },
    { kind: 'high-contrast', w: 96, h: 96 },
    { kind: 'low-contrast', w: 96, h: 96 },
    { kind: 'dark', w: 96, h: 96 },
    { kind: 'bright', w: 96, h: 96 },
    { kind: 'grayscale', w: 96, h: 96 },
    { kind: 'fine-detail', w: 96, h: 96 },
    { kind: 'uniform-subject', w: 96, h: 96 },
    { kind: 'transparent', w: 96, h: 96 },
    { kind: 'wide-strip', w: 640, h: 16 },
    { kind: 'tall-strip', w: 16, h: 640 },
    { kind: 'small', w: 16, h: 16 },
  ] as const;

  const runDatasetBatch = async (batch: ReadonlyArray<(typeof dataset)[number]>) => {
    const config = {
      ...createDefaultGenerationConfig(),
      generationId: 10,
      qualityTier: 'LOW' as const,
      minGlyphSize: 0.008,
      maxGlyphSize: 0.022,
    };
    const preflight = buildTypographyMetricsPreflight(config, (g) => ({
      char: g,
      visualWidthPx: 40,
      visualHeightPx: 50,
      aspectRatio: 0.8,
      supported: true,
    }));

    for (const scene of batch) {
      const rgba = createSyntheticSceneRgba(scene.w, scene.h, scene.kind);
      const dims = computeAnalysisDimensions(scene.w, scene.h, FULL_CROP_RECT, 256);
      expect(dims.aspectRatio).toBeCloseTo(scene.w / scene.h, 6);

      const preprocessed = cropAndResizeRgbaBuffer(rgba, scene.w, scene.h, FULL_CROP_RECT, 96);
      expect(preprocessed.aspectRatio).toBeCloseTo(scene.w / scene.h, 6);

      const { grids } = await analyzeImagePixels(
        preprocessed.rgbaPixels,
        preprocessed.width,
        preprocessed.height,
        {
          backgroundColor: config.backgroundColor,
          subjectFocusBias: config.subjectFocusBias,
        },
      );
      const solvedA = await solvePortraitTargets(grids, scene.w / scene.h, config, preflight);
      if (
        scene.kind === 'portrait' ||
        scene.kind === 'transparent' ||
        scene.kind === 'wide-strip'
      ) {
        const solvedB = await solvePortraitTargets(grids, scene.w / scene.h, config, preflight);
        expect(new Uint8Array(solvedA.packedTargetsBuffer)).toEqual(
          new Uint8Array(solvedB.packedTargetsBuffer),
        );
      }
      expect(solvedA.packedTargetsBuffer.byteLength).toBe(
        solvedA.targetCount * WORKER_TRANSFER_BYTES_PER_TARGET,
      );

      const decoded = decodeContractBToComposition({
        generationId: 10,
        seed: config.seed,
        aspectRatio: solvedA.aspectRatio,
        widthNorm: solvedA.widthNorm,
        heightNorm: solvedA.heightNorm,
        uniqueGraphemes: solvedA.uniqueGraphemes,
        targetCount: solvedA.targetCount,
        packedTargetsBuffer: solvedA.packedTargetsBuffer,
      });

      const canonical = computeCanonicalPortraitDimensions(scene.w / scene.h);
      expect(decoded.widthNorm).toBeCloseTo(canonical.widthNorm, 6);
      expect(decoded.heightNorm).toBeCloseTo(canonical.heightNorm, 6);
      // Phase 5A: strict guarantee is SAT rectangle non-overlap of final glyph footprints;
      // broad-phase circles may legitimately overlap when rectangles are disjoint.
      expect(
        countRotatedRectCollisions(
          decoded.targets,
          aspectMapFromMetrics(preflight.metricsByGlyph),
          preflight.maxGlyphAspectRatio,
          config.spacingFactor,
        ),
      ).toBe(0);
    }
  };

  it('processes core synthetic geometry and tonal dataset deterministically with 0 collisions and valid Contract B round-trip', async () => {
    await runDatasetBatch(dataset.slice(0, 7));
  });

  it('processes detail, transparency, extreme aspect strips, small scenes & 32768px boundary deterministically with 0 collisions', async () => {
    await runDatasetBatch(dataset.slice(7));

    // Large dimension boundary: 32768px supported in dimension computation, >32768px safely rejected
    const maxDims = computeAnalysisDimensions(32768, 16384, FULL_CROP_RECT, 768);
    expect(maxDims.aspectRatio).toBeCloseTo(2, 6);
    expect(() => computeAnalysisDimensions(32769, 1024, FULL_CROP_RECT, 256)).toThrow();
  });

  it('enforces upload validation across WEBP magic signatures, size caps, spoofed MIME, and tiny decode rejection with URL cleanup', async () => {
    const webpHeader = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);
    expect(
      validateImageCandidate({
        name: 'photo.webp',
        type: 'image/webp',
        size: 2048,
        headerBytes: webpHeader,
      }),
    ).toEqual({ ok: true, format: 'WEBP' });

    // Oversized file > 25 MiB rejected without decode
    expect(
      validateImageCandidate({
        name: 'huge.webp',
        type: 'image/webp',
        size: MAX_IMAGE_FILE_BYTES + 1,
        headerBytes: webpHeader,
      }).ok,
    ).toBe(false);

    // 12x12 image triggers INVALID_DIMENSIONS and revokes temporary ObjectURL
    const fakeWebpFile = new File([webpHeader], 'tiny.webp', { type: 'image/webp' });
    const revokeSpy = vi.fn();
    const res = await validateAndDecodeLocalImage(fakeWebpFile, {
      createObjectUrl: () => 'blob:p10-tiny',
      revokeObjectUrl: revokeSpy,
      probeDimensions: async () => ({ width: 12, height: 12 }),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('INVALID_DIMENSIONS');
    }
    expect(revokeSpy).toHaveBeenCalledWith('blob:p10-tiny');
  });
});

describe('Phase 10 Stage B/C/L: Export Memory, Resolution, Download, SVG Security & Coordinator Integration', () => {
  it('validates download filenames, MIME/Blob integrity, delayed URL revocation, memory estimation, and fitted aspect dimensions', async () => {
    expect(sanitizeDownloadFilename('CON', 'PNG')).not.toMatch(/^CON\./i);
    expect(sanitizeDownloadFilename('LPT1.png.png', 'PNG')).not.toMatch(/^LPT1\./i);
    expect(sanitizeDownloadFilename('../../portrait.png.png', 'PNG')).toMatch(/\.png$/);
    expect(() => validateDownloadBlob(new Blob([], { type: 'image/png' }), 'PNG')).toThrow();
    expect(() => validateDownloadBlob(new Blob(['ok'], { type: 'image/jpeg' }), 'PNG')).toThrow();

    vi.useFakeTimers();
    try {
      const revoked: string[] = [];
      const clicked: string[] = [];
      const receipt = initiateBlobDownload(
        new Blob(['PNGDATA'], { type: 'image/png' }),
        'PNG',
        'numora-test.png.png',
        {
          revokeDelayMs: 500,
          urlApi: {
            createObjectURL: () => 'blob:dl-1',
            revokeObjectURL: (u) => {
              revoked.push(u);
            },
          },
          anchorTrigger: (u, filename) => {
            clicked.push(`${u}:${filename}`);
          },
        },
      );
      expect(clicked).toEqual(['blob:dl-1:numora-test.png']);
      expect(receipt.objectUrlRevoked).toBe(false);
      expect(revoked).toEqual([]);
      vi.advanceTimersByTime(500);
      expect(revoked).toEqual(['blob:dl-1']);
      receipt.revoke();
      expect(revoked).toEqual(['blob:dl-1']);
    } finally {
      vi.useRealTimers();
    }

    const ref64 = calculate64MpReferenceMemory();
    expect(ref64.rawSingleRgbaBytes).toBe(256_000_000);
    const animEst = estimateExportMemoryAndLimits({
      format: 'MP4',
      animated: true,
      widthPx: 1280,
      heightPx: 720,
      targetCount: 6000,
      fps: 30,
    });
    expect(animEst.exceedsSafeLimit).toBe(false);
    expect(animEst.frameCount).toBe(195);

    const staticOver = estimateExportMemoryAndLimits({
      format: 'PNG',
      animated: false,
      widthPx: 5000,
      heightPx: 5000,
      targetCount: 6000,
      fps: 30,
    });
    expect(staticOver.exceedsSafeLimit).toBe(true);

    const mp4Dims = computeAspectFittedDimensions({
      longestEdgePx: 720,
      aspectRatio: 0.75,
      format: 'MP4',
      animated: true,
    });
    expect(mp4Dims.widthPx % 2).toBe(0);
    expect(mp4Dims.heightPx % 2).toBe(0);
    expect(
      computeLockedAspectDimensionPair({
        changedEdge: 'width',
        rawValue: 721,
        aspectRatio: 16 / 9,
        ensureEven: true,
      }).widthPx % 2,
    ).toBe(0);
  });

  it('hardens SVG serializer & payload validator against XXE, scripts, foreignObject, and external/javascript URLs', () => {
    expect(sanitizeXmlString('ok\u0000bad\uD800pair\uD83D\uDE00')).toBe('okbad\uFFFDpair😀');
    expect(resolveSvgFontFamilyStack('"Bad" onclick="alert(1)"')).not.toContain('"');

    const maliciousPayloads = [
      '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&xxe;</svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><text xlink:href="https://evil.test/x">A</text></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><text href="javascript:alert(1)">A</text></svg>',
    ];
    for (const payload of maliciousPayloads) {
      expect(() => assertValidSvgDocumentPayload(payload)).toThrow();
    }
  });

  it('handles generation worker error recovery and ExportCoordinator terminal disposal cleanly', async () => {
    const dispatched: Array<{ type: string; error?: string }> = [];
    let workerOnError: ((err: ErrorEvent) => void) | null = null;
    const fakeWorker = {
      postMessage: vi.fn(),
      terminate: vi.fn(),
      set onmessage(_fn: unknown) {},
      get onmessage() {
        return null;
      },
      set onerror(fn: ((err: ErrorEvent) => void) | null) {
        workerOnError = fn;
      },
      get onerror() {
        return workerOnError;
      },
    } as unknown as Worker;

    const genCoord = createGenerationCoordinator({
      createWorker: () => fakeWorker,
      decodeImageBitmap: async () =>
        ({ width: 100, height: 100, close: vi.fn() }) as unknown as ImageBitmap,
    });
    genCoord.activate();
    await genCoord.startGeneration({
      image: {
        fileName: 'a.png',
        mimeType: 'image/png',
        format: 'PNG',
        fileSizeBytes: 100,
        naturalWidth: 100,
        naturalHeight: 100,
        objectUrl: 'blob:p10-gen',
        crop: FULL_CROP_RECT,
        cropAspectPreset: 'free',
      },
      config: createDefaultGenerationConfig(),
      dispatch: (action) => {
        dispatched.push(action as { type: string; error?: string });
      },
    });
    const dispatchWorkerError = (err: ErrorEvent) => {
      if (workerOnError) {
        workerOnError(err);
      }
    };
    dispatchWorkerError({ message: 'Simulated worker failure' } as ErrorEvent);
    expect(dispatched.some((a) => a.type === 'GENERATION_FAILED')).toBe(true);
    await genCoord.dispose();

    const exportCoord = createExportCoordinator();
    exportCoord.dispose();
    await expect(
      exportCoord.startExport(
        {
          format: 'SVG',
          widthPx: 120,
          heightPx: 120,
          background: { mode: 'solid', hexColor: '#0A0B0E' },
          animated: false,
          filename: 'after-dispose',
        },
        {
          composition: {
            generationId: 1,
            seed: 1,
            aspectRatio: 1,
            widthNorm: 1,
            heightNorm: 1,
            uniqueGraphemes: ['N'],
            targets: [],
          },
          qualityTier: 'LOW',
          fontFamily: 'Inter',
          fontWeight: 600,
          uniqueGraphemes: ['N'],
        },
      ),
    ).rejects.toThrow();
  });
});
