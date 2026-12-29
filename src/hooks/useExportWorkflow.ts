import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createExportCoordinator,
  type ExportCoordinator,
} from '../engine/export/exportCoordinator';
import type { VideoCapabilityProbeTarget } from '../engine/export/exportCapabilities';
import {
  initiateBlobDownload,
  type InitiatedDownloadReceipt,
} from '../engine/export/exportDownload';
import {
  estimateExportMemoryAndLimits,
  type ExportMemoryEstimate,
} from '../engine/export/exportMemory';
import type {
  ExportCapabilitiesSnapshot,
  ExportCompositionInput,
  ExportFormat,
  ExportJobSnapshot,
  ExportRequest,
  ExportResult,
} from '../engine/export/exportTypes';
import { isAnimatedExportFormat, validateExportRequest } from '../engine/export/exportValidation';
import {
  DEFAULT_BACKGROUND_COLOR,
  QUALITY_TIER_PROFILES,
  type QualityTier,
} from '../types/contracts';
import type { ExportDraftSettings, StudioState } from '../state/studioConfig';
import { getCroppedPixelDimensions } from '../utils/cropMath';

const IDLE_JOB_SNAPSHOT: ExportJobSnapshot = {
  status: 'IDLE',
  jobId: null,
  progress: null,
  result: null,
  error: null,
};

function inferTierFromRequestedCount(
  requestedTargetCount: number | undefined,
  fallback: QualityTier,
): QualityTier {
  if (requestedTargetCount === QUALITY_TIER_PROFILES.LOW.maxParticles) return 'LOW';
  if (requestedTargetCount === QUALITY_TIER_PROFILES.MEDIUM.maxParticles) return 'MEDIUM';
  if (requestedTargetCount === QUALITY_TIER_PROFILES.HIGH.maxParticles) return 'HIGH';
  if (requestedTargetCount === QUALITY_TIER_PROFILES.ULTRA.maxParticles) return 'ULTRA';
  return fallback;
}

export function formatSupportsTransparency(format: ExportFormat): boolean {
  return format === 'PNG' || format === 'SVG' || format === 'GIF';
}

/**
 * Pure translation from Studio ExportDraftSettings to a validated-shape ExportRequest
 * accepted directly by ExportCoordinator.startExport().
 */
export function buildExportRequestFromDraft(draft: ExportDraftSettings): ExportRequest {
  const animated = isAnimatedExportFormat(draft.format);
  const supportsTransparency = formatSupportsTransparency(draft.format);
  const solidHex = /^#[0-9a-fA-F]{6}$/.test(draft.backgroundHexColor.trim())
    ? draft.backgroundHexColor.trim().toUpperCase()
    : DEFAULT_BACKGROUND_COLOR;

  const background =
    supportsTransparency && draft.transparentBackground
      ? ({ mode: 'transparent' } as const)
      : ({ mode: 'solid', hexColor: solidHex } as const);

  return {
    format: draft.format,
    widthPx: draft.widthPx,
    heightPx: draft.heightPx,
    background,
    quality: draft.format === 'JPEG' ? draft.jpegQuality : undefined,
    animated,
    filename: draft.filenameStem.trim() || undefined,
    formatOptions:
      draft.format === 'SVG'
        ? {
            svg: {
              includeMetadata: draft.svgIncludeMetadata,
              precision: draft.svgPrecision,
            },
          }
        : draft.format === 'GIF'
          ? {
              gif: {
                fps: draft.gifFps,
                maxColors: draft.gifMaxColors,
              },
            }
          : draft.format === 'WEBM' || draft.format === 'MP4'
            ? {
                video: {
                  fps: draft.videoFps,
                },
              }
            : undefined,
  };
}

/**
 * Builds an immutable ExportCompositionInput directly from completed Studio generation state
 * without mutating or re-running the portrait pipeline.
 */
export function buildExportCompositionInput(state: StudioState): ExportCompositionInput | null {
  const composition = state.generation.composition;
  if (
    !state.image ||
    !composition ||
    composition.targets.length === 0 ||
    state.generation.status === 'ANALYZING'
  ) {
    return null;
  }

  const qualityTier = inferTierFromRequestedCount(
    state.generation.completedRequestedTargetCount ?? state.generation.requestedTargetCount,
    state.config.qualityTier,
  );

  return {
    composition,
    qualityTier,
    fontFamily: state.config.fontFamily,
    fontWeight: state.config.fontWeight,
    uniqueGraphemes: composition.uniqueGraphemes,
    preflightMetrics: state.generation.preflightMetrics ?? undefined,
    animationStyle: state.animationStyle,
    sourceObjectUrl: state.image.objectUrl,
    sourceCrop: state.image.crop,
    sourceNaturalWidthPx: state.image.naturalWidth,
    sourceNaturalHeightPx: state.image.naturalHeight,
    exposureEV: state.config.exposureEV ?? 0,
    backgroundResidualStrength: state.config.backgroundResidualStrength ?? 0.15,
    colorVibrance: state.config.colorVibrance ?? 1.1,
  };
}

