import { GenerationSettings } from '../settings/GenerationSettings';
import { TypographyPanel } from '../typography/TypographyPanel';

export function RightPanel() {
  return (
    <aside
      aria-label="Typography and portrait generation settings"
      style={{ contain: 'layout style' }}
      className="studio-scrollbar h-full w-full overflow-y-auto border-[#242832] bg-[#0D0F14] lg:w-[284px] lg:border-l xl:w-[320px]"
    >
      <TypographyPanel />
      <GenerationSettings />
    </aside>
  );
}
