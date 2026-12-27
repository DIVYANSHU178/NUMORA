import { useId, useState, type ChangeEvent } from 'react';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import { PHASE7_SCHEMA_VERSION } from '../../state/phase7Config';
import { Button } from '../ui/Button';
import { InfoTip } from '../ui/InfoTip';
import { Toggle } from '../ui/Toggle';

const MAX_PHASE7_CONFIG_FILE_BYTES = 1_048_576; // 1 MiB local JSON config ceiling
const CONFIG_DOWNLOAD_REVOKE_DELAY_MS = 1000;

export function Phase7Controls() {
  const {
    state,
    setSeed,
    setSeedLocked,
    randomizeSeed,
    setLiveAutoUpdate,
    exportPhase7Config,
    importPhase7Config,
  } = useStudioSettings();

  const { config, phase7, ui } = state;
  const seedInputId = useId();
  const [importError, setImportError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const onExport = () => {
    const cfg = exportPhase7Config();
    const json = JSON.stringify(cfg, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `numora-phase7-config-v${PHASE7_SCHEMA_VERSION}.json`;
    document.body.appendChild(a);
    try {
      a.click();
    } finally {
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), CONFIG_DOWNLOAD_REVOKE_DELAY_MS);
    }
    setImportError(null);
    setNotice('Exported local typography configuration (no photograph data).');
  };

  const onImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImportError(null);
    setNotice(null);
    if (file.size > MAX_PHASE7_CONFIG_FILE_BYTES) {
      setImportError('Configuration file exceeds 1 MB limit; existing configuration preserved.');
      return;
    }
    try {
      const text = await file.text();
      const result = importPhase7Config(text);
      if (!result.ok) {
        setImportError(result.error ?? 'Invalid configuration; existing configuration preserved.');
      } else {
        setNotice(
          ui.liveAutoUpdate && state.generation.composition
            ? 'Imported validated configuration; regenerating portrait.'
            : 'Imported validated configuration. Click Regenerate Portrait to apply.',
        );
      }
    } catch {
      setImportError('Malformed JSON; existing configuration preserved.');
    }
  };

  return (
    <div className="space-y-3">
      <Toggle
        label="Live Auto-Update (Debounced)"
        description="Automatically recompute active portraits 450ms after typography or color edits."
        checked={ui.liveAutoUpdate}
        onChange={setLiveAutoUpdate}
      />

      <div className="space-y-2 rounded-lg border border-[#242832] bg-[#0B0D12] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#F1F2F4]">Deterministic Seed</span>
          <span className="font-mono text-[10px] text-[#8E96A4]">
            {phase7.seedLocked ? 'LOCKED' : 'UNLOCKED'}
          </span>
        </div>

        <div className="space-y-1 text-[11px] text-[#A0A5B0]">
          <div className="flex items-center gap-1.5">
            <label htmlFor={seedInputId}>Seed</label>
            <InfoTip
              label="Deterministic seed"
              align="left"
              content="Controls the pseudo-random glyph layout. Same image, settings, and seed always produce byte-identical portraits."
            />
          </div>
          <input
            id={seedInputId}
            type="number"
            min={0}
            max={0xffffffff}
            step={1}
            value={config.seed}
            onChange={(e) => setSeed(Number(e.target.value))}
            className="w-full rounded border border-[#242832] bg-[#12151C] px-2 py-1 font-mono text-xs text-[#D2D6DF]"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <label className="flex items-center gap-2 text-xs text-[#D2D6DF]">
              <input
                type="checkbox"
                checked={phase7.seedLocked}
                onChange={(e) => setSeedLocked(e.target.checked)}
              />
              Lock seed
            </label>
            <InfoTip
              label="Lock seed"
              align="left"
              content="Prevents accidental seed changes when editing typography or regenerating portraits."
            />
          </div>
          <Button variant="secondary" size="sm" onClick={() => randomizeSeed()}>
            Randomize Seed
          </Button>
        </div>
      </div>

      <div className="space-y-2 rounded-lg border border-[#242832] bg-[#0B0D12] p-3">
        <div className="text-xs font-semibold text-[#F1F2F4]">Configuration JSON</div>
        <Button variant="secondary" size="sm" fullWidth onClick={onExport}>
          Export Typography Config
        </Button>
        <label className="block">
          <span className="sr-only">Import typography configuration JSON</span>
          <input
            type="file"
            accept="application/json,.json"
            aria-label="Import typography configuration JSON"
            onChange={(e) => void onImportFile(e)}
            className="w-full text-[11px] text-[#A0A5B0]"
          />
        </label>
        {importError ? (
          <p role="alert" data-testid="phase7-import-error" className="text-[11px] text-[#F7A3A8]">
            {importError}
          </p>
        ) : null}
        {notice ? (
          <p
            role="status"
            data-testid="phase7-config-notice"
            className="text-[11px] text-[#8E96A4]"
          >
            {notice}
          </p>
        ) : null}
        <p className="text-[10px] text-[#8E96A4]">
          Schema v{PHASE7_SCHEMA_VERSION}; atomic JSON validation; zero image or GPU handles
          exported.
        </p>
      </div>
    </div>
  );
}
