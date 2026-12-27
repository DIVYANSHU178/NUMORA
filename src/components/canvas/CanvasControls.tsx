import { Button } from '../ui/Button';

export interface CanvasControlsProps {
  readonly zoom: number;
  readonly isCustomView: boolean;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onFit: () => void;
  readonly onReset: () => void;
}

export function CanvasControls({
  zoom,
  isCustomView,
  onZoomIn,
  onZoomOut,
  onFit,
  onReset,
}: CanvasControlsProps) {
  const zoomPercent = Math.round(zoom * 100);

  return (
    <div
      role="toolbar"
      aria-label="Canvas viewport controls"
      className="inline-flex items-center gap-1 rounded-xl border border-[#242832] bg-[#0D0F14]/95 px-2 py-1 shadow-lg backdrop-blur-xs"
    >
      <Button
        variant={isCustomView ? 'ghost' : 'secondary'}
        size="xs"
        aria-label="Fit canvas to view"
        onClick={onFit}
      >
        Fit
      </Button>
      <Button
        variant="ghost"
        size="xs"
        aria-label="Zoom out"
        disabled={zoom <= 0.25}
        onClick={onZoomOut}
      >
        −
      </Button>
      <span
        aria-label="Current zoom level"
        className="min-w-12 text-center font-mono text-[11px] text-[#F1F2F4] tabular-nums"
      >
        {zoomPercent}%
      </span>
      <Button
        variant="ghost"
        size="xs"
        aria-label="Zoom in"
        disabled={zoom >= 4}
        onClick={onZoomIn}
      >
        +
      </Button>
      <Button variant="ghost" size="xs" aria-label="Reset canvas zoom" onClick={onReset}>
        Reset
      </Button>
    </div>
  );
}
