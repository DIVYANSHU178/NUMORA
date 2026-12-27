import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import {
  FOCUS_REGION_DEFAULT_RADIUS,
  FOCUS_REGION_FEATHER,
  FOCUS_REGION_MAX_RADIUS,
  FOCUS_REGION_MIN_RADIUS,
  FOCUS_REGION_PRIORITIES,
  MAX_FOCUS_REGIONS,
  normalizeFocusRegions,
  type FocusRegion,
  type FocusRegionPriority,
} from '../../engine/portrait/focusRegions';
import { Button } from '../ui/Button';
import { PanelSection } from '../ui/PanelSection';
import { CroppedImageSurface } from './CroppedImageSurface';

type DragKind = 'move' | 'resize';

interface DragSession {
  readonly id: string;
  readonly kind: DragKind;
  readonly startX: number;
  readonly startY: number;
  readonly initial: FocusRegion;
  readonly frameW: number;
  readonly frameH: number;
}

const PRIORITY_META: Readonly<
  Record<
    FocusRegionPriority,
    {
      readonly label: string;
      readonly stroke: string;
      readonly fill: string;
      readonly chipActive: string;
    }
  >
> = {
  low: {
    label: 'Low',
    stroke: '#38BDF8',
    fill: 'rgba(56, 189, 248, 0.14)',
    chipActive: 'border-[#38BDF8]/80 bg-[#38BDF8]/15 text-[#BAE6FD]',
  },
  medium: {
    label: 'Medium',
    stroke: '#F59E0B',
    fill: 'rgba(245, 158, 11, 0.15)',
    chipActive: 'border-[#F59E0B]/80 bg-[#F59E0B]/15 text-[#FDE68A]',
  },
  high: {
    label: 'High',
    stroke: '#7C6AF6',
    fill: 'rgba(124, 106, 246, 0.18)',
    chipActive: 'border-[#7C6AF6] bg-[#7C6AF6]/20 text-[#F1F2F4]',
  },
};

function clampNum(v: number, lo: number, hi: number): number {
  return v <= lo ? lo : v >= hi ? hi : v;
}

