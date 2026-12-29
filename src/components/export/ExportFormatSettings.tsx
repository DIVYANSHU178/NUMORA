import { formatSupportsTransparency } from '../../hooks/useExportWorkflow';
import type { ExportCapabilitiesSnapshot, ExportFormat } from '../../engine/export/exportTypes';
import { sanitizeExportFilename } from '../../engine/export/exportValidation';
import {
  DEFAULT_ANIMATION_STYLE,
  getAnimationStyleMetadata,
  type AnimationStyle,
} from '../../engine/animation/animationStyles';
import { CANONICAL_ANIMATION_DURATION_MS, DEFAULT_BACKGROUND_COLOR } from '../../types/contracts';
import { BACKGROUND_COLOR_PRESETS, type ExportDraftSettings } from '../../state/studioConfig';
import { InfoTip } from '../ui/InfoTip';
import { Select } from '../ui/Select';
import { Slider } from '../ui/Slider';
import { Toggle } from '../ui/Toggle';

export interface ExportFormatSettingsProps {
  readonly draft: ExportDraftSettings;
  readonly studioBackgroundHex: string;
  readonly animationStyle?: AnimationStyle | undefined;
  readonly capabilities: ExportCapabilitiesSnapshot | null;
  readonly usesWebmFallback: boolean;
  readonly disabled: boolean;
  readonly onUpdateDraft: (patch: Partial<ExportDraftSettings>) => void;
  readonly onSelectFormat: (format: ExportFormat) => void;
}

