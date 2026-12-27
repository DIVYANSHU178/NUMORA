import { useStudioSettings } from '../../hooks/useStudioSettings';
import type { MobileStudioTab } from '../../state/studioConfig';
import { PortraitCanvas } from '../canvas/PortraitCanvas';
import { BottomTimeline } from './BottomTimeline';
import { LeftPanel } from './LeftPanel';
import { RightPanel } from './RightPanel';
import { TopToolbar } from './TopToolbar';

const MOBILE_TABS: readonly { readonly id: MobileStudioTab; readonly label: string }[] = [
  { id: 'canvas', label: 'Canvas' },
  { id: 'source', label: 'Source & Crop' },
  { id: 'controls', label: 'Typography & Settings' },
];

export interface StudioLayoutProps {
  readonly inert?: boolean | undefined;
}

export function StudioLayout({ inert = false }: StudioLayoutProps) {
  const { state, dispatch } = useStudioSettings();
  const { isLeftPanelOpenDesktop, isRightPanelOpenDesktop, activeMobileTab } = state.ui;

  return (
    <div
      inert={inert || undefined}
      aria-hidden={inert || undefined}
      className="flex min-h-dvh w-full flex-col overflow-x-hidden bg-[#07080B] text-[#F1F2F4] lg:h-dvh lg:overflow-hidden"
    >
      <TopToolbar />

      {/* Tablet / Mobile Studio Section Switcher (< 1024px) */}
      <nav
        aria-label="Mobile studio panels"
        className="grid grid-cols-3 border-b border-[#242832] bg-[#0B0D12] p-1 lg:hidden"
      >
        {MOBILE_TABS.map((tab) => {
          const active = activeMobileTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={active}
              onClick={() => dispatch({ type: 'SET_MOBILE_TAB', tab: tab.id })}
              className={[
                'rounded-md py-1.5 text-center text-[11px] font-medium transition-colors',
                'focus-visible:outline-2 focus-visible:outline-[#7C6AF6]',
                active
                  ? 'bg-[#171B24] text-[#F1F2F4] ring-1 ring-[#7C6AF6]/60'
                  : 'text-[#A0A5B0] hover:text-[#F1F2F4]',
              ].join(' ')}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* Main 3-column desktop workspace / tabbed responsive tablet & mobile workspace */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div
          className={[
            'min-h-0 shrink-0',
            activeMobileTab === 'source' ? 'block flex-1 lg:flex-none' : 'hidden',
            isLeftPanelOpenDesktop ? 'lg:block' : 'lg:hidden',
          ].join(' ')}
        >
          <LeftPanel />
        </div>

        <div
          className={[
            'min-w-0 flex-1 flex-col',
            activeMobileTab === 'canvas' ? 'flex' : 'hidden lg:flex',
          ].join(' ')}
        >
          <PortraitCanvas />
        </div>

        <div
          className={[
            'min-h-0 shrink-0',
            activeMobileTab === 'controls' ? 'block flex-1 lg:flex-none' : 'hidden',
            isRightPanelOpenDesktop ? 'lg:block' : 'lg:hidden',
          ].join(' ')}
        >
          <RightPanel />
        </div>
      </div>

      <BottomTimeline />
    </div>
  );
}
