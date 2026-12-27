import { useEffect, useId, useRef, useState } from 'react';

export interface InfoTipProps {
  readonly label: string;
  readonly content: string;
  readonly align?: 'center' | 'right' | 'left' | undefined;
}

/**
 * Compact contextual info button (`ⓘ`) supporting mouse hover, keyboard focus,
 * click/tap toggle (for touch devices), Escape dismissal, and `aria-describedby`
 * / `aria-expanded` accessibility without cluttering control captions.
 */
export function InfoTip({ label, content, align = 'center' }: InfoTipProps) {
  const tipId = useId();
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const open = pinned || hovered || focused;

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinned(false);
        setHovered(false);
        setFocused(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (
        rootRef.current &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setPinned(false);
        setHovered(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open]);

  const alignClass =
    align === 'right' ? 'right-0' : align === 'left' ? 'left-0' : 'left-1/2 -translate-x-1/2';

  return (
    <span
      ref={rootRef}
      className="relative inline-flex shrink-0 items-center"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-label={`About ${label}`}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={() => setPinned((prev) => !prev)}
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[#8E96A4] transition-colors hover:text-[#C8C0FF] focus-visible:text-[#C8C0FF] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#7C6AF6]"
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.5" />
          <path d="M8 7.25v3.5" strokeLinecap="round" />
          <circle cx="8" cy="4.75" r="0.65" fill="currentColor" stroke="none" />
        </svg>
      </button>

      {open ? (
        <span
          id={tipId}
          role="tooltip"
          className={[
            'absolute top-full z-50 mt-1.5 w-56 rounded-md border border-[#323846] bg-[#161A23] px-2.5 py-1.5 text-left text-[11px] leading-snug font-normal normal-case tracking-normal text-[#D2D6DF] shadow-xl',
            alignClass,
          ].join(' ')}
        >
          {content}
        </span>
      ) : null}
    </span>
  );
}
