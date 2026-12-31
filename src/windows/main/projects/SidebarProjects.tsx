import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Check, ChevronDown, ChevronRight, Plus, RotateCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import {
  ProjectRegistryError, subscribeProjectRegistry, validProjectName,
  type ProjectReceipt, type ProjectRegistry, type ProjectScope,
} from '../../../api/projectRegistry';
import { AgentIconButton } from '@auroraview/agent-ui/surface-controls';
import { resolvePersonalSessionId, type WorkspaceModeId } from '../../../config/workspaceModes';
import type { ProjectAliasMap } from '../../../lib/projectAliases';
import { useExternalSessionsStore } from '../../../stores/useExternalSessionsStore';
import { captureDraftGuard, useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type { WorkbenchThread } from '../../../types/workbench';
import { projectAgents, projectGroups } from './projectGroups';
import { ProjectRow, projectIconClass, type ProjectRowAdapters } from './ProjectRow';
import { useProjectChat, type StartProjectChat } from './useProjectChat';
import { useProjectRegistry } from './useProjectRegistry';
import './sidebarProjects.css';

export { isProjectThread } from './projectGroups';

export interface SidebarProjectsProps extends ProjectRowAdapters {
  mode: WorkspaceModeId;
  registry: ProjectRegistry;
  onStart: StartProjectChat;
  threads?: readonly WorkbenchThread[];
  aliases?: ProjectAliasMap;
  query?: string;
  sortBy?: 'updated' | 'title';
  list?: boolean;
}

export function SidebarProjects(props: SidebarProjectsProps) {
  const { registry, mode } = props;
  const revision = useSyncExternalStore(subscribeProjectRegistry, registry.getConnectionRevision, registry.getConnectionRevision);
  const state = useWorkbenchStore(useShallow(s => ({
    agents: s.cuemeshAgents, lead: s.leadAgentId, active: s.activeAgentId, online: s.cuemeshOnline,
    roster: s.liveRosterRevision, phase: s.bootstrapPhase, threads: s.threads,
    activeThreadId: s.activeThreadId, home: s.railView === 'home',
  })));
  const external = useExternalSessionsStore(s => !!s.activeSession);
  const { owner, chat } = projectAgents(state.agents, mode, state.lead, state.active);
  const syncing = state.phase !== 'ready';
  const connected = !syncing && state.online && state.roster === revision;
  const leadId = connected ? owner?.id : undefined;
  const scope = useMemo(() => leadId ? { leadId, connectionRevision: revision } : null, [leadId, revision]);
  const stale = state.roster !== revision && (state.roster !== undefined || state.online);
  const unavailable = syncing ? 'loading' : !connected ? 'offline' : !leadId ? 'denied' : null;

  return (
    <ScopedProjects
      {...props}
      key={JSON.stringify([mode, revision, leadId, unavailable])}
      scope={scope}
      unavailable={unavailable}
      chat={chat}
      activeThreadId={state.activeThreadId}
      showSelection={state.home && !external}
      personalSessionId={resolvePersonalSessionId(state.threads, state.lead)}
      threads={stale ? [] : props.threads ?? state.threads}
    />
  );
}

interface ScopedProps extends SidebarProjectsProps {
  scope: ProjectScope | null;
  chat?: { id: string; name: string };
  activeThreadId: string | null;
  showSelection: boolean;
  personalSessionId: string;
  unavailable: 'loading' | 'offline' | 'denied' | null;
}

function ScopedProjects({
  mode, registry, scope, unavailable, chat, onStart, activeThreadId, showSelection,
  personalSessionId, threads, aliases, query, sortBy, list = true, ...rowAdapters
}: ScopedProps) {
  const { t, i18n } = useTranslation();
  const listId = useId();
  const section = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const focusProject = useRef(false);
  const [collapsed, setCollapsed] = useState(!list);
  const [name, setName] = useState<string | null>(null);
  const [formError, setFormError] = useState<'conflict' | 'invalidName' | null>(null);
  const [receipt, setReceipt] = useState<ProjectReceipt | null>(null);
  const directory = useProjectRegistry(registry, scope, chat?.id);
  const { projects, failure, loading, creating, canCreate } = directory;
  const { start, starting, failed } = useProjectChat({ mode, registry, scope, projects, agentId: chat?.id, onStart });
  const revealId = projects.find(project => project.id === receipt?.project.id)?.id;
  const groups = useMemo(() => {
    const all = projectGroups({
      projects, threads, activeThreadId, personalSessionId, aliases, query, sortBy, revealId,
      locale: i18n.language, legacyGrouping: mode === 'studio',
    });
    return list ? all : all.filter(group => group.project);
  }, [projects, threads, activeThreadId, personalSessionId, aliases, query, sortBy, revealId, i18n.language, mode, list]);

  useLayoutEffect(() => {
    setCollapsed(!list);
  }, [list]);

  useLayoutEffect(() => {
    setReceipt(null);
  }, [query]);

  useLayoutEffect(() => {
    if (!focusProject.current) return;
    focusProject.current = false;
    section.current?.querySelector<HTMLButtonElement>('[data-revealed] button')?.focus();
  }, [receipt]);

  const busy = creating || !!starting || loading;
  const valid = name !== null && validProjectName(name.trim());
  const invalid = !!name && !valid;
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  const title = t('sidebarProjects.title');
  const blocked = !canCreate || busy;
  const error = invalid ? 'invalidName' : formError;
  function status() {
    if (unavailable) return unavailable;
    if (failure === 'denied') return 'denied';
    if (failure) return directory.unconfirmed ? 'createFailed' : 'loadFailed';
    if (loading) return 'loading';
    if (creating) return 'creating';
    if (starting) return 'starting';
    if (failed) return 'startFailed';
    if (!canCreate) return 'readOnly';
    if (!groups.length && name === null) return query?.trim() ? 'noMatch' : 'empty';
    if (!chat && groups.some(group => group.project)) return 'chooseAgent';
    return null;
  }
  const notice = status();

  function cancel() {
    if (creating) return;
    setName(null);
    setFormError(null);
    section.current?.querySelector<HTMLButtonElement>('[data-project-add] button')?.focus();
  }

  async function submit() {
    if (!valid || blocked) return;
    const ownsDraft = captureDraftGuard(useWorkbenchStore.getState());
    setFormError(null);
    try {
      const result = await directory.create(name.trim());
      if (!result) return;
      focusProject.current = ownsDraft(useWorkbenchStore.getState());
      setName(null);
      setCollapsed(false);
      setReceipt(result);
    } catch (reason) {
      const code = reason instanceof ProjectRegistryError ? reason.code : undefined;
      if (code === 'invalidName' || code === 'conflict') setFormError(code);
      if (ownsDraft(useWorkbenchStore.getState())) input.current?.focus();
    }
  }

  return (
    <section ref={section} aria-label={title} data-testid="sidebar-projects" className="dcc-projects min-w-0">
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          className="dcc-sidebar-caption dcc-sidebar-action flex min-w-0 flex-1 items-center gap-1 whitespace-nowrap rounded-lg px-1 text-left font-medium"
          aria-expanded={!collapsed}
          aria-controls={listId}
          title={title}
          onClick={() => setCollapsed(value => !value)}
        >
          <Chevron aria-hidden size={13} className="shrink-0" />
          <span className="min-w-0 truncate">{title}</span>
          <span className="dcc-project-count shrink-0 font-mono-tabular">{groups.length}</span>
        </button>
        <span data-project-add className="shrink-0">
          <AgentIconButton
            label={t('sidebarProjects.add')}
            disabled={blocked}
            active={name !== null} aria-pressed={name !== null}
            className={projectIconClass}
            onClick={() => {
              setCollapsed(false);
              setReceipt(null);
              if (name === null) setName('');
              else input.current?.focus();
            }}
          >
            <Plus aria-hidden size={16} />
          </AgentIconButton>
        </span>
      </div>
      <div hidden={collapsed} id={listId} className="min-w-0">
        {name !== null && (
          <form
            className="dcc-project-editor min-w-0"
            aria-label={t('sidebarProjects.add')}
            onSubmit={event => { event.preventDefault(); void submit(); }}
          >
            <input
              autoFocus
              ref={input}
              value={name}
              autoComplete="off"
              readOnly={creating}
              placeholder={t('sidebarProjects.name')}
              aria-label={t('sidebarProjects.name')}
              aria-invalid={!!error}
              aria-describedby={error ? listId + '-error' : undefined}
              className="dcc-sidebar-item dcc-sidebar-action dcc-project-input min-w-0"
              onChange={event => { setName(event.target.value); setFormError(null); }}
              onKeyDown={event => {
                event.stopPropagation();
                if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void submit();
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancel();
                }
              }}
            />
            <AgentIconButton
              label={t('sidebarProjects.confirm')} className={projectIconClass} disabled={blocked || !valid}
              onClick={() => void submit()}
            >
              <Check aria-hidden size={15} />
            </AgentIconButton>
            <AgentIconButton
              label={t('sidebarProjects.cancel')} className={projectIconClass} disabled={creating} onClick={cancel}
            >
              <X aria-hidden size={15} />
            </AgentIconButton>
            {error && (
              <div role="alert" id={listId + '-error'} className="dcc-project-note dcc-sidebar-caption">
                {t('sidebarProjects.' + error)}
              </div>
            )}
          </form>
        )}
        {notice && (
          <div
            className="dcc-project-note dcc-sidebar-caption flex min-w-0 items-center gap-1"
            role={failure || failed ? 'alert' : 'status'}
          >
            <span className="min-w-0 flex-1">{t('sidebarProjects.' + notice)}</span>
            {failure && (
              <AgentIconButton label={t('sidebarProjects.retry')} onClick={() => void directory.refresh()} className={projectIconClass}>
                <RotateCw aria-hidden size={14} />
              </AgentIconButton>
            )}
          </div>
        )}
        {receipt && revealId && !notice && (
          <div role="status" className="dcc-project-note dcc-sidebar-caption">
            {t(receipt.created ? 'sidebarProjects.created' : 'sidebarProjects.reused', { name: receipt.project.title })}
          </div>
        )}
        <ul className="min-w-0" aria-busy={busy}>
          {groups.map(group => (
            <ProjectRow
              {...rowAdapters}
              key={group.key}
              group={group}
              compact={!list}
              highlighted={!!revealId && group.project?.id === revealId}
              agentName={chat?.name || chat?.id}
              activeThreadId={showSelection ? activeThreadId : null}
              busy={busy || !!failure || !scope}
              start={() => {
                if (!group.project || busy || failure) return;
                setReceipt(null);
                void start(group.project);
              }}
            />
          ))}
        </ul>
      </div>
    </section>
  );
}