export function FocusRegionPanel() {
  const { state, addFocusRegion, updateFocusRegion, removeFocusRegion, clearFocusRegions } =
    useStudioSettings();

  const image = state.image;
  const regions = normalizeFocusRegions(state.config.focusRegions);
  const detectedFaces =
    state.faceDetection.enabled && state.faceDetection.status === 'detected'
      ? state.faceDetection.faces
      : [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const nextIdRef = useRef(1);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);

  if (!image) {
    return null;
  }

  const effectiveSelectedId =
    selectedId && regions.some((r) => r.id === selectedId)
      ? selectedId
      : (regions[regions.length - 1]?.id ?? null);
  const selectedRegion = regions.find((r) => r.id === effectiveSelectedId) ?? null;
  const canAddMore = regions.length < MAX_FOCUS_REGIONS;

  const safeCropW = Math.max(0.01, image.crop.width);
  const safeCropH = Math.max(0.01, image.crop.height);
  const croppedAspect =
    (safeCropW * image.naturalWidth) / Math.max(1, safeCropH * image.naturalHeight);

  const createRegionAt = (x: number, y: number) => {
    if (!canAddMore) return;
    const id = `focus-${nextIdRef.current++}`;
    const region: FocusRegion = {
      id,
      x: clampNum(x, 0, 1),
      y: clampNum(y, 0, 1),
      rx: FOCUS_REGION_DEFAULT_RADIUS,
      ry: FOCUS_REGION_DEFAULT_RADIUS,
      priority: 'high',
    };
    addFocusRegion(region);
    setSelectedId(id);
  };

  const handleSurfaceClick = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!canAddMore || event.button !== 0 || dragRef.current) return;
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const u = (event.clientX - rect.left) / rect.width;
    const v = (event.clientY - rect.top) / rect.height;
    createRegionAt(u, v);
  };

  const beginDrag = (
    event: ReactPointerEvent<HTMLElement>,
    region: FocusRegion,
    kind: DragKind,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    setSelectedId(region.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      id: region.id,
      kind,
      startX: event.clientX,
      startY: event.clientY,
      initial: region,
      frameW: rect.width,
      frameH: rect.height,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session) return;
    const dx = (event.clientX - session.startX) / session.frameW;
    const dy = (event.clientY - session.startY) / session.frameH;
    if (session.kind === 'move') {
      updateFocusRegion(session.id, {
        x: clampNum(session.initial.x + dx, 0, 1),
        y: clampNum(session.initial.y + dy, 0, 1),
      });
    } else {
      updateFocusRegion(session.id, {
        rx: clampNum(session.initial.rx + dx, FOCUS_REGION_MIN_RADIUS, FOCUS_REGION_MAX_RADIUS),
        ry: clampNum(session.initial.ry + dy, FOCUS_REGION_MIN_RADIUS, FOCUS_REGION_MAX_RADIUS),
      });
    }
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const handleRegionKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, region: FocusRegion) => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      removeFocusRegion(region.id);
      if (selectedId === region.id) setSelectedId(null);
      return;
    }
    const step = 0.02;
    if (event.shiftKey) {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        updateFocusRegion(region.id, { rx: region.rx + step });
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        updateFocusRegion(region.id, { rx: region.rx - step });
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        updateFocusRegion(region.id, { ry: region.ry + step });
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        updateFocusRegion(region.id, { ry: region.ry - step });
      }
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      updateFocusRegion(region.id, { x: region.x + step });
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      updateFocusRegion(region.id, { x: region.x - step });
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      updateFocusRegion(region.id, { y: region.y + step });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      updateFocusRegion(region.id, { y: region.y - step });
    }
  };

  return (
    <PanelSection
      title="Focus Regions"
      badge={`${regions.length}/${MAX_FOCUS_REGIONS}`}
      description="Click the photo to mark priority areas for finer typography density."
    >
      <div className="flex justify-center rounded-xl border border-[#242832] bg-[#07080B] p-2">
        <div
          ref={frameRef}
          data-testid="focus-region-surface"
          onPointerDown={handleSurfaceClick}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          className="relative max-h-52 w-full cursor-crosshair overflow-hidden rounded-lg select-none"
          style={{
            aspectRatio: `${croppedAspect}`,
            maxWidth: `min(100%, calc(13rem * ${croppedAspect.toFixed(4)}))`,
          }}
        >
          <CroppedImageSurface
            src={image.objectUrl}
            alt={`Focus region editor for ${image.fileName}`}
            naturalWidth={image.naturalWidth}
            naturalHeight={image.naturalHeight}
            crop={image.crop}
            className="h-full w-full"
          />

          {detectedFaces.map((face, idx) => (
            <div
              key={face.id}
              data-testid={`detected-face-overlay-${idx + 1}`}
              aria-hidden="true"
              style={{
                left: `${face.x * 100}%`,
                top: `${face.y * 100}%`,
                width: `${face.width * 100}%`,
                height: `${face.height * 100}%`,
              }}
              className="pointer-events-none absolute rounded-sm border-2 border-[#34D399] bg-[#34D399]/10"
            >
              <span className="absolute -top-2 left-0 rounded-xs bg-[#34D399] px-1 text-[8px] font-bold text-[#07080B]">
                F{idx + 1}
              </span>
            </div>
          ))}

          {regions.map((region, idx) => {
            const isSelected = region.id === effectiveSelectedId;
            const meta = PRIORITY_META[region.priority];
            const innerScale = 1 - FOCUS_REGION_FEATHER;
            return (
              <div
                key={region.id}
                role="button"
                tabIndex={0}
                data-testid={`focus-region-overlay-${idx + 1}`}
                aria-label={`Focus region ${idx + 1}, ${meta.label} priority`}
                aria-pressed={isSelected}
                onKeyDown={(e) => handleRegionKeyDown(e, region)}
                onPointerDown={(e) => beginDrag(e, region, 'move')}
                style={{
                  left: `${(region.x - region.rx) * 100}%`,
                  top: `${(region.y - region.ry) * 100}%`,
                  width: `${region.rx * 2 * 100}%`,
                  height: `${region.ry * 2 * 100}%`,
                  borderColor: meta.stroke,
                  backgroundColor: meta.fill,
                  boxShadow: isSelected ? `0 0 0 2px #ffffff, 0 0 12px ${meta.stroke}` : undefined,
                }}
                className="absolute cursor-move rounded-full border border-dashed transition-shadow focus-visible:outline-none"
              >
                {/* Inner core indicator (full priority before smooth feather falloff) */}
                <div
                  aria-hidden="true"
                  style={{
                    width: `${innerScale * 100}%`,
                    height: `${innerScale * 100}%`,
                    borderColor: meta.stroke,
                  }}
                  className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border opacity-80"
                />

                <span
                  aria-hidden="true"
                  style={{ backgroundColor: meta.stroke }}
                  className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 rounded-full px-1.5 py-0.2 text-[9px] font-bold text-[#07080B]"
                >
                  {idx + 1}
                </span>

                {isSelected ? (
                  <button
                    type="button"
                    aria-label={`Resize focus region ${idx + 1}`}
                    onPointerDown={(e) => beginDrag(e, region, 'resize')}
                    className="absolute right-0 bottom-0 h-3 w-3 translate-x-1/2 translate-y-1/2 cursor-nwse-resize rounded-full border border-white bg-[#7C6AF6] focus-visible:outline-2 focus-visible:outline-white"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Button
          variant="secondary"
          size="xs"
          disabled={!canAddMore}
          onClick={() => createRegionAt(0.5, 0.38)}
        >
          + Add Focus
        </Button>
        <Button
          variant="ghost"
          size="xs"
          disabled={regions.length === 0}
          onClick={() => {
            clearFocusRegions();
            setSelectedId(null);
          }}
        >
          Reset All
        </Button>
      </div>

      {regions.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-[#242832] bg-[#12151C] p-2.5">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Active focus regions">
            {regions.map((region, idx) => {
              const active = region.id === effectiveSelectedId;
              const meta = PRIORITY_META[region.priority];
              return (
                <button
                  key={region.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedId(region.id)}
                  className={[
                    'rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                    active
                      ? meta.chipActive
                      : 'border-[#242832] bg-[#0D0F14] text-[#8E96A4] hover:border-[#323846] hover:text-[#D2D6DF]',
                  ].join(' ')}
                >
                  #{idx + 1} · {meta.label}
                </button>
              );
            })}
          </div>

          {selectedRegion ? (
            <div className="space-y-2 border-t border-[#242832] pt-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#8E96A4]">Priority</span>
                <span className="font-mono text-[#A0A5B0] tabular-nums">
                  {Math.round(selectedRegion.x * 100)}%, {Math.round(selectedRegion.y * 100)}%
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1" role="group" aria-label="Region priority">
                {FOCUS_REGION_PRIORITIES.map((prio) => {
                  const active = selectedRegion.priority === prio;
                  const meta = PRIORITY_META[prio];
                  return (
                    <button
                      key={prio}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateFocusRegion(selectedRegion.id, { priority: prio })}
                      className={[
                        'rounded-md border py-1 text-[11px] font-medium transition-colors',
                        active
                          ? meta.chipActive
                          : 'border-[#242832] bg-[#0D0F14] text-[#8E96A4] hover:border-[#323846] hover:text-[#F1F2F4]',
                      ].join(' ')}
                    >
                      {meta.label}
                    </button>
                  );
                })}
              </div>

              <Button
                variant="danger"
                size="xs"
                fullWidth
                onClick={() => {
                  removeFocusRegion(selectedRegion.id);
                  setSelectedId(null);
                }}
              >
                Remove Region
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="text-[11px] leading-snug text-[#8E96A4]">
          No focus regions active. Normal portrait placement applies everywhere.
        </p>
      )}
    </PanelSection>
  );
}
