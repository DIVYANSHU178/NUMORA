import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  CANONICAL_TIMELINE_STAGES,
  clampAnimationTimeMs,
  computeTimelineKeyboardSeekMs,
  formatAnimationStageLabel,
} from '../../engine/animation/animationTimeline';
import { CANONICAL_ANIMATION_DURATION_MS, type AnimationStage } from '../../types/contracts';

export interface TimelineTrackProps {
  readonly available: boolean;
  readonly preparing?: boolean | undefined;
  readonly elapsedMs?: number | undefined;
  readonly stage?: AnimationStage | undefined;
  readonly onSeek?: ((timeMs: number) => void) | undefined;
}

export function TimelineTrack({
  available,
  preparing = false,
  elapsedMs = 0,
  stage = 'EMPTY',
  onSeek,
}: TimelineTrackProps) {
  const clampedElapsedMs = available ? clampAnimationTimeMs(elapsedMs) : 0;
  const elapsedSeconds = (clampedElapsedMs / 1000).toFixed(2);
  const totalSeconds = (CANONICAL_ANIMATION_DURATION_MS / 1000).toFixed(2);
  const progressPercent = (clampedElapsedMs / CANONICAL_ANIMATION_DURATION_MS) * 100;
  const stageLabel = available ? formatAnimationStageLabel(stage) : null;

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!available) {
      return;
    }
    const nextMs = computeTimelineKeyboardSeekMs(clampedElapsedMs, event.key, event.shiftKey);
    if (nextMs === null) {
      return;
    }
    event.preventDefault();
    onSeek?.(nextMs);
  };

  return (
    <div className="min-w-0 flex-1 space-y-1.5">
      <div className="flex h-5 items-center justify-between gap-2 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[#A0A5B0]">
            {available
              ? 'Particle Assembly Timeline'
              : preparing
                ? 'Preparing portrait animation pipeline…'
                : 'Timeline unavailable until portrait is generated'}
          </span>
          {stageLabel ? (
            <span
              data-testid="animation-stage-badge"
              className="shrink-0 rounded bg-[#181D27] px-1.5 py-0.5 text-[10px] font-medium text-[#E0B76B]"
            >
              {stageLabel}
            </span>
          ) : null}
        </div>
        <span
          data-testid="animation-time-readout"
          className="shrink-0 font-mono text-[#D2D6DF] tabular-nums"
        >
          {elapsedSeconds}s / {totalSeconds}s
        </span>
      </div>

      {/* 6 proportional canonical stage segments + accessible range scrubber */}
      <div className="relative h-5 w-full overflow-hidden rounded-md border border-[#242832] bg-[#090B10]">
        {/* Progress fill */}
        <div
          aria-hidden="true"
          style={{ width: `${progressPercent.toFixed(3)}%` }}
          className="pointer-events-none absolute inset-y-0 left-0 bg-gradient-to-r from-[#D4A652]/20 via-[#D4A652]/25 to-[#D4A652]/35 transition-none"
        />

        {/* Segment grid */}
        <div
          role="progressbar"
          aria-label="Particle animation stage track"
          aria-valuemin={0}
          aria-valuemax={CANONICAL_ANIMATION_DURATION_MS}
          aria-valuenow={Math.round(clampedElapsedMs)}
          className="relative z-[1] flex h-full w-full"
        >
          {CANONICAL_TIMELINE_STAGES.map((segment, index) => {
            const widthPercent =
              ((segment.endMs - segment.startMs) / CANONICAL_ANIMATION_DURATION_MS) * 100;
            const isActiveSegment =
              available &&
              ((clampedElapsedMs >= segment.startMs && clampedElapsedMs < segment.endMs) ||
                (index === CANONICAL_TIMELINE_STAGES.length - 1 &&
                  clampedElapsedMs >= segment.endMs));
            return (
              <div
                key={segment.label}
                title={`${segment.label} (${(segment.startMs / 1000).toFixed(2)}s – ${(segment.endMs / 1000).toFixed(2)}s)`}
                style={{ width: `${widthPercent.toFixed(2)}%` }}
                className={`flex min-w-0 items-center justify-center border-r border-[#242832] px-1 last:border-r-0 ${
                  isActiveSegment ? 'text-[#F3F5F8]' : 'text-[#8E96A4]'
                }`}
              >
                <span className="hidden truncate text-[10px] font-medium md:inline">
                  {segment.label}
                </span>
                <span className="hidden truncate text-[9px] font-medium sm:inline md:hidden">
                  {segment.shortLabel}
                </span>
                <span className="font-mono text-[9px] font-medium sm:hidden">{index + 1}</span>
              </div>
            );
          })}
        </div>

        {/* Crisp playhead cursor */}
        {available ? (
          <div
            aria-hidden="true"
            style={{ left: `calc(${progressPercent.toFixed(3)}% - 1px)` }}
            className="pointer-events-none absolute inset-y-0 z-[2] w-0.5 bg-[#E0B76B] shadow-[0_0_6px_rgba(224,183,107,0.85)]"
          />
        ) : null}

        {/* Accessible range scrubber spanning full track */}
        <input
          type="range"
          min={0}
          max={CANONICAL_ANIMATION_DURATION_MS}
          step={1}
          value={Math.round(clampedElapsedMs)}
          disabled={!available}
          aria-label="Animation timeline scrubber"
          aria-valuetext={`${elapsedSeconds} seconds of ${totalSeconds} seconds${stageLabel ? `, ${stageLabel}` : ''}`}
          onKeyDown={handleKeyDown}
          onChange={(event) => {
            onSeek?.(Number(event.target.value));
          }}
          className="absolute inset-0 z-[3] h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
      </div>
    </div>
  );
}
