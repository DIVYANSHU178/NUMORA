import { formatBytesDecimalMb } from '../../engine/export/exportMemory';
import type { ExportFormat, ExportJobSnapshot } from '../../engine/export/exportTypes';
import type { InitiatedDownloadReceipt } from '../../engine/export/exportDownload';
import type { ExportPrecheckStatus } from '../../hooks/useExportWorkflow';
import { Button } from '../ui/Button';

export interface ExportStatusFooterProps {
  readonly format: ExportFormat;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly jobSnapshot: ExportJobSnapshot;
  readonly precheck: ExportPrecheckStatus;
  readonly isRunning: boolean;
  readonly lastDownloadReceipt: InitiatedDownloadReceipt | null;
  readonly downloadError: string | null;
  readonly exportNotice: string | null;
  readonly onClose: () => void;
  readonly onStartExport: () => void;
  readonly onCancelExport: () => void;
  readonly onDownloadResult: () => void;
  readonly onResetJob: () => void;
  readonly onLegacyValidateNotice?: () => void;
}

export function ExportStatusFooter({
  format,
  widthPx,
  heightPx,
  jobSnapshot,
  precheck,
  isRunning,
  lastDownloadReceipt,
  downloadError,
  exportNotice,
  onClose,
  onStartExport,
  onCancelExport,
  onDownloadResult,
  onResetJob,
  onLegacyValidateNotice,
}: ExportStatusFooterProps) {
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-[#242832] bg-[#0B0D12] px-3 py-2 text-[11px] leading-relaxed text-[#A0A5B0]">
        Local-first guarantee: all PNG, JPEG, SVG, GIF, WebM, and MP4 exports execute strictly
        inside your browser via local encoders without remote servers or watermarks.
      </div>

      {/* Live Progress Bar during active job */}
      {isRunning && jobSnapshot.progress ? (
        <div
          role="status"
          aria-live="polite"
          className="space-y-2 rounded-lg border border-[#7C6AF6]/45 bg-[#7C6AF6]/10 p-3 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#F1F2F4]">
              {jobSnapshot.progress.stage} · {format} ({widthPx}×{heightPx})
            </span>
            <span className="font-mono text-[#D5CEFF] tabular-nums">
              {jobSnapshot.progress.percent}% ({jobSnapshot.progress.completedWork}/
              {jobSnapshot.progress.totalWork})
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[#1C202B]">
            <div
              className="h-full bg-[#7C6AF6] transition-[width] duration-150"
              style={{ width: `${jobSnapshot.progress.percent}%` }}
            />
          </div>
          <p className="text-[11px] text-[#C8C3F2]">{jobSnapshot.progress.statusText}</p>
        </div>
      ) : null}

      {/* Cancelled state */}
      {jobSnapshot.status === 'CANCELLED' ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5C07B]/45 bg-[#E5C07B]/10 p-3 text-xs text-[#F5DBAA]"
        >
          <span>Export cancelled cleanly. No partial output was saved.</span>
          <Button variant="secondary" size="xs" onClick={onResetJob}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {/* Completion state */}
      {jobSnapshot.status === 'COMPLETED' ? (
        <div
          role="status"
          aria-live="polite"
          className="space-y-2.5 rounded-lg border border-[#389E75]/55 bg-[#389E75]/12 p-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-[#C6F6DE]">
                Export Ready — {jobSnapshot.result.format} ({jobSnapshot.result.widthPx}×
                {jobSnapshot.result.heightPx})
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-[#9AE3C4]">
                {jobSnapshot.result.filename} · {formatBytesDecimalMb(jobSnapshot.result.byteSize)}{' '}
                ({jobSnapshot.result.byteSize.toLocaleString('en-US')} B) ·{' '}
                {(jobSnapshot.result.durationMs / 1000).toFixed(2)}s
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" size="sm" onClick={onDownloadResult}>
                Download {jobSnapshot.result.format}
              </Button>
              <Button variant="secondary" size="sm" onClick={onResetJob}>
                Export Another
              </Button>
            </div>
          </div>

          {lastDownloadReceipt ? (
            <p className="text-[11px] text-[#9AE3C4]">
              Download started for {lastDownloadReceipt.filename} ({lastDownloadReceipt.mimeType}).
            </p>
          ) : null}

          {downloadError ? (
            <p role="alert" className="text-[11px] text-[#F5B0B6]">
              Download error: {downloadError}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Recoverable failure state */}
      {jobSnapshot.status === 'ERROR' ? (
        <div
          role="alert"
          aria-live="assertive"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E06C75]/55 bg-[#E06C75]/12 p-3 text-xs text-[#F5B0B6]"
        >
          <div>
            <p className="font-semibold">Export Failed ({jobSnapshot.error.code})</p>
            <p className="mt-0.5 text-[11px] text-[#F2C6CA]">{jobSnapshot.error.message}</p>
          </div>
          <div className="flex items-center gap-2">
            {precheck.canExport ? (
              <Button variant="primary" size="xs" onClick={onStartExport}>
                Retry Export
              </Button>
            ) : null}
            <Button variant="secondary" size="xs" onClick={onResetJob}>
              Back to Settings
            </Button>
          </div>
        </div>
      ) : null}

      {exportNotice ? (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-[#7C6AF6]/45 bg-[#7C6AF6]/12 p-3 text-xs leading-relaxed text-[#E4E1FE]"
        >
          {exportNotice}
        </div>
      ) : null}

      {/* Bottom Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#242832] pt-3">
        <div className="min-w-0 text-[11px] text-[#8E96A4]">
          {!precheck.canExport && precheck.reason && !isRunning ? (
            <span className="text-[#E5C07B]">{precheck.reason}</span>
          ) : (
            <span>
              {format} · {widthPx} × {heightPx} px
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onClose}>
            {isRunning ? 'Cancel & Close' : 'Close'}
          </Button>
          {isRunning ? (
            <Button variant="danger" size="sm" onClick={onCancelExport}>
              Cancel Export
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={!precheck.canExport}
              onClick={() => {
                onStartExport();
                if (!precheck.canExport && onLegacyValidateNotice) {
                  onLegacyValidateNotice();
                }
              }}
            >
              Export {format}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
