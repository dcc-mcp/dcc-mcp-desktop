import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openExternalUrl } from '../../api/workbenchCommands';
import { AGENT_PLATFORM_CATALOG } from '../../config/platformDownloads';
import { installToolId } from '../../lib/agentInstallViewModel';
import type { AgentPlatformId } from '../../types/guidance';
import type { useAssistantReadiness } from '../../lib/useAssistantReadiness';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { agentInstallCopy } from './agentInstallCopy';

const action = 'min-h-11 min-w-0 whitespace-nowrap shrink-0 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-sm hover:bg-[var(--dcc-hover)] focus-visible:outline-2 disabled:opacity-60';

type Readiness = ReturnType<typeof useAssistantReadiness>;

export function AssistantVerification({ id, readiness }: { id: string; readiness: Readiness }) {
  const { t, i18n } = useTranslation();
  const copy = agentInstallCopy(i18n.language);
  if (readiness.checking) return <p>{t('guidance.install.status.checking')}</p>;
  if (readiness.failed) return <p>{t('guidance.assistant.offline')}</p>;
  const local = readiness.choices.some(choice => choice.local && installToolId(choice.platform) === id);
  if (local) return <p>{copy.chatReady}</p>;
  const platform = AGENT_PLATFORM_CATALOG.find(item => installToolId(item.id) === id);
  const state = platform && readiness.status(platform.id);
  // A remote connection on the same platform cannot verify the local tool.
  if (!state || state === 'missing' || state === 'available') return <p>{copy.chatUnverified}</p>;
  return <p>{t(`guidance.assistant.${state}`)}</p>;
}

export function AssistantSetup({ canSuggestInstall, readiness }: {
  canSuggestInstall: (id: string) => boolean;
  readiness: Readiness;
}) {
  const { t, i18n } = useTranslation();
  const copy = agentInstallCopy(i18n.language);
  const { recommendation, choices, status, hasLocal, checking, failed, refresh } = readiness;
  const select = useWorkbenchStore(s => s.setLeadAgent);
  const preferred = useWorkbenchStore(s => s.preferredAssistantId);
  const [selecting, setSelecting] = useState(false);
  const [error, setError] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);

  // Discovery can suppress duplicate installation advice, never admit a chat choice.
  const connectionStatus = (id: AgentPlatformId) => {
    const state = status(id);
    if (state !== 'missing') return state;
    // The connection catalogue groups WorkBuddy and CodeBuddy in one row.
    if (checking || failed || !canSuggestInstall(id) || (id === 'workbuddy' && !canSuggestInstall('codebuddy'))) {
      return 'unverified';
    }
    return state;
  };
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
  const settings = () => {
    const guide = useGuidanceStore.getState();
    guide.closeWizard();
    guide.requestSettingsTab('mcp');
    useWorkbenchStore.getState().setRailView('settings');
  };
  const ordered = choices.slice().sort((a, b) =>
    Number(b === recommendation) - Number(a === recommendation));
  const note = error ? 'choiceFailed' : checking ? 'checking' : failed ? 'offline'
    : hasLocal ? 'choose' : choices.length ? 'remote' : 'empty';

  return (
    <div className="space-y-2" data-testid="assistant-setup">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="min-w-0 flex-[1_1_200px] text-sm leading-5 text-[var(--dcc-secondary)]">
          {note === 'empty' ? copy.noChat : t(`guidance.assistant.${note}`)}
        </p>
        <button type="button" className={action} disabled={checking || selecting}
          onClick={() => { setError(false); refresh(); }}>
          {t('guidance.common.refresh')}
        </button>
        <button className={`${action} max-w-full truncate`} type="button" onClick={settings}>
          {t('guidance.assistant.magpie')}
        </button>
      </div>
      {ordered.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {ordered.map(choice => (
            <button key={choice.agent.id} type="button" disabled={selecting}
              aria-pressed={preferred === choice.agent.id}
              onClick={() => void choose(choice.agent.id)}
              className={`${action} flex min-w-0 items-center justify-between gap-2 aria-pressed:border-[var(--dcc-connected)]`}>
              <span className="min-w-0 truncate">
                {choice.platform === 'antigravity' && (!choice.agent.name || /^(?:agy|antigravity)$/i.test(choice.agent.name))
                  ? 'Google Antigravity' : choice.agent.name || choice.agent.id}
              </span>
              <span className="shrink-0 text-[var(--dcc-secondary)]">
                {t(`guidance.assistant.${preferred === choice.agent.id ? 'selected' :
                  choice === recommendation ? 'recommended' : choice.local ? 'local' : 'service'}`)}
              </span>
            </button>
          ))}
        </div>
      )}
      <details
        open={setupOpen}
        onToggle={(event) => setSetupOpen(event.currentTarget.open)}
      >
        <summary className="min-h-11 cursor-pointer py-3 text-sm text-[var(--dcc-link)]">
          {copy.connections}
        </summary>
        {setupOpen && (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              {AGENT_PLATFORM_CATALOG.filter(p => p.id !== 'cuemesh').map(p => {
                const state = connectionStatus(p.id);
                return (
                  <div key={p.id} className="flex min-w-0 items-center justify-between gap-2 rounded-[8px] bg-[var(--dcc-canvas)] px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <div className="truncate">{p.id === 'antigravity' ? 'Google Antigravity' : p.name}</div>
                      <div className="text-[var(--dcc-muted)]">
                        {state === 'unverified' ? copy.unverified : t(`guidance.assistant.${state}`)}
                      </div>
                    </div>
                    {state === 'missing' && (
                      <button type="button" className="min-h-11 shrink-0 whitespace-nowrap text-[var(--dcc-link)]"
                        onClick={() => void openExternalUrl(p.downloadUrl).catch(() => setError(true))}>
                        {t('guidance.common.officialDownload')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {connectionStatus('codex') === 'missing' && (
              <>
                <p className="mt-2 text-sm leading-5 text-[var(--dcc-secondary)]">{t('guidance.assistant.vx')}</p>
                <code className="block select-text rounded-[8px] bg-[var(--dcc-canvas)] p-3 text-sm">vx install codex</code>
              </>
            )}
          </>
        )}
      </details>
    </div>
  );
}
