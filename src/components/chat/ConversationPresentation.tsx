import { useTranslation } from 'react-i18next';
import { ChevronDown, CircleCheck, CircleX, GitCompareArrows, Terminal, Wrench } from 'lucide-react';
import type { ConversationMode, PublicActivity } from './conversationMode';

export function ConversationModeSelect({mode, onChange}: {mode: ConversationMode; onChange: (mode: ConversationMode) => void}) {
  const {t} = useTranslation();
  return <label className="relative inline-flex shrink-0 items-center text-[12px] text-[var(--dcc-secondary)]">
    <span className="sr-only">{t('conversation.view')}</span>
    <select data-testid="conversation-mode" value={mode} onChange={e => onChange(e.currentTarget.value === 'coding' ? 'coding' : 'simple')}
      className="h-8 cursor-pointer appearance-none rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] pl-2.5 pr-6 text-[var(--dcc-text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)]">
      <option value="simple">{t('conversation.simple')}</option><option value="coding">{t('conversation.coding')}</option>
    </select>
    <ChevronDown size={11} aria-hidden="true" className="pointer-events-none absolute right-2" />
  </label>;
}

export function ConversationProgress({mode, active, hasAnswer, rows}: {mode: ConversationMode; active: boolean; hasAnswer: boolean; rows: PublicActivity[]}) {
  const {t} = useTranslation();
  const pending = active && <div role="status" data-testid={mode === 'simple' ? 'simple-progress' : 'coding-progress'}
    className="inline-flex items-center gap-2 px-1 py-0.5 text-[12px] text-[var(--dcc-muted)]">
    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current motion-safe:animate-pulse" />
    {t(hasAnswer ? 'conversation.streaming' : 'conversation.waiting')}
  </div>;
  if (mode === 'simple' || !rows.length) return pending || null;
  return <>
    {pending}
    <section data-testid="public-activity" aria-label={t('conversation.timeline')} className="space-y-1 border-l border-[var(--dcc-divider)] pl-3">
      <h3 className="text-[11px] font-semibold text-[var(--dcc-muted)]">{t('conversation.timeline')}</h3>
      <ol className="m-0 list-none space-y-1 p-0">
        {rows.map(row => {
          const Icon = row.status === 'failed' ? CircleX : row.kind === 'diff' ? GitCompareArrows : row.kind === 'command' ? Terminal : row.kind === 'tool' ? Wrench : CircleCheck;
          const detail = row.kind === 'provider' ? row.provider : row.kind === 'command' ? row.program : undefined;
          return <li key={row.key} className="flex flex-wrap items-baseline gap-x-2 text-[12px] text-[var(--dcc-secondary)]">
            <span className="inline-flex items-center gap-1.5"><Icon size={12} aria-hidden="true" />{t(`conversation.${row.kind}`)}</span>
            {detail && <code>{detail}</code>}
            {row.kind === 'command' && row.exitCode !== undefined && <code>{t('conversation.exit',{code:row.exitCode})}</code>}
            {row.kind === 'diff' && row.added !== undefined && row.removed !== undefined && <code>+{row.added} / −{row.removed}</code>}
            <span className="text-[var(--dcc-muted)]">{t(`conversation.${row.status}`)}</span>
          </li>;
        })}
      </ol>
    </section>
  </>;
}
