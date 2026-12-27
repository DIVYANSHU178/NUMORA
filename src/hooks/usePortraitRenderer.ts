import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  QUALITY_TIER_PROFILES,
  type PortraitComposition,
  type QualityTier,
  type TypographyMetricsPreflight,
} from '../types/contracts';
import type { ParticleAnimationController } from '../engine/animation/particleAnimationController';
import { DEFAULT_ANIMATION_STYLE, type AnimationStyle } from '../engine/animation/animationStyles';
import { generateTrajectoriesForStyleCooperative } from '../engine/animation/styles/animationStyleRegistry';
import { computeCanonicalViewportBounds } from '../engine/animation/particleTrajectory';
import type { CanvasViewportState, StudioRendererState } from '../state/studioConfig';
import { Canvas2DFallbackPortraitRenderer } from '../engine/renderer/canvas2dFallbackRenderer';
import { DEFAULT_PORTRAIT_FIT_COVERAGE } from '../engine/renderer/coordinates';
import {
  RendererError,
  type ActiveRendererBackend,
  type PortraitRendererMetrics,
  type RendererErrorCode,
  type RendererPipelineLifecycleStatus,
} from '../engine/renderer/rendererTypes';
import { WebGL2PortraitRenderer } from '../engine/renderer/webglPortraitRenderer';
import {
  AdaptiveQualityController,
  FramePerformanceMonitor,
  type AdaptiveQualityState,
  type FramePerformanceSnapshot,
  type HardwareCapabilityReport,
} from '../engine/performance';
import {
  DEFAULT_ATLAS_CHUNK_BUDGET_MS,
  GlyphAtlasError,
  buildSinglePageGlyphAtlas,
  type BuiltGlyphAtlas,
} from '../engine/typography/glyphAtlas';
import {
  disposeGlyphRasterWorker,
  getGlyphRasterWorkerState,
} from '../engine/typography/glyphRasterClient';
import {
  prepareCroppedSourceTexture,
  type PreparedSourceTexture,
} from '../engine/renderer/sourceTextureResource';
import type { CropRect } from '../types/contracts';

export interface UsePortraitRendererParams {
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly composition: PortraitComposition | null;
  readonly compositionQualityTier?: QualityTier | undefined;
  readonly preflightMetrics: TypographyMetricsPreflight | null;
  readonly qualityTier: QualityTier;
  readonly backgroundColor: string;
  readonly backgroundResidualStrength?: number | undefined;
  readonly colorVibrance?: number | undefined;
  readonly fontFamily: string;
  readonly fontWeight: 400 | 600 | 700;
  readonly viewport: CanvasViewportState;
  readonly animationStyle?: AnimationStyle | undefined;
  readonly enabled: boolean;
  readonly animationController?: ParticleAnimationController | undefined;
  readonly onRendererStateChange?: ((nextState: StudioRendererState) => void) | undefined;
  readonly sourceObjectUrl?: string | undefined;
  readonly sourceCrop?: CropRect | undefined;
  readonly sourceNaturalWidthPx?: number | undefined;
  readonly sourceNaturalHeightPx?: number | undefined;
  /** Phase 6F-B: exposure EV applied to the prepared source texture (0 = identity). */
  readonly sourceExposureEV?: number | undefined;
}

export interface PortraitRendererHookState {
  readonly metrics: PortraitRendererMetrics;
  readonly isBuildingAtlas: boolean;
  readonly fallbackReason: string | null;
  readonly renderErrorCode: RendererErrorCode | null;
  readonly renderError: string | null;
  readonly activeBackend: ActiveRendererBackend;
  readonly hardwareCapabilities: HardwareCapabilityReport | null;
  readonly adaptiveQuality: AdaptiveQualityState;
  readonly performanceSnapshot: FramePerformanceSnapshot;
  /** Reactive prefers-reduced-motion state (not per-frame). */
  readonly reducedMotion: boolean;
}

export interface AcquiredPortraitRendererResult {
  readonly renderer: WebGL2PortraitRenderer | Canvas2DFallbackPortraitRenderer | null;
  readonly backend: ActiveRendererBackend;
  readonly pipelineStatus: RendererPipelineLifecycleStatus;
  readonly fallbackReason: string | null;
  readonly errorCode: RendererErrorCode | null;
  readonly errorMessage: string | null;
}

/**
 * Pure renderer acquisition helper enforcing F4-01 Case A / B / C separation:
 * - Case B: WebGL2 succeeds -> 'webgl2'
 * - Case A: WebGL2 unavailable (`WEBGL2_UNAVAILABLE`) -> try Canvas2D on un-locked canvas
 * - Case C: WebGL2 context acquired but shader/program/resource init fails -> NEVER call `getContext('2d')`
 *   on that WebGL2-locked canvas; preserve exact original error code and message with status `'ERROR'`.
 */
