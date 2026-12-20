import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openExternalUrl } from '../../api/workbenchCommands';
import { AGENT_PLATFORM_CATALOG } from '../../config/platformDownloads';
import { useAssistantReadiness } from '../../lib/useAssistantReadiness';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useGuidanceStore } from '../../stores/useGuidanceStore';

const action = 'min-h-11 whitespace-nowrap shrink-0 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-sm hover:bg-[var(--dcc-hover)] focus-visible:outline-2 disabled:opacity-60';

export function AssistantSetup() {
  const { t } = useTranslation();
  const { recommendation, choices, status, hasLocal, checking, failed, refresh } = useAssistantReadiness(true);
  const select = useWorkbenchStore(s => s.setLeadAgent);
  const preferred = useWorkbenchStore(s => s.preferredAssistantId);
  const [selecting, setSelecting] = useState(false);
  const [error, setError] = useState(false);
  const [setupOpen, setSetupOpen] = useState(
    () => !hasLocal && !checking && !choices.length,
  );

  useEffect(() => {
    if (!hasLocal && !checking && !choices.length) setSetupOpen(true);
  }, [checking, choices.length, hasLocal]);
  const choose = async (id: string) => {
    if (selecting) return;
    setSelecting(true);
    setError(false);
    try {
      await select(id);
      useGuidanceStore.getState().markChecklistFlag('choseAssistant');
    } catch {
      setError(true);
    } finally {
      setSelecting(false);
    }
  };
  const settings = (tab: 'accounts' | 'mcp') => {
    const guide = useGuidanceStore.getState();
    guide.closeWizard();
    guide.requestSettingsTab(tab);
    useWorkbenchStore.getState().setRailView('settings');
  };
  const ordered = choices.slice().sort((a, b) =>
    Number(b === recommendation) - Number(a === recommendation));
  const note = error ? 'choiceFailed' : checking ? 'checking' : failed ? 'offline'
    : hasLocal ? 'choose' : choices.length ? 'remote' : 'empty';

  return (
    <div className="space-y-3" data-testid="assistant-setup">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="min-w-0 flex-1 text-sm leading-5 text-[var(--dcc-secondary)]">
          {t(`guidance.assistant.${note}`)}
        </p>
        <button type="button" className={action} disabled={checking || selecting}
          onClick={() => { setError(false); refresh(); }}>
          {t('guidance.common.refresh')}
        </button>
      </div>
      {ordered.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {ordered.map(choice => (
            <button key={choice.agent.id} type="button" disabled={selecting}
              aria-pressed={preferred === choice.agent.id}
              onClick={() => void choose(choice.agent.id)}
              className={`${action} flex min-w-0 items-center justify-between gap-2 aria-pressed:border-[var(--dcc-connected)]`}>
              <span className="min-w-0 truncate">{choice.agent.name || choice.agent.id}</span>
              <span className="shrink-0 text-[var(--dcc-secondary)]">
                {t(`guidance.assistant.${preferred === choice.agent.id ? 'selected' :
                  choice === recommendation ? 'recommended' : choice.local ? 'local' : 'service'}`)}
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button className={action} type="button" onClick={() => settings('accounts')}>
          {t('guidance.assistant.accounts')}
        </button>
        {!hasLocal && <button className={action} type="button" onClick={() => settings('mcp')}>
          {t('guidance.assistant.magpie')}
        </button>}
      </div>
      <details
        open={setupOpen}
        onToggle={(event) => setSetupOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer py-2 text-sm text-[var(--dcc-link)]">
          {t('guidance.assistant.setup')}
        </summary>
        {setupOpen && (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              {AGENT_PLATFORM_CATALOG.filter(p => p.id !== 'cuemesh').map(p => {
                const state = status(p.id);
                return (
                  <div key={p.id} className="flex min-w-0 items-center justify-between gap-2 rounded-[8px] bg-[var(--dcc-canvas)] px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <div className="truncate">{p.name}</div>
                      <div className="text-[var(--dcc-muted)]">{t(`guidance.assistant.${state}`)}</div>
                    </div>
                    {state === 'missing' && (
                      <button type="button" className="min-h-11 shrink-0 text-[var(--dcc-link)]"
                        onClick={() => void openExternalUrl(p.downloadUrl).catch(() => setError(true))}>
                        {t('guidance.common.officialDownload')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-sm leading-5 text-[var(--dcc-secondary)]">{t('guidance.assistant.vx')}</p>
            <code className="block select-text rounded-[8px] bg-[var(--dcc-canvas)] p-3 text-sm">vx install codex</code>
          </>
        )}
      </details>
    </div>
  );
}
