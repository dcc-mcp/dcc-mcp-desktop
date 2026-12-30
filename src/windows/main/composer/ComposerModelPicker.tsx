import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { cuemeshClient } from '../../../api/cuemeshClient';
import type { EngineOptions } from '../../../api/engineOptions';
import {
  confirmedChoice, engineOwner, ownerKey, useEngineSelections, type EngineOwner, type EngineSelection,
} from '../../../stores/engineSelection';
import { EngineConfirmation } from './EngineConfirmation';
import { EffortSlider } from '../../../components/chat/EffortSlider';
import { SwitchPrompt } from './SwitchPrompt';
import { useTranslation } from 'react-i18next';
import { Check, Search, Settings2, X } from 'lucide-react';
import { AssistantAvatar } from '../../../components/AssistantAvatar';
import { ExternalSourceIcon } from '../../../components/ExternalSourceIcon';
import { ModelProviderLogo } from '../../../components/ModelProviderLogo';
import { BUILT_IN_RUNTIME_OPTIONS, resolveRuntimeStatus } from '../../../lib/runtimeCatalog';
import { findDetectedAgent, hasLocalProgram } from '../../../lib/agentInstallViewModel';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { currentChoice, nextChoiceOwner, nextChoiceScope, nextChoices, stageChoice } from '../../../stores/nextSessionChoice';
import type { ModelOptionItem, RuntimeAvailabilityStatus } from '../../../types/workbench';
import { modelChoices } from './modelChoices';
import {
  conversationTarget, needsBoundRuntime, openRuntimeConversation, pairedAgentId, resumableThread, runtimeBusy, runtimePeer,
} from './runtimeConversation';
import { runtimeAgentIds } from './runtimeDiscovery';
import { useRuntimeRefresh } from './useRuntimeRefresh';
import './modelPicker.css';

interface ModelPickerProps {
  engine: string;
  agentId: string;
  agentName: string;
  selected: string;
  live: boolean;
  disabled: (id: string) => boolean;
  onSelect: (id: string) => void;
  onClose: () => void;
}

interface RuntimeTab {
  id: string;
  label: string;
  status: RuntimeAvailabilityStatus;
  local?: boolean;
}

function useRuntimeTabs(engine: string, live: boolean) {
  const { t } = useTranslation();
  const { cuemeshRuntimeDiscovery, cuemeshRuntimes, detectedAgents, cuemeshAgents } = useWorkbenchStore();
  const list: RuntimeTab[] = BUILT_IN_RUNTIME_OPTIONS.map(option => {
    const detected = findDetectedAgent(detectedAgents, option.id);
    const agent = runtimeAgentIds(option.id).map(id => cuemeshAgents.find(row => row.id === id)).find(Boolean);
    const { status } = resolveRuntimeStatus(option, {
      agent,
      runtime: cuemeshRuntimes.find(item => item.agent_id === (agent?.id ?? option.agentId)),
      discovery: cuemeshRuntimeDiscovery.find(item => option.detectionIds.includes(item.id)),
      detected,
    });
    return { id: option.id, label: option.id === 'antigravity' ? 'Antigravity' : option.shortLabel,
      status, local: hasLocalProgram(detected) };
  });
  const current = list.find(item => item.id === engine);
  if (!current) list.unshift({ id: engine, label: t('runtimePicker.current'), status: 'unknown' });
  return live ? list.filter(item => item.id === engine) : list;
}

function arrowNavigation(event: KeyboardEvent<HTMLElement>, selector: string, select: boolean) {
  const previous = event.key === 'ArrowUp';
  if (!previous && event.key !== 'ArrowDown') return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(selector));
  if (!rows.length) return;
  event.preventDefault();
  const i = rows.indexOf(event.target as HTMLButtonElement);
  const next = i < 0 ? (previous ? rows.length - 1 : 0) : (i + (previous ? -1 : 1) + rows.length) % rows.length;
  rows[next].focus();
  if (select) rows[next].click();
}

