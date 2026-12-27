import { ImageSourcePanel } from '../upload/ImageSourcePanel';
import { FaceDetectionPanel } from '../upload/FaceDetectionPanel';
import { FocusRegionPanel } from '../upload/FocusRegionPanel';
import { PanelSection } from '../ui/PanelSection';

export function LeftPanel() {
  return (
    <aside
      aria-label="Image source and project framing"
      style={{ contain: 'layout style' }}
      className="studio-scrollbar h-full w-full overflow-y-auto border-[#242832] bg-[#0D0F14] lg:w-[252px] lg:border-r xl:w-[288px]"
    >
      <ImageSourcePanel />

      <FaceDetectionPanel />

      <FocusRegionPanel />

      <PanelSection title="Local Studio Workflow" badge="Local Guide">
        <ol className="space-y-2 text-[11px] leading-relaxed text-[#A0A5B0]">
          <li>1. Load a local JPEG, PNG, or WebP photograph.</li>
          <li>2. Frame the portrait subject with optional aspect presets.</li>
          <li>3. Tune character sequence, spacing (&gt;= 1.00×), and tone on the right.</li>
        </ol>
      </PanelSection>
    </aside>
  );
}
