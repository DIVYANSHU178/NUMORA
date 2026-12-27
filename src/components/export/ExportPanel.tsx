import { useCallback } from 'react';
import { useExportWorkflow } from '../../hooks/useExportWorkflow';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import { Dialog } from '../ui/Dialog';
import { ExportArtworkPreview } from './ExportArtworkPreview';
import { ExportFormatSelector } from './ExportFormatSelector';
import { ExportFormatSettings } from './ExportFormatSettings';
import { ExportResolutionAndMemory } from './ExportResolutionAndMemory';
import { ExportStatusFooter } from './ExportStatusFooter';

export function ExportPanel() {
  const { state, openExportDialog, setExportFormat, updateExportDraft, submitExportRequest } =
    useStudioSettings();

  const { isExportDialogOpen, exportNotice } = state.ui;
  const draft = state.exportDraft;

  const workflow = useExportWorkflow({
    state,
    isOpen: isExportDialogOpen,
  });

  const handleClose = useCallback(() => {
    if (workflow.isRunning) {
      workflow.cancelExport();
    }
    workflow.resetExportJob();
    openExportDialog(false);
  }, [workflow, openExportDialog]);

  return (
    <Dialog
      open={isExportDialogOpen}
      title="Export Portrait"
      subtitle="Preview completed artwork, configure resolution and memory bounds, and export locally."
      maxWidthClass="max-w-4xl"
      onClose={handleClose}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left column: artwork preview & memory summary */}
          <div className="space-y-3 lg:col-span-5">
            <ExportArtworkPreview
              compositionInput={workflow.compositionInput}
              isAnalyzing={state.generation.status === 'ANALYZING'}
              widthPx={workflow.request.widthPx}
              heightPx={workflow.request.heightPx}
              background={workflow.request.background}
              aspectRatio={workflow.aspectRatio}
            />
          </div>

          {/* Right column: format selection, resolution & memory calculator, format settings */}
          <div className="space-y-3 lg:col-span-7">
            <ExportFormatSelector
              selectedFormat={draft.format}
              capabilities={workflow.capabilities}
              usesWebmFallback={workflow.usesWebmMediaRecorderFallback}
              disabled={workflow.isRunning}
              onSelectFormat={(fmt) => {
                workflow.resetExportJob();
                setExportFormat(fmt);
              }}
            />

            <ExportResolutionAndMemory
              draft={draft}
              aspectRatio={workflow.aspectRatio}
              memoryEstimate={workflow.memoryEstimate}
              needsEvenDimensions={workflow.precheck.needsEvenDimensions}
              disabled={workflow.isRunning}
              onUpdateDraft={(patch) => {
                if (workflow.jobSnapshot.status === 'COMPLETED') {
                  workflow.resetExportJob();
                }
                updateExportDraft(patch);
              }}
            />

            <ExportFormatSettings
              draft={draft}
              studioBackgroundHex={state.config.backgroundColor}
              animationStyle={state.animationStyle}
              capabilities={workflow.capabilities}
              usesWebmFallback={workflow.usesWebmMediaRecorderFallback}
              disabled={workflow.isRunning}
              onUpdateDraft={(patch) => {
                if (workflow.jobSnapshot.status === 'COMPLETED') {
                  workflow.resetExportJob();
                }
                updateExportDraft(patch);
              }}
              onSelectFormat={(fmt) => {
                workflow.resetExportJob();
                setExportFormat(fmt);
              }}
            />
          </div>
        </div>

        <ExportStatusFooter
          format={draft.format}
          widthPx={draft.widthPx}
          heightPx={draft.heightPx}
          jobSnapshot={workflow.jobSnapshot}
          precheck={workflow.precheck}
          isRunning={workflow.isRunning}
          lastDownloadReceipt={workflow.lastDownloadReceipt}
          downloadError={workflow.downloadError}
          exportNotice={exportNotice}
          onClose={handleClose}
          onStartExport={() => {
            void workflow.startExport();
          }}
          onCancelExport={workflow.cancelExport}
          onDownloadResult={() => {
            workflow.downloadCompletedResult();
          }}
          onResetJob={workflow.resetExportJob}
          onLegacyValidateNotice={submitExportRequest}
        />
      </div>
    </Dialog>
  );
}