export function acquirePortraitRendererBackend(
  canvas: HTMLCanvasElement,
  params: {
    readonly qualityTier: QualityTier;
    readonly backgroundColor: string;
    readonly backgroundResidualStrength?: number | undefined;
    readonly colorVibrance?: number | undefined;
    readonly fontFamily: string;
    readonly fontWeight: 400 | 600 | 700;
    readonly deferPipelineInit?: boolean | undefined;
    readonly onMetricsChange: (metrics: PortraitRendererMetrics) => void;
    readonly onError: (error: RendererError) => void;
    readonly onContextLost?: (() => void) | undefined;
    readonly onContextRestored?: (() => void) | undefined;
  },
): AcquiredPortraitRendererResult {
  try {
    const webglRenderer = new WebGL2PortraitRenderer(canvas, {
      qualityTier: params.qualityTier,
      backgroundColor: params.backgroundColor,
      backgroundResidualStrength: params.backgroundResidualStrength,
      colorVibrance: params.colorVibrance,
      deferPipelineInit: params.deferPipelineInit,
      onMetricsChange: params.onMetricsChange,
      onError: params.onError,
      onContextLost: params.onContextLost,
      onContextRestored: params.onContextRestored,
    });
    return {
      renderer: webglRenderer,
      backend: 'webgl2',
      pipelineStatus: params.deferPipelineInit ? 'IDLE' : webglRenderer.getMetrics().pipelineStatus,
      fallbackReason: null,
      errorCode: null,
      errorMessage: null,
    };
  } catch (webglError) {
    const isWebGL2Unavailable =
      webglError instanceof RendererError && webglError.code === 'WEBGL2_UNAVAILABLE';

    if (!isWebGL2Unavailable) {
      const errorCode: RendererErrorCode =
        webglError instanceof RendererError ? webglError.code : 'RESOURCE_ALLOCATION_FAILED';
      const errorMessage =
        webglError instanceof Error
          ? webglError.message
          : 'WebGL2 renderer initialization failed unexpectedly.';
      return {
        renderer: null,
        backend: 'none',
        pipelineStatus: 'ERROR',
        fallbackReason: null,
        errorCode,
        errorMessage,
      };
    }

    const fallbackReason = webglError.message;
    try {
      const fallbackRenderer = new Canvas2DFallbackPortraitRenderer(canvas, {
        qualityTier: params.qualityTier,
        backgroundColor: params.backgroundColor,
        backgroundResidualStrength: params.backgroundResidualStrength,
        colorVibrance: params.colorVibrance,
        fontFamily: params.fontFamily,
        fontWeight: params.fontWeight,
        onMetricsChange: params.onMetricsChange,
      });
      return {
        renderer: fallbackRenderer,
        backend: 'canvas2d-fallback',
        pipelineStatus: fallbackRenderer.getMetrics().pipelineStatus,
        fallbackReason,
        errorCode: null,
        errorMessage: null,
      };
    } catch (fallbackError) {
      const errorCode: RendererErrorCode =
        fallbackError instanceof RendererError ? fallbackError.code : 'CANVAS_2D_UNAVAILABLE';
      const errorMessage =
        fallbackError instanceof Error
          ? fallbackError.message
          : 'Neither WebGL2 nor Canvas2D rendering context could be acquired.';
      return {
        renderer: null,
        backend: 'none',
        pipelineStatus: 'ERROR',
        fallbackReason,
        errorCode,
        errorMessage,
      };
    }
  }
}

function createInitialMetrics(qualityTier: QualityTier): PortraitRendererMetrics {
  return {
    backend: 'none',
    pipelineStatus: 'IDLE',
    qualityTier,
    instanceCount: 0,
    omittedTargetCount: 0,
    omittedAtlasGraphemes: [],
    atlasCapacity: 0,
    backingWidthPx: 0,
    backingHeightPx: 0,
    cssWidthPx: 0,
    cssHeightPx: 0,
    effectiveDpr: 1,
    crispZoomLimit: 1,
    zoom: 1,
    zoomExceedsCrispLimit: false,
    atlasWidthPx: 0,
    atlasHeightPx: 0,
    atlasCellSizePx: 0,
    atlasMaxMipLevel: 0,
    lastRenderMs: 0,
    renderCount: 0,
    contextLossCount: 0,
    errorCode: null,
    errorMessage: null,
  };
}

function createAtlasCacheKey(params: {
  readonly fontFamily: string;
  readonly fontWeight: 400 | 600 | 700;
  readonly qualityTier: QualityTier;
  readonly maxTextureSizePx: number;
  readonly uniqueGraphemes: readonly string[];
}): string {
  return [
    params.fontFamily,
    String(params.fontWeight),
    params.qualityTier,
    String(params.maxTextureSizePx),
    params.uniqueGraphemes.join('\u0000'),
  ].join('|');
}

function computeCameraFromViewport(params: {
  readonly viewport: CanvasViewportState;
  readonly cssWidthPx: number;
  readonly cssHeightPx: number;
  readonly widthNorm: number;
  readonly heightNorm: number;
}): { readonly zoom: number; readonly panX: number; readonly panY: number } {
  const safeW = Math.max(1, params.cssWidthPx);
  const safeH = Math.max(1, params.cssHeightPx);
  const scaleAtZoom1 =
    Math.min(safeW / Math.max(1e-5, params.widthNorm), safeH / Math.max(1e-5, params.heightNorm)) *
    DEFAULT_PORTRAIT_FIT_COVERAGE;
  const pixelsPerCanonical = Math.max(1, scaleAtZoom1 * Math.max(0.25, params.viewport.zoom));
  return {
    zoom: params.viewport.zoom,
    panX: -params.viewport.panX / pixelsPerCanonical,
    panY: -params.viewport.panY / pixelsPerCanonical,
  };
}

function yieldMacroTask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)' as const;

function isPrefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}

