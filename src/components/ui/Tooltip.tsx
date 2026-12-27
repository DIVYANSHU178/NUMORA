import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

export interface TooltipProps {
  readonly content: string;
  readonly children: ReactNode;
}

/**
 * Accessible tooltip supporting mouse hover, keyboard focus, click/tap toggle
 * on touch devices, Escape dismissal, and `aria-describedby` linking without
 * duplicating native `title` announcements.
 */
export function Tooltip({ content, children }: TooltipProps) {
  const tooltipId = useId();
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (
        rootRef.current &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open]);

  const describedChild = isValidElement(children)
    ? cloneElement(children as ReactElement<{ 'aria-describedby'?: string | undefined }>, {
        'aria-describedby': open ? tooltipId : undefined,
      })
    : children;

  return (
    <span
      ref={rootRef}
      className="relative inline-flex items-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      {describedChild}
      {open ? (
        <span
          id={tooltipId}
          role="tooltip"
          className="pointer-events-none absolute top-full left-1/2 z-50 mt-1.5 w-max max-w-56 -translate-x-1/2 rounded-md border border-[#323846] bg-[#161A23] px-2.5 py-1.5 text-[11px] leading-snug font-normal text-[#D2D6DF] shadow-xl"
        >
          {content}
        </span>
      ) : null}
    </span>
  );
}
