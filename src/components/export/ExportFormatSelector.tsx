import type { ExportCapabilitiesSnapshot, ExportFormat } from '../../engine/export/exportTypes';

interface FormatDescriptor {
  readonly format: ExportFormat;
  readonly category: 'static' | 'animated';
  readonly tagline: string;
  readonly detail: string;
}

const FORMAT_DESCRIPTORS: readonly FormatDescriptor[] = [
  {
    format: 'PNG',
    category: 'static',
    tagline: 'Lossless raster',
    detail: 'Preserves full RGB detail and optional alpha transparency without compression loss.',
  },
  {
    format: 'JPEG',
    category: 'static',
    tagline: 'Compact photo',
    detail:
      'Small file size with configurable quality; composites onto a required solid background.',
  },
  {
    format: 'SVG',
    category: 'static',
    tagline: 'Vector glyphs',
    detail: 'Resolution-independent XML text elements using client/system font availability.',
  },
  {
    format: 'GIF',
    category: 'animated',
    tagline: '6.5s loop',
    detail: '256-color PNN-quantized 6.5s Particle Assembly loop with 1-bit palette transparency.',
  },
  {
    format: 'WEBM',
    category: 'animated',
    tagline: 'VP9/VP8 video',
    detail: '6.5s container playback via WebCodecs or local MediaRecorder fallback.',
  },
  {
    format: 'MP4',
    category: 'animated',
    tagline: 'H.264 AVC',
    detail: 'Hardware/WebCodecs H.264 6.5s container requiring even pixel dimensions.',
  },
] as const;

export interface ExportFormatSelectorProps {
  readonly selectedFormat: ExportFormat;
  readonly capabilities: ExportCapabilitiesSnapshot | null;
  readonly usesWebmFallback: boolean;
  readonly disabled: boolean;
  readonly onSelectFormat: (format: ExportFormat) => void;
}

export function ExportFormatSelector({
  selectedFormat,
  capabilities,
  usesWebmFallback,
  disabled,
  onSelectFormat,
}: ExportFormatSelectorProps) {
  const staticItems = FORMAT_DESCRIPTORS.filter((d) => d.category === 'static');
  const animatedItems = FORMAT_DESCRIPTORS.filter((d) => d.category === 'animated');

  const renderGroup = (heading: string, items: readonly FormatDescriptor[]) => (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] font-medium tracking-wider text-[#9BA3B4] uppercase">
        <span>{heading}</span>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {items.map((item) => {
          const selected = selectedFormat === item.format;
          const cap = capabilities?.formats[item.format];
          const isUsable = cap ? cap.usable : true;
          const badgeText = !isUsable
            ? 'Unavailable'
            : item.format === 'WEBM' && usesWebmFallback
              ? 'Fallback'
              : 'Ready';

          return (
            <div
              key={item.format}
              className={[
                'flex flex-col justify-between gap-1.5 rounded-lg border p-2.5 transition-colors',
                selected
                  ? 'border-[#7C6AF6] bg-[#7C6AF6]/12'
                  : isUsable
                    ? 'border-[#242832] bg-[#12151C] hover:border-[#343B4A]'
                    : 'border-[#2B2326] bg-[#121013] opacity-85',
              ].join(' ')}
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={disabled}
                  onClick={() => onSelectFormat(item.format)}
                  className={[
                    'rounded px-1.5 py-0.5 text-left text-xs font-semibold tracking-wider',
                    'focus-visible:outline-2 focus-visible:outline-[#7C6AF6] disabled:cursor-not-allowed disabled:opacity-60',
                    selected ? 'text-[#F4F3FF]' : 'text-[#E4E7EE]',
                  ].join(' ')}
                >
                  {item.format}
                </button>
                <span
                  className={[
                    'rounded border px-1.5 py-0.5 text-[10px] font-medium',
                    !isUsable
                      ? 'border-[#E06C75]/45 bg-[#E06C75]/12 text-[#F5B0B6]'
                      : item.format === 'WEBM' && usesWebmFallback
                        ? 'border-[#E5C07B]/45 bg-[#E5C07B]/12 text-[#F5DBAA]'
                        : 'border-[#389E75]/45 bg-[#389E75]/12 text-[#9AE3C4]',
                  ].join(' ')}
                >
                  {badgeText}
                </span>
              </div>
              <p className="text-[11px] leading-snug text-[#9BA3B4]">{item.tagline}</p>
            </div>
          );
        })}
      </div>
    </div>
  );

  const selectedDescriptor =
    FORMAT_DESCRIPTORS.find((d) => d.format === selectedFormat) ?? FORMAT_DESCRIPTORS[0]!;
  const selectedCap = capabilities?.formats[selectedFormat];

  return (
    <div role="radiogroup" aria-label="Export output format" className="space-y-3">
      {renderGroup('Static Artwork', staticItems)}
      {renderGroup('Animated Artwork (6.5s)', animatedItems)}

      <div className="rounded-lg border border-[#242832] bg-[#0B0D12] px-3 py-2 text-[11px] leading-relaxed text-[#A0A5B0]">
        <span className="font-semibold text-[#E4E7EE]">{selectedDescriptor.format}:</span>{' '}
        {selectedDescriptor.detail}
        {selectedCap && !selectedCap.usable ? (
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded border border-[#E06C75]/40 bg-[#E06C75]/10 px-2.5 py-1.5 text-[#F5B0B6]">
            <span>{selectedCap.reason}</span>
            {selectedFormat === 'MP4' && capabilities?.formats.WEBM.usable ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => onSelectFormat('WEBM')}
                className="rounded border border-[#7C6AF6]/60 bg-[#7C6AF6]/20 px-2 py-0.5 text-[10px] font-semibold text-[#ECE9FF] hover:bg-[#7C6AF6]/30 focus-visible:outline-2 focus-visible:outline-[#7C6AF6]"
              >
                Use WebM Instead
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
