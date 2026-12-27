import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  BYTES_PER_RGBA_PIXEL,
  EXPORT_LIMITS,
  REFERENCE_64MP_PIXELS,
  calculate64MpReferenceMemory,
  computeAspectFittedDimensions,
  computeLockedAspectDimensionPair,
  computeRecommendedSafeDimensions,
  createExportCoordinator,
  detectSyncExportCapabilities,
  estimateExportMemoryAndLimits,
  initiateBlobDownload,
  type CapabilityProbeEnvironment,
  type ExportCapabilitiesSnapshot,
  type ExportEncoderAdapter,
  type ExportFormat,
} from '../../src/engine/export';
import { ExportPanel } from '../../src/components/export/ExportPanel';
import { ExportFormatSelector } from '../../src/components/export/ExportFormatSelector';
import { ExportFormatSettings } from '../../src/components/export/ExportFormatSettings';
import { ExportResolutionAndMemory } from '../../src/components/export/ExportResolutionAndMemory';
import { ExportStatusFooter } from '../../src/components/export/ExportStatusFooter';
import {
  buildExportCompositionInput,
  buildExportRequestFromDraft,
  evaluateExportPrecheck,
} from '../../src/hooks/useExportWorkflow';
import { StudioContext } from '../../src/hooks/useStudioContext';
import {
  DEFAULT_EXPORT_DRAFT,
  createInitialStudioState,
  type ExportDraftSettings,
} from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';
import type { GlyphPriority, PortraitComposition } from '../../src/types/contracts';

function makeComposition(targetCount = 12): PortraitComposition {
  const uniqueGraphemes = ['N', 'U', 'M', 'O', 'R', 'A'];
  const targets = Array.from({ length: targetCount }, (_, i) => ({
    id: i + 1,
    char: uniqueGraphemes[i % uniqueGraphemes.length]!,
    glyphIndex: i % uniqueGraphemes.length,
    targetX: -0.2 + (i % 4) * 0.12,
    targetY: -0.25 + Math.floor(i / 4) * 0.18,
    colorR: 0.9,
    colorG: 0.7,
    colorB: 0.4,
    targetAlpha: 1,
    targetSize: 0.08,
    targetRotation: 0,
    priority: (i % 3) as GlyphPriority,
  }));

  return {
    generationId: 901,
    seed: 123456,
    aspectRatio: 0.8,
    widthNorm: 0.8,
    heightNorm: 1,
    uniqueGraphemes,
    targets,
  };
}

function makeReadyStudioState() {
  let state = createInitialStudioState();
  state = studioReducer(state, {
    type: 'SET_IMAGE_SOURCE',
    image: {
      fileName: 'portrait-master.png',
      mimeType: 'image/png',
      format: 'PNG',
      fileSizeBytes: 256_000,
      naturalWidth: 1600,
      naturalHeight: 2000,
      objectUrl: 'blob:unit-ready',
    },
  });
  state = studioReducer(state, {
    type: 'GENERATION_STARTED',
    generationId: 901,
    requestedTargetCount: 6000,
    unsupportedGraphemes: [],
  });
  state = studioReducer(state, {
    type: 'GENERATION_COMPLETED',
    generationId: 901,
    composition: makeComposition(12),
    requestedTargetCount: 6000,
    analysisTimeMs: 42,
    passCounts: [4, 4, 4],
    unsupportedGraphemes: [],
  });
  return state;
}

function makeCapabilities(overrides?: Partial<{ mp4Usable: boolean; webmFallback: boolean }>) {
  const env: CapabilityProbeEnvironment = {
    hasDocument: true,
    createCanvas: () => ({ getContext: () => ({}), toBlob: () => undefined }),
    mediaRecorderClass: {
      isTypeSupported: (mime) => mime === 'video/webm;codecs=vp8' || mime === 'video/webm',
    },
    blobCtor: Blob,
    urlClass: { createObjectURL: () => 'blob:test', revokeObjectURL: () => undefined },
  };
  const base = detectSyncExportCapabilities(env);
  if (!overrides) {
    return base;
  }
  const formats: ExportCapabilitiesSnapshot['formats'] = {
    ...base.formats,
    MP4: {
      ...base.formats.MP4,
      usable: overrides.mp4Usable ?? base.formats.MP4.usable,
      codecSupported: overrides.mp4Usable ?? base.formats.MP4.codecSupported,
      supportedMimeTypes: overrides.mp4Usable ? ['video/mp4;codecs=avc1.42E01E'] : [],
      reason: overrides.mp4Usable
        ? 'Ready.'
        : 'No supported MP4/H.264 WebCodecs AVC codec reported by this browser.',
    },
  };
  return {
    ...base,
    codecs: {
      ...base.codecs,
      webCodecsVp8: overrides.webmFallback ? false : base.codecs.webCodecsVp8,
      webCodecsVp9: overrides.webmFallback ? false : base.codecs.webCodecsVp9,
    },
    formats,
  };
}

