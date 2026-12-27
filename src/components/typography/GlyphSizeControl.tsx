import { useStudioSettings } from '../../hooks/useStudioSettings';
import { NUMERIC_LIMITS } from '../../state/studioConfig';
import { Slider } from '../ui/Slider';
import { Toggle } from '../ui/Toggle';

export function GlyphSizeControl() {
  const {
    state,
    setMinGlyphSize,
    setMaxGlyphSize,
    setSpacingFactor,
    setSubjectFocusBias,
    setAlignToEdges,
    setEdgeAlignmentStrength,
  } = useStudioSettings();

  const { minGlyphSize, maxGlyphSize, spacingFactor, subjectFocusBias, alignToEdges } =
    state.config;
  const { edgeAlignmentStrength } = state.phase7;

  return (
    <div className="space-y-3">
      <Slider
        label="Min Glyph Size"
        value={minGlyphSize}
        min={NUMERIC_LIMITS.minGlyphSize.min}
        max={NUMERIC_LIMITS.minGlyphSize.max}
        step={NUMERIC_LIMITS.minGlyphSize.step}
        precision={3}
        caption="Normalized detail glyph floor (syncs cleanly below Max)."
        onChange={setMinGlyphSize}
      />

      <Slider
        label="Max Glyph Size"
        value={maxGlyphSize}
        min={NUMERIC_LIMITS.maxGlyphSize.min}
        max={NUMERIC_LIMITS.maxGlyphSize.max}
        step={NUMERIC_LIMITS.maxGlyphSize.step}
        precision={3}
        caption="Normalized open-tone glyph ceiling (1.0 = max portrait edge)."
        onChange={setMaxGlyphSize}
      />

      <Slider
        label="Spacing Factor"
        value={spacingFactor}
        min={NUMERIC_LIMITS.spacingFactor.min}
        max={NUMERIC_LIMITS.spacingFactor.max}
        step={NUMERIC_LIMITS.spacingFactor.step}
        unit="×"
        precision={2}
        caption="Strict non-overlap clearance multiplier (enforced >= 1.00×)."
        onChange={setSpacingFactor}
      />

      <Slider
        label="Subject Focus Bias"
        value={subjectFocusBias}
        min={NUMERIC_LIMITS.subjectFocusBias.min}
        max={NUMERIC_LIMITS.subjectFocusBias.max}
        step={NUMERIC_LIMITS.subjectFocusBias.step}
        precision={2}
        caption="Mild center-weighted saliency prior strength (0.00 disables bias)."
        onChange={setSubjectFocusBias}
      />

      <Toggle
        label="Align Glyphs to Edges"
        description="Orient selected contour glyphs along local Sobel edge tangents."
        checked={alignToEdges}
        onChange={setAlignToEdges}
      />

      <Slider
        label="Edge Alignment Strength"
        value={edgeAlignmentStrength}
        min={NUMERIC_LIMITS.edgeAlignmentStrength.min}
        max={NUMERIC_LIMITS.edgeAlignmentStrength.max}
        step={NUMERIC_LIMITS.edgeAlignmentStrength.step}
        precision={2}
        caption="Normalized tangent alignment strength (0.00 disables contour rotation)."
        onChange={setEdgeAlignmentStrength}
      />
    </div>
  );
}
