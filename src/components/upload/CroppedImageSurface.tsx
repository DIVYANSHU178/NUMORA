import type { CropRect } from '../../types/contracts';

export interface CroppedImageSurfaceProps {
  readonly src: string;
  readonly alt: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly crop: CropRect;
  readonly className?: string | undefined;
}

/**
 * Displays the active normalized CropRect cleanly inside a clipped aspect-locked box
 * without mutating pixels or running Phase 3 canvas processing.
 */
export function CroppedImageSurface({
  src,
  alt,
  naturalWidth,
  naturalHeight,
  crop,
  className = '',
}: CroppedImageSurfaceProps) {
  const safeWidth = Math.max(0.01, crop.width);
  const safeHeight = Math.max(0.01, crop.height);
  const croppedAspect = (safeWidth * naturalWidth) / Math.max(1, safeHeight * naturalHeight);

  return (
    <div
      className={['relative overflow-hidden bg-[#07080B]', className].filter(Boolean).join(' ')}
      style={{ aspectRatio: `${croppedAspect}` }}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        style={{
          position: 'absolute',
          maxWidth: 'none',
          maxHeight: 'none',
          width: `${(100 / safeWidth).toFixed(4)}%`,
          height: `${(100 / safeHeight).toFixed(4)}%`,
          left: `${(-(crop.x / safeWidth) * 100).toFixed(4)}%`,
          top: `${(-(crop.y / safeHeight) * 100).toFixed(4)}%`,
          userSelect: 'none',
        }}
      />
    </div>
  );
}
