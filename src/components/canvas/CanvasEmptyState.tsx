import { ImageUploader } from '../upload/ImageUploader';
import { SamplePortraitPicker } from '../upload/SamplePortraitPicker';

export function CanvasEmptyState() {
  return (
    <div className="studio-scrollbar flex h-full w-full items-center justify-center overflow-y-auto p-4 sm:p-6">
      <div className="my-auto w-full max-w-lg rounded-2xl border border-[#242832] bg-[#0D0F14]/92 p-5 text-center shadow-2xl sm:p-6">
        <div className="mx-auto mb-2.5 inline-flex items-center gap-2 rounded-full border border-[#242832] bg-[#12151C] px-3 py-1 text-[11px] font-medium tracking-[0.16em] text-[#A0A5B0] uppercase">
          <span className="h-1.5 w-1.5 rounded-full bg-[#7C6AF6]" aria-hidden="true" />
          Local Typographic Stage
        </div>

        <h2 className="text-lg font-semibold tracking-tight text-[#F1F2F4] sm:text-xl">
          Load a Portrait Photograph
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-[#A0A5B0] sm:text-sm">
          Choose a clear portrait photograph or try a bundled synthetic sample to prepare crop
          bounds, glyph sizing, and color balance.
        </p>

        <div className="mt-4">
          <ImageUploader compact />
        </div>

        <div className="mt-4 border-t border-[#242832] pt-3.5">
          <SamplePortraitPicker />
        </div>

        <div className="mt-3.5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] text-[#8E96A4]">
          <span>Zero server uploads</span>
          <span aria-hidden="true">·</span>
          <span>Browser-only decoding</span>
          <span aria-hidden="true">·</span>
          <span>6.5s Particle Timeline</span>
        </div>
      </div>
    </div>
  );
}
