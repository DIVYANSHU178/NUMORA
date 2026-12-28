import type { Dispatch } from 'react';
import type { CuratedDemoPortrait } from './samplePortraits';
import type { StudioAction } from './studioReducer';
import {
  validateAndDecodeLocalImage,
  type DecodedLocalImageMeta,
  type ImageValidationErrorCode,
} from '../utils/imageValidation';

export type LocalDecodeOutcome =
  | { readonly ok: true; readonly image: DecodedLocalImageMeta }
  | { readonly ok: false; readonly code: ImageValidationErrorCode; readonly message: string };

export interface UploadCoordinatorDeps {
  readonly decodeImage?: (file: File) => Promise<LocalDecodeOutcome>;
  readonly revokeObjectUrl?: (url: string) => void;
  readonly fetchSampleFile?: (sample: CuratedDemoPortrait, signal: AbortSignal) => Promise<File>;
}

export interface ProcessSampleOptions {
  /** Authoritative currently committed sample ID, used to make same-sample re-selection a no-op. */
  readonly currentSampleId?: string | null | undefined;
}

export interface UploadCoordinator {
  activate(): void;
  dispose(): void;
  invalidatePending(): void;
  isDisposed(): boolean;
  getLatestRequestId(): number;
  getPendingSampleId(): string | null;
  hasPendingRequest(): boolean;
  processFile(file: File, dispatch: Dispatch<StudioAction>): Promise<void>;
  processSample(
    sample: CuratedDemoPortrait,
    dispatch: Dispatch<StudioAction>,
    options?: ProcessSampleOptions,
  ): Promise<void>;
}

async function defaultFetchSampleFile(
  sample: CuratedDemoPortrait,
  signal: AbortSignal,
): Promise<File> {
  const response = await fetch(sample.assetUrl, { signal, cache: 'force-cache' });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} while loading local demo portrait "${sample.label}".`);
  }
  const blob = await response.blob();
  const mimeType = blob.type && blob.type.startsWith('image/') ? blob.type : sample.mimeType;
  return new File([blob], sample.fileName, { type: mimeType });
}

/**
 * Coordinates asynchronous local image validation and decoding with monotonic request tokens
 * so stale slower decodes, removals, or unmounts never overwrite newer state or leak ObjectURLs.
 */
export function createUploadCoordinator(deps: UploadCoordinatorDeps = {}): UploadCoordinator {
  const decodeImage = deps.decodeImage ?? ((file: File) => validateAndDecodeLocalImage(file));
  const fetchSampleFile = deps.fetchSampleFile ?? defaultFetchSampleFile;
  const revokeObjectUrl =
    deps.revokeObjectUrl ??
    ((url: string) => {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    });

  let latestRequestId = 0;
  let disposed = false;
  let activeFetchAbort: AbortController | null = null;
  let pendingSampleId: string | null = null;
  let pendingRequestActive = false;

  const abortPendingFetch = () => {
    pendingSampleId = null;
    pendingRequestActive = false;
    if (activeFetchAbort) {
      activeFetchAbort.abort();
      activeFetchAbort = null;
    }
  };

  const commitDecodedFile = async (
    file: File,
    requestId: number,
    dispatch: Dispatch<StudioAction>,
    sampleId?: string,
  ): Promise<void> => {
    let result: LocalDecodeOutcome;
    try {
      result = await decodeImage(file);
    } catch {
      if (!disposed && requestId === latestRequestId) {
        dispatch({
          type: 'SET_UPLOAD_ERROR',
          error: 'Unexpected failure while decoding local image file.',
        });
      }
      return;
    }

    // Discard stale, cancelled, or post-unmount completions before committing state
    if (disposed || requestId !== latestRequestId) {
      if (result.ok) {
        revokeObjectUrl(result.image.objectUrl);
      }
      return;
    }

    if (result.ok) {
      dispatch({
        type: 'SET_IMAGE_SOURCE',
        image: result.image,
        ...(sampleId ? { sampleId } : {}),
      });
    } else {
      dispatch({ type: 'SET_UPLOAD_ERROR', error: result.message });
    }
  };

  return {
    activate() {
      disposed = false;
    },

    dispose() {
      disposed = true;
      latestRequestId += 1;
      abortPendingFetch();
    },

    invalidatePending() {
      latestRequestId += 1;
      abortPendingFetch();
    },

    isDisposed() {
      return disposed;
    },

    getLatestRequestId() {
      return latestRequestId;
    },

    getPendingSampleId() {
      return pendingSampleId;
    },

    hasPendingRequest() {
      return pendingRequestActive;
    },

    async processFile(file: File, dispatch: Dispatch<StudioAction>) {
      latestRequestId += 1;
      const requestId = latestRequestId;
      abortPendingFetch();
      pendingRequestActive = true;

      if (!disposed) {
        dispatch({ type: 'SET_VALIDATING_UPLOAD', isValidating: true });
      }

      try {
        await commitDecodedFile(file, requestId, dispatch);
      } finally {
        if (requestId === latestRequestId) {
          pendingRequestActive = false;
        }
      }
    },

    async processSample(
      sample: CuratedDemoPortrait,
      dispatch: Dispatch<StudioAction>,
      options?: ProcessSampleOptions,
    ) {
      // Authoritative no-op when this exact sample is already in flight, or already active with no competing request.
      if (
        !disposed &&
        (pendingSampleId === sample.id ||
          (!pendingRequestActive && options?.currentSampleId === sample.id))
      ) {
        return;
      }

      latestRequestId += 1;
      const requestId = latestRequestId;
      abortPendingFetch();
      pendingSampleId = sample.id;
      pendingRequestActive = true;

      const fetchAbort = new AbortController();
      activeFetchAbort = fetchAbort;

      if (!disposed) {
        dispatch({ type: 'SET_VALIDATING_UPLOAD', isValidating: true });
      }

      let file: File;
      try {
        file = await fetchSampleFile(sample, fetchAbort.signal);
      } catch (err) {
        if (activeFetchAbort === fetchAbort) {
          activeFetchAbort = null;
        }
        if (requestId === latestRequestId) {
          pendingSampleId = null;
          pendingRequestActive = false;
        }
        const isAbort =
          fetchAbort.signal.aborted || (err instanceof DOMException && err.name === 'AbortError');
        if (!isAbort && !disposed && requestId === latestRequestId) {
          dispatch({
            type: 'SET_UPLOAD_ERROR',
            error: `Could not load local demo portrait "${sample.label}". Please verify bundled sample assets or upload your own photograph.`,
          });
        }
        return;
      }

      if (activeFetchAbort === fetchAbort) {
        activeFetchAbort = null;
      }

      if (disposed || requestId !== latestRequestId) {
        return;
      }

      try {
        await commitDecodedFile(file, requestId, dispatch, sample.id);
      } finally {
        if (requestId === latestRequestId) {
          pendingSampleId = null;
          pendingRequestActive = false;
        }
      }
    },
  };
}
