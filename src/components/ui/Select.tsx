import { useId } from 'react';

export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

export interface SelectProps<T extends string = string> {
  readonly label: string;
  readonly value: T;
  readonly options: readonly SelectOption<T>[];
  readonly disabled?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly onChange: (value: T) => void;
}

export function Select<T extends string>({
  label,
  value,
  options,
  disabled = false,
  compact = false,
  onChange,
}: SelectProps<T>) {
  const id = useId();

  return (
    <div className={compact ? 'flex items-center gap-2' : 'space-y-1.5'}>
      <label
        htmlFor={id}
        className={compact ? 'sr-only' : 'block text-xs font-medium text-[#D2D6DF]'}
      >
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        aria-label={label}
        onChange={(event) => onChange(event.target.value as T)}
        className={[
          'rounded-lg border border-[#242832] bg-[#12151C] px-2.5 text-xs text-[#F1F2F4]',
          'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#7C6AF6]',
          'disabled:cursor-not-allowed disabled:opacity-50',
          compact ? 'h-8' : 'h-9 w-full',
        ].join(' ')}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} className="bg-[#12151C] text-[#F1F2F4]">
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
