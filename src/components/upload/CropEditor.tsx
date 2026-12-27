import {
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import type { CropRect } from '../../types/contracts';
import type { StudioImageSource } from '../../state/studioConfig';
import {
  applyCropHandleDelta,
  computeAspectPresetCrop,
  CROP_PRESET_OPTIONS,
  FULL_CROP_RECT,
  getCroppedPixelDimensions,
  MIN_CROP_SPAN,
  type CropAspectPreset,
  type CropHandle,
} from '../../utils/cropMath';
import { formatAspectRatioLabel } from '../../utils/imageValidation';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';

interface DragSession {
  readonly handle: CropHandle;
  readonly startX: number;
  readonly startY: number;
  readonly initialCrop: CropRect;
  readonly frameWidth: number;
  readonly frameHeight: number;
}

const RESIZE_HANDLES: readonly {
  readonly handle: Exclude<CropHandle, 'move'>;
  readonly label: string;
  readonly className: string;
}[] = [
  {
    handle: 'nw',
    label: 'Top-left crop handle',
    className: '-top-1.5 -left-1.5 h-3.5 w-3.5 cursor-nwse-resize',
  },
  {
    handle: 'ne',
    label: 'Top-right crop handle',
    className: '-top-1.5 -right-1.5 h-3.5 w-3.5 cursor-nesw-resize',
  },
  {
    handle: 'sw',
    label: 'Bottom-left crop handle',
    className: '-bottom-1.5 -left-1.5 h-3.5 w-3.5 cursor-nesw-resize',
  },
  {
    handle: 'se',
    label: 'Bottom-right crop handle',
    className: '-bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize',
  },
  {
    handle: 'n',
    label: 'Top crop handle',
    className: '-top-1.5 left-1/2 h-3 w-5 -translate-x-1/2 cursor-ns-resize',
  },
  {
    handle: 's',
    label: 'Bottom crop handle',
    className: '-bottom-1.5 left-1/2 h-3 w-5 -translate-x-1/2 cursor-ns-resize',
  },
  {
    handle: 'w',
    label: 'Left crop handle',
    className: 'top-1/2 -left-1.5 h-5 w-3 -translate-y-1/2 cursor-ew-resize',
  },
  {
    handle: 'e',
    label: 'Right crop handle',
    className: 'top-1/2 -right-1.5 h-5 w-3 -translate-y-1/2 cursor-ew-resize',
  },
];

interface CropEditorModalProps {
  readonly image: StudioImageSource;
  readonly hasActiveFocusRegions: boolean;
  readonly onClose: () => void;
  readonly onApply: (crop: CropRect, preset: CropAspectPreset) => void;
}

function CropEditorModal({ image, hasActiveFocusRegions, onClose, onApply }: CropEditorModalProps) {
  const helpId = useId();
  const [draftCrop, setDraftCrop] = useState<CropRect>(image.crop);
  const [draftPreset, setDraftPreset] = useState<CropAspectPreset>(image.cropAspectPreset);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);

  const croppedPixels = getCroppedPixelDimensions(
    image.naturalWidth,
    image.naturalHeight,
    draftCrop,
  );
  const isSubMinPresetSpan =
    draftPreset !== 'free' &&
    (draftCrop.width < MIN_CROP_SPAN - 1e-4 || draftCrop.height < MIN_CROP_SPAN - 1e-4);

  const beginDrag = (event: ReactPointerEvent<HTMLElement>, handle: CropHandle) => {
    event.preventDefault();
    event.stopPropagation();
    const frameRect = frameRef.current?.getBoundingClientRect();
    if (!frameRect || frameRect.width <= 0 || frameRect.height <= 0) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragSessionRef.current = {
      handle,
      startX: event.clientX,
      startY: event.clientY,
      initialCrop: draftCrop,
      frameWidth: frameRect.width,
      frameHeight: frameRect.height,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const session = dragSessionRef.current;
    if (!session) {
      return;
    }
    const dxNorm = (event.clientX - session.startX) / session.frameWidth;
    const dyNorm = (event.clientY - session.startY) / session.frameHeight;
    setDraftCrop(
      applyCropHandleDelta(
        session.initialCrop,
        session.handle,
        dxNorm,
        dyNorm,
        draftPreset,
        image.naturalWidth,
        image.naturalHeight,
      ),
    );
  };

  const endDrag = () => {
    dragSessionRef.current = null;
  };

  const handleCropKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const isArrow =
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight' ||
      event.key === 'ArrowUp' ||
      event.key === 'ArrowDown';

    if (!isArrow) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const frameRect = frameRef.current?.getBoundingClientRect();
    const stepX = frameRect && frameRect.width > 0 ? 1 / frameRect.width : 1 / 400;
    const stepY = frameRect && frameRect.height > 0 ? 1 / frameRect.height : 1 / 400;

    if (event.shiftKey) {
      let handle: Exclude<CropHandle, 'move'> = 'e';
      let dx = 0;
      let dy = 0;
      if (event.key === 'ArrowRight') {
        handle = 'e';
        dx = stepX;
      } else if (event.key === 'ArrowLeft') {
        handle = 'e';
        dx = -stepX;
      } else if (event.key === 'ArrowDown') {
        handle = 's';
        dy = stepY;
      } else {
        handle = 's';
        dy = -stepY;
      }

      setDraftCrop((prev) =>
        applyCropHandleDelta(
          prev,
          handle,
          dx,
          dy,
          draftPreset,
          image.naturalWidth,
          image.naturalHeight,
        ),
      );
      return;
    }

    const dx = event.key === 'ArrowRight' ? stepX : event.key === 'ArrowLeft' ? -stepX : 0;
    const dy = event.key === 'ArrowDown' ? stepY : event.key === 'ArrowUp' ? -stepY : 0;
    setDraftCrop((prev) =>
      applyCropHandleDelta(
        prev,
        'move',
        dx,
        dy,
        draftPreset,
        image.naturalWidth,
        image.naturalHeight,
      ),
    );
  };

  const selectPreset = (preset: CropAspectPreset) => {
    setDraftPreset(preset);
    if (preset === 'free') {
      return;
    }
    setDraftCrop(computeAspectPresetCrop(image.naturalWidth, image.naturalHeight, preset));
  };

  const handleReset = () => {
    setDraftPreset('free');
    setDraftCrop(FULL_CROP_RECT);
  };

  return (
    <Dialog
      open
      title="Crop Portrait Source"
      subtitle="Define the framing region mapped into normalized portrait coordinates."
      maxWidthClass="max-w-3xl"
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Crop aspect ratio presets"
          >
            {CROP_PRESET_OPTIONS.map((preset) => {
              const active = draftPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectPreset(preset.id)}
                  className={[
                    'rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                    'focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                    active
                      ? 'border-[#7C6AF6] bg-[#7C6AF6]/15 text-[#F1F2F4]'
                      : 'border-[#242832] bg-[#12151C] text-[#A0A5B0] hover:border-[#323846] hover:text-[#F1F2F4]',
                  ].join(' ')}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="font-mono text-xs text-[#A0A5B0] tabular-nums">
            {croppedPixels.width} × {croppedPixels.height} px ·{' '}
            {formatAspectRatioLabel(croppedPixels.width, croppedPixels.height)}
          </div>
        </div>

        <div className="flex items-center justify-center rounded-xl border border-[#242832] bg-[#07080B] p-4">
          <div
            ref={frameRef}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className="relative max-h-[52dvh] w-full overflow-hidden select-none"
            style={{
              aspectRatio: `${image.naturalWidth} / ${image.naturalHeight}`,
              maxWidth: `min(100%, calc(52dvh * ${(image.naturalWidth / image.naturalHeight).toFixed(4)}))`,
            }}
          >
            <img
              src={image.objectUrl}
              alt={`Crop editor preview for ${image.fileName}`}
              draggable={false}
              className="block h-full w-full object-fill brightness-50"
            />

            <div
              role="region"
              tabIndex={0}
              aria-label="Crop framing box"
              aria-describedby={helpId}
              onKeyDown={handleCropKeyDown}
              onPointerDown={(event) => {
                event.currentTarget.focus();
                beginDrag(event, 'move');
              }}
              className="absolute cursor-move border-2 border-[#7C6AF6] shadow-[0_0_0_9999px_rgba(7,8,11,0.58)] focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
              style={{
                left: `${draftCrop.x * 100}%`,
                top: `${draftCrop.y * 100}%`,
                width: `${draftCrop.width * 100}%`,
                height: `${draftCrop.height * 100}%`,
              }}
            >
              <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-35">
                <div className="border-r border-b border-white/50" />
                <div className="border-r border-b border-white/50" />
                <div className="border-b border-white/50" />
                <div className="border-r border-b border-white/50" />
                <div className="border-r border-b border-white/50" />
                <div className="border-b border-white/50" />
                <div className="border-r border-white/50" />
                <div className="border-r border-white/50" />
                <div />
              </div>

              {RESIZE_HANDLES.map((item) => (
                <button
                  key={item.handle}
                  type="button"
                  aria-label={item.label}
                  onPointerDown={(event) => beginDrag(event, item.handle)}
                  className={[
                    'absolute rounded-xs border border-white bg-[#5B49E6]',
                    'focus-visible:outline-2 focus-visible:outline-white',
                    item.className,
                  ].join(' ')}
                />
              ))}
            </div>
          </div>
        </div>

        <p id={helpId} className="text-[11px] text-[#8E96A4]">
          Keyboard controls: Arrow keys move the crop box by 1 px; Shift + Arrow keys resize while
          preserving bounds{draftPreset !== 'free' ? ' and locked aspect ratio' : ''}.
        </p>

        {isSubMinPresetSpan ? (
          <div
            role="note"
            className="rounded-lg border border-[#E5B567]/40 bg-[#E5B567]/10 px-3 py-2 text-[11px] text-[#F0CF95]"
          >
            Extreme source proportions: normalized width/height scales below 8% to keep the exact{' '}
            {draftPreset} aspect ratio intact.
          </div>
        ) : null}

        {hasActiveFocusRegions ? (
          <div
            role="note"
            className="rounded-lg border border-[#7C6AF6]/40 bg-[#7C6AF6]/10 px-3 py-2 text-[11px] text-[#E4E1FE]"
          >
            Applying a crop clears active focus regions and detected faces so stale coordinates
            never carry over.
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#242832] pt-3">
          <Button variant="ghost" size="sm" onClick={handleReset}>
            Reset Crop
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={() => onApply(draftCrop, draftPreset)}>
              Apply Crop
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

export function CropEditor() {
  const { state, openCropEditor, applyCrop } = useStudioSettings();

  if (!state.ui.isCropEditorOpen || !state.image) {
    return null;
  }

  return (
    <CropEditorModal
      image={state.image}
      hasActiveFocusRegions={
        (state.config.focusRegions?.length ?? 0) > 0 || state.faceDetection.faces.length > 0
      }
      onClose={() => openCropEditor(false)}
      onApply={applyCrop}
    />
  );
}
