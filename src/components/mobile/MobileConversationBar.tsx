import { useEffect, useId, useRef, useState } from 'react';
import { DockLeftIcon } from '@auroraview/icons/ui';
import { PanelRightOpen, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { resolveAgentDisplayName, useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { bucketThreadsByRecency, resolvePersonalSessionId } from '../../config/workspaceModes';
import { isProactiveThread } from '../../lib/autonomy';
import { isBusyActivity } from '../../lib/assistantExecution';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { AgentActivityDots } from '@auroraview/agent-ui/streaming-cards';
import { AssistantAvatar } from '../AssistantAvatar';
import { selectThreadActivity, useWorkbenchAppearance } from '../WorkbenchAvatar';

const target = 'grid h-11 w-11 shrink-0 place-items-center rounded-lg text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]';
const row = 'flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg px-3 text-left text-sm hover:bg-[var(--dcc-hover)]';

function MobileThreadDrawer({ id, close }: { id: string; close: () => void }) {
  const { t } = useTranslation();
  useOverlayOcclusion(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const workbench = useWorkbenchStore();
  const { threads, activeThreadId, leadAgentId, selectThread, createNewThread, setRailView,
    setGoalsPanelOpen } = workbench;
  const personal = resolvePersonalSessionId(threads, leadAgentId);
  const normalized = query.trim().toLowerCase();
  const groups = bucketThreadsByRecency(threads.filter(thread =>
    !thread.isDraft && !isProactiveThread(thread) && thread.title.toLowerCase().includes(normalized)),
    new Date(), personal);

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  function choose(threadId: string) {
    close();
    void selectThread(threadId);
  }

  return (
    <dialog id={id} ref={dialog} aria-label={t('conversationNav.heading')} onCancel={close}
      onClick={event => { if (event.target === event.currentTarget) close(); }}
      className="fixed inset-y-0 left-0 m-0 h-[100dvh] max-h-none w-[min(88vw,360px)] max-w-none bg-[var(--dcc-sidebar)] p-0 text-[var(--dcc-text)] backdrop:bg-black/40">
      <div className="flex h-full flex-col gap-1 px-2 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center justify-between pl-3">
          <strong>{t('conversationNav.heading')}</strong>
          <button type="button" aria-label={t('conversationNav.close')} className={target} onClick={close}><X size={18} /></button>
        </div>
        <input type="search" aria-label={t('conversationNav.filter')} placeholder={t('conversationNav.filter')} value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          className="mx-2 min-h-11 rounded-lg bg-[var(--dcc-card)] px-3 text-base" />
        <button type="button" className={row} onClick={() => { close(); void createNewThread(leadAgentId); }}>
          <Plus size={16} />{t('sidebar.newConversation')}
        </button>
        <button type="button" className={row} aria-current={activeThreadId === personal ? 'page' : undefined}
          onClick={() => choose(personal)}>{t('conversationNav.personal')}</button>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {groups.map(group => <section key={group.key}>
            <h3 className="px-3 py-1 text-xs text-[var(--dcc-muted)]">{t('conversationNav.' + group.key)}</h3>
            {group.threads.map(thread => {
              const phase = selectThreadActivity(workbench, thread);
              return <button key={thread.id} type="button" className={row} onClick={() => choose(thread.id)}
                aria-current={thread.id === activeThreadId ? 'page' : undefined}>
                <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                {phase === 'waiting' ? <span className="shrink-0">{t('personaStatus.waiting')}</span> : phase === 'failed' ? <span className="shrink-0">{t('personaStatus.failed')}</span> : thread.running && isBusyActivity(phase) &&
                  <AgentActivityDots variant="compact" label={t(`personaStatus.${phase}`)} />}
              </button>;
            })}
          </section>)}
          {normalized && !groups.length && <p className="p-3 text-sm">{t('conversationNav.noMatch')}</p>}
        </div>
        <nav className="flex shrink-0 flex-wrap border-t border-[var(--dcc-divider)]">
          <button type="button" className={row} onClick={() => { close(); setGoalsPanelOpen(true); }}>{t('conversationNav.goals')}</button>
          <button type="button" className={row} onClick={() => { close(); setRailView('memory'); }}>{t('conversationNav.memory')}</button>
          <button type="button" className={row} onClick={() => { close(); setRailView('automations'); }}>{t('conversationNav.scheduled')}</button>
        </nav>
      </div>
    </dialog>
  );
}

export function MobileConversationBar({ open, setOpen, onPreview }: {
  open: boolean;
  setOpen: (value: boolean) => void;
  onPreview: () => void;
}) {
  const { t } = useTranslation();
  const drawerId = useId();
  const { agent, lead, title, profileOpen, setProfile } = useWorkbenchStore(useShallow(state => {
    const thread = state.threads.find(item => item.id === state.activeThreadId);
    const personal = resolvePersonalSessionId(state.threads, state.leadAgentId);
    return {
      agent: thread?.agentId || state.activeAgentId || state.leadAgentId,
      lead: state.leadAgentId,
      title: thread && thread.id !== personal ? thread.title : resolveAgentDisplayName(state),
      profileOpen: state.agentProfileOpen,
      setProfile: state.setAgentProfileOpen,
    };
  }));
  const appearance = useWorkbenchAppearance(agent);
  return (
    <header className="flex shrink-0 items-center gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-1 pt-[env(safe-area-inset-top)]">
      <button type="button" className={target} aria-label={t('conversationNav.open')} aria-expanded={open} aria-controls={open ? drawerId : undefined}
        onClick={() => { setProfile(false); setOpen(true); }}><DockLeftIcon decorative size={18} /></button>
      <button type="button" className="flex min-h-12 min-w-0 flex-1 items-center gap-2 text-left"
        aria-expanded={profileOpen} onClick={() => setProfile(!profileOpen)}>
        <AssistantAvatar {...appearance} animate={agent === lead && !open} size={36} />
        <span className="flex min-w-0 flex-col">
          <strong className="truncate text-sm">{title}</strong>
          <span role="status" className="truncate text-xs text-[var(--dcc-secondary)]">{t('personaStatus.' + appearance.state)}</span>
        </span>
      </button>
      <button type="button" aria-label={t('conversationNav.preview')} className={target} onClick={onPreview}><PanelRightOpen size={18} /></button>
      {open && <MobileThreadDrawer id={drawerId} close={() => setOpen(false)} />}
    </header>
  );
}
