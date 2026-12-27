import { useStudioSettings } from '../../hooks/useStudioSettings';
import { CanvasEmptyState } from './CanvasEmptyState';
import { ImagePreview } from './ImagePreview';

export function PortraitCanvas() {
  const { state } = useStudioSettings();

  return (
    <main
      aria-label="Portrait studio canvas"
      className="studio-canvas-grid relative flex min-h-[380px] flex-1 flex-col overflow-hidden lg:min-h-0"
    >
      {state.image ? <ImagePreview /> : <CanvasEmptyState />}
    </main>
  );
}
