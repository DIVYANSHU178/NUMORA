import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/app/App';
import { PlaybackControls } from '../../src/components/playback/PlaybackControls';
import { TimelineTrack } from '../../src/components/playback/TimelineTrack';
import { StudioContext } from '../../src/hooks/useStudioContext';
import { ExportPanel } from '../../src/components/export/ExportPanel';
import { GenerationSettings } from '../../src/components/settings/GenerationSettings';
import { StudioPage } from '../../src/pages/StudioPage';
import {
  createInitialStudioState,
  formatGenerationRendererStatus,
  type StudioRendererState,
} from '../../src/state/studioConfig';
import { studioReducer } from '../../src/state/studioReducer';

describe('Phase 2 studio UI rendering and honest gating', () => {
  it('renders complete studio workspace with empty canvas, disabled transport, and 6.5s timeline markers', () => {
    const html = renderToStaticMarkup(createElement(App));

    expect(html).toContain('NUMORA');
    expect(html).toContain('Load a Portrait Photograph');
    expect(html).toContain('Generate Portrait');
    expect(html).toContain('disabled=""');
    expect(html).toContain('0.00s / 6.50s');
    expect(html).toContain('Emergence');
    expect(html).toContain('Inward Flight');
    expect(html).toContain('ULTRA');
  });

  it('renders disabled playback controls when animation engine is unavailable', () => {
    const playbackHtml = renderToStaticMarkup(createElement(PlaybackControls, { enabled: false }));
    expect(playbackHtml).toContain('aria-label="Restart playback"');
    expect(playbackHtml).toContain('aria-label="Play animation"');
    expect(playbackHtml).toContain('disabled=""');

    const trackHtml = renderToStaticMarkup(createElement(TimelineTrack, { available: false }));
    expect(trackHtml).toContain('Timeline unavailable until portrait is generated');
    expect(trackHtml).toContain('0.00s / 6.50s');
  });

  it('renders image preview, crop trigger, and honest Phase 2 notice when local image is loaded', () => {
    let state = createInitialStudioState();
    state = studioReducer(state, {
      type: 'SET_IMAGE_SOURCE',
      image: {
        fileName: 'studio-subject.png',
        mimeType: 'image/png',
        format: 'PNG',
        fileSizeBytes: 4096,
        naturalWidth: 1000,
        naturalHeight: 1250,
        objectUrl: 'blob:numora-unit-preview',
      },
    });
    state = studioReducer(state, { type: 'REQUEST_GENERATION' });

    const html = renderToStaticMarkup(
      createElement(
        StudioContext.Provider,
        { value: { state, dispatch: () => {} } },
        createElement(StudioPage),
      ),
    );

    expect(html).toContain('studio-subject.png');
    expect(html).toContain('1000 × 1250');
    expect(html).toContain('Adjust Crop');
    expect(html).toContain('Phase 3 Generation Status');
  });

  it('renders Export dialog formats and local-first disclosure without triggering fake downloads', () => {
    let state = createInitialStudioState();
    state = studioReducer(state, { type: 'OPEN_EXPORT_DIALOG', open: true });
    state = studioReducer(state, { type: 'SUBMIT_EXPORT_REQUEST' });

    const html = renderToStaticMarkup(
      createElement(
        StudioContext.Provider,
        { value: { state, dispatch: () => {} } },
        createElement(ExportPanel),
      ),
    );

    expect(html).toContain('PNG');
    expect(html).toContain('JPEG');
    expect(html).toContain('SVG');
    expect(html).toContain('MP4');
    expect(html).toContain('WEBM');
    expect(html).toContain('GIF');
    expect(html).toContain('Local-first guarantee');
    expect(html).toContain('Phase 8');
  });

  it('F4-05 & F4-04: displays accurate renderer backend status across all 6 states and surfaces atlas overflow warnings', () => {
    const baseRenderer: StudioRendererState = {
      backend: 'none',
      pipelineStatus: 'IDLE',
      errorCode: null,
      errorMessage: null,
      fallbackReason: null,
      crispZoomLimit: 1,
      omittedAtlasGraphemes: [],
      atlasCapacity: 0,
    };

    expect(
      formatGenerationRendererStatus(
        { ...baseRenderer, backend: 'webgl2', pipelineStatus: 'ACTIVE' },
        true,
        false,
      ),
    ).toContain('WebGL2 GPU glyph renderer active');
    const fbStatus = formatGenerationRendererStatus(
      {
        ...baseRenderer,
        backend: 'canvas2d-fallback',
        pipelineStatus: 'ACTIVE',
        fallbackReason: 'No WebGL2',
      },
      true,
      false,
    );
    expect(fbStatus).toContain('Canvas2D fallback renderer active');
    expect(fbStatus).not.toContain('WebGL2 GPU');

    expect(
      formatGenerationRendererStatus(
        { ...baseRenderer, backend: 'webgl2', pipelineStatus: 'CONTEXT_LOST' },
        true,
        false,
      ),
    ).toContain('WebGL2 context lost');
    expect(
      formatGenerationRendererStatus(
        {
          ...baseRenderer,
          backend: 'none',
          pipelineStatus: 'ERROR',
          errorCode: 'SHADER_COMPILE_FAILED',
          errorMessage: 'Mock compile error',
        },
        true,
        false,
      ),
    ).toContain('SHADER_COMPILE_FAILED');
    expect(formatGenerationRendererStatus(baseRenderer, false, false)).toBe(
      'No active portrait render.',
    );
    expect(
      formatGenerationRendererStatus({ ...baseRenderer, pipelineStatus: 'DISPOSED' }, true, false),
    ).toContain('disposed');

    // SSR component verification with Canvas2D fallback + overflow graphemes
    let state = createInitialStudioState();
    state = studioReducer(state, {
      type: 'SET_IMAGE_SOURCE',
      image: {
        fileName: 'studio-subject.png',
        mimeType: 'image/png',
        format: 'PNG',
        fileSizeBytes: 4096,
        naturalWidth: 800,
        naturalHeight: 800,
        objectUrl: 'blob:numora-unit-preview',
      },
    });
    state = studioReducer(state, {
      type: 'GENERATION_STARTED',
      generationId: 1,
      requestedTargetCount: 100,
      unsupportedGraphemes: [],
    });
    state = studioReducer(state, {
      type: 'GENERATION_COMPLETED',
      generationId: 1,
      composition: {
        generationId: 1,
        seed: 1,
        aspectRatio: 1,
        widthNorm: 1,
        heightNorm: 1,
        uniqueGraphemes: ['A'],
        targets: [],
      },
      requestedTargetCount: 100,
      analysisTimeMs: 12,
      passCounts: [0, 0, 0],
      unsupportedGraphemes: [],
    });
    state = studioReducer(state, {
      type: 'SET_RENDERER_STATE',
      renderer: {
        ...baseRenderer,
        backend: 'canvas2d-fallback',
        pipelineStatus: 'ACTIVE',
        fallbackReason: 'WebGL2 unavailable',
        atlasCapacity: 144,
        omittedAtlasGraphemes: ['Z', 'Ω'],
      },
    });

    const settingsHtml = renderToStaticMarkup(
      createElement(
        StudioContext.Provider,
        { value: { state, dispatch: () => {} } },
        createElement(GenerationSettings),
      ),
    );
    expect(settingsHtml).toContain('Canvas2D fallback renderer active; GPU rendering unavailable.');
    expect(settingsHtml).not.toContain('WebGL2 GPU glyph renderer active');
    expect(settingsHtml).toContain('atlas capacity (144)');
    expect(settingsHtml).toContain('omitted 2 unique grapheme(s)');
  });
});