describe('Phase 8.5 Export Resolution, Memory Estimation & 64MP Safety Bounds', () => {
  it('computes exact 64MP reference memory in both decimal MB and binary MiB and rejects 64MP inputs upfront', () => {
    const ref64 = calculate64MpReferenceMemory();
    expect(ref64.pixelCount).toBe(REFERENCE_64MP_PIXELS);
    expect(ref64.rawSingleRgbaBytes).toBe(64_000_000 * BYTES_PER_RGBA_PIXEL);
    expect(ref64.rawSingleRgbaBytes).toBe(256_000_000);
    expect(ref64.rawSingleRgbaDecimalMb).toBe(256);
    expect(ref64.rawSingleRgbaBinaryMib).toBeCloseTo(244.140625, 4);
    expect(ref64.estimatedPeakAppMemoryBytes).toBeGreaterThan(ref64.rawSingleRgbaBytes * 2);

    const est64MpPng = estimateExportMemoryAndLimits({
      format: 'PNG',
      animated: false,
      widthPx: 8000,
      heightPx: 8000,
      targetCount: 15000,
      fps: 1,
    });
    expect(est64MpPng.pixelCount).toBe(64_000_000);
    expect(est64MpPng.singleFrameRgbaBytes).toBe(256_000_000);
    expect(est64MpPng.peakWorkingAppMemoryBytes).toBeGreaterThan(750_000_000);
    expect(est64MpPng.exceedsSafeLimit).toBe(true);
    expect(est64MpPng.limitExceededReason).toContain('64.00 MP');

    // Static safe boundary at 4096x4096 = 16,777,216 passes cleanly
    const est4096 = estimateExportMemoryAndLimits({
      format: 'PNG',
      animated: false,
      widthPx: 4096,
      heightPx: 4096,
      targetCount: 15000,
      fps: 1,
    });
    expect(est4096.exceedsSafeLimit).toBe(false);
    expect(est4096.singleFrameRgbaBytes).toBe(16_777_216 * 4);

    // 4097x4096 exceeds static pixel ceiling cleanly
    const estOverStatic = estimateExportMemoryAndLimits({
      format: 'JPEG',
      animated: false,
      widthPx: 4097,
      heightPx: 4096,
      targetCount: 15000,
      fps: 1,
    });
    expect(estOverStatic.exceedsSafeLimit).toBe(true);

    // Pure SVG allocates 0 RGBA framebuffers
    const estSvg = estimateExportMemoryAndLimits({
      format: 'SVG',
      animated: false,
      widthPx: 4096,
      heightPx: 4096,
      targetCount: 15000,
      fps: 1,
    });
    expect(estSvg.singleFrameRgbaBytes).toBe(0);
    expect(estSvg.workingFrameBuffersBytes).toBe(0);
    expect(estSvg.exceedsSafeLimit).toBe(false);

    // Animated path memory distinguishes frame count & enforces 2.07 MP limit cleanly
    const est1080Mp4 = estimateExportMemoryAndLimits({
      format: 'MP4',
      animated: true,
      widthPx: 1920,
      heightPx: 1080,
      targetCount: 6000,
      fps: 30,
    });
    expect(est1080Mp4.frameCount).toBe(195);
    expect(est1080Mp4.exceedsSafeLimit).toBe(false);

    const estOverAnim = estimateExportMemoryAndLimits({
      format: 'WEBM',
      animated: true,
      widthPx: 2560,
      heightPx: 1440,
      targetCount: 6000,
      fps: 30,
    });
    expect(estOverAnim.exceedsSafeLimit).toBe(true);
    expect(estOverAnim.limitExceededReason).toContain('2.07 MP');
  });

  it('preserves aspect ratio across presets, locked inputs, MP4 even alignment, and safe snap recovery', () => {
    const fittedStatic = computeAspectFittedDimensions({
      longestEdgePx: 2048,
      aspectRatio: 0.8,
      format: 'PNG',
      animated: false,
    });
    expect(fittedStatic).toEqual({ widthPx: 1638, heightPx: 2048 });

    const fittedMp4Odd = computeAspectFittedDimensions({
      longestEdgePx: 1080,
      aspectRatio: 0.777,
      format: 'MP4',
      animated: true,
    });
    expect(fittedMp4Odd.widthPx % 2).toBe(0);
    expect(fittedMp4Odd.heightPx % 2).toBe(0);
    expect(fittedMp4Odd.widthPx * fittedMp4Odd.heightPx).toBeLessThanOrEqual(
      EXPORT_LIMITS.maxAnimatedPixels,
    );

    const lockedPair = computeLockedAspectDimensionPair({
      changedEdge: 'width',
      rawValue: 1000,
      aspectRatio: 0.8,
      ensureEven: true,
    });
    expect(lockedPair).toEqual({ widthPx: 1000, heightPx: 1250 });

    const safe64 = computeRecommendedSafeDimensions({
      widthPx: 8000,
      heightPx: 8000,
      format: 'PNG',
      animated: false,
      aspectRatio: 1,
    });
    expect(safe64.widthPx * safe64.heightPx).toBeLessThanOrEqual(EXPORT_LIMITS.maxStaticPixels);
    expect(safe64).toEqual({ widthPx: 4096, heightPx: 4096 });
  });
});

