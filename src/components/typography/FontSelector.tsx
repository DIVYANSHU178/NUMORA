import { useStudioSettings } from '../../hooks/useStudioSettings';
import { PHASE7_FONT_PRESETS, getFontPreset } from '../../engine/typography/fontPresets';
import { Select } from '../ui/Select';

const WEIGHT_OPTIONS: readonly { readonly value: 400 | 600 | 700; readonly label: string }[] = [
  { value: 400, label: '400 Regular' },
  { value: 600, label: '600 SemiBold' },
  { value: 700, label: '700 Bold' },
];

export function FontSelector() {
  const { state, setFontPreset, setFontWeight } = useStudioSettings();
  const { fontFamily, fontWeight, characterSource } = state.config;
  const preset = getFontPreset(state.phase7.fontPresetId);

  const fontOptions = PHASE7_FONT_PRESETS.map((item) => ({
    value: item.id,
    label: item.label,
  }));

  const previewText = characterSource.trim() || 'NUMORA 0123456789';

  return (
    <div className="space-y-3">
      <Select
        label="System Font Family"
        value={state.phase7.fontPresetId}
        options={fontOptions}
        onChange={setFontPreset}
      />

      <div>
        <span className="mb-1.5 block text-xs font-medium text-[#D2D6DF]">Font Weight</span>
        <div
          role="group"
          aria-label="Font weight"
          className="grid grid-cols-3 gap-1 rounded-lg border border-[#242832] bg-[#0B0D12] p-1"
        >
          {WEIGHT_OPTIONS.map((option) => {
            const active = fontWeight === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => setFontWeight(option.value)}
                className={[
                  'rounded-md py-1.5 text-[11px] font-medium transition-colors',
                  'focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                  active
                    ? 'bg-[#1D2230] text-[#F1F2F4] ring-1 ring-[#7C6AF6]/60'
                    : 'text-[#A0A5B0] hover:bg-[#141821] hover:text-[#F1F2F4]',
                ].join(' ')}
              >
                {option.value}
              </button>
            );
          })}
        </div>
      </div>

      <div className="rounded-lg border border-[#242832] bg-[#090B10] px-3 py-2.5">
        <div className="mb-1 flex items-center justify-between text-[10px] tracking-wider text-[#8E96A4] uppercase">
          <span>Local Type Specimen</span>
          <span>Weight {fontWeight}</span>
        </div>
        <p
          data-testid="font-specimen-preview"
          className="truncate text-sm tracking-wide text-[#F1F2F4]"
          style={{ fontFamily, fontWeight }}
        >
          {previewText}
        </p>
      </div>

      <p className="text-[11px] leading-snug text-[#8E96A4]">
        {preset.styleNote}. Scripts: {preset.supportedScripts.join(', ')}. {preset.license}.
      </p>
    </div>
  );
}
