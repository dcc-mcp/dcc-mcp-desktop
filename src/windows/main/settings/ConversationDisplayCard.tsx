import { Check, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AgentActivityDots } from '@auroraview/agent-ui/streaming-cards';
import { ActivityTraceDisclosure } from '../../../components/chat/ActivityTraceDisclosure';
import { conversationDisplayModes, type ReasoningDisplayMode } from '../../../types/ecosystem';
import type { ExecutionStep } from '../../../types/workbench';

export function ConversationDisplayCard({
  mode,
  onChange,
}: {
  mode: ReasoningDisplayMode;
  onChange: (next: ReasoningDisplayMode) => void;
}) {
  const { t } = useTranslation();
  const example: ExecutionStep[] = [
    { id: 'progress', kind: 'summary', status: 'done', text: t('chat.display.example') },
    { id: 'check', text: 'git status', toolName: 'exec_command', status: 'done',
      command: { exitCode: 0 } },
    { id: 'test', text: 'cargo test', toolName: 'exec_command', status: 'done',
      command: { exitCode: 0 } },
  ];
  return (
    <section className="min-w-0 space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <h2 className="flex items-center gap-2 text-[14px] font-semibold text-[var(--dcc-text)]">
        <Sparkles size={15} aria-hidden className="shrink-0 text-[var(--dcc-secondary)]" />
        {t('chat.display.title')}
      </h2>
      <div role="group" aria-label={t('chat.display.title')}
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-2">
        {conversationDisplayModes.map(id => (
          <button
            key={id} type="button" data-testid={`reasoning-mode-${id}`}
            aria-pressed={mode === id} onClick={() => onChange(id)}
            className="min-w-0 space-y-1 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3 text-left hover:bg-[var(--dcc-hover)] focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus)] aria-pressed:border-[var(--dcc-border-strong)] aria-pressed:bg-[var(--dcc-active)]"
          >
            <span className="flex items-center gap-2 text-[13px] font-medium text-[var(--dcc-text)]">
              <span className="min-w-0 flex-1 truncate">{t(`chat.display.${id}.name`)}</span>
              {mode === id && <Check aria-hidden size={16} className="shrink-0" />}
            </span>
            <span className="block text-[12px] leading-[1.5] text-[var(--dcc-secondary)]">{t(`chat.display.${id}.hint`)}</span>
          </button>
        ))}
      </div>
      <div data-testid="activity-style-preview" className="min-w-0 rounded-[12px] bg-[var(--dcc-canvas)] px-3 py-2">
        <p className="mb-1 text-[12px] text-[var(--dcc-muted)]">{t('chat.display.preview')}</p>
        {mode === 'hidden'
          ? <div className="inline-flex items-center gap-2 text-[12px] text-[var(--dcc-secondary)]">
              {t('chat.display.typing')}<AgentActivityDots variant="typing" />
            </div>
          : <ActivityTraceDisclosure key={mode} displayMode={mode} steps={example} streaming={false} />}
      </div>
      <p className="text-[12px] leading-[1.5] text-[var(--dcc-secondary)]">{t('chat.display.scope')}</p>
    </section>
  );
}
