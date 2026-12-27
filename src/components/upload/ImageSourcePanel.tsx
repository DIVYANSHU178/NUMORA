import { useImageUpload } from '../../hooks/useImageUpload';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import { getCroppedPixelDimensions } from '../../utils/cropMath';
import { formatAspectRatioLabel, formatFileSize } from '../../utils/imageValidation';
import { Button } from '../ui/Button';
import { PanelSection } from '../ui/PanelSection';
import { CroppedImageSurface } from './CroppedImageSurface';
import { ImageUploader } from './ImageUploader';
import { SamplePortraitPicker } from './SamplePortraitPicker';

export function ImageSourcePanel() {
  const {
    image,
    uploadError,
    isValidating,
    fileInputRef,
    openFilePicker,
    handleFileInputChange,
    removeImage,
    dismissError,
  } = useImageUpload();
  const { openCropEditor } = useStudioSettings();

  if (!image) {
    return (
      <PanelSection
        title="Source Photograph"
        badge="Local-First"
        description="Photographs stay strictly on your device and are never uploaded externally."
      >
        <ImageUploader compact />
      </PanelSection>
    );
  }

  const croppedDims = getCroppedPixelDimensions(
    image.naturalWidth,
    image.naturalHeight,
    image.crop,
  );
  const isCropped =
    image.crop.x > 0.001 ||
    image.crop.y > 0.001 ||
    image.crop.width < 0.999 ||
    image.crop.height < 0.999;

  return (
    <PanelSection title="Source Photograph" badge={image.format}>
      <input
        ref={fileInputRef}
        type="file"
        aria-label="Replace portrait photograph"
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        onChange={handleFileInputChange}
        className="sr-only"
      />

      <div className="overflow-hidden rounded-xl border border-[#242832] bg-[#090B10] p-2">
        <div className="flex max-h-52 items-center justify-center overflow-hidden rounded-lg bg-[#07080B]">
          <CroppedImageSurface
            src={image.objectUrl}
            alt={`Local preview of ${image.fileName}`}
            naturalWidth={image.naturalWidth}
            naturalHeight={image.naturalHeight}
            crop={image.crop}
            className="max-h-52 w-full object-contain"
          />
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-lg border border-[#242832] bg-[#12151C] px-3 py-2.5 text-[11px]">
        <dt className="text-[#8E96A4]">File</dt>
        <dd className="truncate text-right font-medium text-[#F1F2F4]" title={image.fileName}>
          {image.fileName}
        </dd>

        <dt className="text-[#8E96A4]">Original</dt>
        <dd className="text-right font-mono text-[#D2D6DF] tabular-nums">
          {image.naturalWidth} × {image.naturalHeight}
        </dd>

        <dt className="text-[#8E96A4]">Active Crop</dt>
        <dd className="text-right font-mono text-[#D2D6DF] tabular-nums">
          {croppedDims.width} × {croppedDims.height}
          {isCropped ? ' (Cropped)' : ''}
        </dd>

        <dt className="text-[#8E96A4]">Aspect Ratio</dt>
        <dd className="text-right font-mono text-[#D2D6DF]">
          {formatAspectRatioLabel(croppedDims.width, croppedDims.height)}
        </dd>

        <dt className="text-[#8E96A4]">Size</dt>
        <dd className="text-right font-mono text-[#A0A5B0] tabular-nums">
          {formatFileSize(image.fileSizeBytes)}
        </dd>
      </dl>

      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" size="sm" onClick={() => openCropEditor(true)}>
          Crop Image
        </Button>
        <Button variant="secondary" size="sm" disabled={isValidating} onClick={openFilePicker}>
          {isValidating ? 'Decoding…' : 'Replace Image'}
        </Button>
      </div>

      <Button variant="danger" size="xs" fullWidth onClick={removeImage}>
        Remove Image
      </Button>

      <div className="border-t border-[#242832] pt-3">
        <SamplePortraitPicker compact />
      </div>

      {uploadError ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-lg border border-[#F06A72]/40 bg-[#F06A72]/10 px-3 py-2 text-xs text-[#F7A3A8]"
        >
          <span>{uploadError}</span>
          <button
            type="button"
            aria-label="Dismiss upload error"
            onClick={dismissError}
            className="shrink-0 text-[#F7A3A8] hover:text-white"
          >
            ✕
          </button>
        </div>
      ) : null}
    </PanelSection>
  );
}
