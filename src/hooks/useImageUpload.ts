import { useCallback, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import type { CuratedDemoPortrait } from '../state/samplePortraits';
import { createUploadCoordinator } from '../state/uploadCoordinator';
import { useStudioContext } from './useStudioContext';

export function useImageUpload() {
  const { state, dispatch, uploadCoordinator, generationCoordinator } = useStudioContext();
  const [isDragOver, setIsDragOver] = useState(false);
  const [activeSampleRequestId, setActiveSampleRequestId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fallbackCoordinator] = useState(() => createUploadCoordinator());
  const coordinator = uploadCoordinator ?? fallbackCoordinator;

  const processFile = useCallback(
    async (file: File) => {
      setActiveSampleRequestId(null);
      generationCoordinator?.invalidatePending(dispatch);
      await coordinator.processFile(file, dispatch);
    },
    [coordinator, generationCoordinator, dispatch],
  );

  const selectSample = useCallback(
    async (sample: CuratedDemoPortrait) => {
      setActiveSampleRequestId(sample.id);
      generationCoordinator?.invalidatePending(dispatch);
      await coordinator.processSample(sample, dispatch);
    },
    [coordinator, generationCoordinator, dispatch],
  );

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) {
        void processFile(file);
      }
    },
    [processFile],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setIsDragOver(false);
      const file = event.dataTransfer.files[0];
      if (file) {
        void processFile(file);
      }
    },
    [processFile],
  );

  const handleDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragOver(false);
  }, []);

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const removeImage = useCallback(() => {
    setActiveSampleRequestId(null);
    generationCoordinator?.invalidatePending(dispatch);
    coordinator.invalidatePending();
    dispatch({ type: 'REMOVE_IMAGE_SOURCE' });
  }, [coordinator, generationCoordinator, dispatch]);

  const dismissError = useCallback(() => {
    dispatch({ type: 'SET_UPLOAD_ERROR', error: null });
  }, [dispatch]);

  const pendingSampleId = state.ui.isValidatingUpload ? activeSampleRequestId : null;

  return {
    image: state.image,
    isValidating: state.ui.isValidatingUpload,
    pendingSampleId,
    selectedSampleId: state.image?.sampleId ?? null,
    uploadError: state.ui.uploadError,
    isDragOver,
    fileInputRef,
    openFilePicker,
    selectSample,
    handleFileInputChange,
    handleDrop,
    handleDragOver,
    handleDragLeave,
    removeImage,
    dismissError,
  };
}
