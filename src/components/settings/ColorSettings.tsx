import { useId } from 'react';
import { BACKGROUND_RESIDUAL_DEFAULT } from '../../engine/renderer/backgroundResidual';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import { BACKGROUND_COLOR_PRESETS, NUMERIC_LIMITS } from '../../state/studioConfig';
import { Button } from '../ui/Button';
import { InfoTip } from '../ui/InfoTip';
import { Slider } from '../ui/Slider';

function formatExposureEV(value: number): string {
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(1)} EV`;
}

export function ColorSettings() {
  const colorPickerId = useId();
  const {
    state,
    setColorVibrance,
    setBackgroundFillBias,
    setShadowInkFloor,
    setExposureEV,
    setBackgroundColor,
    setBackgroundResidualStrength,
  } = useStudioSettings();

  const { colorVibrance, backgroundFillBias, shadowInkFloor, backgroundColor } = state.config;
  const exposureEV = state.config.exposureEV ?? 0;
  const backgroundResidualStrength =
    state.config.backgroundResidualStrength ?? BACKGROUND_RESIDUAL_DEFAULT;

  return (
    <div className="space-y-3">
      <Slider
        label="Color Vibrance"
        value={colorVibrance}
        min={NUMERIC_LIMITS.colorVibrance.min}
        max={NUMERIC_LIMITS.colorVibrance.max}
        step={NUMERIC_LIMITS.colorVibrance.step}
        unit="×"
        precision={2}
        caption="Luminance and chroma lift for dark studio canvas clarity."
        onChange={setColorVibrance}
      />

      <Slider
        label="Shadow Ink Floor"
        value={shadowInkFloor}
        min={NUMERIC_LIMITS.shadowInkFloor.min}
        max={NUMERIC_LIMITS.shadowInkFloor.max}
        step={NUMERIC_LIMITS.shadowInkFloor.step}
        precision={2}
        caption="Minimum deep-shadow glyph brightness floor (0.00–0.25)."
        onChange={setShadowInkFloor}
      />

      <div className="space-y-1.5">
        <Slider
          label="Exposure"
          value={exposureEV}
          min={NUMERIC_LIMITS.exposureEV.min}
          max={NUMERIC_LIMITS.exposureEV.max}
          step={NUMERIC_LIMITS.exposureEV.step}
          unit=" EV"
          precision={1}
          caption="Brighten (+) or darken (−) the source before analysis. 0 EV is neutral."
          onChange={setExposureEV}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[11px] text-[#A0A5B0] tabular-nums" aria-live="polite">
            {formatExposureEV(exposureEV)}
          </span>
          <Button
            variant="ghost"
            size="xs"
            disabled={exposureEV === 0}
            aria-label="Reset exposure to 0 EV"
            onClick={() => setExposureEV(0)}
          >
            Reset
          </Button>
        </div>
      </div>

      <Slider
        label="Background Fill Bias"
        value={backgroundFillBias}
        min={NUMERIC_LIMITS.backgroundFillBias.min}
        max={NUMERIC_LIMITS.backgroundFillBias.max}
        step={NUMERIC_LIMITS.backgroundFillBias.step}
        precision={2}
        caption="Ambient character fill probability across low-saliency areas."
        onChange={setBackgroundFillBias}
      />

      <div className="space-y-1.5">
        <Slider
          label="Background Residual"
          value={Math.round(backgroundResidualStrength * 100)}
          min={Math.round(NUMERIC_LIMITS.backgroundResidualStrength.min * 100)}
          max={Math.round(NUMERIC_LIMITS.backgroundResidualStrength.max * 100)}
          step={Math.round(NUMERIC_LIMITS.backgroundResidualStrength.step * 100)}
          unit="%"
          precision={0}
          caption="Blend a softly blurred version of your source image into the spaces between characters. 0% restores the pure dark background."
          onChange={(pct) => setBackgroundResidualStrength(pct / 100)}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[11px] text-[#A0A5B0] tabular-nums" aria-live="polite">
            {backgroundResidualStrength === 0
              ? 'Off (pure dark background)'
              : `${Math.round(backgroundResidualStrength * 100)}%`}
          </span>
          <Button
            variant="ghost"
            size="xs"
            disabled={Math.abs(backgroundResidualStrength - BACKGROUND_RESIDUAL_DEFAULT) < 1e-6}
            aria-label={`Reset background residual to ${Math.round(BACKGROUND_RESIDUAL_DEFAULT * 100)}%`}
            onClick={() => setBackgroundResidualStrength(BACKGROUND_RESIDUAL_DEFAULT)}
          >
            Reset
          </Button>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <label htmlFor={colorPickerId} className="text-xs font-medium text-[#D2D6DF]">
              Background Color
            </label>
            <InfoTip
              label="Background Color"
              align="left"
              content="Canvas backdrop behind all glyphs. Darker backdrops preserve shadow contrast and highlight vibrant source colours."
            />
          </span>
          <span className="font-mono text-[11px] text-[#A0A5B0] uppercase">{backgroundColor}</span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5" role="group" aria-label="Background presets">
            {BACKGROUND_COLOR_PRESETS.map((preset) => {
              const active = backgroundColor.toUpperCase() === preset.hex.toUpperCase();
              return (
                <button
                  key={preset.hex}
                  type="button"
                  title={`${preset.label} (${preset.hex})`}
                  aria-label={`${preset.label} background ${preset.hex}`}
                  aria-pressed={active}
                  onClick={() => setBackgroundColor(preset.hex)}
                  className={[
                    'h-7 w-7 rounded-md border transition-transform',
                    'focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                    active
                      ? 'scale-105 border-[#7C6AF6] ring-1 ring-[#7C6AF6]'
                      : 'border-[#2D3342]',
                  ].join(' ')}
                  style={{ backgroundColor: preset.hex }}
                />
              );
            })}
          </div>

          <input
            id={colorPickerId}
            type="color"
            aria-label="Custom background hex color"
            value={backgroundColor}
            onChange={(event) => setBackgroundColor(event.target.value)}
            className="h-7 w-12 cursor-pointer rounded border border-[#242832] bg-[#12151C] p-0.5"
          />
        </div>
      </div>
    </div>
  );
}
