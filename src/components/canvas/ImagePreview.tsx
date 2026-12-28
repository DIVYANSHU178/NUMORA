import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { usePortraitRenderer } from '../../hooks/usePortraitRenderer';
import { useStudioContext } from '../../hooks/useStudioContext';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import { validateCharacterSource } from '../../state/studioConfig';
import { QUALITY_TIER_PROFILES, type QualityTier } from '../../types/contracts';
import { getCroppedPixelDimensions } from '../../utils/cropMath';
import { formatAspectRatioLabel } from '../../utils/imageValidation';
import { Button } from '../ui/Button';
import { CroppedImageSurface } from '../upload/CroppedImageSurface';
import { CanvasControls } from './CanvasControls';

interface PanDragState {
  readonly startX: number;
  readonly startY: number;
}

function inferTierFromRequestedCount(
  requestedTargetCount: number,
  fallback: QualityTier,
): QualityTier {
  if (requestedTargetCount === QUALITY_TIER_PROFILES.LOW.maxParticles) return 'LOW';
  if (requestedTargetCount === QUALITY_TIER_PROFILES.MEDIUM.maxParticles) return 'MEDIUM';
  if (requestedTargetCount === QUALITY_TIER_PROFILES.HIGH.maxParticles) return 'HIGH';
  if (requestedTargetCount === QUALITY_TIER_PROFILES.ULTRA.maxParticles) return 'ULTRA';
  return fallback;
}