describe('Phase 8.5 Request Mapping, Capability Precheck & UI Component Visibility', () => {
  it('translates ExportDraftSettings faithfully into format-accurate ExportRequest payloads', () => {
    const baseDraft: ExportDraftSettings = {
      ...DEFAULT_EXPORT_DRAFT,
      transparentBackground: true,
      backgroundHexColor: '#131722',
      jpegQuality: 0.84,
      videoFps: 24,
      gifFps: 15,
      gifMaxColors: 128,
      svgPrecision: 3,
      svgIncludeMetadata: false,
      filenameStem: 'Custom Portrait',
    };

    const pngReq = buildExportRequestFromDraft({ ...baseDraft, format: 'PNG' });
    expect(pngReq.animated).toBe(false);
    expect(pngReq.background).toEqual({ mode: 'transparent' });
    expect(pngReq.quality).toBeUndefined();

    // JPEG forces solid background even if transparentBackground was checked on PNG/SVG
    const jpegReq = buildExportRequestFromDraft({ ...baseDraft, format: 'JPEG' });
    expect(jpegReq.animated).toBe(false);
    expect(jpegReq.background).toEqual({ mode: 'solid', hexColor: '#131722' });
    expect(jpegReq.quality).toBe(0.84);

    const svgReq = buildExportRequestFromDraft({ ...baseDraft, format: 'SVG' });
    expect(svgReq.formatOptions?.svg).toEqual({ includeMetadata: false, precision: 3 });

    const gifReq = buildExportRequestFromDraft({
      ...baseDraft,
      format: 'GIF',
      widthPx: 640,
      heightPx: 800,
    });
    expect(gifReq.animated).toBe(true);
    expect(gifReq.background).toEqual({ mode: 'transparent' });
    expect(gifReq.formatOptions?.gif).toEqual({ fps: 15, maxColors: 128 });

    const webmReq = buildExportRequestFromDraft({
      ...baseDraft,
      format: 'WEBM',
      widthPx: 640,
      heightPx: 800,
    });
    expect(webmReq.animated).toBe(true);
    expect(webmReq.background).toEqual({ mode: 'solid', hexColor: '#131722' });
    expect(webmReq.formatOptions?.video).toEqual({ fps: 24 });

    const mp4Req = buildExportRequestFromDraft({
      ...baseDraft,
      format: 'MP4',
      widthPx: 640,
      heightPx: 800,
    });
    expect(mp4Req.animated).toBe(true);
    expect(mp4Req.background).toEqual({ mode: 'solid', hexColor: '#131722' });
  });

  it('prevents exporting missing portraits, oversized 64MP requests, odd MP4 dimensions, and unsupported formats', () => {
    const capsUnsupportedMp4 = makeCapabilities({ mp4Usable: false, webmFallback: true });
    const estOk = estimateExportMemoryAndLimits({
      format: 'MP4',
      animated: true,
      widthPx: 640,
      heightPx: 800,
      targetCount: 12,
      fps: 30,
    });

    const missingComp = evaluateExportPrecheck({
      hasComposition: false,
      isAnalyzing: false,
      isRunning: false,
      request: buildExportRequestFromDraft(DEFAULT_EXPORT_DRAFT),
      memoryEstimate: estOk,
      capabilities: capsUnsupportedMp4,
    });
    expect(missingComp.canExport).toBe(false);

    const oddMp4 = evaluateExportPrecheck({
      hasComposition: true,
      isAnalyzing: false,
      isRunning: false,
      request: buildExportRequestFromDraft({
        ...DEFAULT_EXPORT_DRAFT,
        format: 'MP4',
        widthPx: 641,
        heightPx: 800,
      }),
      memoryEstimate: estOk,
      capabilities: makeCapabilities({ mp4Usable: true }),
    });
    expect(oddMp4.canExport).toBe(false);
    expect(oddMp4.needsEvenDimensions).toBe(true);

    const unavailableMp4 = evaluateExportPrecheck({
      hasComposition: true,
      isAnalyzing: false,
      isRunning: false,
      request: buildExportRequestFromDraft({
        ...DEFAULT_EXPORT_DRAFT,
        format: 'MP4',
        widthPx: 640,
        heightPx: 800,
      }),
      memoryEstimate: estOk,
      capabilities: capsUnsupportedMp4,
    });
    expect(unavailableMp4.canExport).toBe(false);
    expect(unavailableMp4.reason).toContain('MP4');

    const oversized64Mp = evaluateExportPrecheck({
      hasComposition: true,
      isAnalyzing: false,
      isRunning: false,
      request: buildExportRequestFromDraft({
        ...DEFAULT_EXPORT_DRAFT,
        format: 'PNG',
        widthPx: 8000,
        heightPx: 8000,
      }),
      memoryEstimate: estimateExportMemoryAndLimits({
        format: 'PNG',
        animated: false,
        widthPx: 8000,
        heightPx: 8000,
        targetCount: 12,
        fps: 1,
      }),
      capabilities: capsUnsupportedMp4,
    });
    expect(oversized64Mp.canExport).toBe(false);
    expect(oversized64Mp.reason).toContain('64.00 MP');
  });

  it('renders static/animated categories, format-specific settings, memory card, and lifecycle states honestly', () => {
    const readyState = makeReadyStudioState();
    const compInput = buildExportCompositionInput(readyState);
    expect(compInput).not.toBeNull();
    expect(compInput?.composition.targets.length).toBe(12);

    const caps = makeCapabilities({ mp4Usable: false, webmFallback: true });

    const selectorHtml = renderToStaticMarkup(
      createElement(ExportFormatSelector, {
        selectedFormat: 'WEBM',
        capabilities: caps,
        usesWebmFallback: true,
        disabled: false,
        onSelectFormat: () => {},
      }),
    );
    expect(selectorHtml).toContain('Static Artwork');
    expect(selectorHtml).toContain('Animated Artwork (6.5s)');
    expect(selectorHtml).toContain('Fallback');
    expect(selectorHtml).toContain('Unavailable');

    const jpegSettingsHtml = renderToStaticMarkup(
      createElement(ExportFormatSettings, {
        draft: { ...DEFAULT_EXPORT_DRAFT, format: 'JPEG' },
        studioBackgroundHex: '#07080B',
        capabilities: caps,
        usesWebmFallback: false,
        disabled: false,
        onUpdateDraft: () => {},
        onSelectFormat: () => {},
      }),
    );
    expect(jpegSettingsHtml).toContain('JPEG Compression Quality');
    expect(jpegSettingsHtml).toContain('Solid background required');
    expect(jpegSettingsHtml).not.toContain('Transparent Background');

    const svgSettingsHtml = renderToStaticMarkup(
      createElement(ExportFormatSettings, {
        draft: { ...DEFAULT_EXPORT_DRAFT, format: 'SVG' },
        studioBackgroundHex: '#07080B',
        capabilities: caps,
        usesWebmFallback: false,
        disabled: false,
        onUpdateDraft: () => {},
        onSelectFormat: () => {},
      }),
    );
    expect(svgSettingsHtml).toContain('without embedded WOFF2 binaries');
    expect(svgSettingsHtml).toContain('Transparent Background');

    const gifSettingsHtml = renderToStaticMarkup(
      createElement(ExportFormatSettings, {
        draft: { ...DEFAULT_EXPORT_DRAFT, format: 'GIF', widthPx: 640, heightPx: 800 },
        studioBackgroundHex: '#07080B',
        capabilities: caps,
        usesWebmFallback: false,
        disabled: false,
        onUpdateDraft: () => {},
        onSelectFormat: () => {},
      }),
    );
    expect(gifSettingsHtml).toContain('1-bit palette transparency');
    expect(gifSettingsHtml).toContain('GIF Frame Rate');

    const mp4UnavailableHtml = renderToStaticMarkup(
      createElement(ExportFormatSettings, {
        draft: { ...DEFAULT_EXPORT_DRAFT, format: 'MP4', widthPx: 640, heightPx: 800 },
        studioBackgroundHex: '#07080B',
        capabilities: caps,
        usesWebmFallback: true,
        disabled: false,
        onUpdateDraft: () => {},
        onSelectFormat: () => {},
      }),
    );
    expect(mp4UnavailableHtml).toContain('Switch to WebM');

    const oversizedMemHtml = renderToStaticMarkup(
      createElement(ExportResolutionAndMemory, {
        draft: { ...DEFAULT_EXPORT_DRAFT, format: 'PNG', widthPx: 8000, heightPx: 8000 },
        aspectRatio: 1,
        memoryEstimate: estimateExportMemoryAndLimits({
          format: 'PNG',
          animated: false,
          widthPx: 8000,
          heightPx: 8000,
          targetCount: 12,
          fps: 1,
        }),
        needsEvenDimensions: false,
        disabled: false,
        onUpdateDraft: () => {},
      }),
    );
    expect(oversizedMemHtml).toContain('Apply Safe Resolution');
    expect(oversizedMemHtml).toContain('64 MP Memory Safety Reference');

    const errorFooterHtml = renderToStaticMarkup(
      createElement(ExportStatusFooter, {
        format: 'MP4',
        widthPx: 640,
        heightPx: 800,
        jobSnapshot: {
          status: 'ERROR',
          jobId: 4,
          progress: null,
          result: null,
          error: { code: 'ENCODING_FAILED', message: 'Encoder hardware reset.' },
        },
        precheck: { canExport: true, reason: null, needsEvenDimensions: false },
        isRunning: false,
        lastDownloadReceipt: null,
        downloadError: null,
        exportNotice: null,
        onClose: () => {},
        onStartExport: () => {},
        onCancelExport: () => {},
        onDownloadResult: () => {},
        onResetJob: () => {},
      }),
    );
    expect(errorFooterHtml).toContain('Export Failed (ENCODING_FAILED)');
    expect(errorFooterHtml).toContain('Retry Export');

    const fullPanelState = studioReducer(readyState, { type: 'OPEN_EXPORT_DIALOG', open: true });
    const fullPanelHtml = renderToStaticMarkup(
      createElement(
        StudioContext.Provider,
        { value: { state: fullPanelState, dispatch: () => {} } },
        createElement(ExportPanel),
      ),
    );
    expect(fullPanelHtml).toContain('Completed Artwork');
    expect(fullPanelHtml).toContain('Export PNG');
  });
});

