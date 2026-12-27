import { lazy, Suspense, useEffect, useState } from 'react';
import { StudioLayout } from '../components/layout/StudioLayout';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { useStudioSettings } from '../hooks/useStudioSettings';

const LazyCropEditor = lazy(() =>
  import('../components/upload/CropEditor').then((mod) => ({ default: mod.CropEditor })),
);

const LazyExportPanel = lazy(() =>
  import('../components/export/ExportPanel').then((mod) => ({ default: mod.ExportPanel })),
);

function SuspenseModalMounted({
  onMountedChange,
}: {
  readonly onMountedChange: (mounted: boolean) => void;
}) {
  useEffect(() => {
    onMountedChange(true);
    return () => {
      onMountedChange(false);
    };
  }, [onMountedChange]);
  return null;
}

export function StudioPage() {
  const { state, openCropEditor, openExportDialog } = useStudioSettings();
  const [isModalMounted, setIsModalMounted] = useState(false);
  const isCropOpen = state.ui.isCropEditorOpen && state.image !== null;
  const isExportOpen = state.ui.isExportDialogOpen;
  const isModalOpen = isCropOpen || isExportOpen;

  return (
    <>
      <StudioLayout inert={isModalOpen && isModalMounted} />
      {isCropOpen ? (
        <ErrorBoundary
          compact
          fallbackTitle="Crop editor unavailable"
          fallbackMessage="Unable to load or render the crop editor. Your current portrait and image remain intact."
          onReset={() => openCropEditor(false)}
        >
          <Suspense fallback={null}>
            <LazyCropEditor />
            <SuspenseModalMounted onMountedChange={setIsModalMounted} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
      {isExportOpen ? (
        <ErrorBoundary
          compact
          fallbackTitle="Export dialog unavailable"
          fallbackMessage="Unable to load or render the export dialog. Your current portrait remains intact."
          onReset={() => openExportDialog(false)}
        >
          <Suspense fallback={null}>
            <LazyExportPanel />
            <SuspenseModalMounted onMountedChange={setIsModalMounted} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </>
  );
}
