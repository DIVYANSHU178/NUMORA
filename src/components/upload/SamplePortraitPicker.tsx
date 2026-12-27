import { useRef, type KeyboardEvent } from 'react';
import { useImageUpload } from '../../hooks/useImageUpload';
import { CURATED_DEMO_PORTRAITS } from '../../state/samplePortraits';

export interface SamplePortraitPickerProps {
  readonly compact?: boolean | undefined;
}

export function SamplePortraitPicker({ compact = false }: SamplePortraitPickerProps) {
  const { selectedSampleId, pendingSampleId, selectSample } = useImageUpload();
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    const count = CURATED_DEMO_PORTRAITS.length;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % count;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + count) % count;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = count - 1;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      buttonRefs.current[nextIndex]?.focus();
    }
  };

  return (
    <div className={compact ? 'space-y-2' : 'space-y-2.5 text-left'}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium tracking-wide text-[#A0A5B0]">
          {compact ? 'Demo Portraits' : 'Or start with a local demo portrait'}
        </span>
        <span className="text-[10px] font-medium tracking-wider text-[#8E96A4] uppercase">
          4 Local WebP
        </span>
      </div>

      <div
        role="group"
        aria-label="Curated demo portraits"
        className={compact ? 'grid grid-cols-2 gap-2' : 'grid grid-cols-2 gap-2.5 sm:grid-cols-4'}
      >
        {CURATED_DEMO_PORTRAITS.map((sample, index) => {
          const isSelected = selectedSampleId === sample.id;
          const isPending = pendingSampleId === sample.id;

          return (
            <button
              key={sample.id}
              ref={(el) => {
                buttonRefs.current[index] = el;
              }}
              type="button"
              data-testid={`sample-portrait-${sample.id}`}
              aria-pressed={isSelected}
              aria-busy={isPending || undefined}
              onClick={() => {
                void selectSample(sample);
              }}
              onKeyDown={(event) => handleKeyDown(index, event)}
              className={[
                'group relative flex flex-col overflow-hidden rounded-lg border text-left transition-colors',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C6AF6]',
                isSelected
                  ? 'border-[#7C6AF6] bg-[#171B24] ring-1 ring-[#7C6AF6]/60'
                  : 'border-[#242832] bg-[#0B0D12] hover:border-[#41495D] hover:bg-[#12151C]',
              ].join(' ')}
            >
              <div className="relative w-full overflow-hidden bg-[#07080B]">
                <img
                  src={sample.assetUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className={[
                    'w-full object-cover object-top transition-transform duration-200 group-hover:scale-[1.03]',
                    compact ? 'aspect-[4/3]' : 'aspect-[3/4]',
                  ].join(' ')}
                />
                {isPending ? (
                  <span className="absolute inset-0 flex items-center justify-center bg-[#07080B]/75 text-[10px] font-medium text-[#F1F2F4]">
                    Loading…
                  </span>
                ) : isSelected ? (
                  <span className="absolute top-1.5 right-1.5 rounded bg-[#5B49E6] px-1.5 py-0.5 text-[9px] font-semibold tracking-wide text-white uppercase shadow">
                    Active
                  </span>
                ) : null}
              </div>

              <div className={compact ? 'px-2 py-1.5' : 'px-2 py-1.5'}>
                <span className="block truncate text-[11px] font-medium text-[#F1F2F4]">
                  {sample.label}
                </span>
                {!compact ? (
                  <span className="block truncate text-[10px] text-[#8E96A4]">
                    {sample.subtitle}
                  </span>
                ) : null}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
