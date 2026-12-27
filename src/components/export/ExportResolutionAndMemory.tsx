import {
  calculate64MpReferenceMemory,
  formatBytesBinaryMib,
  formatBytesDecimalMb,
  type ExportMemoryEstimate,
} from '../../engine/export/exportMemory';
import {
  ANIMATED_RESOLUTION_PRESETS,
  STATIC_RESOLUTION_PRESETS,
  computeAspectFittedDimensions,
  computeLockedAspectDimensionPair,
  computeRecommendedSafeDimensions,
  detectMatchingResolutionPreset,
} from '../../engine/export/exportResolution';
import { isAnimatedExportFormat } from '../../engine/export/exportValidation';
import type { ExportDraftSettings } from '../../state/studioConfig';
import { formatAspectRatioLabel } from '../../utils/imageValidation';
import { InfoTip } from '../ui/InfoTip';
import { Toggle } from '../ui/Toggle';

export interface ExportResolutionAndMemoryProps {
  readonly draft: ExportDraftSettings;
  readonly aspectRatio: number;
  readonly memoryEstimate: ExportMemoryEstimate;
  readonly needsEvenDimensions: boolean;
  readonly disabled: boolean;
  readonly onUpdateDraft: (patch: Partial<ExportDraftSettings>) => void;
}

