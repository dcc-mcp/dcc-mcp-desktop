// Controlled presentation extracted from the Desktop personal assistant.
// Copyright (c) 2026 Long Hao, MIT. No runtime, host globals or credentials.
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode, type Ref } from 'react';
import { Box, ChevronDown, Lightbulb, ScanSearch } from 'lucide-react';
import { ApprovalCheckIcon, PlanStepsIcon } from '@auroraview/icons/ui';

export interface FocusChatProps {
  children: ReactNode;
  composer: ReactNode;
  shortcuts?: ReactNode;
  backdrop?: ReactNode;
  afterThread?: ReactNode;
  chatTextSize?: string | number;
}

/** Keep one thread and editor mounted while switching between home and a conversation. */
export function FocusChat({children, composer, shortcuts, backdrop, afterThread, chatTextSize}: FocusChatProps) {
  return <div className="dcc-chat-body contents" data-chat-text-size={chatTextSize}>
    {backdrop}
    <div className="dcc-transcript relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {children}
    </div>
    {afterThread}
    {composer}
    {shortcuts}
  </div>;
}

type IdentityProps = Omit<ComponentPropsWithoutRef<'button'>, 'title' | 'type'> & {title: string; testId?: string};
export const FocusIdentity = forwardRef<HTMLButtonElement, IdentityProps>(function FocusIdentity(
  {title, children, className, testId, ...handlers}, ref,
) {
  const base = 'dcc-focus-identity flex h-9 min-w-0 max-w-full items-center gap-2 whitespace-nowrap rounded-lg px-2 text-sm font-medium hover:bg-[var(--dcc-hover)] aria-expanded:bg-[var(--dcc-active)] focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus)]';
  return <button type="button" {...handlers} ref={ref} title={title} data-testid={testId}
    className={className ? base + ' ' + className : base}>
    {children}
    <span className="min-w-0 flex-1 truncate">{title}</span>
    <ChevronDown size={14} aria-hidden className={`shrink-0 text-[var(--dcc-muted)] motion-safe:transition-transform ${handlers['aria-expanded'] ? 'rotate-180' : ''}`} />
  </button>;
});

const icons = {
  reference: <Box size={16} aria-hidden />,
  inspect: <ScanSearch size={16} aria-hidden />,
  plan: <PlanStepsIcon size={16} decorative />,
  review: <ApprovalCheckIcon size={16} decorative />,
};
export type FocusShortcut = keyof typeof icons;
export interface FocusAction {
  id: FocusShortcut;
  label: string;
  disabled?: boolean;
  onChoose: () => void;
}
export interface Inspiration {
  button: Ref<HTMLButtonElement>;
  label: string;
  title: string;
  regionId: string;
  expanded: boolean;
  onToggle: () => void;
}

/** The caller owns prompt templates, grant checks, and available actions. */
export function FocusShortcuts({label, actions, inspiration}: {
  label: string; actions: readonly FocusAction[]; inspiration?: Inspiration;
}) {
  if (!actions.length && !inspiration) return null;
  return <section aria-label={label} className="dcc-home-shortcuts">
    {actions.map(action => {
      return <button key={action.id} type="button" data-home-shortcut={action.id}
        onClick={action.onChoose} disabled={action.disabled} title={action.label} aria-label={action.label}>
        {icons[action.id]}
        <span className="min-w-0 truncate">{action.label}</span>
      </button>;
    })}
    {inspiration && <button ref={inspiration.button} type="button" data-testid="home-inspiration"
      aria-expanded={inspiration.expanded} aria-controls={inspiration.regionId} aria-label={inspiration.label}
      title={inspiration.title} onClick={inspiration.onToggle}>
      <Lightbulb aria-hidden size={16} />
      <span className="min-w-0 truncate">{inspiration.label}</span>
      <ChevronDown aria-hidden size={13} />
    </button>}
  </section>;
}
