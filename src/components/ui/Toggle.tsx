import { useId } from 'react';

export interface ToggleProps {
  readonly label: string;
  readonly description?: string | undefined;
  readonly checked: boolean;
  readonly disabled?: boolean | undefined;
  readonly onChange: (checked: boolean) => void;
}

export function Toggle({ label, description, checked, disabled = false, onChange }: ToggleProps) {
  const id = useId();
  const descId = description ? `${id}-desc` : undefined;

  return (
    <div className="flex items-start justify-between gap-3 py-0.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block cursor-pointer text-xs font-medium text-[#D2D6DF]">
          {label}
        </label>
        {description ? (
          <p id={descId} className="mt-0.5 text-[11px] leading-snug text-[#8E96A4]">
            {description}
          </p>
        ) : null}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={descId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={[
          'relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C6AF6]',
          'disabled:cursor-not-allowed disabled:opacity-45',
          checked ? 'border-[#8D7DF8]/70 bg-[#5B49E6]' : 'border-[#2D3340] bg-[#161A23]',
        ].join(' ')}
      >
        <span
          className={[
            'inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform',
            checked ? 'translate-x-4' : 'translate-x-0.5',
          ].join(' ')}
        />
      </button>
    </div>
  );
}
