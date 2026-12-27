import type { ReactNode } from 'react';

export interface PanelSectionProps {
  readonly title: string;
  readonly badge?: string | undefined;
  readonly description?: string | undefined;
  readonly children: ReactNode;
}

export function PanelSection({ title, badge, description, children }: PanelSectionProps) {
  return (
    <section className="border-b border-[#242832] px-4 py-4 last:border-b-0">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold tracking-[0.14em] text-[#A0A5B0] uppercase">
          {title}
        </h2>
        {badge ? (
          <span className="rounded border border-[#242832] bg-[#12151C] px-1.5 py-0.5 text-[10px] font-medium text-[#A0A5B0]">
            {badge}
          </span>
        ) : null}
      </div>
      {description ? (
        <p className="mb-3 text-xs leading-relaxed text-[#8E96A4]">{description}</p>
      ) : null}
      <div className="space-y-3">{children}</div>
    </section>
  );
}