export function ComposerModelPicker({ engine, agentId, agentName, selected, live, disabled, onSelect, onClose }: ModelPickerProps) {
  const { t } = useTranslation();
  const { modelCatalog, cuemeshAgents, leadAgentId, bootstrapPhase, setCustomizeSection, setRailView,
    runtimeChangePending, pendingModelWrite } = useWorkbenchStore();
  const tabs = useRuntimeTabs(engine, live);
  const threadId = useWorkbenchStore(state => state.activeThreadId);
  const thread = useWorkbenchStore(state => state.threads.find(item => item.id === threadId));
  const online = useWorkbenchStore(state => state.cuemeshOnline);
  const connection = cuemeshClient.getConnectionRevision();
  const owner = engineOwner(thread, agentId, connection);
  const key = ownerKey(owner);
  const plan = useEngineSelections(state => state.plans.get(key));
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<EngineOptions | null>(null);
  const [candidate, setCandidate] = useState<EngineSelection | null>(null);
  const [switching, setSwitching] = useState(false);
  const [switchFailed, setSwitchFailed] = useState(false);
  const [modelCandidate, setModelCandidate] = useState<(ModelOptionItem & { afterRun?: string }) | null>(null);
  const [retry, setRetry] = useState(0);
  const switchingRef = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [reading, setReading] = useState(online && !live);
  const [failure, setFailure] = useState(false);
  const session = owner.sessionId;
  useEffect(() => {
    setModelCandidate(null);
    setCandidate(null);
    setSwitchFailed(false);
    if (!online || live) {
      setReading(false);
      setCatalog(null);
      setFailure(false);
      return;
    }
    const controller = new AbortController();
    const active = () => !controller.signal.aborted && connection === cuemeshClient.getConnectionRevision();
    setReading(true);
    setCatalog(null);
    setFailure(false);
    void cuemeshClient.getEngineOptions(agentId, session ?? undefined, controller.signal).then(options => {
      if (active()) setCatalog(options);
    }).catch(() => {
      if (active()) setFailure(true);
    }).finally(() => {
      if (active()) setReading(false);
    });
    return () => controller.abort();
  }, [agentId, connection, live, online, session, retry]);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const current = cuemeshAgents.find(agent => agent.id === agentId);
  const name = agentId === leadAgentId ? agentName : current?.name || agentId;
  const configured = catalog?.current_engine && catalog.current_engine !== 'other' ? catalog.current_engine : engine;
  const shownEngine = live ? engine : plan?.engine ?? configured;
  const tab = tabs.find(item => item.id === (browsing ?? shownEngine)) ?? tabs[0];
  const offered = catalog?.engines.find(entry => entry.engine_id === tab.id);
  const native = live || (tab.id === engine && !catalog?.execution_required && configured === engine);
  const bound = useWorkbenchStore(needsBoundRuntime);
  const runtimes = useWorkbenchStore(state => state.cuemeshRuntimes);
  // A text-only engine selection cannot carry a registered DCC target.
  const paired = !bound ? pairedAgentId(owner, tab.id) : undefined;
  const canSwitch = !!offered?.available && !live && !bound && !paired;
  const browseAgent = online && !live && !native && !canSwitch && tab.id !== shownEngine;
  const separate = browseAgent
    ? conversationTarget(tab.id, agentId, { agents: cuemeshAgents, runtimes }, bound, paired) : undefined;
  const directory = useRuntimeRefresh(browseAgent && !separate ? tab.id : undefined, connection);
  const threads = useWorkbenchStore(state => state.threads);
  const [destination, setDestination] = useState<EngineOwner | null>();
  const choices = !bound && separate
    ? threads.filter(row => resumableThread(row, separate.agentId)) : [];
  const peer = separate && !bound && (destination === undefined ? runtimePeer(owner, separate) : destination);
  const missing = !!peer && !choices.some(row => ownerKey(engineOwner(row, row.agentId, connection)) === ownerKey(peer));
  const hasDraft = useWorkbenchStore(state => !!state.composerText.trim());
  const blocked = useWorkbenchStore(state => runtimeBusy(state) || !!(peer && runtimeBusy(state, peer.threadId)));
  const managed = native && !live && modelCatalog.sessionManaged;
  const during = managed && !plan && !bound ? nextChoiceScope(useWorkbenchStore.getState()) : undefined;
  const queuedOwner = managed && !plan && !bound ? nextChoiceOwner(useWorkbenchStore.getState()) : undefined;
  const queued = useSyncExternalStore(nextChoices.subscribe,
    () => queuedOwner ? currentChoice(queuedOwner, queuedOwner.runId) : undefined, () => undefined);
  const deferredLabel = queued && (queued.kind === 'model' ? modelCatalog.models : modelCatalog.efforts)
    .find(item => item.value === queued.value)?.label;
  const approval = useWorkbenchStore(state => !!(session && state.pendingApprovalsBySession[session]?.length));
  const lookupFailed = failure && !managed && !live && !separate;
  const offeredModels = native ? modelCatalog.models : canSwitch ? offered.models : null;
  const { direct, routes } = useMemo(() => modelChoices(offeredModels ?? [], selected, tab.id, query),
    [offeredModels, selected, tab.id, query]);
  const busy = switching || !!runtimeChangePending || !!pendingModelWrite || !!(managed && modelCatalog.refreshing);
  const externalBusy = busy || blocked || (reading && !managed);
  const showEffort = native && !live && !plan && !modelCatalog.unconfirmed && modelCatalog.source !== 'default' &&
    modelCatalog.efforts.length > 0 && !!modelCatalog.models.length;
  const target = canSwitch && catalog && offered ? { catalog, offered } : null;

  function stillCurrent() {
    const state = useWorkbenchStore.getState();
    const liveThread = state.threads.find(item => item.id === state.activeThreadId);
    return ownerKey(engineOwner(liveThread, state.activeAgentId || state.leadAgentId, cuemeshClient.getConnectionRevision())) === key;
  }

  async function switchConversation(copyText: boolean) {
    if (!separate || missing || switchingRef.current || externalBusy || !stillCurrent()) return;
    switchingRef.current = true;
    setSwitching(true);
    setSwitchFailed(false);
    try {
      const opened = await openRuntimeConversation(separate, cuemeshClient, useWorkbenchStore.getState,
        () => mounted.current && stillCurrent(), {
          resume: peer || undefined, newChat: !peer, copyText,
        });
      if (mounted.current && opened) onClose();
      else if (mounted.current && stillCurrent()) setSwitchFailed(true);
    } catch {
      if (mounted.current && stillCurrent()) setSwitchFailed(true);
    } finally {
      switchingRef.current = false;
      if (mounted.current) setSwitching(false);
    }
  }

  function row(model: ModelOptionItem) {
    const chosen = tab.id === shownEngine && model.value === (plan && !live ? plan.model : selected);
    const inactive = native ? busy || disabled(model.value) || !!model.disabled ||
      (!live && ((reading && !managed) || lookupFailed || modelCatalog.modelReadOnly || modelCatalog.unconfirmed ||
        (managed && blocked && !during))) : externalBusy || !target;
    return <button key={model.value} className="dcc-picker-row" role="option" type="button"
      data-model-value={model.value} aria-selected={chosen} disabled={inactive}
      title={model.label === model.value ? model.value : model.label + ' · ' + model.value}
      onClick={() => {
        if (inactive || !stillCurrent()) return;
        if (!native && target) {
          setCandidate(confirmedChoice(owner, target.catalog, target.offered.engine_id, model.value, 'none'));
          return;
        }
        if (!live && model.value !== selected && (thread?.turns.length || during)) {
          setModelCandidate({ ...model, afterRun: during?.runId });
          return;
        }
        if (!live && plan) useEngineSelections.getState().replace(plan);
        if (model.value !== selected) onSelect(model.value);
        if (!showEffort || model.value === selected) onClose();
      }}>
      <ModelProviderLogo modelId={model.value} size={16} />
      <span className="dcc-picker-name">{model.label || model.value}</span>
      {queued?.kind === 'model' && queued.value === model.value &&
        <span className="dcc-picker-meta shrink-0">{t('runtimePicker.nextTurn')}</span>}
      {chosen && <Check size={16} />}
    </button>;
  }

  const awaitingRun = !!modelCandidate?.afterRun;
  const candidateBlocked = awaitingRun ? during?.runId !== modelCandidate?.afterRun : blocked;
  if (modelCandidate && !live) return <SwitchPrompt
    from={modelCatalog.models.find(item => item.value === selected)?.label || selected}
    to={modelCandidate.label} kind="model" afterTurn={awaitingRun} disabled={busy || !!lookupFailed}
    blocked={candidateBlocked} cancel={() => setModelCandidate(null)} confirm={() => {
      if (busy || candidateBlocked || !stillCurrent() || lookupFailed || modelCatalog.unconfirmed || modelCatalog.modelReadOnly ||
          !modelCatalog.models.some(row => row.value === modelCandidate.value && !row.disabled)) return;
      if (modelCandidate.afterRun) {
        if (stageChoice(useWorkbenchStore.getState(), modelCandidate.afterRun, 'model', modelCandidate.value)) {
          setModelCandidate(null);
        }
        return;
      }
      if (externalBusy) return;
      if (plan) useEngineSelections.getState().replace(plan);
      onSelect(modelCandidate.value);
      setModelCandidate(null);
    }} />;

  if (candidate) return <EngineConfirmation name={name} from={configured} candidate={candidate}
    busy={externalBusy || failure} back={() => setCandidate(null)}
    confirm={context => {
      if (!externalBusy && !failure && stillCurrent() && ownerKey(candidate.owner) === key) {
        useEngineSelections.getState().select({ ...candidate, context });
        onClose();
      }
    }} />;

  return <section className="dcc-model-picker">
    <header className="dcc-picker-heading">
      <AssistantAvatar avatar={current?.avatar} size={20} history />
      <span className="dcc-picker-name" title={name}>{name}</span>
      <span className="dcc-picker-meta">{t(live ? 'runtimePicker.callModels' : 'runtimePicker.models')}</span>
      <button type="button" title={t('guidance.common.close')} aria-label={t('guidance.common.close')} onClick={onClose}>
        <X size={15} />
      </button>
    </header>
    <div className="dcc-picker-body">
      <div role="tablist" aria-orientation="vertical" aria-label={t('runtimePicker.engines')}
        className="dcc-runtime-list dcc-scroll-thin"
        onKeyDown={event => arrowNavigation(event, '[role="tab"]', true)}>
        {tabs.map(item => (
          <button key={item.id} id={id + item.id} role="tab" type="button" aria-label={item.label}
            aria-current={shownEngine === item.id ? 'true' : undefined} aria-controls={id + '-panel'}
            title={item.label} aria-selected={tab.id === item.id} tabIndex={tab.id === item.id ? 0 : -1}
            disabled={switching}
            data-testid={'composer-runtime-' + item.id}
            onClick={() => {
              // Browsing has no effect on the agent, credentials or conversation.
              setBrowsing(item.id);
              setDestination(undefined);
              setSwitchFailed(false);
              setQuery('');
            }}>
            <ExternalSourceIcon source={item.id} size={18} />
            <span className="dcc-picker-name">{item.label}</span>
          </button>
        ))}
      </div>
      <div id={id + '-panel'} role="tabpanel" aria-labelledby={id + tab.id} className="dcc-runtime-models"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
              (event.target as HTMLElement).closest?.('.dcc-picker-effort')) return;
          if (event.key === 'Escape' && query) {
            event.preventDefault();
            event.stopPropagation();
            setQuery('');
            search.current?.focus();
            return;
          }
          arrowNavigation(event, '[role="option"]:enabled', false);
        }}>
        <div className="dcc-picker-runtime-name">
          <span className="dcc-picker-name">{tab.label}</span>
          {tab.id === shownEngine && <span className="dcc-picker-meta">{t(plan?.status === 'selected' ? 'runtimePicker.nextTurn' : 'runtimePicker.current')}</span>}
        </div>
        {lookupFailed ? <div className="dcc-picker-details">
          <p role="alert" className="dcc-picker-note">{t('runtimePicker.lookupError')}</p>
          <button type="button" onClick={() => setRetry(n => n + 1)}>{t('runtimePicker.tryAgain')}</button>
        </div>
          : reading && !managed ? <p role="status" className="dcc-picker-note">{t('runtimePicker.checking')}</p>
          : managed && modelCatalog.unconfirmed ? <div className="dcc-picker-details dcc-scroll-thin">
            <span role="status">{t(thread?.isDraft ? 'runtimePicker.sessionRequired' : 'runtimePicker.lookupError')}</span>
            <button type="button" disabled={busy || blocked || !online || !thread}
              onClick={() => { if (stillCurrent()) void useWorkbenchStore.getState().reloadActiveModels(); }}>
              {t(thread?.isDraft ? 'runtimePicker.connectSession' : 'runtimePicker.tryAgain')}
            </button>
          </div>
          : offeredModels ? <>
          {managed && (busy || blocked || queued) && <div className="dcc-picker-pending" role="status">
            {queued && queuedOwner ? <>
              <span className="min-w-0 flex-1 truncate" title={deferredLabel}>
                {t('runtimePicker.nextModel', { model: deferredLabel || queued.value })}
              </span>
              <button type="button" className="shrink-0 whitespace-nowrap" onClick={() => nextChoices.cancel(queuedOwner, queued.id)}>
                {t('runtimePicker.cancelChange')}
              </button>
            </> : <span className="min-w-0">{t(busy ? 'runtimePicker.syncing' : during ? 'runtimePicker.changeHint'
              : approval || thread?.runReview ? 'runtimePicker.approvalBlocked' : 'runtimePicker.busy')}</span>}
          </div>}
          <label className="dcc-picker-search">
            <Search size={15} aria-hidden />
            <input type="search" ref={search} autoFocus value={query} aria-label={t('runtimePicker.search')}
              placeholder={t('runtimePicker.search')} onChange={event => setQuery(event.target.value)} />
          </label>
          <div className="dcc-picker-results dcc-scroll-thin" role="listbox" aria-busy={busy} aria-label={t('runtimePicker.models')}>
            {direct.map(row)}
            {routes.length > 0 && <div role="group" aria-label={t('runtimePicker.routes')}>
              <p className="dcc-picker-caption">{t('runtimePicker.routes')}</p>
              {routes.map(row)}
            </div>}
            {!direct.length && !routes.length && <p className="dcc-picker-note" role="status">
              {t(modelCatalog.models.length ? 'chat.noMatchingModels' :
                bootstrapPhase !== 'ready' || modelCatalog.source !== 'default' ? 'chat.loadingModels' : 'chat.noModels')}
            </p>}
          </div>
          {showEffort && <EffortSlider key={modelCatalog.currentModel}
            options={modelCatalog.efforts} value={modelCatalog.currentEffort} label={t('composerPanel.effort')}
            disabled={busy || (externalBusy && !during) || !!modelCatalog.effortReadOnly}
            onCommit={value => {
              if (!stillCurrent() || busy) return;
              if (during) stageChoice(useWorkbenchStore.getState(), during.runId, 'effort', value);
              else if (!externalBusy) void useWorkbenchStore.getState().selectEffortOption(value);
            }} />}
        </> : separate ? <SwitchPrompt key={JSON.stringify([key, separate.agentId, peer && peer.sessionId])}
          kind={peer ? 'resume' : 'new'}
          from={tabs.find(item => item.id === shownEngine)?.label || name}
          to={cuemeshAgents.find(row => row.id === separate.agentId)?.name || tab.label}
          blocked={blocked} disabled={externalBusy || missing} switching={switching}
          choices={choices} selected={peer ? peer.threadId : undefined}
          choose={row => {
            setSwitchFailed(false);
            setDestination(row ? engineOwner(row, row.agentId, connection) : null);
          }}
          offerText={!peer && !bound && hasDraft}
          failure={missing ? t('runtimePicker.stale') : switchFailed
            ? t(bound ? 'runtimePicker.hostUnavailable' : 'runtimePicker.switchFailed') : undefined}
          cancel={() => { setDestination(undefined); setBrowsing(shownEngine); }}
          confirm={copy => void switchConversation(copy)} />
          : <div className="dcc-picker-details dcc-scroll-thin" role="status">
          <ExternalSourceIcon source={tab.id} size={28} />
          <strong>{t(directory.checking ? 'runtimePicker.checking' :
            tab.status === 'needs_login' || tab.status === 'checking' ? 'runtimePicker.' + tab.status :
            tab.local && (tab.status === 'needs_verification' || tab.status === 'missing' ||
            tab.status === 'unknown' || tab.status === 'unavailable') ? 'runtimePicker.detected' :
            offered && !offered.available ? 'runtimePicker.blocked' :
            tab.status === 'available' ? 'runtimePicker.incompatible' : 'runtimePicker.' + tab.status)}</strong>
          <span>{t('runtimePicker.keepAgent', { name })}</span>
          {browseAgent && <button type="button" disabled={directory.checking || busy}
            onClick={directory.refresh}>{t('runtimePicker.refreshAgents')}</button>}
          <button type="button" onClick={() => setBrowsing(shownEngine)}>{t('runtimePicker.back')}</button>
        </div>}
      </div>
    </div>
    {!live && <footer className="dcc-picker-footer" data-testid="composer-custom-runtimes-section">
      <button type="button" data-testid="composer-picker-manage"
        onClick={() => { onClose(); setCustomizeSection('runtimes'); setRailView('settings'); }}>
        <Settings2 size={15} /><span className="dcc-picker-name">{t('runtimePicker.manage')}</span>
      </button>
      {plan?.status === 'selected' && !catalog?.execution_required && (
        <button type="button" onClick={() => {
          if (stillCurrent()) useEngineSelections.getState().replace(plan);
          onClose();
        }}>{t('runtimePicker.discard')}</button>
      )}
    </footer>}
  </section>;
}