export function resolveExportPortraitAspectRatio(state: StudioState): number {
  const composition = state.generation.composition;
  if (
    composition &&
    Number.isFinite(composition.widthNorm) &&
    Number.isFinite(composition.heightNorm) &&
    composition.heightNorm > 0
  ) {
    return composition.widthNorm / composition.heightNorm;
  }
  if (state.image) {
    const cropped = getCroppedPixelDimensions(
      state.image.naturalWidth,
      state.image.naturalHeight,
      state.image.crop,
    );
    if (cropped.height > 0) {
      return cropped.width / cropped.height;
    }
  }
  return Math.max(0.1, state.exportDraft.widthPx / Math.max(1, state.exportDraft.heightPx));
}

export interface ExportPrecheckStatus {
  readonly canExport: boolean;
  readonly reason: string | null;
  readonly needsEvenDimensions: boolean;
}

export interface UseExportWorkflowOptions {
  readonly state: StudioState;
  readonly isOpen: boolean;
  readonly createCoordinatorFn?: (() => ExportCoordinator) | undefined;
}

export function evaluateExportPrecheck(options: {
  readonly hasComposition: boolean;
  readonly isAnalyzing: boolean;
  readonly isRunning: boolean;
  readonly request: ExportRequest;
  readonly memoryEstimate: ExportMemoryEstimate;
  readonly capabilities: ExportCapabilitiesSnapshot | null;
}): ExportPrecheckStatus {
  const { hasComposition, isAnalyzing, isRunning, request, memoryEstimate, capabilities } = options;

  if (!hasComposition || isAnalyzing) {
    return {
      canExport: false,
      reason: isAnalyzing
        ? 'Wait for portrait generation to finish before exporting.'
        : 'Generate a typography portrait before exporting.',
      needsEvenDimensions: false,
    };
  }

  if (isRunning) {
    return {
      canExport: false,
      reason: 'An export is already in progress.',
      needsEvenDimensions: false,
    };
  }

  if (memoryEstimate.exceedsSafeLimit) {
    return {
      canExport: false,
      reason: memoryEstimate.limitExceededReason,
      needsEvenDimensions: false,
    };
  }

  if (request.format === 'MP4' && (request.widthPx % 2 !== 0 || request.heightPx % 2 !== 0)) {
    return {
      canExport: false,
      reason: `MP4 H.264/AVC requires even pixel dimensions (currently ${request.widthPx}×${request.heightPx}).`,
      needsEvenDimensions: true,
    };
  }

  try {
    validateExportRequest(request);
  } catch (err) {
    return {
      canExport: false,
      reason: err instanceof Error ? err.message : 'Export configuration is invalid.',
      needsEvenDimensions: false,
    };
  }

  if (capabilities) {
    const capStatus = capabilities.formats[request.format];
    if (!capStatus.usable) {
      return {
        canExport: false,
        reason: capStatus.reason,
        needsEvenDimensions: false,
      };
    }
  }

  return {
    canExport: true,
    reason: null,
    needsEvenDimensions: false,
  };
}

export interface UseExportWorkflowResult {
  readonly capabilities: ExportCapabilitiesSnapshot | null;
  readonly isProbingCapabilities: boolean;
  readonly jobSnapshot: ExportJobSnapshot;
  readonly request: ExportRequest;
  readonly compositionInput: ExportCompositionInput | null;
  readonly aspectRatio: number;
  readonly memoryEstimate: ExportMemoryEstimate;
  readonly precheck: ExportPrecheckStatus;
  readonly isRunning: boolean;
  readonly lastDownloadReceipt: InitiatedDownloadReceipt | null;
  readonly downloadError: string | null;
  readonly usesWebmMediaRecorderFallback: boolean;
  readonly startExport: () => Promise<ExportResult | null>;
  readonly cancelExport: () => boolean;
  readonly resetExportJob: () => void;
  readonly downloadCompletedResult: (
    targetResult?: ExportResult,
  ) => InitiatedDownloadReceipt | null;
  readonly refreshCapabilities: () => Promise<void>;
}

