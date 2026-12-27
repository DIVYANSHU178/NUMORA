import { useEffect, useMemo, useRef } from 'react';
import { computeExportViewportTransform } from '../../engine/export/exportRenderer';
import type {
  ExportBackgroundConfig,
  ExportCompositionInput,
} from '../../engine/export/exportTypes';
import { formatAtlasCssFontDescriptor } from '../../engine/typography/glyphAtlas';
import { formatAspectRatioLabel } from '../../utils/imageValidation';

const MAX_PREVIEW_EDGE_PX = 340;
const MAX_PREVIEW_TARGETS = 6000;

export interface ExportArtworkPreviewProps {
  readonly compositionInput: ExportCompositionInput | null;
  readonly isAnalyzing: boolean;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly background: ExportBackgroundConfig;
  readonly aspectRatio: number;
}

export function ExportArtworkPreview({
  compositionInput,
  isAnalyzing,
  widthPx,
  heightPx,
  background,
  aspectRatio,
}: ExportArtworkPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const previewDims = useMemo(() => {
    const safeRatio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
    const w =
      safeRatio >= 1
        ? MAX_PREVIEW_EDGE_PX
        : Math.max(96, Math.round(MAX_PREVIEW_EDGE_PX * safeRatio));
    const h =
      safeRatio >= 1
        ? Math.max(96, Math.round(MAX_PREVIEW_EDGE_PX / safeRatio))
        : MAX_PREVIEW_EDGE_PX;
    return { w, h };
  }, [aspectRatio]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !compositionInput || typeof window === 'undefined') {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const { composition, fontFamily, fontWeight } = compositionInput;
    const { w, h } = previewDims;
    canvas.width = w;
    canvas.height = h;
    ctx.clearRect(0, 0, w, h);

    if (background.mode === 'solid') {
      ctx.fillStyle = background.hexColor;
      ctx.fillRect(0, 0, w, h);
    }

    const transform = computeExportViewportTransform({
      widthNorm: composition.widthNorm,
      heightNorm: composition.heightNorm,
      widthPx: w,
      heightPx: h,
    });
    const scalePx = transform.pixelsPerCanonical * transform.effectiveDpr;
    const cssFont = formatAtlasCssFontDescriptor(fontFamily, fontWeight, 100);
    const sampleCount = Math.min(composition.targets.length, MAX_PREVIEW_TARGETS);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < sampleCount; i += 1) {
      const target = composition.targets[i];
      if (!target || target.targetAlpha <= 0.002) {
        continue;
      }
      const pxX = w * 0.5 + target.targetX * scalePx;
      const pxY = h * 0.5 + target.targetY * scalePx;
      const glyphPx = Math.max(1, target.targetSize * scalePx);
      const r = Math.min(255, Math.max(0, Math.round(target.colorR * 255)));
      const g = Math.min(255, Math.max(0, Math.round(target.colorG * 255)));
      const b = Math.min(255, Math.max(0, Math.round(target.colorB * 255)));

      ctx.save();
      ctx.translate(pxX, pxY);
      if (Math.abs(target.targetRotation) > 0.0001) {
        ctx.rotate(target.targetRotation);
      }
      ctx.globalAlpha = Math.max(0, Math.min(1, target.targetAlpha));
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.font = cssFont.replace('100px', `${glyphPx.toFixed(2)}px`);
      ctx.fillText(target.char, 0, 0);
      ctx.restore();
    }
  }, [compositionInput, previewDims, background]);

  const isTransparentChecker = background.mode === 'transparent';

  return (
    <section
      aria-label="Export artwork preview"
      className="flex flex-col gap-2.5 rounded-xl border border-[#242832] bg-[#0B0D12] p-3"
    >
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-semibold tracking-wide text-[#E4E7EE]">Completed Artwork</span>
        <span className="font-mono text-[#9BA3B4] tabular-nums">
          {widthPx} × {heightPx} ({formatAspectRatioLabel(widthPx, heightPx)})
        </span>
      </div>

      <div
        className="relative flex min-h-48 w-full items-center justify-center overflow-hidden rounded-lg border border-[#202530] p-3"
        style={
          isTransparentChecker
            ? {
                backgroundImage:
                  'linear-gradient(45deg, #171B24 25%, transparent 25%), linear-gradient(-45deg, #171B24 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #171B24 75%), linear-gradient(-45deg, transparent 75%, #171B24 75%)',
                backgroundSize: '16px 16px',
                backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
                backgroundColor: '#0E1118',
              }
            : { backgroundColor: '#07080B' }
        }
      >
        {compositionInput ? (
          <canvas
            ref={canvasRef}
            data-testid="export-artwork-preview-canvas"
            aria-label="Completed typographic portrait preview for export"
            className="max-h-64 max-w-full rounded object-contain shadow-lg"
            style={{ aspectRatio: `${previewDims.w} / ${previewDims.h}` }}
          />
        ) : (
          <div className="max-w-xs py-8 text-center">
            <p className="text-xs font-medium text-[#D2D6DF]">
              {isAnalyzing ? 'Portrait analysis running…' : 'No completed portrait yet'}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[#8E96A4]">
              {isAnalyzing
                ? 'Wait for the active worker generation to complete before exporting.'
                : 'Load a photograph and click Generate Portrait in the Studio to unlock all 6 export formats.'}
            </p>
          </div>
        )}
      </div>

      {compositionInput ? (
        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[#8E96A4]">
          <span>
            {compositionInput.composition.targets.length.toLocaleString('en-US')} glyphs ·{' '}
            {compositionInput.qualityTier} · {compositionInput.fontFamily}
          </span>
          <span>
            {compositionInput.composition.targets.length > MAX_PREVIEW_TARGETS
              ? `Preview shows top ${MAX_PREVIEW_TARGETS.toLocaleString('en-US')}; export renders 100%`
              : '100% settled at 6.50s'}
          </span>
        </div>
      ) : null}
    </section>
  );
}
