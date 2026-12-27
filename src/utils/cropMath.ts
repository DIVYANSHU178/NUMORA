import type { CropRect } from '../types/contracts';

export type CropAspectPreset = 'free' | 'square' | 'portrait' | 'landscape';

export interface CropPresetOption {
  readonly id: CropAspectPreset;
  readonly label: string;
  readonly targetAspect: number | null;
}

export const CROP_PRESET_OPTIONS: readonly CropPresetOption[] = [
  { id: 'free', label: 'Free', targetAspect: null },
  { id: 'square', label: 'Square 1:1', targetAspect: 1 },
  { id: 'portrait', label: 'Portrait 4:5', targetAspect: 4 / 5 },
  { id: 'landscape', label: 'Landscape 16:9', targetAspect: 16 / 9 },
] as const;

export const FULL_CROP_RECT: CropRect = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
};

export const MIN_CROP_SPAN = 0.08;
const MIN_POSITIVE_FALLBACK_SPAN = 1e-4;

export type CropHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  if (min > max) {
    return max;
  }
  return Math.min(max, Math.max(min, value));
}

export function getPresetTargetAspect(preset: CropAspectPreset): number | null {
  return CROP_PRESET_OPTIONS.find((item) => item.id === preset)?.targetAspect ?? null;
}

function finalizeBoundsOnlyCropRect(rect: CropRect): CropRect {
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    return FULL_CROP_RECT;
  }

  const width = clampNumber(rect.width, MIN_POSITIVE_FALLBACK_SPAN, 1);
  const height = clampNumber(rect.height, MIN_POSITIVE_FALLBACK_SPAN, 1);
  const x = clampNumber(rect.x, 0, 1 - width);
  const y = clampNumber(rect.y, 0, 1 - height);

  return { x, y, width, height };
}

/**
 * Clamps any free-form CropRect into strictly valid normalized [0..1] image bounds
 * while enforcing MIN_CROP_SPAN along both axes.
 */
export function clampCropRect(rect: CropRect): CropRect {
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    return FULL_CROP_RECT;
  }

  const width = clampNumber(rect.width, MIN_CROP_SPAN, 1);
  const height = clampNumber(rect.height, MIN_CROP_SPAN, 1);
  const x = clampNumber(rect.x, 0, 1 - width);
  const y = clampNumber(rect.y, 0, 1 - height);

  return { x, y, width, height };
}

/**
 * Computes a centered normalized CropRect inside an image with natural dimensions
 * matching the requested pixel aspect ratio without distorting aspect on extreme images.
 */
export function computeAspectPresetCrop(
  naturalWidth: number,
  naturalHeight: number,
  preset: CropAspectPreset,
): CropRect {
  if (preset === 'free' || naturalWidth <= 0 || naturalHeight <= 0) {
    return FULL_CROP_RECT;
  }

  const targetAspect = getPresetTargetAspect(preset);
  if (targetAspect === null) {
    return FULL_CROP_RECT;
  }

  const imageAspect = naturalWidth / naturalHeight;
  const normAspect = targetAspect / imageAspect;

  let widthNorm: number;
  let heightNorm: number;
  if (normAspect < 1) {
    heightNorm = 1;
    widthNorm = clampNumber(normAspect, MIN_POSITIVE_FALLBACK_SPAN, 1);
  } else {
    widthNorm = 1;
    heightNorm = clampNumber(1 / normAspect, MIN_POSITIVE_FALLBACK_SPAN, 1);
  }

  return finalizeBoundsOnlyCropRect({
    x: (1 - widthNorm) / 2,
    y: (1 - heightNorm) / 2,
    width: widthNorm,
    height: heightNorm,
  });
}

function computeFeasibleMinWidth(normAspect: number, maxWidth: number): number {
  const desiredBothAxes = Math.max(MIN_CROP_SPAN, MIN_CROP_SPAN * normAspect);
  const minUsable = Math.min(MIN_POSITIVE_FALLBACK_SPAN, maxWidth);
  if (desiredBothAxes <= maxWidth) {
    return desiredBothAxes;
  }
  return Math.max(minUsable, Math.min(maxWidth, normAspect >= 1 ? maxWidth : MIN_CROP_SPAN));
}