export function useExportWorkflow({
  state,
  isOpen,
  createCoordinatorFn = createExportCoordinator,
}: UseExportWorkflowOptions): UseExportWorkflowResult {
  const coordinatorRef = useRef<ExportCoordinator | null>(null);
  const receiptRef = useRef<InitiatedDownloadReceipt | null>(null);
  const probeSeqRef = useRef(0);
  const didOpenRefreshRef = useRef(false);
  const [capabilities, setCapabilities] = useState<ExportCapabilitiesSnapshot | null>(null);
  const [isProbingCapabilities, setIsProbingCapabilities] = useState(false);
  const [jobSnapshot, setJobSnapshot] = useState<ExportJobSnapshot>(IDLE_JOB_SNAPSHOT);
  const [lastDownloadReceipt, setLastDownloadReceipt] = useState<InitiatedDownloadReceipt | null>(
    null,
  );
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const revokeActiveReceipt = useCallback(() => {
    if (receiptRef.current) {
      receiptRef.current.revoke();
      receiptRef.current = null;
    }
    setLastDownloadReceipt(null);
  }, []);

  const ensureCoordinator = useCallback((): ExportCoordinator | null => {
    if (typeof window === 'undefined') {
      return null;
    }
    if (!coordinatorRef.current) {
      coordinatorRef.current = createCoordinatorFn();
    }
    return coordinatorRef.current;
  }, [createCoordinatorFn]);

  const mp4ProbeTarget = useMemo<VideoCapabilityProbeTarget | undefined>(() => {
    if (state.exportDraft.format !== 'MP4') {
      return undefined;
    }
    return {
      widthPx: state.exportDraft.widthPx,
      heightPx: state.exportDraft.heightPx,
      fps: state.exportDraft.videoFps,
    };
  }, [
    state.exportDraft.format,
    state.exportDraft.widthPx,
    state.exportDraft.heightPx,
    state.exportDraft.videoFps,
  ]);

  const refreshCapabilities = useCallback(async () => {
    const coord = ensureCoordinator();
    if (!coord) {
      return;
    }
    const seq = ++probeSeqRef.current;
    setIsProbingCapabilities(true);
    try {
      const snap = await coord.getCapabilities(
        true,
        mp4ProbeTarget ? { mp4Target: mp4ProbeTarget, refreshMp4Cache: true } : undefined,
      );
      if (probeSeqRef.current === seq && coordinatorRef.current === coord) {
        setCapabilities(snap);
      }
    } catch {
      // Fall back cleanly to sync snapshot if probe is interrupted during unmount
    } finally {
      if (probeSeqRef.current === seq && coordinatorRef.current === coord) {
        setIsProbingCapabilities(false);
      }
    }
  }, [ensureCoordinator, mp4ProbeTarget]);

  // Subscribe cleanly while dialog is mounted; enforce close/unmount cancellation policy so active work never leaks.
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    if (!isOpen) {
      didOpenRefreshRef.current = false;
      probeSeqRef.current += 1;
      const coord = coordinatorRef.current;
      if (coord) {
        coord.cancelCurrentExport();
        coord.reset();
      }
      if (receiptRef.current) {
        receiptRef.current.revoke();
        receiptRef.current = null;
      }
      return;
    }

    const coord = ensureCoordinator();
    if (!coord) {
      return;
    }

    const unsubscribe = coord.subscribe((snap) => {
      setJobSnapshot(snap);
    });

    return () => {
      unsubscribe();
    };
  }, [isOpen, ensureCoordinator]);

  // Probe capabilities on dialog open and re-probe MP4 only when target MP4 dimensions or FPS change.
  useEffect(() => {
    if (typeof window === 'undefined' || !isOpen) {
      return;
    }
    const coord = ensureCoordinator();
    if (!coord) {
      return;
    }

    const seq = ++probeSeqRef.current;
    const shouldRefresh = !didOpenRefreshRef.current;
    didOpenRefreshRef.current = true;

    let cancelled = false;
    void coord
      .getCapabilities(shouldRefresh, mp4ProbeTarget ? { mp4Target: mp4ProbeTarget } : undefined)
      .then((snap) => {
        if (!cancelled && probeSeqRef.current === seq && coordinatorRef.current === coord) {
          setCapabilities(snap);
        }
      })
      .catch(() => {
        // Sync probe state remains intact
      })
      .finally(() => {
        if (!cancelled && probeSeqRef.current === seq && coordinatorRef.current === coord) {
          setIsProbingCapabilities(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, ensureCoordinator, mp4ProbeTarget]);

  useEffect(() => {
    return () => {
      if (receiptRef.current) {
        receiptRef.current.revoke();
        receiptRef.current = null;
      }
      const coord = coordinatorRef.current;
      coordinatorRef.current = null;
      coord?.dispose();
    };
  }, []);

  const compositionInput = useMemo(() => buildExportCompositionInput(state), [state]);
  const aspectRatio = useMemo(() => resolveExportPortraitAspectRatio(state), [state]);
  const request = useMemo(
    () => buildExportRequestFromDraft(state.exportDraft),
    [state.exportDraft],
  );

  const usesWebmMediaRecorderFallback = Boolean(
    capabilities &&
    !capabilities.codecs.webCodecsVp8 &&
    !capabilities.codecs.webCodecsVp9 &&
    (capabilities.codecs.mediaRecorderWebmVp8 || capabilities.codecs.mediaRecorderWebmVp9),
  );

  const croppedDims = useMemo(
    () =>
      state.image
        ? getCroppedPixelDimensions(
            state.image.naturalWidth,
            state.image.naturalHeight,
            state.image.crop,
          )
        : null,
    [state.image],
  );

  const memoryEstimate = useMemo(
    () =>
      estimateExportMemoryAndLimits({
        format: request.format,
        animated: request.animated,
        widthPx: request.widthPx,
        heightPx: request.heightPx,
        targetCount: compositionInput?.composition.targets.length ?? 0,
        fps:
          request.format === 'GIF'
            ? (request.formatOptions?.gif?.fps ?? 15)
            : (request.formatOptions?.video?.fps ?? 30),
        gifMaxColors: request.formatOptions?.gif?.maxColors,
        sourceWidthPx: croppedDims?.width,
        sourceHeightPx: croppedDims?.height,
        usesMediaRecorderFallback:
          request.format === 'WEBM' ? usesWebmMediaRecorderFallback : false,
      }),
    [request, compositionInput, croppedDims, usesWebmMediaRecorderFallback],
  );

  const isRunning =
    jobSnapshot.status === 'VALIDATING' ||
    jobSnapshot.status === 'PREPARING' ||
    jobSnapshot.status === 'RENDERING' ||
    jobSnapshot.status === 'ENCODING';

  const precheck = useMemo(
    () =>
      evaluateExportPrecheck({
        hasComposition: compositionInput !== null,
        isAnalyzing: state.generation.status === 'ANALYZING',
        isRunning,
        request,
        memoryEstimate,
        capabilities,
      }),
    [compositionInput, state.generation.status, isRunning, request, memoryEstimate, capabilities],
  );

  const startExport = useCallback(async (): Promise<ExportResult | null> => {
    const coord = ensureCoordinator();
    if (!coord || !precheck.canExport || !compositionInput) {
      return null;
    }

    revokeActiveReceipt();
    setDownloadError(null);
    try {
      return await coord.startExport(request, compositionInput);
    } catch {
      // Coordinated state is already surfaced declaratively through jobSnapshot (`CANCELLED` / `ERROR`).
      return null;
    }
  }, [ensureCoordinator, precheck.canExport, compositionInput, revokeActiveReceipt, request]);

  const cancelExport = useCallback((): boolean => {
    return coordinatorRef.current?.cancelCurrentExport() ?? false;
  }, []);

  const resetExportJob = useCallback(() => {
    revokeActiveReceipt();
    setDownloadError(null);
    coordinatorRef.current?.reset();
    setJobSnapshot(coordinatorRef.current?.getSnapshot() ?? IDLE_JOB_SNAPSHOT);
  }, [revokeActiveReceipt]);

  const downloadCompletedResult = useCallback(
    (targetResult?: ExportResult): InitiatedDownloadReceipt | null => {
      const resolvedResult =
        targetResult ?? (jobSnapshot.status === 'COMPLETED' ? jobSnapshot.result : null);
      if (!resolvedResult) {
        return null;
      }
      revokeActiveReceipt();
      setDownloadError(null);
      try {
        const receipt = initiateBlobDownload(
          resolvedResult.blob,
          resolvedResult.format,
          resolvedResult.filename,
          { revokeDelayMs: 1000 },
        );
        receiptRef.current = receipt;
        setLastDownloadReceipt(receipt);
        return receipt;
      } catch (err) {
        setDownloadError(err instanceof Error ? err.message : 'Download initiation failed.');
        return null;
      }
    },
    [jobSnapshot, revokeActiveReceipt],
  );

  const effectiveJobSnapshot = isOpen ? jobSnapshot : IDLE_JOB_SNAPSHOT;

  return {
    capabilities,
    isProbingCapabilities,
    jobSnapshot: effectiveJobSnapshot,
    request,
    compositionInput,
    aspectRatio,
    memoryEstimate,
    precheck,
    isRunning,
    lastDownloadReceipt: isOpen ? lastDownloadReceipt : null,
    downloadError: isOpen ? downloadError : null,
    usesWebmMediaRecorderFallback,
    startExport,
    cancelExport,
    resetExportJob,
    downloadCompletedResult,
    refreshCapabilities,
  };
}
