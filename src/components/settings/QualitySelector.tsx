import { useStudioSettings } from '../../hooks/useStudioSettings';
import { QUALITY_TIER_DESCRIPTIONS } from '../../state/studioConfig';
import { QUALITY_TIERS, QUALITY_TIER_PROFILES } from '../../types/contracts';

export function QualitySelector() {
  const { state, setQualityTier } = useStudioSettings();
  const activeTier = state.config.qualityTier;

  return (
    <div className="space-y-2.5">
      <div role="radiogroup" aria-label="Render quality tier" className="grid grid-cols-2 gap-1.5">
        {QUALITY_TIERS.map((tier) => {
          const profile = QUALITY_TIER_PROFILES[tier];
          const selected = activeTier === tier;
          return (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setQualityTier(tier)}
              className={[
                'flex flex-col items-start rounded-lg border px-2.5 py-2 text-left transition-colors',
                'focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                selected
                  ? 'border-[#7C6AF6] bg-[#7C6AF6]/14 text-[#F1F2F4]'
                  : 'border-[#242832] bg-[#12151C] text-[#A0A5B0] hover:border-[#343B4A] hover:text-[#F1F2F4]',
              ].join(' ')}
            >
              <span className="text-[11px] font-semibold tracking-wider">{tier}</span>
              <span className="mt-0.5 font-mono text-[10px] text-[#A0A5B0] tabular-nums">
                {profile.maxParticles.toLocaleString('en-US')} glyphs
              </span>
            </button>
          );
        })}
      </div>

      <p className="text-[11px] leading-snug text-[#8E96A4]">
        {QUALITY_TIER_DESCRIPTIONS[activeTier]}
      </p>

      {activeTier === 'ULTRA' ? (
        <div
          role="note"
          className="rounded-lg border border-[#E5B567]/40 bg-[#E5B567]/10 px-2.5 py-2 text-[11px] leading-snug text-[#F0CF95]"
        >
          ULTRA renders up to 55,000 instanced glyphs with 768px analysis grids. Recommended for
          capable desktop GPUs.
        </div>
      ) : null}
    </div>
  );
}
