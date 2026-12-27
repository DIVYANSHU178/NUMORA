import { useEffect, useState } from 'react';
import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import { isStudioPlaybackEnabled, isStudioPlaybackPreparing } from '../../state/studioConfig';
import { PlaybackControls } from '../playback/PlaybackControls';
import { TimelineTrack } from '../playback/TimelineTrack';

export function BottomTimeline() {
  const {
    state,
    playAnimation,
    pauseAnimation,
    restartAnimation,
    seekAnimation,
    setAnimationSpeed,
  } = useStudioSettings();

  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncPreference = () => setReducedMotion(mediaQuery.matches);
    syncPreference();
    mediaQuery.addEventListener('change', syncPreference);
    return () => {
      mediaQuery.removeEventListener('change', syncPreference);
    };
  }, []);

  const enabled = isStudioPlaybackEnabled(state);
  const preparing = isStudioPlaybackPreparing(state);

  return (
    <footer
      aria-label="Animation playback timeline"
      className="flex shrink-0 items-center gap-3 border-t border-[#242832] bg-[#0D0F14] px-3 py-2.5 sm:px-4"
    >
      <PlaybackControls
        enabled={enabled}
        preparing={preparing}
        controllerState={state.animation.controllerState}
        speed={state.animation.speed}
        reducedMotion={reducedMotion}
        onPlay={playAnimation}
        onPause={pauseAnimation}
        onRestart={restartAnimation}
        onSeekEnd={() => seekAnimation(CANONICAL_ANIMATION_DURATION_MS)}
        onSpeedChange={setAnimationSpeed}
      />
      <TimelineTrack
        available={enabled}
        preparing={preparing}
        elapsedMs={state.animation.elapsedMs}
        stage={state.animation.stage}
        onSeek={seekAnimation}
      />
    </footer>
  );
}
