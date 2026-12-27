import { useId } from 'react';

export interface SliderProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string | undefined;
  readonly precision?: number | undefined;
  readonly caption?: string | undefined;
  readonly showNumberInput?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onChange: (value: number) => void;
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  unit = '',
  precision = 2,
  caption,
  showNumberInput = true,
  disabled = false,
  onChange,
}: SliderProps) {
  const inputId = useId();
  const numberId = `${inputId}-number`;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-xs font-medium text-[#D2D6DF]">
          {label}
        </label>
        {showNumberInput ? (
          <div className="flex items-center gap-1">
            <input
              id={numberId}
              type="number"
              aria-label={`${label} numeric value`}
              value={Number(value.toFixed(precision))}
              min={min}
              max={max}
              step={step}
              disabled={disabled}
              onChange={(event) => {
                const parsed = Number.parseFloat(event.target.value);
                if (Number.isFinite(parsed)) {
                  onChange(parsed);
                }
              }}
              className="h-6 w-16 rounded border border-[#242832] bg-[#12151C] px-1.5 text-right font-mono text-[11px] text-[#F1F2F4] tabular-nums focus-visible:outline-2 focus-visible:outline-[#7C6AF6] disabled:opacity-50"
            />
            {unit ? <span className="text-[10px] text-[#8E96A4]">{unit}</span> : null}
          </div>
        ) : (
          <span className="font-mono text-[11px] text-[#A0A5B0] tabular-nums">
            {value.toFixed(precision)}
            {unit}
          </span>
        )}
      </div>
      <input
        id={inputId}
        type="range"
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(event) => {
          const parsed = Number.parseFloat(event.target.value);
          if (Number.isFinite(parsed)) {
            onChange(parsed);
          }
        }}
        className="numora-range w-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C6AF6] disabled:opacity-45"
      />
      {caption ? <p className="text-[11px] leading-snug text-[#8E96A4]">{caption}</p> : null}
    </div>
  );
}