describe('Phase 8.5 Export Coordinator Integration Across All 6 Formats, Download Lifecycle & Recovery', () => {
  it('routes all 6 formats through ExportCoordinator with real settings, enforces cancellation/errors, and revokes download ObjectURLs cleanly', async () => {
    const receivedRequests: Array<{
      format: ExportFormat;
      width: number;
      quality?: number | undefined;
    }> = [];
    let failNextPng = true;

    const fakeBlobByFormat: Readonly<Record<ExportFormat, { mime: string; payload: string }>> = {
      PNG: { mime: 'image/png', payload: 'PNG-BYTES' },
      JPEG: { mime: 'image/jpeg', payload: 'JPG-BYTES' },
      SVG: {
        mime: 'image/svg+xml',
        payload:
          '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="200"><text>N</text></svg>',
      },
      GIF: { mime: 'image/gif', payload: 'GIF89a-BYTES' },
      WEBM: { mime: 'video/webm;codecs=vp9', payload: 'WEBM-BYTES' },
      MP4: { mime: 'video/mp4;codecs=avc1.42E01E', payload: 'MP4-BYTES' },
    };

    const encoders: ExportEncoderAdapter[] = (
      ['PNG', 'JPEG', 'SVG', 'GIF', 'WEBM', 'MP4'] as const
    ).map((format) => ({
      format,
      async encode({ request, signal, onProgress }) {
        receivedRequests.push({
          format: request.format,
          width: request.widthPx,
          quality: request.quality,
        });
        onProgress(1, 2, `Encoding ${format} step 1`);
        await new Promise((r) => setTimeout(r, 8));
        if (signal.aborted) {
          throw new Error('Aborted');
        }
        if (format === 'PNG' && failNextPng) {
          failNextPng = false;
          throw new Error('Simulated transient PNG encode failure');
        }
        onProgress(2, 2, `Encoding ${format} complete`);
        const meta = fakeBlobByFormat[format];
        return {
          blob: new Blob([meta.payload], { type: meta.mime }),
          mimeType: meta.mime,
        };
      },
    }));

    const coord = createExportCoordinator({
      encoders,
      capabilityEnvironment: {
        hasDocument: true,
        createCanvas: () => ({ getContext: () => ({}), toBlob: () => undefined }),
        mediaRecorderClass: { isTypeSupported: () => true },
        videoEncoderClass: { isConfigSupported: async () => ({ supported: true }) },
        blobCtor: Blob,
        urlClass: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => undefined },
      },
    });

    const ready = makeReadyStudioState();
    const compInput = buildExportCompositionInput(ready)!;

    // 1. Recoverable error + Retry succeeds
    const pngReq = buildExportRequestFromDraft({
      ...DEFAULT_EXPORT_DRAFT,
      format: 'PNG',
      widthPx: 512,
      heightPx: 640,
    });
    await expect(coord.startExport(pngReq, compInput)).rejects.toThrow();
    expect(coord.getSnapshot().status).toBe('ERROR');

    const retried = await coord.startExport(pngReq, compInput);
    expect(retried.format).toBe('PNG');
    expect(coord.getSnapshot().status).toBe('COMPLETED');

    // 2. Duplicate concurrent export blocked while active
    const slowReq = buildExportRequestFromDraft({
      ...DEFAULT_EXPORT_DRAFT,
      format: 'GIF',
      widthPx: 320,
      heightPx: 400,
    });
    const inFlight = coord.startExport(slowReq, compInput);
    await expect(coord.startExport(pngReq, compInput)).rejects.toMatchObject({
      code: 'CONCURRENT_EXPORT',
    });
    expect(coord.cancelCurrentExport()).toBe(true);
    await expect(inFlight).rejects.toMatchObject({ code: 'CANCELLED' });

    // 3. Complete remaining formats (JPEG, SVG, GIF, WEBM, MP4) and verify download ObjectURL cleanup
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlCounter = 0;

    for (const format of ['JPEG', 'SVG', 'GIF', 'WEBM', 'MP4'] as const) {
      const req = buildExportRequestFromDraft({
        ...DEFAULT_EXPORT_DRAFT,
        format,
        widthPx: 320,
        heightPx: 400,
        jpegQuality: 0.88,
      });
      const result = await coord.startExport(req, compInput);
      const receipt = initiateBlobDownload(result.blob, result.format, result.filename, {
        revokeDelayMs: 0,
        urlApi: {
          createObjectURL: () => {
            urlCounter += 1;
            const u = `blob:p85-${urlCounter}`;
            createdUrls.push(u);
            return u;
          },
          revokeObjectURL: (u) => {
            revokedUrls.push(u);
          },
        },
        anchorTrigger: vi.fn(),
      });
      expect(receipt.objectUrlRevoked).toBe(true);
      expect(receipt.filename).toMatch(
        new RegExp(`\\.${format === 'JPEG' ? 'jpg' : format.toLowerCase()}$`),
      );
    }

    expect(createdUrls).toHaveLength(5);
    expect(revokedUrls).toEqual(createdUrls);
    expect(receivedRequests.some((r) => r.format === 'JPEG' && r.quality === 0.88)).toBe(true);

    coord.dispose();
  });
});