export function usePortraitRenderer(params: UsePortraitRendererParams): PortraitRendererHookState {
  const {
    canvasRef,
    composition,
    compositionQualityTier,
    preflightMetrics,
    qualityTier,
    backgroundColor,
    backgroundResidualStrength = 0.15,
    colorVibrance = 1.1,
    fontFamily,
    fontWeight,
    viewport,
    animationStyle,
    enabled,
    animationController,
    onRendererStateChange,
    sourceObjectUrl,
    sourceCrop,
    sourceNaturalWidthPx,
    sourceNaturalHeightPx,
    sourceExposureEV,
  } = params;

  const safeAnimationStyle = animationStyle ?? DEFAULT_ANIMATION_STYLE;

  const rendererRef = useRef<WebGL2PortraitRenderer | Canvas2DFallbackPortraitRenderer | null>(
    null,
  );
  const animationControllerRef = useRef<ParticleAnimationController | undefined>(
    animationController,
  );
  const sinkDetachRef = useRef<(() => void) | null>(null);
  const trajectoriesDetachRef = useRef<(() => void) | null>(null);
  const lastViewportSizeRef = useRef<{ cssWidthPx: number; cssHeightPx: number } | null>(null);
  const atlasCacheRef = useRef<{ key: string; built: BuiltGlyphAtlas } | null>(null);
  const buildTokenRef = useRef(0);
  const styleTokenRef = useRef(0);
  const sourceResourceRef = useRef<PreparedSourceTexture | null>(null);
  const sourcePrepareTokenRef = useRef(0);
  const [frameMonitor] = useState(() => new FramePerformanceMonitor());
  const [adaptiveQualityCtrl] = useState(() => new AdaptiveQualityController());
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => isPrefersReducedMotion());
  const reducedMotionRef = useRef<boolean>(reducedMotion);
  const latestStyleRef = useRef({
    qualityTier,
    backgroundColor,
    backgroundResidualStrength,
    colorVibrance,
    fontFamily,
    fontWeight,
    viewport,
    animationStyle: safeAnimationStyle,
  });

  useEffect(() => {
    animationControllerRef.current = animationController;
    latestStyleRef.current = {
      qualityTier,
      backgroundColor,
      backgroundResidualStrength,
      colorVibrance,
      fontFamily,
      fontWeight,
      viewport,
      animationStyle: safeAnimationStyle,
    };
  });

  useEffect(() => {
    const token = ++sourcePrepareTokenRef.current;
    const abortController = new AbortController();
    if (!sourceObjectUrl || !sourceCrop || !sourceNaturalWidthPx || !sourceNaturalHeightPx) {
      sourceResourceRef.current?.close();
      sourceResourceRef.current = null;
      if (rendererRef.current instanceof WebGL2PortraitRenderer) {
        rendererRef.current.setSourceTexture(null);
      } else if (rendererRef.current instanceof Canvas2DFallbackPortraitRenderer) {
        rendererRef.current.setSourceTexture(null);
      }
      return;
    }

    void prepareCroppedSourceTexture({
      objectUrl: sourceObjectUrl,
      crop: sourceCrop,
      naturalWidthPx: sourceNaturalWidthPx,
      naturalHeightPx: sourceNaturalHeightPx,
      maxTextureSizePx: QUALITY_TIER_PROFILES[qualityTier].atlasMaxSizePx,
      exposureEV: sourceExposureEV ?? 0,
      revision: token,
      signal: abortController.signal,
    })
      .then((resource) => {
        if (
          abortController.signal.aborted ||
          token !== sourcePrepareTokenRef.current ||
          !resource
        ) {
          resource.close();
          return;
        }
        sourceResourceRef.current?.close();
        sourceResourceRef.current = resource;
        if (rendererRef.current instanceof WebGL2PortraitRenderer) {
          rendererRef.current.setSourceTexture(resource);
        } else if (rendererRef.current instanceof Canvas2DFallbackPortraitRenderer) {
          rendererRef.current.setSourceTexture(resource.canvas);
        }
      })
      .catch(() => {
        if (!abortController.signal.aborted && token === sourcePrepareTokenRef.current) {
          sourceResourceRef.current?.close();
          sourceResourceRef.current = null;
        }
      });

    return () => {
      abortController.abort();
    };
  }, [
    sourceObjectUrl,
    sourceCrop,
    sourceNaturalWidthPx,
    sourceNaturalHeightPx,
    qualityTier,
    sourceExposureEV,
  ]);

  // Single owner cleanup of the prepared cropped source canvas on unmount.
  useEffect(() => {
    return () => {
      sourceResourceRef.current?.close();
      sourceResourceRef.current = null;
    };
  }, []);

  // Reactive prefers-reduced-motion subscription (not per-frame React churn).
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mediaQuery = window.matchMedia(REDUCED_MOTION_QUERY);
    const syncPreference = () => {
      const next = mediaQuery.matches;
      reducedMotionRef.current = next;
      setReducedMotion((prev) => (prev === next ? prev : next));
    };
    syncPreference();
    mediaQuery.addEventListener('change', syncPreference);
    return () => {
      mediaQuery.removeEventListener('change', syncPreference);
    };
  }, []);

  const [metrics, setMetrics] = useState<PortraitRendererMetrics>(() =>
    createInitialMetrics(qualityTier),
  );
  const [hardwareCapabilities, setHardwareCapabilities] = useState<HardwareCapabilityReport | null>(
    null,
  );
  const [adaptiveQuality, setAdaptiveQuality] = useState<AdaptiveQualityState>(() =>
    adaptiveQualityCtrl.getState(),
  );
  const [performanceSnapshot, setPerformanceSnapshot] = useState<FramePerformanceSnapshot>(() =>
    frameMonitor.getSnapshot(),
  );
  const [mountedRenderer, setMountedRenderer] = useState<
    WebGL2PortraitRenderer | Canvas2DFallbackPortraitRenderer | null
  >(null);
  const [isBuildingAtlas, setIsBuildingAtlas] = useState(false);
  const [renderedGenerationId, setRenderedGenerationId] = useState<number | null>(null);
  const renderedGenerationIdRef = useRef<number | null>(null);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [renderErrorCode, setRenderErrorCode] = useState<RendererErrorCode | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);

  // Publish honest synchronized renderer state for Inspector & UI consumers (F4-05 / F4-04 / P5-02)
  useEffect(() => {
    onRendererStateChange?.({
      backend: metrics.backend,
      pipelineStatus: renderError ? 'ERROR' : metrics.pipelineStatus,
      errorCode: renderErrorCode ?? metrics.errorCode,
      errorMessage: renderError ?? metrics.errorMessage,
      fallbackReason,
      crispZoomLimit: metrics.crispZoomLimit,
      omittedAtlasGraphemes: metrics.omittedAtlasGraphemes,
      atlasCapacity: metrics.atlasCapacity,
      isUploading: isBuildingAtlas,
      renderedGenerationId,
    });
  }, [
    onRendererStateChange,
    metrics.backend,
    metrics.pipelineStatus,
    metrics.errorCode,
    metrics.errorMessage,
    metrics.crispZoomLimit,
    metrics.omittedAtlasGraphemes,
    metrics.atlasCapacity,
    fallbackReason,
    renderErrorCode,
    renderError,
    isBuildingAtlas,
    renderedGenerationId,
  ]);

  // Mount renderer cooperatively in a separate macro-task (F4-01 & F4-02)
  useEffect(() => {
    if (!enabled) {
      ++styleTokenRef.current;
      trajectoriesDetachRef.current?.();
      trajectoriesDetachRef.current = null;
      sinkDetachRef.current?.();
      sinkDetachRef.current = null;
      lastViewportSizeRef.current = null;
      atlasCacheRef.current = null;
      frameMonitor.reset();
      adaptiveQualityCtrl.reset();
      animationControllerRef.current?.reset();
      queueMicrotask(() => {
        setRenderedGenerationId(null);
        setIsBuildingAtlas(false);
        setHardwareCapabilities(null);
        setAdaptiveQuality(adaptiveQualityCtrl.getState());
        setPerformanceSnapshot(frameMonitor.getSnapshot());
      });
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    let disposed = false;
    let activeRenderer: WebGL2PortraitRenderer | Canvas2DFallbackPortraitRenderer | null = null;
    const mountAbort = new AbortController();
    let prevPublishedMetrics: PortraitRendererMetrics | null = null;

    const handleMetrics = (next: PortraitRendererMetrics) => {
      if (disposed) {
        return;
      }

      if (next.cssWidthPx > 0 && next.cssHeightPx > 0) {
        const prevSize = lastViewportSizeRef.current;
        if (
          prevSize &&
          (prevSize.cssWidthPx !== next.cssWidthPx || prevSize.cssHeightPx !== next.cssHeightPx)
        ) {
          lastViewportSizeRef.current = {
            cssWidthPx: next.cssWidthPx,
            cssHeightPx: next.cssHeightPx,
          };
          const ctrl = animationControllerRef.current;
          if (ctrl?.isInitialized()) {
            ctrl.resize({
              cssWidthPx: next.cssWidthPx,
              cssHeightPx: next.cssHeightPx,
            });
          }
        } else if (!prevSize) {
          lastViewportSizeRef.current = {
            cssWidthPx: next.cssWidthPx,
            cssHeightPx: next.cssHeightPx,
          };
        }
      }

      const meaningfulChange =
        !prevPublishedMetrics ||
        prevPublishedMetrics.backend !== next.backend ||
        prevPublishedMetrics.pipelineStatus !== next.pipelineStatus ||
        prevPublishedMetrics.qualityTier !== next.qualityTier ||
        prevPublishedMetrics.instanceCount !== next.instanceCount ||
        prevPublishedMetrics.omittedTargetCount !== next.omittedTargetCount ||
        prevPublishedMetrics.omittedAtlasGraphemes.length !== next.omittedAtlasGraphemes.length ||
        prevPublishedMetrics.atlasCapacity !== next.atlasCapacity ||
        prevPublishedMetrics.cssWidthPx !== next.cssWidthPx ||
        prevPublishedMetrics.cssHeightPx !== next.cssHeightPx ||
        prevPublishedMetrics.backingWidthPx !== next.backingWidthPx ||
        prevPublishedMetrics.backingHeightPx !== next.backingHeightPx ||
        prevPublishedMetrics.effectiveDpr !== next.effectiveDpr ||
        prevPublishedMetrics.crispZoomLimit !== next.crispZoomLimit ||
        prevPublishedMetrics.zoom !== next.zoom ||
        prevPublishedMetrics.zoomExceedsCrispLimit !== next.zoomExceedsCrispLimit ||
        prevPublishedMetrics.atlasCellSizePx !== next.atlasCellSizePx ||
        prevPublishedMetrics.contextLossCount !== next.contextLossCount ||
        prevPublishedMetrics.errorCode !== next.errorCode ||
        prevPublishedMetrics.errorMessage !== next.errorMessage;

      if (meaningfulChange) {
        prevPublishedMetrics = next;
        setMetrics(next);
      }
    };

    const handleRuntimeError = (err: RendererError) => {
      if (!disposed) {
        setRenderErrorCode(err.code);
        setRenderError(err.message);
      }
    };

    const timerId = setTimeout(() => {
      void (async () => {
        if (disposed) {
          return;
        }

        const initialStyle = latestStyleRef.current;
        const acquired = acquirePortraitRendererBackend(canvas, {
          qualityTier: initialStyle.qualityTier,
          backgroundColor: initialStyle.backgroundColor,
          backgroundResidualStrength: initialStyle.backgroundResidualStrength,
          colorVibrance: initialStyle.colorVibrance,
          fontFamily: initialStyle.fontFamily,
          fontWeight: initialStyle.fontWeight,
          deferPipelineInit: true,
          onMetricsChange: handleMetrics,
          onError: handleRuntimeError,
          onContextLost: () => {
            animationControllerRef.current?.handleContextLost();
          },
          onContextRestored: () => {
            animationControllerRef.current?.handleContextRestored();
          },
        });

        if (disposed) {
          acquired.renderer?.dispose();
          return;
        }

        activeRenderer = acquired.renderer;
        rendererRef.current = activeRenderer;

        if (activeRenderer instanceof WebGL2PortraitRenderer) {
          await yieldMacroTask();
          if (disposed || mountAbort.signal.aborted) {
            return;
          }
          try {
            await activeRenderer.initializePipelineCooperative(mountAbort.signal);
          } catch (initError) {
            const errorCode: RendererErrorCode =
              initError instanceof RendererError ? initError.code : 'RESOURCE_ALLOCATION_FAILED';
            const errorMessage =
              initError instanceof Error
                ? initError.message
                : 'WebGL2 pipeline initialization failed unexpectedly.';
            activeRenderer.dispose();
            activeRenderer = null;
            rendererRef.current = null;
            if (!disposed) {
              setMountedRenderer(null);
              setFallbackReason(null);
              setRenderErrorCode(errorCode);
              setRenderError(errorMessage);
              setMetrics({
                ...createInitialMetrics(initialStyle.qualityTier),
                backend: 'none',
                pipelineStatus: 'ERROR',
                errorCode,
                errorMessage,
              });
            }
            return;
          }
        }

        if (disposed || mountAbort.signal.aborted) {
          activeRenderer?.dispose();
          return;
        }

        setMountedRenderer(activeRenderer);
        setFallbackReason(acquired.fallbackReason);
        setRenderErrorCode(acquired.errorCode);
        setRenderError(acquired.errorMessage);
        setHardwareCapabilities(
          activeRenderer instanceof WebGL2PortraitRenderer
            ? activeRenderer.getHardwareCapabilities()
            : null,
        );

        if (activeRenderer) {
          handleMetrics(activeRenderer.getMetrics());
        } else {
          setMetrics({
            ...createInitialMetrics(initialStyle.qualityTier),
            backend: 'none',
            pipelineStatus: acquired.pipelineStatus,
            errorCode: acquired.errorCode,
            errorMessage: acquired.errorMessage,
          });
        }
      })();
    }, 0);

    return () => {
      disposed = true;
      mountAbort.abort();
      clearTimeout(timerId);
      buildTokenRef.current += 1;
      styleTokenRef.current += 1;
      trajectoriesDetachRef.current?.();
      trajectoriesDetachRef.current = null;
      sinkDetachRef.current?.();
      sinkDetachRef.current = null;
      lastViewportSizeRef.current = null;
      atlasCacheRef.current = null;
      frameMonitor.reset();
      adaptiveQualityCtrl.reset();
      animationControllerRef.current?.reset();
      if (activeRenderer) {
        activeRenderer.dispose();
        setMetrics(activeRenderer.getMetrics());
        activeRenderer = null;
      }
      rendererRef.current = null;
      setMountedRenderer(null);
      queueMicrotask(() => {
        if (getGlyphRasterWorkerState().pendingJobCount === 0) {
          disposeGlyphRasterWorker();
        }
      });
    };
  }, [canvasRef, enabled, frameMonitor, adaptiveQualityCtrl]);

  // Sync live styling and camera state without re-uploading atlas or re-running placement
  useEffect(() => {
    const renderer = mountedRenderer;
    if (!renderer || !enabled) return;

    let syncErrorCode: RendererErrorCode | null = null;
    let syncErrorMessage: string | null = null;
    try {
      renderer.setQualityTier(compositionQualityTier ?? qualityTier);
      renderer.setBackgroundColor(backgroundColor);
      renderer.setBackgroundResidualStrength(backgroundResidualStrength);
      renderer.setColorVibrance(colorVibrance);
      if (renderer instanceof Canvas2DFallbackPortraitRenderer) {
        renderer.setTypographyStyle(fontFamily, fontWeight);
      }
      const m = renderer.getMetrics();
      const camera = computeCameraFromViewport({
        viewport,
        cssWidthPx: m.cssWidthPx || 640,
        cssHeightPx: m.cssHeightPx || 640,
        widthNorm: composition?.widthNorm ?? 1,
        heightNorm: composition?.heightNorm ?? 1,
      });
      renderer.setCamera(camera);
      reducedMotionRef.current = reducedMotion;
      const prefersReducedMotion = reducedMotion;
      animationControllerRef.current?.setFinishingGlowEnabled(
        !prefersReducedMotion &&
          QUALITY_TIER_PROFILES[qualityTier].enableFinishingGlow &&
          adaptiveQualityCtrl.getState().finishingGlowAllowed,
      );
    } catch (error) {
      if (error instanceof RendererError && error.code !== 'DISPOSED') {
        syncErrorCode = error.code;
        syncErrorMessage = error.message;
      }
    }

    if (syncErrorMessage) {
      const code = syncErrorCode;
      const msg = syncErrorMessage;
      queueMicrotask(() => {
        setRenderErrorCode(code);
        setRenderError(msg);
      });
    }
  }, [
    enabled,
    mountedRenderer,
    compositionQualityTier,
    qualityTier,
    backgroundColor,
    backgroundResidualStrength,
    colorVibrance,
    fontFamily,
    fontWeight,
    viewport,
    composition?.widthNorm,
    composition?.heightNorm,
    reducedMotion,
    adaptiveQualityCtrl,
  ]);

  const effectiveAtlasTier = compositionQualityTier ?? qualityTier;
  const effectiveFontFamily = preflightMetrics?.fontFamily ?? fontFamily;
  const effectiveFontWeight: 400 | 600 | 700 =
    preflightMetrics?.fontWeight === 400 ||
    preflightMetrics?.fontWeight === 600 ||
    preflightMetrics?.fontWeight === 700
      ? preflightMetrics.fontWeight
      : fontWeight;

  // Cooperatively build single-page GlyphAtlas + upload Contract C cleanly without long tasks (F4-02, F4-04)
  useEffect(() => {
    const renderer = mountedRenderer;
    if (!renderer || !enabled) {
      return;
    }

    const token = ++buildTokenRef.current;
    const abortController = new AbortController();

    if (!composition) {
      ++styleTokenRef.current;
      renderedGenerationIdRef.current = null;
      atlasCacheRef.current = null;
      trajectoriesDetachRef.current?.();
      trajectoriesDetachRef.current = null;
      sinkDetachRef.current?.();
      sinkDetachRef.current = null;
      frameMonitor.reset();
      adaptiveQualityCtrl.reset();
      animationControllerRef.current?.reset();
      try {
        renderer.clearComposition();
      } catch (error) {
        if (error instanceof RendererError && error.code !== 'DISPOSED') {
          const code = error.code;
          const msg = error.message;
          queueMicrotask(() => {
            if (!abortController.signal.aborted) {
              setRenderErrorCode(code);
              setRenderError(msg);
            }
          });
        }
      }
      queueMicrotask(() => {
        if (!abortController.signal.aborted) {
          setRenderedGenerationId(null);
          setIsBuildingAtlas(false);
          setRenderErrorCode(null);
          setRenderError(null);
        }
      });
      return () => {
        abortController.abort();
      };
    }

    const maxTextureSizePx =
      renderer instanceof WebGL2PortraitRenderer ? renderer.getMaxTextureSizePx() : 2048;

    const initialCacheKey = createAtlasCacheKey({
      fontFamily: effectiveFontFamily,
      fontWeight: effectiveFontWeight,
      qualityTier: effectiveAtlasTier,
      maxTextureSizePx,
      uniqueGraphemes: composition.uniqueGraphemes,
    });
    if (
      renderedGenerationIdRef.current === composition.generationId &&
      atlasCacheRef.current?.key === initialCacheKey
    ) {
      return;
    }

    // Synchronously detach sink and halt any active animation before atlas/Contract C replacement.
    ++styleTokenRef.current;
    renderedGenerationIdRef.current = null;
    trajectoriesDetachRef.current?.();
    trajectoriesDetachRef.current = null;
    sinkDetachRef.current?.();
    sinkDetachRef.current = null;
    animationControllerRef.current?.stop();

    const uploadComposition = async () => {
      try {
        setRenderedGenerationId(null);
        setIsBuildingAtlas(true);
        setRenderErrorCode(null);
        setRenderError(null);

        // Yield macro-task cleanly before atlas construction so initial mount/shader compile never shares a task
        await yieldMacroTask();
        if (abortController.signal.aborted || token !== buildTokenRef.current) {
          return;
        }

        const cacheKey = createAtlasCacheKey({
          fontFamily: effectiveFontFamily,
          fontWeight: effectiveFontWeight,
          qualityTier: effectiveAtlasTier,
          maxTextureSizePx,
          uniqueGraphemes: composition.uniqueGraphemes,
        });

        let builtAtlas: BuiltGlyphAtlas;
        if (atlasCacheRef.current?.key === cacheKey) {
          builtAtlas = atlasCacheRef.current.built;
        } else {
          builtAtlas = await buildSinglePageGlyphAtlas({
            fontFamily: effectiveFontFamily,
            fontWeight: effectiveFontWeight,
            uniqueGraphemes: composition.uniqueGraphemes,
            qualityTier: effectiveAtlasTier,
            maxTextureSizePx,
            chunkBudgetMs: DEFAULT_ATLAS_CHUNK_BUDGET_MS,
            signal: abortController.signal,
            ...(preflightMetrics ? { preflightMetrics } : {}),
          });
          if (abortController.signal.aborted || token !== buildTokenRef.current) {
            return;
          }
          atlasCacheRef.current = { key: cacheKey, built: builtAtlas };
        }

        // Yield cleanly before GPU texture upload + Contract C upload + first draw
        await yieldMacroTask();
        if (
          abortController.signal.aborted ||
          token !== buildTokenRef.current ||
          rendererRef.current !== renderer
        ) {
          return;
        }

        const prefersReducedMotion = reducedMotionRef.current;
        const metricsBeforeUpload = renderer.getMetrics();
        const cssWidthPx = metricsBeforeUpload.cssWidthPx || 640;
        const cssHeightPx = metricsBeforeUpload.cssHeightPx || 640;
        lastViewportSizeRef.current = { cssWidthPx, cssHeightPx };

        trajectoriesDetachRef.current?.();
        trajectoriesDetachRef.current = null;
        sinkDetachRef.current?.();
        sinkDetachRef.current = null;

        const ctrl = animationControllerRef.current;
        const initialAnimationStyle = latestStyleRef.current.animationStyle;
        let trajectories:
          | readonly import('../engine/animation/animationTypes').ParticleTrajectoryParams[]
          | undefined;

        if (ctrl) {
          const viewportBounds = computeCanonicalViewportBounds({
            widthNorm: composition.widthNorm,
            heightNorm: composition.heightNorm,
            cssWidthPx,
            cssHeightPx,
          });
          const computed = await generateTrajectoriesForStyleCooperative(
            initialAnimationStyle,
            {
              composition,
              atlas: builtAtlas.atlas,
              qualityTier: effectiveAtlasTier,
              viewportBounds,
            },
            { signal: abortController.signal },
          );
          if (!computed || abortController.signal.aborted || token !== buildTokenRef.current) {
            return;
          }
          await yieldMacroTask();
          if (abortController.signal.aborted || token !== buildTokenRef.current) {
            return;
          }
          trajectories = ctrl.initialize({
            composition,
            atlas: builtAtlas.atlas,
            qualityTier: effectiveAtlasTier,
            crispZoomLimit: metricsBeforeUpload.crispZoomLimit,
            viewport: { cssWidthPx, cssHeightPx },
            animationStyle: initialAnimationStyle,
            enableFinishingGlow:
              !prefersReducedMotion &&
              QUALITY_TIER_PROFILES[effectiveAtlasTier].enableFinishingGlow,
            startAtEnd: true,
            precomputedTrajectories: computed,
          });
          await yieldMacroTask();
          if (abortController.signal.aborted || token !== buildTokenRef.current) {
            return;
          }
        }

        const initialCamera = computeCameraFromViewport({
          viewport: latestStyleRef.current.viewport,
          cssWidthPx,
          cssHeightPx,
          widthNorm: composition.widthNorm,
          heightNorm: composition.heightNorm,
        });

        if (renderer instanceof WebGL2PortraitRenderer) {
          renderer.setSourceTexture(sourceResourceRef.current);
          const uploaded = await renderer.setCompositionAndAtlasCooperative(
            composition,
            builtAtlas,
            abortController.signal,
            {
              trajectories,
              elapsedMs: CANONICAL_ANIMATION_DURATION_MS,
              camera: initialCamera,
            },
          );
          if (!uploaded || abortController.signal.aborted || token !== buildTokenRef.current) {
            return;
          }
        } else {
          renderer.setSourceTexture(sourceResourceRef.current?.canvas ?? null);
          renderer.setCompositionAndAtlas(composition, builtAtlas, {
            trajectories,
            elapsedMs: CANONICAL_ANIMATION_DURATION_MS,
          });
          renderer.setCamera(initialCamera);
        }
        if (ctrl && !abortController.signal.aborted && token === buildTokenRef.current) {
          trajectoriesDetachRef.current = ctrl.subscribeTrajectories((nextTrajectories) => {
            if (rendererRef.current === renderer) {
              renderer.updateTrajectories(nextTrajectories);
            }
          });
          sinkDetachRef.current = ctrl.attachSink(renderer, { skipInitialRender: true });
        }
        if (!abortController.signal.aborted && token === buildTokenRef.current) {
          renderedGenerationIdRef.current = composition.generationId;
          setRenderedGenerationId(composition.generationId);
          frameMonitor.reset();
          const resetAdaptive = adaptiveQualityCtrl.reset();
          if (renderer instanceof WebGL2PortraitRenderer) {
            renderer.setAdaptiveDprScale(resetAdaptive.dprScale);
          }
          setAdaptiveQuality(resetAdaptive);
          setPerformanceSnapshot(frameMonitor.getSnapshot());
        }
      } catch (error) {
        if (abortController.signal.aborted || token !== buildTokenRef.current) {
          return;
        }
        setRenderedGenerationId(null);
        if (error instanceof GlyphAtlasError) {
          if (error.code === 'ABORTED') {
            return;
          }
          setRenderErrorCode(null);
          setRenderError(error.message);
        } else if (error instanceof RendererError) {
          if (error.code === 'DISPOSED') {
            return;
          }
          setRenderErrorCode(error.code);
          setRenderError(error.message);
        } else {
          setRenderErrorCode('RESOURCE_ALLOCATION_FAILED');
          setRenderError(
            error instanceof Error
              ? error.message
              : 'Failed to compile GPU glyph atlas or portrait buffer.',
          );
        }
      } finally {
        if (!abortController.signal.aborted && token === buildTokenRef.current) {
          setIsBuildingAtlas(false);
        }
      }
    };

    void uploadComposition();

    return () => {
      abortController.abort();
    };
  }, [
    composition,
    effectiveAtlasTier,
    enabled,
    mountedRenderer,
    effectiveFontFamily,
    effectiveFontWeight,
    preflightMetrics,
    frameMonitor,
    adaptiveQualityCtrl,
  ]);

  // Switch animation style cleanly without regenerating the portrait or rebuilding the GPU glyph atlas
  useEffect(() => {
    const renderer = mountedRenderer;
    const ctrl = animationController;
    const cachedAtlas = atlasCacheRef.current;
    if (
      !enabled ||
      !renderer ||
      !ctrl ||
      !composition ||
      !cachedAtlas ||
      renderedGenerationId === null ||
      renderedGenerationId !== composition.generationId ||
      ctrl.getState() === 'DISPOSED'
    ) {
      return;
    }

    if (ctrl.getAnimationStyle() === safeAnimationStyle) {
      return;
    }

    const styleToken = ++styleTokenRef.current;
    const abortController = new AbortController();

    const switchStyle = async () => {
      try {
        const metricsSnapshot = renderer.getMetrics();
        const cssWidthPx = metricsSnapshot.cssWidthPx || 640;
        const cssHeightPx = metricsSnapshot.cssHeightPx || 640;
        const viewportBounds = computeCanonicalViewportBounds({
          widthNorm: composition.widthNorm,
          heightNorm: composition.heightNorm,
          cssWidthPx,
          cssHeightPx,
        });
        const computed = await generateTrajectoriesForStyleCooperative(
          safeAnimationStyle,
          {
            composition,
            atlas: cachedAtlas.built.atlas,
            qualityTier: effectiveAtlasTier,
            viewportBounds,
          },
          { signal: abortController.signal },
        );
        if (
          !computed ||
          abortController.signal.aborted ||
          styleToken !== styleTokenRef.current ||
          rendererRef.current !== renderer ||
          renderedGenerationIdRef.current !== composition.generationId ||
          ctrl.getState() === 'DISPOSED'
        ) {
          return;
        }
        ctrl.switchAnimationStyle(safeAnimationStyle, computed);
      } catch {
        // Style switches never corrupt the active portrait composition or renderer lifecycle.
      }
    };

    void switchStyle();

    return () => {
      abortController.abort();
    };
  }, [
    safeAnimationStyle,
    enabled,
    mountedRenderer,
    renderedGenerationId,
    composition,
    effectiveAtlasTier,
    animationController,
  ]);

  // Throttled performance monitor & hysteresis adaptive DPR/glow orchestration (zero per-frame React churn)
  useEffect(() => {
    const renderer = mountedRenderer;
    const ctrl = animationController;
    const monitor = frameMonitor;
    const adaptiveCtrl = adaptiveQualityCtrl;
    if (!renderer || !ctrl || !enabled) {
      return;
    }

    let lastPublishMs = 0;
    let lastPublishedLevel = adaptiveCtrl.getState().level;
    let prevDprScale = adaptiveCtrl.getState().dprScale;
    let prevGlowAllowed = adaptiveCtrl.getState().finishingGlowAllowed;
    let prevControllerState = ctrl.getState();

    const unsubscribe = ctrl.subscribeFrame((frame) => {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const isPlaying = frame.telemetry.controllerState === 'PLAYING';
      if (isPlaying && frame.frameDeltaMs !== undefined) {
        const cpuDrawMs =
          renderer instanceof WebGL2PortraitRenderer ? renderer.getLastRenderMs() : 0;
        monitor.recordFrame(frame.frameDeltaMs, cpuDrawMs);
      }

      const snap = monitor.getSnapshot();
      const ctrlState = frame.telemetry.controllerState;
      const nextAdaptive =
        ctrlState === 'COMPLETED' || ctrlState === 'READY'
          ? adaptiveCtrl.restoreRestResolution()
          : adaptiveCtrl.evaluate(snap, nowMs, isPlaying);

      if (nextAdaptive.dprScale !== prevDprScale) {
        prevDprScale = nextAdaptive.dprScale;
        if (renderer instanceof WebGL2PortraitRenderer && !renderer.isContextLost()) {
          renderer.setAdaptiveDprScale(nextAdaptive.dprScale);
        }
      }

      if (nextAdaptive.finishingGlowAllowed !== prevGlowAllowed) {
        prevGlowAllowed = nextAdaptive.finishingGlowAllowed;
        const prefersReducedMotion = reducedMotionRef.current;
        const tierAllow =
          QUALITY_TIER_PROFILES[latestStyleRef.current.qualityTier].enableFinishingGlow;
        ctrl.setFinishingGlowEnabled(
          !prefersReducedMotion && tierAllow && nextAdaptive.finishingGlowAllowed,
        );
      }

      const stateEnded =
        prevControllerState === 'PLAYING' && frame.telemetry.controllerState !== 'PLAYING';
      prevControllerState = frame.telemetry.controllerState;

      if (stateEnded || nextAdaptive.level !== lastPublishedLevel || nowMs - lastPublishMs >= 250) {
        if (snap.sampleCount > 0 || stateEnded || nextAdaptive.level !== lastPublishedLevel) {
          lastPublishMs = nowMs;
          lastPublishedLevel = nextAdaptive.level;
          setPerformanceSnapshot(snap);
          setAdaptiveQuality(nextAdaptive);
        }
      }
    });

    const unsubscribeCpu = ctrl.subscribeCpuCallback((cpuCallbackMs) => {
      monitor.recordCpuCallback(cpuCallbackMs);
    });

    return () => {
      unsubscribe();
      unsubscribeCpu();
    };
  }, [mountedRenderer, animationController, enabled, frameMonitor, adaptiveQualityCtrl]);

  return {
    metrics,
    isBuildingAtlas,
    fallbackReason,
    renderErrorCode,
    renderError,
    activeBackend: metrics.backend,
    hardwareCapabilities,
    adaptiveQuality,
    performanceSnapshot,
    reducedMotion,
  };
}