export function ExportFormatSettings({
  draft,
  studioBackgroundHex,
  animationStyle = DEFAULT_ANIMATION_STYLE,
  capabilities,
  usesWebmFallback,
  disabled,
  onUpdateDraft,
  onSelectFormat,
}: ExportFormatSettingsProps) {
  const activeStyleMeta = getAnimationStyleMetadata(animationStyle);
  const supportsTransparency = formatSupportsTransparency(draft.format);
  const needsSolidBackground = !supportsTransparency || !draft.transparentBackground;
  const resolvedFilename = sanitizeExportFilename(
    draft.filenameStem.trim() || undefined,
    draft.format,
  );
  const mp4Cap = capabilities?.formats.MP4;
  const webmCap = capabilities?.formats.WEBM;

  return (
    <div className="space-y-3 rounded-xl border border-[#242832] bg-[#0B0D12] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#E4E7EE]">{draft.format} Format Settings</span>
        <span className="font-mono text-[11px] text-[#8E96A4]">{resolvedFilename}</span>
      </div>

      {/* File name */}
      <div className="space-y-1">
        <label htmlFor="export-filename-stem" className="block text-xs font-medium text-[#D2D6DF]">
          File Name
        </label>
        <input
          id="export-filename-stem"
          type="text"
          maxLength={100}
          disabled={disabled}
          value={draft.filenameStem}
          placeholder="numora-portrait"
          onChange={(event) => onUpdateDraft({ filenameStem: event.target.value })}
          className="h-9 w-full rounded-lg border border-[#242832] bg-[#12151C] px-3 font-mono text-xs text-[#F1F2F4] focus-visible:outline-2 focus-visible:outline-[#7C6AF6] disabled:opacity-60"
        />
      </div>

      {/* Background / Transparency */}
      {supportsTransparency ? (
        <div className="space-y-2">
          <Toggle
            label="Transparent Background"
            description={
              draft.format === 'GIF'
                ? 'Uses GIF89a 1-bit palette transparency (edges quantize binary transparent/opaque, not smooth 8-bit alpha).'
                : 'Omit solid background fill for clean alpha compositing over external layouts.'
            }
            checked={draft.transparentBackground}
            disabled={disabled}
            onChange={(checked) => onUpdateDraft({ transparentBackground: checked })}
          />
          {draft.format === 'GIF' ? (
            <p className="text-[11px] text-[#9BA3B4]">
              GIF89a note: palette binary transparency excels over pure transparent backgrounds;
              choose a solid background for smooth anti-aliased edges.
            </p>
          ) : null}
        </div>
      ) : (
        <div className="rounded-lg border border-[#242832] bg-[#12151C] px-3 py-2 text-[11px] text-[#A0A5B0]">
          Solid background required: {draft.format} does not support transparent alpha output and
          composites onto your selected background color.
        </div>
      )}

      {needsSolidBackground ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-medium text-[#D2D6DF]">
            <label htmlFor="export-bg-hex">Background Color</label>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUpdateDraft({ backgroundHexColor: studioBackgroundHex })}
              className="text-[11px] font-normal text-[#A99EFF] hover:underline focus-visible:outline-2 focus-visible:outline-[#7C6AF6] disabled:opacity-60"
            >
              Match Studio ({studioBackgroundHex})
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {BACKGROUND_COLOR_PRESETS.map((preset) => {
              const active = draft.backgroundHexColor.toUpperCase() === preset.hex;
              return (
                <button
                  key={preset.hex}
                  type="button"
                  disabled={disabled}
                  title={`${preset.label} (${preset.hex})`}
                  aria-label={`Background preset ${preset.label}`}
                  onClick={() => onUpdateDraft({ backgroundHexColor: preset.hex })}
                  className={[
                    'h-7 w-7 rounded-md border transition-transform focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                    active ? 'scale-105 border-[#7C6AF6]' : 'border-[#323846]',
                  ].join(' ')}
                  style={{ backgroundColor: preset.hex }}
                />
              );
            })}
            <input
              id="export-bg-hex"
              type="text"
              maxLength={7}
              disabled={disabled}
              value={draft.backgroundHexColor}
              onChange={(event) => {
                const raw = event.target.value;
                if (/^#[0-9a-fA-F]{0,6}$/.test(raw)) {
                  onUpdateDraft({ backgroundHexColor: raw.toUpperCase() });
                }
              }}
              onBlur={() => {
                if (!/^#[0-9a-fA-F]{6}$/.test(draft.backgroundHexColor)) {
                  onUpdateDraft({ backgroundHexColor: DEFAULT_BACKGROUND_COLOR });
                }
              }}
              className="h-8 w-24 rounded-lg border border-[#242832] bg-[#12151C] px-2.5 font-mono text-xs text-[#F1F2F4] uppercase focus-visible:outline-2 focus-visible:outline-[#7C6AF6] disabled:opacity-60"
            />
          </div>
        </div>
      ) : null}

      {/* Format-specific controls */}
      {draft.format === 'PNG' ? (
        <p className="text-[11px] text-[#9BA3B4]">
          Lossless PNG encoding preserves exact pixel values; compression quality sliders are
          intentionally omitted.
        </p>
      ) : null}

      {draft.format === 'JPEG' ? (
        <Slider
          label="JPEG Compression Quality"
          value={draft.jpegQuality}
          min={0.5}
          max={1}
          step={0.02}
          precision={2}
          disabled={disabled}
          onChange={(value) => onUpdateDraft({ jpegQuality: value })}
        />
      ) : null}

      {draft.format === 'SVG' ? (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Select
              label="Coordinate Precision"
              value={String(draft.svgPrecision)}
              disabled={disabled}
              options={[
                { value: '1', label: '1 decimal (Compact)' },
                { value: '2', label: '2 decimals (Balanced)' },
                { value: '3', label: '3 decimals (High)' },
                { value: '4', label: '4 decimals (Master)' },
              ]}
              onChange={(val) => onUpdateDraft({ svgPrecision: Number(val) })}
            />
            <div className="flex items-end">
              <Toggle
                label="Embed Title & Seed Metadata"
                checked={draft.svgIncludeMetadata}
                disabled={disabled}
                onChange={(checked) => onUpdateDraft({ svgIncludeMetadata: checked })}
              />
            </div>
          </div>
          <p className="text-[11px] leading-relaxed text-[#9BA3B4]">
            Vector SVG uses native <code className="font-mono text-[#D2D6DF]">&lt;text&gt;</code>{' '}
            glyphs referencing your chosen font stack without embedded WOFF2 binaries; visual look
            depends on fonts installed on the viewing device.
          </p>
        </div>
      ) : null}

      {draft.format === 'GIF' ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#A0A5B0]">
              <span>Frame Rate</span>
              <InfoTip
                label="GIF frame rate"
                align="left"
                content="Frames per second in the 6.5s loop. Lower values shrink GIF file size significantly; higher values smooth particle motion."
              />
            </span>
            <Select
              label="GIF Frame Rate"
              value={String(draft.gifFps)}
              disabled={disabled}
              options={[
                { value: '10', label: '10 fps (Smaller file)' },
                { value: '15', label: '15 fps (Standard)' },
                { value: '24', label: '24 fps (Smooth)' },
                { value: '30', label: '30 fps (Maximum)' },
              ]}
              onChange={(val) =>
                onUpdateDraft({ gifFps: Number(val) as ExportDraftSettings['gifFps'] })
              }
            />
          </div>
          <Select
            label="Palette Colors"
            value={String(draft.gifMaxColors)}
            disabled={disabled}
            options={[
              { value: '64', label: '64 colors (Compact)' },
              { value: '128', label: '128 colors (Balanced)' },
              { value: '256', label: '256 colors (Full PNN)' },
            ]}
            onChange={(val) =>
              onUpdateDraft({ gifMaxColors: Number(val) as ExportDraftSettings['gifMaxColors'] })
            }
          />
          <div className="text-[11px] text-[#9BA3B4] sm:col-span-2">
            Continuous infinite loop across the{' '}
            {(CANONICAL_ANIMATION_DURATION_MS / 1000).toFixed(1)}s {activeStyleMeta.label} timeline.
          </div>
        </div>
      ) : null}

      {draft.format === 'WEBM' || draft.format === 'MP4' ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#A0A5B0]">
                <span>Frame Rate</span>
                <InfoTip
                  label="Video frame rate"
                  align="left"
                  content="Encoded frames per second for the 6.5s video. 30 fps balances motion smoothness, file size, and encoding time."
                />
              </span>
              <Select
                label="Video Frame Rate"
                value={String(draft.videoFps)}
                disabled={disabled}
                options={[
                  { value: '15', label: '15 fps (Compact)' },
                  { value: '24', label: '24 fps (Cinema)' },
                  { value: '30', label: '30 fps (Standard)' },
                  { value: '60', label: '60 fps (Studio)' },
                ]}
                onChange={(val) =>
                  onUpdateDraft({ videoFps: Number(val) as ExportDraftSettings['videoFps'] })
                }
              />
            </div>
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-[#D2D6DF]">Timeline &amp; Style</span>
              <div className="flex h-9 items-center rounded-lg border border-[#242832] bg-[#12151C] px-3 font-mono text-xs text-[#A0A5B0]">
                {activeStyleMeta.shortLabel} · {(CANONICAL_ANIMATION_DURATION_MS / 1000).toFixed(1)}
                s
              </div>
            </div>
          </div>

          {draft.format === 'WEBM' ? (
            <p className="text-[11px] text-[#9BA3B4]">
              {usesWebmFallback
                ? 'Browser compatibility: WebCodecs VP9/VP8 unavailable; isolated scratch-canvas MediaRecorder fallback will be used automatically.'
                : `Encoder status: ${webmCap?.supportedMimeTypes[0] ?? 'WebCodecs VP9/VP8 / MediaRecorder ready'}.`}
            </p>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#9BA3B4]">
              <span>
                {mp4Cap?.usable
                  ? `H.264/AVC compatibility: ${mp4Cap.supportedMimeTypes.join(', ')} (probed at ${draft.widthPx}×${draft.heightPx} @ ${draft.videoFps} fps; final encode re-verifies).`
                  : `MP4 unavailable: ${mp4Cap?.reason ?? 'WebCodecs H.264 unavailable in this browser.'}`}
              </span>
              {!mp4Cap?.usable && webmCap?.usable ? (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelectFormat('WEBM')}
                  className="rounded border border-[#7C6AF6]/60 bg-[#7C6AF6]/20 px-2 py-0.5 text-[10px] font-semibold text-[#ECE9FF] hover:bg-[#7C6AF6]/30 focus-visible:outline-2 focus-visible:outline-[#7C6AF6]"
                >
                  Switch to WebM
                </button>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