export function ExportResolutionAndMemory({
  draft,
  aspectRatio,
  memoryEstimate,
  needsEvenDimensions,
  disabled,
  onUpdateDraft,
}: ExportResolutionAndMemoryProps) {
  const animated = isAnimatedExportFormat(draft.format);
  const presets = animated ? ANIMATED_RESOLUTION_PRESETS : STATIC_RESOLUTION_PRESETS;
  const activePresetId = detectMatchingResolutionPreset(
    draft.widthPx,
    draft.heightPx,
    draft.format,
    animated,
    aspectRatio,
  );
  const ref64 = calculate64MpReferenceMemory();

  const applyPreset = (longestEdgePx: number | null) => {
    if (longestEdgePx === null) {
      return;
    }
    const fitted = computeAspectFittedDimensions({
      longestEdgePx,
      aspectRatio,
      format: draft.format,
      animated,
    });
    onUpdateDraft(fitted);
  };

  const applyDimensionChange = (edge: 'width' | 'height', value: number) => {
    if (draft.lockAspectRatio) {
      const pair = computeLockedAspectDimensionPair({
        changedEdge: edge,
        rawValue: value,
        aspectRatio,
        ensureEven: draft.format === 'MP4',
      });
      onUpdateDraft(pair);
      return;
    }
    onUpdateDraft(edge === 'width' ? { widthPx: value } : { heightPx: value });
  };

  const applySafeRecommended = () => {
    const safe = computeRecommendedSafeDimensions({
      widthPx: draft.widthPx,
      heightPx: draft.heightPx,
      format: draft.format,
      animated,
      aspectRatio,
    });
    onUpdateDraft(safe);
  };

  const applyEvenMp4Snap = () => {
    const evenW = draft.widthPx % 2 === 0 ? draft.widthPx : Math.max(16, draft.widthPx - 1);
    const evenH = draft.heightPx % 2 === 0 ? draft.heightPx : Math.max(16, draft.heightPx - 1);
    onUpdateDraft({ widthPx: evenW, heightPx: evenH });
  };

  const formatRange = (minBytes: number, maxBytes: number) =>
    `${formatBytesDecimalMb(minBytes)} – ${formatBytesDecimalMb(maxBytes)}`;

  return (
    <div className="space-y-3 rounded-xl border border-[#242832] bg-[#0B0D12] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#E4E7EE]">Resolution & Memory Budget</span>
        <span className="font-mono text-[11px] text-[#9BA3B4] tabular-nums">
          {(memoryEstimate.pixelCount / 1_000_000).toFixed(2)} MP ·{' '}
          {formatAspectRatioLabel(draft.widthPx, draft.heightPx)} · {draft.format}
        </span>
      </div>

      {/* Presets */}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Resolution presets">
        {presets.map((preset) => {
          const isCurrent = activePresetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled || preset.longestEdgePx === null}
              title={preset.description}
              onClick={() => applyPreset(preset.longestEdgePx)}
              className={[
                'rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                'focus-visible:outline-2 focus-visible:outline-[#7C6AF6] disabled:cursor-not-allowed',
                isCurrent
                  ? 'border-[#7C6AF6] bg-[#7C6AF6]/15 text-[#F1F2F4]'
                  : 'border-[#242832] bg-[#12151C] text-[#A0A5B0] hover:border-[#343B4A] hover:text-[#F1F2F4]',
              ].join(' ')}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      {/* Width / Height & Aspect Lock */}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <span className="inline-flex items-center gap-1.5">
            <label htmlFor="export-width" className="block text-xs font-medium text-[#D2D6DF]">
              Width (px)
            </label>
            <InfoTip
              label="Export width"
              align="left"
              content="Output width in pixels (16–16,384). Scales with height when Aspect Lock is enabled; MP4 requires even dimensions."
            />
          </span>
          <input
            id="export-width"
            type="number"
            min={16}
            max={16384}
            disabled={disabled}
            value={draft.widthPx}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              if (Number.isFinite(parsed)) {
                applyDimensionChange('width', parsed);
              }
            }}
            className="h-9 w-full rounded-lg border border-[#242832] bg-[#12151C] px-3 font-mono text-xs text-[#F1F2F4] tabular-nums focus-visible:outline-2 focus-visible:outline-[#7C6AF6] disabled:opacity-60"
          />
        </div>

        <div className="space-y-1">
          <span className="inline-flex items-center gap-1.5">
            <label htmlFor="export-height" className="block text-xs font-medium text-[#D2D6DF]">
              Height (px)
            </label>
            <InfoTip
              label="Export height"
              align="right"
              content="Output height in pixels (16–16,384). Larger frames require more temporary browser memory during export."
            />
          </span>
          <input
            id="export-height"
            type="number"
            min={16}
            max={16384}
            disabled={disabled}
            value={draft.heightPx}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              if (Number.isFinite(parsed)) {
                applyDimensionChange('height', parsed);
              }
            }}
            className="h-9 w-full rounded-lg border border-[#242832] bg-[#12151C] px-3 font-mono text-xs text-[#F1F2F4] tabular-nums focus-visible:outline-2 focus-visible:outline-[#7C6AF6] disabled:opacity-60"
          />
        </div>
      </div>

      <Toggle
        label="Lock Portrait Aspect Ratio"
        description="Automatically scales companion dimension to preserve canonical artwork proportions."
        checked={draft.lockAspectRatio}
        disabled={disabled}
        onChange={(checked) => onUpdateDraft({ lockAspectRatio: checked })}
      />

      {needsEvenDimensions ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5C07B]/45 bg-[#E5C07B]/10 px-3 py-2 text-[11px] text-[#F5DBAA]">
          <span>MP4 H.264 requires even pixel width and height.</span>
          <button
            type="button"
            disabled={disabled}
            onClick={applyEvenMp4Snap}
            className="rounded border border-[#E5C07B]/60 bg-[#E5C07B]/20 px-2 py-0.5 text-[10px] font-semibold text-[#FFF4DC] hover:bg-[#E5C07B]/30 focus-visible:outline-2 focus-visible:outline-[#7C6AF6]"
          >
            Snap to Even Pixels
          </button>
        </div>
      ) : null}

      {memoryEstimate.exceedsSafeLimit && memoryEstimate.limitExceededReason ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E06C75]/55 bg-[#E06C75]/12 px-3 py-2 text-[11px] text-[#F5B0B6]"
        >
          <span>{memoryEstimate.limitExceededReason}</span>
          <button
            type="button"
            disabled={disabled}
            onClick={applySafeRecommended}
            className="rounded border border-[#7C6AF6]/60 bg-[#7C6AF6]/20 px-2.5 py-1 text-[10px] font-semibold text-[#ECE9FF] hover:bg-[#7C6AF6]/30 focus-visible:outline-2 focus-visible:outline-[#7C6AF6]"
          >
            Apply Safe Resolution
          </button>
        </div>
      ) : null}

      {/* Path-Specific Memory Breakdown */}
      <div className="space-y-1.5 rounded-lg border border-[#1E232D] bg-[#10131A] p-2.5 text-[11px]">
        <div className="flex items-center justify-between text-[#D2D6DF]">
          <span className="font-medium">Estimated Working Memory</span>
          <span className="font-mono font-semibold text-[#F1F2F4] tabular-nums">
            {formatBytesDecimalMb(memoryEstimate.peakWorkingAppMemoryBytes)} (
            {formatBytesBinaryMib(memoryEstimate.peakWorkingAppMemoryBytes)})
          </span>
        </div>

        <div className="grid grid-cols-1 gap-1 text-[#9BA3B4] sm:grid-cols-2">
          <div>
            Single RGBA8 frame:{' '}
            <span className="font-mono text-[#D2D6DF]">
              {memoryEstimate.singleFrameRgbaBytes === 0
                ? '0 B (vector text)'
                : `${formatBytesDecimalMb(memoryEstimate.singleFrameRgbaBytes)} (${formatBytesBinaryMib(memoryEstimate.singleFrameRgbaBytes)})`}
            </span>
          </div>
          <div>
            Est. output file:{' '}
            <span className="font-mono text-[#D2D6DF]">
              {formatRange(
                memoryEstimate.estimatedOutputBytesMin,
                memoryEstimate.estimatedOutputBytesMax,
              )}
            </span>
          </div>
        </div>

        <p className="text-[#8E96A4]">{memoryEstimate.breakdownLabel}</p>
        <p className="text-[10px] text-[#7D8594]">{memoryEstimate.overheadNote}</p>

        <details className="pt-1">
          <summary className="cursor-pointer text-[10px] font-medium text-[#A99EFF] hover:underline focus-visible:outline-2 focus-visible:outline-[#7C6AF6]">
            64 MP Memory Safety Reference (256 MB raw / 244.14 MiB)
          </summary>
          <p className="mt-1 text-[10px] leading-relaxed text-[#8E96A4]">{ref64.explanation}</p>
        </details>
      </div>
    </div>
  );
}
