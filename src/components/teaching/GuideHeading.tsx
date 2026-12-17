const control = 'inline-flex min-h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2.5 text-[13px] focus-visible:outline-2 disabled:opacity-50 [@media(pointer:coarse)]:min-h-11';
export const secondary = control + ' text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]';
export const primary = control + ' bg-[var(--dcc-text)] font-medium text-[var(--dcc-canvas)] hover:opacity-90';

export function GuideHeading({ label, title }: { label: string; title: string }) {
  return (
    <header className="flex min-w-0 items-center gap-2 pr-7">
      <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--dcc-canvas)] px-2 py-0.5 text-xs font-medium">{label}</span>
      <h2 id="dcc-onboarding-title" className="min-w-0 truncate text-sm font-semibold">{title}</h2>
    </header>
  );
}
