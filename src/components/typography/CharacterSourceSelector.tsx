import { useId, useMemo } from 'react';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import {
  CHARACTER_SOURCE_PRESETS,
  MAX_CHARACTER_SOURCE_LENGTH,
  validateCharacterSource,
} from '../../state/studioConfig';
import { Toggle } from '../ui/Toggle';

export function CharacterSourceSelector() {
  const inputId = useId();
  const { state, setCharacterSourceMode, setCharacterSourceText, setPreserveWordSpaces } =
    useStudioSettings();

  const { characterSource, preserveWordSpaces } = state.config;
  const activeMode = state.ui.characterSourceMode;
  const validation = useMemo(
    () => validateCharacterSource(characterSource, preserveWordSpaces),
    [characterSource, preserveWordSpaces],
  );

  return (
    <div className="space-y-3">
      <div>
        <span className="mb-1.5 block text-xs font-medium text-[#D2D6DF]">Source Mode</span>
        <div
          role="group"
          aria-label="Character source preset mode"
          className="grid grid-cols-4 gap-1 rounded-lg border border-[#242832] bg-[#0B0D12] p-1"
        >
          {CHARACTER_SOURCE_PRESETS.map((preset) => {
            const active = activeMode === preset.mode;
            return (
              <button
                key={preset.mode}
                type="button"
                aria-pressed={active}
                onClick={() => setCharacterSourceMode(preset.mode)}
                className={[
                  'rounded-md py-1.5 text-[11px] font-medium transition-colors',
                  'focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                  active
                    ? 'bg-[#5B49E6] text-white'
                    : 'text-[#A0A5B0] hover:bg-[#141821] hover:text-[#F1F2F4]',
                ].join(' ')}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={inputId} className="text-xs font-medium text-[#D2D6DF]">
            Character Sequence
          </label>
          <span
            aria-label="Character grapheme count"
            className={[
              'font-mono text-[11px] tabular-nums',
              validation.valid ? 'text-[#8E96A4]' : 'text-[#F7969C]',
            ].join(' ')}
          >
            {validation.graphemeCount} / {MAX_CHARACTER_SOURCE_LENGTH}
          </span>
        </div>

        <textarea
          id={inputId}
          rows={2}
          value={characterSource}
          onChange={(event) => setCharacterSourceText(event.target.value)}
          placeholder="Enter numbers, a name, words, or Unicode glyphs..."
          aria-invalid={!validation.valid}
          className={[
            'w-full resize-none rounded-lg border bg-[#12151C] px-3 py-2 text-xs text-[#F1F2F4] placeholder-[#8E96A4]',
            'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#7C6AF6]',
            validation.valid ? 'border-[#242832]' : 'border-[#F06A72]',
          ].join(' ')}
        />

        {validation.error ? (
          <p role="alert" className="text-[11px] text-[#F7969C]">
            {validation.error}
          </p>
        ) : (
          <p className="text-[11px] text-[#8E96A4]">
            {validation.visibleGraphemeCount} active glyph
            {validation.visibleGraphemeCount === 1 ? '' : 's'} cycled across portrait placement.
          </p>
        )}
      </div>

      <Toggle
        label="Preserve Word Spaces"
        description="Retain whitespace pauses between repeated words during sequential placement."
        checked={preserveWordSpaces}
        onChange={setPreserveWordSpaces}
      />
    </div>
  );
}
