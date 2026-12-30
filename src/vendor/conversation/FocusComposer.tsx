// Copyright (c) 2026 Long Hao. MIT. Extracted from HybridComposer in
// dcc-mcp/dcc-mcp-desktop@ec6796699ce98a121c0c20948356b16e0194ece6.
import { AgentComposerFooter } from '@auroraview/agent-ui/composer-controls';
import type { CSSProperties, ReactNode } from 'react';

export interface FocusComposerProps {
  children: ReactNode;
  context?: ReactNode;
  mascot?: ReactNode;
  layered?: boolean;
  disabled?: boolean;
  boxStyle?: CSSProperties;
  boxClassName?: string;
  className?: string;
}

const boxClasses = 'dcc-composer-box relative flex flex-col border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 pb-2.5 pt-3 transition-colors focus-within:border-[var(--dcc-focus-border)] sm:px-4';

/** Keep the editor mounted across layout changes. The host owns the form, controls and disabled behavior. */
export function FocusComposer({
  children, context, mascot, layered = true, disabled, boxStyle, boxClassName, className,
}: FocusComposerProps) {
  const hasContext = context != null && typeof context !== 'boolean';
  return (
    <div className={['dc-focus-composer', layered && 'dcc-composer-stack', className].filter(Boolean).join(' ')}
      data-context={hasContext || undefined}>
      {mascot}
      {context}
      <div className={boxClassName ? boxClasses + ' ' + boxClassName : boxClasses}
        data-dcc-slot="composer" data-disabled={disabled || undefined} style={boxStyle}>
        {children}
      </div>
    </div>
  );
}

const toolbarClasses = {
  root: 'dcc-composer-toolbar mt-2 flex min-w-0 items-center justify-between gap-1.5 select-none',
  controls: 'dcc-composer-leading flex min-w-0 flex-1 items-center gap-1 overflow-visible',
  actions: 'dcc-composer-actions flex shrink-0 items-center gap-1',
};

export function FocusToolbar({ leading, children }: { leading: ReactNode; children: ReactNode }) {
  return (
    <AgentComposerFooter classes={toolbarClasses} controls={leading}>
      {children}
    </AgentComposerFooter>
  );
}