export function ImagePreview() {
  const { animationController } = useStudioContext();
  const {
    state,
    setZoom,
    panViewport,
    resetViewportFit,
    openCropEditor,
    requestGeneration,
    setRendererState,
  } = useStudioSettings();
  const image = state.image;
  const composition = state.generation.composition;
  const [isDragging, setIsDragging] = useState(false);
  const [sourceOverrideGenId, setSourceOverrideGenId] = useState<number | null>(null);
  const lastPointRef = useRef<PanDragState | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const stageMode: 'portrait' | 'source' =
    composition && sourceOverrideGenId === composition.generationId ? 'source' : 'portrait';

  const setStageMode = (mode: 'portrait' | 'source') => {
    setSourceOverrideGenId(mode === 'source' && composition ? composition.generationId : null);
  };

  const compositionQualityTier = composition
    ? inferTierFromRequestedCount(
        state.generation.completedRequestedTargetCount ?? state.generation.requestedTargetCount,
        state.config.qualityTier,
      )
    : state.config.qualityTier;

  const rendererHook = usePortraitRenderer({
    canvasRef,
    composition,
    compositionQualityTier,
    preflightMetrics: state.generation.preflightMetrics,
    qualityTier: state.config.qualityTier,
    backgroundColor: state.config.backgroundColor,
    backgroundResidualStrength: state.config.backgroundResidualStrength ?? 0.15,
    fontFamily: state.config.fontFamily,
    fontWeight: state.config.fontWeight,
    viewport: state.viewport,
    animationStyle: state.animationStyle,
    enabled: Boolean(image && composition),
    sourceObjectUrl: image?.objectUrl,
    sourceCrop: image?.crop,
    sourceNaturalWidthPx: image?.naturalWidth,
    sourceNaturalHeightPx: image?.naturalHeight,
    sourceExposureEV: state.config.exposureEV ?? 0,
    colorVibrance: state.config.colorVibrance ?? 1.1,
    animationController,
    onRendererStateChange: setRendererState,
  });

  if (!image) {
    return null;
  }

  const croppedDims = getCroppedPixelDimensions(
    image.naturalWidth,
    image.naturalHeight,
    image.crop,
  );
  const tierProfile = QUALITY_TIER_PROFILES[state.config.qualityTier];

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    lastPointRef.current = { startX: event.clientX, startY: event.clientY };
    setIsDragging(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!lastPointRef.current) {
      return;
    }
    const dx = event.clientX - lastPointRef.current.startX;
    const dy = event.clientY - lastPointRef.current.startY;
    lastPointRef.current = { startX: event.clientX, startY: event.clientY };
    panViewport(dx, dy);
  };

  const handlePointerUp = () => {
    lastPointRef.current = null;
    setIsDragging(false);
  };

  const croppedAspect = croppedDims.width / Math.max(1, croppedDims.height);
  const {
    metrics,
    isBuildingAtlas,
    fallbackReason,
    renderErrorCode,
    renderError,
    hardwareCapabilities,
    adaptiveQuality,
    performanceSnapshot,
    reducedMotion,
  } = rendererHook;
  const showRenderedPortrait =
    Boolean(composition) &&
    stageMode === 'portrait' &&
    !isBuildingAtlas &&
    (metrics.pipelineStatus === 'ACTIVE' || metrics.pipelineStatus === 'CONTEXT_LOST');

  const sourceValidation = validateCharacterSource(
    state.config.characterSource,
    state.config.preserveWordSpaces,
  );
  const isAnalyzing = state.generation.status === 'ANALYZING';
  const canStartGeneration = Boolean(image) && sourceValidation.valid && !isAnalyzing;

  const renderBottomStatus = () => {
    if (isAnalyzing) {
      return `Analyzing portrait in Web Worker (${state.generation.progressPercent}%)…`;
    }
    if (!composition) {
      return 'Source image ready · Click Start Generation or Generate Portrait to begin';
    }
    if (renderError) {
      return `Renderer error (${renderErrorCode ?? 'ERROR'}): ${renderError}`;
    }
    if (metrics.pipelineStatus === 'CONTEXT_LOST') {
      return 'WebGL2 GPU context lost — waiting for browser recovery…';
    }
    if (isBuildingAtlas) {
      return 'Compiling single-page GlyphAtlas and uploading Contract C instances…';
    }
    const overflowSummary =
      metrics.omittedAtlasGraphemes.length > 0
        ? ` · Atlas capacity (${metrics.atlasCapacity}) reached: omitted ${metrics.omittedAtlasGraphemes.length} grapheme(s)`
        : '';
    if (metrics.backend === 'canvas2d-fallback') {
      return `Canvas2D Fallback Active: ${metrics.instanceCount.toLocaleString('en-US')} glyphs (${state.config.qualityTier} · ${fallbackReason ?? 'WebGL2 unavailable'})${overflowSummary}`;
    }
    if (metrics.backend !== 'webgl2' || metrics.pipelineStatus !== 'ACTIVE') {
      return 'Preparing portrait renderer…';
    }
    const crispNotice = metrics.zoomExceedsCrispLimit
      ? ` · Zoom exceeds ${metrics.crispZoomLimit.toFixed(1)}× crisp atlas limit`
      : '';
    const perfNotice =
      performanceSnapshot.sampleCount > 0
        ? ` · ${performanceSnapshot.emaFps.toFixed(0)} FPS (p95 ${performanceSnapshot.p95FrameMs.toFixed(1)}ms)`
        : '';
    const adaptiveNotice = adaptiveQuality.isDegraded
      ? ` · Adaptive ${adaptiveQuality.dprScale}× DPR`
      : '';
    return `WebGL2 Rendered: ${metrics.instanceCount.toLocaleString('en-US')} glyphs (${state.config.qualityTier} · ${metrics.atlasCellSizePx || tierProfile.glyphCellSizePx}px atlas · ${metrics.effectiveDpr}× DPR)${crispNotice}${perfNotice}${adaptiveNotice}${overflowSummary}`;
  };

  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col justify-between overflow-hidden p-3 sm:p-5">
      {/* Compact top metadata strip */}
      <div className="z-10 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-[#242832] bg-[#0D0F14]/92 px-3 py-1.5 text-[11px] text-[#A0A5B0]">
          <span className="font-medium text-[#F1F2F4]">
            {showRenderedPortrait ? 'Generative Portrait' : 'Source Preview'}
          </span>
          <span aria-hidden="true" className="text-[#363D4E]">
            |
          </span>
          <span className="font-mono tabular-nums">
            {croppedDims.width} × {croppedDims.height} px
          </span>
          <span aria-hidden="true" className="text-[#363D4E]">
            ·
          </span>
          <span>{formatAspectRatioLabel(croppedDims.width, croppedDims.height)}</span>
          <span aria-hidden="true" className="text-[#363D4E]">
            ·
          </span>
          <span>
            {state.config.qualityTier} ({tierProfile.maxParticles.toLocaleString('en-US')} max)
          </span>
        </div>

        <div className="flex items-center gap-2">
          {composition ? (
            <div
              role="group"
              aria-label="Stage view mode"
              className="inline-flex rounded-lg border border-[#242832] bg-[#0D0F14]/92 p-0.5 text-[11px]"
            >
              <button
                type="button"
                aria-pressed={stageMode === 'portrait'}
                onClick={() => setStageMode('portrait')}
                className={[
                  'rounded-md px-2 py-1 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                  stageMode === 'portrait'
                    ? 'bg-[#242A38] text-[#F1F2F4]'
                    : 'text-[#8E96A4] hover:text-[#D2D6DF]',
                ].join(' ')}
              >
                Portrait
              </button>
              <button
                type="button"
                aria-pressed={stageMode === 'source'}
                onClick={() => setStageMode('source')}
                className={[
                  'rounded-md px-2 py-1 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                  stageMode === 'source'
                    ? 'bg-[#242A38] text-[#F1F2F4]'
                    : 'text-[#8E96A4] hover:text-[#D2D6DF]',
                ].join(' ')}
              >
                Source
              </button>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => openCropEditor(true)}
            className="rounded-lg border border-[#242832] bg-[#0D0F14]/92 px-2.5 py-1.5 text-[11px] font-medium text-[#D2D6DF] hover:border-[#343B4A] hover:text-white focus-visible:outline-2 focus-visible:outline-[#7C6AF6]"
          >
            Adjust Crop
          </button>
        </div>
      </div>

      {/* Centered interactive pan/zoom stage */}
      <div
        role="region"
        aria-label="Portrait stage viewport — drag to pan"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{ contain: 'layout style' }}
        className={[
          'relative my-2 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl select-none',
          isDragging ? 'cursor-grabbing' : 'cursor-grab',
        ].join(' ')}
      >
        {composition ? (
          <div
            className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-xl border border-[#2B3140] shadow-2xl"
            style={{ backgroundColor: state.config.backgroundColor }}
          >
            <canvas
              ref={canvasRef}
              data-testid="portrait-webgl-canvas"
              data-renderer-backend={metrics.backend}
              data-pipeline-status={renderError ? 'ERROR' : metrics.pipelineStatus}
              data-rendered-generation-id={state.renderer.renderedGenerationId ?? ''}
              data-error-code={renderErrorCode ?? ''}
              data-instance-count={metrics.instanceCount}
              data-omitted-atlas-count={metrics.omittedAtlasGraphemes.length}
              data-crisp-zoom-limit={metrics.crispZoomLimit.toFixed(2)}
              data-adaptive-dpr-scale={adaptiveQuality.dprScale.toFixed(2)}
              data-adaptive-degraded={adaptiveQuality.isDegraded ? 'true' : 'false'}
              data-gpu-software={hardwareCapabilities?.isSoftwareRenderer ? 'true' : 'false'}
              data-reduced-motion={reducedMotion ? 'true' : 'false'}
              aria-label="Rendered typographic portrait canvas"
              className={[
                'block h-full w-full',
                showRenderedPortrait ? 'opacity-100' : 'pointer-events-none opacity-0',
              ].join(' ')}
            />

            {!showRenderedPortrait ? (
              <div
                className="pointer-events-none absolute inset-0 flex items-center justify-center p-2.5 sm:p-3.5"
                style={{
                  transform: `translate3d(${state.viewport.panX}px, ${state.viewport.panY}px, 0) scale(${state.viewport.zoom})`,
                }}
              >
                <div
                  className="flex items-center justify-center rounded-xl border border-[#2B3140] p-2.5 sm:p-3.5"
                  style={{
                    backgroundColor: state.config.backgroundColor,
                    width: `min(540px, 78vw, calc(46dvh * ${croppedAspect.toFixed(4)}))`,
                  }}
                >
                  <CroppedImageSurface
                    src={image.objectUrl}
                    alt={`Studio preview of ${image.fileName}`}
                    naturalWidth={image.naturalWidth}
                    naturalHeight={image.naturalHeight}
                    crop={image.crop}
                    className="w-full rounded-md"
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div
            className="flex items-center justify-center rounded-xl border border-[#2B3140] p-2.5 shadow-2xl sm:p-3.5"
            style={{
              backgroundColor: state.config.backgroundColor,
              width: `min(540px, 78vw, calc(46dvh * ${croppedAspect.toFixed(4)}))`,
              transform: `translate3d(${state.viewport.panX}px, ${state.viewport.panY}px, 0) scale(${state.viewport.zoom})`,
            }}
          >
            <CroppedImageSurface
              src={image.objectUrl}
              alt={`Studio preview of ${image.fileName}`}
              naturalWidth={image.naturalWidth}
              naturalHeight={image.naturalHeight}
              crop={image.crop}
              className="w-full rounded-md"
            />
          </div>
        )}
      </div>

      {/* Source Preview explicit generation guidance bar (no auto-generation) */}
      {!composition ? (
        <div
          data-testid="source-preview-ready-bar"
          className="z-10 mb-2 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#7C6AF6]/40 bg-[#12151C]/95 px-3.5 py-2.5"
        >
          <div role="status" aria-live="polite" className="min-w-0">
            <p className="text-xs font-medium text-[#F1F2F4]">
              {isAnalyzing
                ? `Generating portrait… (${state.generation.progressPercent}%)`
                : 'Source image ready'}
            </p>
            <p className="text-[11px] text-[#A0A5B0]">
              {isAnalyzing
                ? 'Computing collision-free glyph layout locally inside Web Worker.'
                : !sourceValidation.valid
                  ? 'Enter a valid character sequence to enable portrait generation.'
                  : 'Generation has not started yet. Start whenever your crop and settings look good.'}
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            disabled={!canStartGeneration}
            aria-label="Start portrait generation from Source Preview"
            data-testid="source-preview-generate-cta"
            onClick={requestGeneration}
          >
            {isAnalyzing
              ? `Generating… (${state.generation.progressPercent}%)`
              : 'Start Generation'}
          </Button>
        </div>
      ) : null}

      {/* Bottom status + viewport toolbar */}
      <div className="z-10 flex flex-wrap items-center justify-between gap-2">
        <div
          data-testid="portrait-renderer-status"
          title={renderBottomStatus()}
          className="min-w-0 flex-1 truncate rounded-lg border border-[#242832] bg-[#0D0F14]/92 px-3 py-1.5 text-[11px] text-[#A0A5B0]"
        >
          {renderBottomStatus()}
        </div>

        <CanvasControls
          zoom={state.viewport.zoom}
          isCustomView={state.viewport.fitMode === 'custom'}
          onZoomIn={() => setZoom(state.viewport.zoom + 0.25)}
          onZoomOut={() => setZoom(state.viewport.zoom - 0.25)}
          onFit={resetViewportFit}
          onReset={resetViewportFit}
        />
      </div>
    </div>
  );
}