function applyAspectLockedResize(
  safeInitial: CropRect,
  handle: Exclude<CropHandle, 'move'>,
  dxNorm: number,
  dyNorm: number,
  targetAspect: number,
  naturalWidth: number,
  naturalHeight: number,
): CropRect {
  const imageAspect = naturalWidth / naturalHeight;
  const normAspect = targetAspect / imageAspect;

  const left0 = safeInitial.x;
  const top0 = safeInitial.y;
  const right0 = safeInitial.x + safeInitial.width;
  const bottom0 = safeInitial.y + safeInitial.height;
  const centerX0 = left0 + safeInitial.width / 2;
  const centerY0 = top0 + safeInitial.height / 2;

  if (handle === 'n' || handle === 's') {
    const anchorY = handle === 'n' ? bottom0 : top0;
    const maxHeightByEdge = handle === 'n' ? anchorY : 1 - anchorY;
    const maxWidth = Math.min(1, maxHeightByEdge * normAspect);
    const minWidth = computeFeasibleMinWidth(normAspect, maxWidth);

    const proposedHeight = handle === 'n' ? bottom0 - (top0 + dyNorm) : bottom0 + dyNorm - top0;
    const width = clampNumber(proposedHeight * normAspect, minWidth, maxWidth);
    const height = width / normAspect;

    const x = clampNumber(centerX0 - width / 2, 0, 1 - width);
    const y = handle === 'n' ? anchorY - height : anchorY;
    return finalizeBoundsOnlyCropRect({ x, y, width, height });
  }

  if (handle === 'e' || handle === 'w') {
    const anchorX = handle === 'w' ? right0 : left0;
    const maxWidthByEdge = handle === 'w' ? anchorX : 1 - anchorX;
    const maxWidth = Math.min(maxWidthByEdge, normAspect);
    const minWidth = computeFeasibleMinWidth(normAspect, maxWidth);

    const proposedWidth = handle === 'w' ? right0 - (left0 + dxNorm) : right0 + dxNorm - left0;
    const width = clampNumber(proposedWidth, minWidth, maxWidth);
    const height = width / normAspect;

    const x = handle === 'w' ? anchorX - width : anchorX;
    const y = clampNumber(centerY0 - height / 2, 0, 1 - height);
    return finalizeBoundsOnlyCropRect({ x, y, width, height });
  }

  // Corner handles: nw, ne, sw, se (opposite corner stays fixed)
  const anchorX = handle.includes('w') ? right0 : left0;
  const anchorY = handle.includes('n') ? bottom0 : top0;
  const maxWidthByX = handle.includes('w') ? anchorX : 1 - anchorX;
  const maxHeightByY = handle.includes('n') ? anchorY : 1 - anchorY;
  const maxWidth = Math.min(maxWidthByX, maxHeightByY * normAspect);
  const minWidth = computeFeasibleMinWidth(normAspect, maxWidth);

  const rawWidthFromX = handle.includes('w') ? right0 - (left0 + dxNorm) : right0 + dxNorm - left0;
  const rawHeightFromY = handle.includes('n') ? bottom0 - (top0 + dyNorm) : bottom0 + dyNorm - top0;
  const rawWidthFromY = rawHeightFromY * normAspect;

  const proposedWidth =
    Math.abs(dxNorm) >= Math.abs(dyNorm) * normAspect ? rawWidthFromX : rawWidthFromY;
  const width = clampNumber(proposedWidth, minWidth, maxWidth);
  const height = width / normAspect;

  const x = handle.includes('w') ? anchorX - width : anchorX;
  const y = handle.includes('n') ? anchorY - height : anchorY;
  return finalizeBoundsOnlyCropRect({ x, y, width, height });
}

/**
 * Applies interactive pointer or keyboard delta (in normalized [0..1] image units) to a
 * CropRect while enforcing image boundaries, aspect ratio lock (when active), and usable spans.
 */
export function applyCropHandleDelta(
  initial: CropRect,
  handle: CropHandle,
  dxNorm: number,
  dyNorm: number,
  preset: CropAspectPreset,
  naturalWidth: number,
  naturalHeight: number,
): CropRect {
  const safeDx = Number.isFinite(dxNorm) ? dxNorm : 0;
  const safeDy = Number.isFinite(dyNorm) ? dyNorm : 0;

  const targetAspect = getPresetTargetAspect(preset);
  const hasAspectLock = targetAspect !== null && naturalWidth > 0 && naturalHeight > 0;

  // Preserve exact locked aspect even if input was smaller than MIN_CROP_SPAN on extreme images
  const safeInitial = hasAspectLock ? finalizeBoundsOnlyCropRect(initial) : clampCropRect(initial);

  if (handle === 'move') {
    const moved = {
      x: clampNumber(safeInitial.x + safeDx, 0, 1 - safeInitial.width),
      y: clampNumber(safeInitial.y + safeDy, 0, 1 - safeInitial.height),
      width: safeInitial.width,
      height: safeInitial.height,
    };
    return hasAspectLock ? finalizeBoundsOnlyCropRect(moved) : clampCropRect(moved);
  }

  if (hasAspectLock) {
    return applyAspectLockedResize(
      safeInitial,
      handle,
      safeDx,
      safeDy,
      targetAspect,
      naturalWidth,
      naturalHeight,
    );
  }

  // Free aspect resizing: opposite edge anchors cleanly
  const left0 = safeInitial.x;
  const top0 = safeInitial.y;
  const right0 = safeInitial.x + safeInitial.width;
  const bottom0 = safeInitial.y + safeInitial.height;

  let left = left0;
  let top = top0;
  let right = right0;
  let bottom = bottom0;

  if (handle.includes('w')) {
    left = clampNumber(left0 + safeDx, 0, right0 - MIN_CROP_SPAN);
  }
  if (handle.includes('e')) {
    right = clampNumber(right0 + safeDx, left0 + MIN_CROP_SPAN, 1);
  }
  if (handle.includes('n')) {
    top = clampNumber(top0 + safeDy, 0, bottom0 - MIN_CROP_SPAN);
  }
  if (handle.includes('s')) {
    bottom = clampNumber(bottom0 + safeDy, top0 + MIN_CROP_SPAN, 1);
  }

  return clampCropRect({
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  });
}

export function getCroppedPixelDimensions(
  naturalWidth: number,
  naturalHeight: number,
  crop: CropRect,
): { readonly width: number; readonly height: number } {
  const safe = finalizeBoundsOnlyCropRect(crop);
  return {
    width: Math.max(1, Math.round(naturalWidth * safe.width)),
    height: Math.max(1, Math.round(naturalHeight * safe.height)),
  };
}
