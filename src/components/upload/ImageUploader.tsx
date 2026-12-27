import { Button } from '../ui/Button';
import { useImageUpload } from '../../hooks/useImageUpload';

export interface ImageUploaderProps {
  readonly compact?: boolean | undefined;
}

export function ImageUploader({ compact = false }: ImageUploaderProps) {
  const {
    isValidating,
    uploadError,
    isDragOver,
    fileInputRef,
    openFilePicker,
    handleFileInputChange,
    handleDrop,
    handleDragOver,
    handleDragLeave,
    dismissError,
  } = useImageUpload();

  return (
    <div className="space-y-3">
      <input
        ref={fileInputRef}
        type="file"
        aria-label="Upload portrait photograph"
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        onChange={handleFileInputChange}
        className="sr-only"
      />

      <div
        role="region"
        aria-label="Portrait dropzone"
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        className={[
          'flex flex-col items-center justify-center rounded-xl border border-dashed text-center transition-colors',
          compact ? 'px-3 py-5' : 'px-5 py-8',
          isDragOver
            ? 'border-[#7C6AF6] bg-[#7C6AF6]/10'
            : 'border-[#2E3442] bg-[#0B0D12] hover:border-[#41495D]',
        ].join(' ')}
      >
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-[#242832] bg-[#12151C] text-[#A0A5B0]">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            aria-hidden="true"
          >
            <path d="M12 16V4m0 0-4 4m4-4 4 4" strokeLinecap="round" strokeLinejoin="round" />
            <path
              d="M4 17v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <p className="text-xs font-medium text-[#F1F2F4]">
          {isValidating ? 'Validating photograph locally…' : 'Drop a portrait photograph here'}
        </p>
        <p className="mt-1 text-[11px] leading-relaxed text-[#8E96A4]">
          JPEG, PNG, or WebP · Max 25 MB · Processed locally in browser
        </p>

        <Button
          variant="secondary"
          size="sm"
          disabled={isValidating}
          onClick={openFilePicker}
          className="mt-3"
        >
          {isValidating ? 'Decoding…' : 'Choose Image'}
        </Button>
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
            className="shrink-0 text-[#F7A3A8] hover:text-white focus-visible:outline-2 focus-visible:outline-[#7C6AF6]"
          >
            ✕
          </button>
        </div>
      ) : null}
    </div>
  );
}
