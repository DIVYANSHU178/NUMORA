import { useStudioSettings } from '../../hooks/useStudioSettings';
import { formatGenerationRendererStatus, validateCharacterSource } from '../../state/studioConfig';
import { Button } from '../ui/Button';
import { PanelSection } from '../ui/PanelSection';
import { AnimationStyleSelector } from './AnimationStyleSelector';
import { ColorSettings } from './ColorSettings';
import { QualitySelector } from './QualitySelector';
import { Phase7Controls } from './Phase7Controls';

const PHASE_LABELS: Record<string, string> = {
  DECODING: 'Preparing Cropped Pixels',
  ANALYZING: 'Computing Luminance, Sobel & DoG',
  PLACING: 'Solving Collision-Free Placement',
  SEQUENCING: 'Ordering Reading Bands',
  PACKING: 'Packing Contract B Buffer',
};

export function GenerationSettings() {
  const { state, requestGeneration, cancelGeneration, dismissGenerationNotice } =
    useStudioSettings();

  const hasImage = state.image !== null;
  const sourceValidation = validateCharacterSource(
    state.config.characterSource,
    state.config.preserveWordSpaces,
  );
  const { generation } = state;
  const isAnalyzing = generation.status === 'ANALYZING';
  const canRequestGeneration = hasImage && sourceValidation.valid && !isAnalyzing;

  return (
    <>
      <PanelSection title="Animation Style" badge="6 Presets">
        <AnimationStyleSelector />
      </PanelSection>

      <PanelSection title="Quality & Particle Budget">
        <QualitySelector />
      </PanelSection>

      <PanelSection title="Color & Canvas Tone">
        <ColorSettings />
      </PanelSection>

      <PanelSection title="Seed, Live Update & Config JSON">
        <Phase7Controls />
      </PanelSection>

      <section className="space-y-2.5 px-4 py-4">
        <div className="flex flex-col gap-2">
          <Button
            variant="primary"
            size="md"
            fullWidth
            disabled={!canRequestGeneration}
            onClick={requestGeneration}
          >
            {isAnalyzing
              ? `Generating… (${generation.progressPercent}%)`
              : generation.composition
                ? 'Regenerate Portrait'
                : 'Generate Portrait'}
          </Button>

          {isAnalyzing ? (
            <Button variant="secondary" size="sm" fullWidth onClick={cancelGeneration}>
              Cancel Generation
            </Button>
          ) : null}
        </div>

        {!hasImage ? (
          <p className="text-[11px] leading-snug text-[#8E96A4]">
            Upload a portrait photograph first to enable portrait generation.
          </p>
        ) : !sourceValidation.valid ? (
          <p className="text-[11px] leading-snug text-[#F7969C]">
            Enter a valid character sequence above before generating.
          </p>
        ) : isAnalyzing ? (
          <div
            role="status"
            aria-live="polite"
            className="space-y-2 rounded-lg border border-[#7C6AF6]/45 bg-[#12151C] p-3 text-xs"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#F1F2F4]">
              <span>{PHASE_LABELS[generation.phase ?? 'DECODING'] ?? 'Analyzing locally…'}</span>
              <span className="font-mono tabular-nums">{generation.progressPercent}%</span>
            </div>
            <div
              role="progressbar"
              aria-label="Portrait generation progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={generation.progressPercent}
              className="h-1.5 w-full overflow-hidden rounded-full bg-[#171B24]"
            >
              <div
                className="h-full bg-[#5B49E6]"
                style={{ width: `${generation.progressPercent}%` }}
              />
            </div>
          </div>
        ) : generation.status === 'ERROR' && generation.error ? (
          <div
            role="alert"
            className="rounded-lg border border-[#F06A72]/40 bg-[#F06A72]/10 p-3 text-xs leading-relaxed text-[#F7A3A8]"
          >
            {generation.error}
          </div>
        ) : generation.status === 'CANCELLED' && !generation.composition ? (
          <p className="text-[11px] leading-snug text-[#8E96A4]">
            Portrait generation cancelled. Adjust settings or generate again whenever ready.
          </p>
        ) : !generation.composition ? (
          <p className="text-[11px] leading-snug text-[#8E96A4]">
            Local configuration ready. Analysis and placement run inside a local Web Worker.
          </p>
        ) : null}

        {generation.unsupportedGraphemes.length > 0 ? (
          <div
            role="note"
            className="rounded-lg border border-[#E5B567]/40 bg-[#E5B567]/10 p-2.5 text-[11px] leading-relaxed text-[#F0CF95]"
          >
            Omitted {generation.unsupportedGraphemes.length} unsupported grapheme(s) without
            substitution: {generation.unsupportedGraphemes.slice(0, 6).join(' ')}
          </div>
        ) : null}

        {generation.composition ? (
          <div
            role="status"
            aria-live="polite"
            className="space-y-2 rounded-lg border border-[#242832] bg-[#12151C] p-3 text-[11px]"
          >
            <div className="flex items-center justify-between gap-2 font-semibold text-[#F1F2F4]">
              <span>Phase 3 Target Layout Ready</span>
              <span className="font-mono text-[#A0A5B0]">
                {generation.composition.targets.length.toLocaleString('en-US')} /{' '}
                {generation.requestedTargetCount.toLocaleString('en-US')}
              </span>
            </div>

            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[#A0A5B0]">
              <dt className="text-[#8E96A4]">Tier & Time</dt>
              <dd className="text-right font-mono text-[#D2D6DF] tabular-nums">
                {state.config.qualityTier} ·{' '}
                {generation.analysisTimeMs !== null
                  ? `${Math.round(generation.analysisTimeMs)}ms`
                  : '—'}
              </dd>

              <dt className="text-[#8E96A4]">Passes (P0 / P1 / P2)</dt>
              <dd className="text-right font-mono text-[#D2D6DF] tabular-nums">
                {generation.passCounts
                  ? `${generation.passCounts[0]} / ${generation.passCounts[1]} / ${generation.passCounts[2]}`
                  : '—'}
              </dd>

              <dt className="text-[#8E96A4]">Canonical Space</dt>
              <dd className="text-right font-mono text-[#D2D6DF] tabular-nums">
                {generation.composition.widthNorm.toFixed(3)} ×{' '}
                {generation.composition.heightNorm.toFixed(3)}
              </dd>
            </dl>

            {generation.actualTargetCount < generation.requestedTargetCount ? (
              <p className="text-[11px] leading-snug text-[#F0CF95]">
                Strict non-overlap spacing capped accepted glyphs at{' '}
                {generation.actualTargetCount.toLocaleString('en-US')} of{' '}
                {generation.requestedTargetCount.toLocaleString('en-US')}.
              </p>
            ) : null}

            {state.renderer.omittedAtlasGraphemes.length > 0 ? (
              <div
                role="note"
                data-testid="atlas-overflow-warning"
                className="rounded-lg border border-[#E5B567]/40 bg-[#E5B567]/10 p-2 text-[11px] leading-snug text-[#F0CF95]"
              >
                Single-page {state.config.qualityTier} atlas capacity (
                {state.renderer.atlasCapacity}) reached — omitted{' '}
                {state.renderer.omittedAtlasGraphemes.length} unique grapheme(s):{' '}
                {state.renderer.omittedAtlasGraphemes.slice(0, 6).join(' ')}
              </div>
            ) : null}

            <p
              data-testid="generation-renderer-status"
              className={[
                'text-[11px] leading-snug',
                state.renderer.pipelineStatus === 'ERROR'
                  ? 'text-[#FCA5A5]'
                  : generation.staleSinceEdit ||
                      state.renderer.backend === 'canvas2d-fallback' ||
                      state.renderer.pipelineStatus === 'CONTEXT_LOST'
                    ? 'text-[#F0CF95]'
                    : 'text-[#8E96A4]',
              ].join(' ')}
            >
              {formatGenerationRendererStatus(
                state.renderer,
                Boolean(generation.composition),
                generation.staleSinceEdit,
                isAnalyzing,
              )}
            </p>
          </div>
        ) : null}

        {state.ui.generationNotice ? (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg border border-[#7C6AF6]/45 bg-[#7C6AF6]/12 p-3 text-xs leading-relaxed text-[#E4E1FE]"
          >
            <div className="mb-1 flex items-center justify-between gap-2 font-semibold text-white">
              <span>Phase 3 Generation Status</span>
              <button
                type="button"
                aria-label="Dismiss generation notice"
                onClick={dismissGenerationNotice}
                className="text-xs text-[#C6C0FA] hover:text-white focus-visible:outline-2 focus-visible:outline-white"
              >
                ✕
              </button>
            </div>
            <p>{state.ui.generationNotice}</p>
          </div>
        ) : null}
      </section>
    </>
  );
}
