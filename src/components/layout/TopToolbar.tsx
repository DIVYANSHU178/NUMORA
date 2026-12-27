import { useStudioSettings } from '../../hooks/useStudioSettings';
import { QUALITY_TIERS, type QualityTier } from '../../types/contracts';
import { InfoTip } from '../ui/InfoTip';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';

export function TopToolbar() {
  const { state, dispatch, setQualityTier, openExportDialog, resetDefaults } = useStudioSettings();

  const qualityOptions = QUALITY_TIERS.map((tier) => ({
    value: tier,
    label: tier,
  }));

  return (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#242832] bg-[#0D0F14] px-3 py-2.5 sm:px-4">
      {/* Left: Brand & Project identity */}
      <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
        <div className="flex items-center gap-2">
          <img
            src="/brand/numora-mark.svg"
            alt=""
            width={26}
            height={26}
            decoding="async"
            className="h-[26px] w-[26px] shrink-0"
          />
          <h1 className="text-sm font-semibold tracking-[0.2em] text-[#F1F2F4]">NUMORA</h1>
        </div>

        <span aria-hidden="true" className="hidden text-[#2E3442] sm:inline">
          /
        </span>

        <div className="hidden min-w-0 items-center gap-1.5 sm:flex">
          <span
            title={state.ui.projectName}
            className="max-w-44 truncate text-xs font-medium text-[#D2D6DF]"
          >
            {state.ui.projectName}
          </span>
          {state.ui.hasUnsavedChanges ? (
            <span
              title="Local studio adjustments active"
              className="rounded border border-[#7C6AF6]/40 bg-[#7C6AF6]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#C8C0FF]"
            >
              Modified
            </span>
          ) : null}
        </div>
      </div>

      {/* Right: Studio toolbar actions */}
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
        <div className="hidden items-center gap-1 lg:flex">
          <Button
            variant="ghost"
            size="xs"
            aria-label="Toggle source panel"
            aria-pressed={state.ui.isLeftPanelOpenDesktop}
            onClick={() => dispatch({ type: 'TOGGLE_DESKTOP_LEFT_PANEL' })}
          >
            {state.ui.isLeftPanelOpenDesktop ? 'Hide Source' : 'Show Source'}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            aria-label="Toggle inspector panel"
            aria-pressed={state.ui.isRightPanelOpenDesktop}
            onClick={() => dispatch({ type: 'TOGGLE_DESKTOP_RIGHT_PANEL' })}
          >
            {state.ui.isRightPanelOpenDesktop ? 'Hide Inspector' : 'Show Inspector'}
          </Button>
        </div>

        <div className="flex items-center gap-1">
          <Select<QualityTier>
            label="Toolbar quality tier"
            value={state.config.qualityTier}
            options={qualityOptions}
            compact
            onChange={setQualityTier}
          />
          <InfoTip
            label="Render quality tier"
            align="right"
            content="Sets analysis resolution and maximum glyph budget (LOW to ULTRA). Higher tiers capture finer detail using more CPU/GPU memory."
          />
        </div>

        <Button variant="secondary" size="xs" onClick={resetDefaults}>
          Reset
        </Button>

        <Button
          variant="primary"
          size="xs"
          aria-haspopup="dialog"
          title={
            state.generation.composition
              ? 'Export completed portrait as PNG, JPEG, SVG, GIF, WebM, or MP4'
              : 'Open Export dialog (generate a portrait first to export)'
          }
          onClick={() => openExportDialog(true)}
        >
          Export
        </Button>
      </div>
    </header>
  );
}
