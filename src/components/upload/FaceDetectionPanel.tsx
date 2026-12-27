import { useStudioSettings } from '../../hooks/useStudioSettings';
import type { FaceDetectionStatus } from '../../engine/portrait/faceDetection';
import { Button } from '../ui/Button';
import { PanelSection } from '../ui/PanelSection';
import { Toggle } from '../ui/Toggle';

const STATUS_BADGE: Readonly<
  Record<FaceDetectionStatus, { readonly label: string; readonly className: string }>
> = {
  idle: { label: 'Not Run', className: 'text-[#8E96A4]' },
  running: { label: 'Detecting…', className: 'text-[#34D399]' },
  detected: { label: 'Detected', className: 'text-[#34D399]' },
  'no-faces': { label: 'No Faces', className: 'text-[#F59E0B]' },
  unavailable: { label: 'Unavailable', className: 'text-[#F59E0B]' },
  failed: { label: 'Failed', className: 'text-[#F06A72]' },
  cancelled: { label: 'Cancelled', className: 'text-[#8E96A4]' },
};

export function FaceDetectionPanel() {
  const { state, runFaceDetection, cancelFaceDetection, setFaceAwareEnabled, clearFaceDetections } =
    useStudioSettings();

  if (!state.image) {
    return null;
  }

  const fd = state.faceDetection;
  const isRunning = fd.status === 'running';
  const badge =
    fd.status === 'detected'
      ? `${fd.faces.length} ${fd.faces.length === 1 ? 'Face' : 'Faces'}`
      : STATUS_BADGE[fd.status].label;

  return (
    <PanelSection
      title="Face Detection"
      badge={badge}
      description="Local-only face localization. Never uploads images or overwrites manual focus regions."
    >
      <div className="grid grid-cols-2 gap-2">
        {isRunning ? (
          <Button variant="secondary" size="xs" onClick={cancelFaceDetection}>
            Cancel
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="xs"
            data-testid="detect-faces-button"
            onClick={runFaceDetection}
          >
            Detect Faces
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          disabled={isRunning || (fd.faces.length === 0 && fd.status === 'idle')}
          onClick={clearFaceDetections}
        >
          Clear
        </Button>
      </div>

      {fd.status === 'detected' && fd.faces.length > 0 ? (
        <div
          data-testid="face-detection-results"
          className="space-y-2 rounded-lg border border-[#34D399]/35 bg-[#12151C] p-2.5"
        >
          <Toggle
            label="Face Prioritization"
            checked={fd.enabled}
            onChange={setFaceAwareEnabled}
            description={
              fd.enabled
                ? 'Boosts typography density around detected face boxes.'
                : 'Disabled — baseline placement applies.'
            }
          />

          <ul className="space-y-1 border-t border-[#242832] pt-2 text-[11px]">
            {fd.faces.map((face, idx) => (
              <li
                key={face.id}
                className="flex items-center justify-between font-mono text-[#D2D6DF] tabular-nums"
              >
                <span className="text-[#34D399]">F{idx + 1}</span>
                <span className="text-[#A0A5B0]">
                  {Math.round(face.width * 100)}×{Math.round(face.height * 100)}%
                </span>
                <span>{Math.round(face.confidence * 100)}%</span>
              </li>
            ))}
          </ul>

          {fd.inferenceTimeMs !== null ? (
            <p className="text-[10px] text-[#8E96A4] tabular-nums">
              Local ({fd.backend}) · {Math.round(fd.inferenceTimeMs)} ms
            </p>
          ) : null}
        </div>
      ) : null}

      {fd.status === 'no-faces' ? (
        <p
          data-testid="face-detection-status"
          role="status"
          className="rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2.5 py-2 text-[11px] text-[#FDE68A]"
        >
          No faces detected locally. Normal portrait placement applies.
        </p>
      ) : null}

      {fd.status === 'unavailable' ? (
        <p
          data-testid="face-detection-status"
          role="status"
          className="rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2.5 py-2 text-[11px] text-[#FDE68A]"
        >
          {fd.error ?? 'Local face detection model is unavailable.'}
        </p>
      ) : null}

      {fd.status === 'failed' ? (
        <p
          data-testid="face-detection-status"
          role="alert"
          className="rounded-lg border border-[#F06A72]/40 bg-[#F06A72]/10 px-2.5 py-2 text-[11px] text-[#F7A3A8]"
        >
          {fd.error ?? 'Face detection failed on this image.'}
        </p>
      ) : null}

      {fd.status === 'cancelled' ? (
        <p data-testid="face-detection-status" role="status" className="text-[11px] text-[#8E96A4]">
          Face detection cancelled.
        </p>
      ) : null}

      {fd.status === 'idle' ? (
        <p data-testid="face-detection-status" className="text-[11px] leading-snug text-[#8E96A4]">
          Click Detect Faces to localize faces on your device (0 uploads).
        </p>
      ) : null}
    </PanelSection>
  );
}
