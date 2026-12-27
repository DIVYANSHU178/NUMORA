import type { ControllerState } from '../../types/contracts';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';

export interface PlaybackControlsProps {
  readonly enabled: boolean;
  readonly preparing?: boolean | undefined;
  readonly controllerState?: ControllerState | undefined;
  readonly speed?: number | undefined;
  readonly reducedMotion?: boolean | undefined;
  readonly onPlay?: (() => void) | undefined;
  readonly onPause?: (() => void) | undefined;
  readonly onRestart?: (() => void) | undefined;
  readonly onSeekEnd?: (() => void) | undefined;
  readonly onSpeedChange?: ((speed: number) => void) | undefined;
}

const SPEED_OPTIONS = [0.5, 1, 1.5, 2] as const;

export function PlaybackControls({
  enabled,
  preparing = false,
  controllerState = 'READY',
  speed = 1,
  reducedMotion = false,
  onPlay,
  onPause,
  onRestart,
  onSeekEnd,
  onSpeedChange,
}: PlaybackControlsProps) {
  const unavailableReason = preparing
    ? 'Playback locks while regenerating portrait and preparing GPU resources.'
    : 'Playback unlocks once a portrait composition is generated.';
  const isPlaying = controllerState === 'PLAYING';

  return (
    <div
      className="flex shrink-0 items-center gap-1.5"
      role="group"
      aria-label="Animation playback controls"
    >
      <Tooltip content={enabled ? 'Restart 6.5s assembly' : unavailableReason}>
        <Button
          variant="secondary"
          size="xs"
          disabled={!enabled}
          onClick={onRestart}
          aria-label="Restart playback"
        >
          ↺
        </Button>
      </Tooltip>

      <Tooltip
        content={
          enabled
            ? isPlaying
              ? 'Pause particle assembly'
              : 'Play particle assembly'
            : unavailableReason
        }
      >
        <Button
          variant="secondary"
          size="xs"
          disabled={!enabled}
          onClick={isPlaying ? onPause : onPlay}
          aria-label={isPlaying ? 'Pause animation' : 'Play animation'}
          aria-pressed={isPlaying}
        >
          {isPlaying ? '⏸ Pause' : '▶ Play'}
        </Button>
      </Tooltip>

      <Tooltip content={enabled ? 'Playback speed' : unavailableReason}>
        <select
          aria-label="Playback speed"
          disabled={!enabled}
          value={String(speed)}
          onChange={(event) => {
            onSpeedChange?.(Number(event.target.value));
          }}
          className="h-7 rounded border border-[#242832] bg-[#131720] px-1.5 font-mono text-[11px] text-[#D2D6DF] outline-none transition-colors hover:border-[#343A47] focus:border-[#D4A652] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {SPEED_OPTIONS.map((opt) => (
            <option key={opt} value={String(opt)}>
              {opt}×
            </option>
          ))}
        </select>
      </Tooltip>

      {reducedMotion ? (
        <Tooltip
          content={enabled ? 'Jump to completed portrait (reduced motion)' : unavailableReason}
        >
          <Button
            variant="secondary"
            size="xs"
            disabled={!enabled}
            onClick={onSeekEnd}
            aria-label="Skip to final portrait"
          >
            Final
          </Button>
        </Tooltip>
      ) : null}
    </div>
  );
}
