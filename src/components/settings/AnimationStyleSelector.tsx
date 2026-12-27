import type { KeyboardEvent } from 'react';
import {
  ANIMATION_STYLE_METADATA,
  getAnimationStyleMetadata,
  type AnimationStyle,
} from '../../engine/animation/animationStyles';
import { useStudioSettings } from '../../hooks/useStudioSettings';

export function AnimationStyleSelector() {
  const { state, setAnimationStyle } = useStudioSettings();
  const activeStyle = state.animationStyle;
  const activeMeta = getAnimationStyleMetadata(activeStyle);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % ANIMATION_STYLE_METADATA.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + ANIMATION_STYLE_METADATA.length) % ANIMATION_STYLE_METADATA.length;
    }
    if (nextIndex === null) {
      return;
    }
    event.preventDefault();
    const nextMeta = ANIMATION_STYLE_METADATA[nextIndex];
    if (nextMeta) {
      setAnimationStyle(nextMeta.id);
      const container = event.currentTarget.parentElement;
      const nextButton = container?.querySelector<HTMLButtonElement>(
        `button[data-animation-style="${nextMeta.id}"]`,
      );
      nextButton?.focus();
    }
  };

  const selectStyle = (style: AnimationStyle) => {
    setAnimationStyle(style);
  };

  return (
    <div className="space-y-2.5">
      <div role="radiogroup" aria-label="Animation style" className="grid grid-cols-2 gap-1.5">
        {ANIMATION_STYLE_METADATA.map((meta, index) => {
          const selected = activeStyle === meta.id;
          return (
            <button
              key={meta.id}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              data-animation-style={meta.id}
              onClick={() => selectStyle(meta.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={[
                'flex flex-col items-start rounded-lg border px-2.5 py-2 text-left',
                'focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                selected
                  ? 'border-[#7C6AF6] bg-[#7C6AF6]/14 text-[#F1F2F4]'
                  : 'border-[#242832] bg-[#12151C] text-[#A0A5B0] hover:border-[#343B4A] hover:text-[#F1F2F4]',
              ].join(' ')}
            >
              <span className="flex w-full items-center justify-between gap-1 text-[11px] font-semibold tracking-tight">
                <span className="truncate">{meta.label}</span>
                {meta.isDefault ? (
                  <span className="shrink-0 rounded bg-[#7C6AF6]/20 px-1 py-0.5 text-[9px] font-medium tracking-wider text-[#C8C0FF] uppercase">
                    Default
                  </span>
                ) : null}
              </span>
              <span className="mt-0.5 truncate text-[10px] text-[#8E96A4]">{meta.shortLabel}</span>
            </button>
          );
        })}
      </div>

      <p className="text-[11px] leading-snug text-[#8E96A4]">{activeMeta.description}</p>
    </div>
  );
}
