import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { cuemeshClient } from '../../../api/cuemeshClient';
import type { EngineOptions } from '../../../api/engineOptions';
import {
  confirmedChoice, engineOwner, ownerKey, pendingFor, useEngineSelections, type EngineOwner, type EngineSelection,
} from '../../../stores/engineSelection';
import { EngineConfirmation } from './EngineConfirmation';
import { EffortSlider } from '../../../components/chat/EffortSlider';
import { SwitchPrompt } from './SwitchPrompt';
import { useTranslation } from 'react-i18next';
import { Check, RefreshCw, Search, Settings2, X } from 'lucide-react';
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
  beforeFirstTurn, conversationTarget, needsBoundRuntime, openRuntimeConversation, pairedAgentId, resumableThread, runtimeBusy, runtimePeer,
} from './runtimeConversation';
import { runtimeAgentIds } from './runtimeDiscovery';
import { useRuntimeRefresh } from './useRuntimeRefresh';
import { modelDirectory, selectDestinationModel, useModelDirectory, warmTargets } from './modelDirectory';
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
  const { cuemeshRuntimeDiscovery, cuemeshRuntimes, detectedAgents, cuemeshAgents } = useWorkbenchStore(
    useShallow(({ cuemeshRuntimeDiscovery, cuemeshRuntimes, detectedAgents, cuemeshAgents }) =>
      ({ cuemeshRuntimeDiscovery, cuemeshRuntimes, detectedAgents, cuemeshAgents })),
  );
  return useMemo(() => {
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
  }, [engine, live, t, cuemeshRuntimeDiscovery, cuemeshRuntimes, detectedAgents, cuemeshAgents]);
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
    runtimeChangePending, pendingModelWrite } = useWorkbenchStore(useShallow(state => ({
      modelCatalog: state.modelCatalog, cuemeshAgents: state.cuemeshAgents, leadAgentId: state.leadAgentId,
      bootstrapPhase: state.bootstrapPhase, setCustomizeSection: state.setCustomizeSection, setRailView: state.setRailView,
      runtimeChangePending: state.runtimeChangePending, pendingModelWrite: state.pendingModelWrite,
    })));
  const tabs = useRuntimeTabs(engine, live);
  const threadId = useWorkbenchStore(state => state.activeThreadId);
  const thread = useWorkbenchStore(state => state.threads.find(item => item.id === threadId));
  const online = useWorkbenchStore(state => state.cuemeshOnline);
  const connection = cuemeshClient.getConnectionRevision();
  const owner = engineOwner(thread, agentId, connection);
  const key = ownerKey(owner);
  const pending = useWorkbenchStore(state => pendingFor(state.pendingDestinationModel, owner));
  const plan = useEngineSelections(state => state.plans.get(key));
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<EngineOptions | null>(null);
  const catalogOwner = useRef(key);
  const [candidate, setCandidate] = useState<EngineSelection | null>(null);
  const [switching, setSwitching] = useState(false);
  const [switchFailed, setSwitchFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [crossChoice, setCrossChoice] = useState<{ agent: string; model?: ModelOptionItem }>();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const refreshLock = useRef(false);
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
    setCrossChoice(undefined);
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
    const keep = retry > 0 && catalogOwner.current === key;
    catalogOwner.current = key;
    setReading(true);
    setCatalog(previous => keep && previous?.agent_id === agentId &&
      previous.session_id === (session ?? null) ? previous : null);
    setFailure(false);
    void cuemeshClient.getEngineOptions(agentId, session ?? undefined, controller.signal).then(options => {
      if (active()) setCatalog(options);
    }).catch(() => {
      if (active()) setFailure(true);
    }).finally(() => {
      if (active()) setReading(false);
    });
    return () => controller.abort();
  }, [agentId, connection, key, live, online, session, retry]);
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
  // Only a paired destination can override the empty-draft path. A paired agent
  // with the same runtime never blocks the current model's own preview.
  const paired = !bound && !native && tab.id !== shownEngine && !catalog?.execution_required
    ? pairedAgentId(owner, tab.id) : undefined;
  const beforeFirstMessage = !paired && (!!thread || !threadId) && beforeFirstTurn(thread);
  const canSwitch = !!offered?.available && !live && !bound && !paired;
  const browseAgent = online && !live && !native && !canSwitch && tab.id !== shownEngine;
  const separate = browseAgent
    ? conversationTarget(tab.id, agentId, { agents: cuemeshAgents, runtimes }, bound, paired) : undefined;
  const directory = useRuntimeRefresh(browseAgent && !separate ? tab.id : undefined, connection);
  // A local registration can have a valid display snapshot before its live
  // availability check finishes. Keep the rows read-only until it succeeds.
  const rosterCurrent = useWorkbenchStore(state => state.liveRosterRevision === connection);
  const pendingAgent = useMemo(() => {
    if (!directory.pending || !rosterCurrent || bound || paired) return;
    return warmTargets(agentId, engine, cuemeshAgents, runtimes).find(([, kind]) => kind === tab.id)?.[0];
  }, [directory.pending, rosterCurrent, bound, paired, agentId, engine, cuemeshAgents, runtimes, tab.id]);
  const threads = useWorkbenchStore(state => separate && !bound && !beforeFirstMessage ? state.threads : null);
  const [destination, setDestination] = useState<EngineOwner | null>();
  const destinationId = separate?.agentId;
  const needsPreview = native && !live && !modelCatalog.models.length && online;
  const blankPreview = needsPreview && beforeFirstMessage && !plan;
  const previewAgent = destinationId ?? pendingAgent ?? (needsPreview ? agentId : undefined);
  const directoryModels = useModelDirectory(connection, online ? previewAgent : undefined, tab.id);
  const confirming = !!destinationId && crossChoice?.agent === destinationId;
  const choices = useMemo(() => threads && destinationId
    ? threads.filter(row => resumableThread(row, destinationId)) : [], [threads, destinationId]);
  const peer = separate && !beforeFirstMessage && !bound && (destination === undefined ? runtimePeer(owner, separate) : destination);
  const peerRow = peer && choices.find(row => ownerKey(engineOwner(row, row.agentId, connection)) === ownerKey(peer));
  const missing = !!peer && !peerRow;
  const hasDraft = useWorkbenchStore(state => !!state.composerText.trim());
  const blocked = useWorkbenchStore(state => runtimeBusy(state) || !!(peer && runtimeBusy(state, peer.threadId)));
  const managed = native && !live && !!modelCatalog.sessionManaged;
  const during = managed && !plan && !bound ? nextChoiceScope(useWorkbenchStore.getState()) : undefined;
  const queuedOwner = managed && !plan && !bound ? nextChoiceOwner(useWorkbenchStore.getState()) : undefined;
  const queued = useSyncExternalStore(nextChoices.subscribe,
    () => queuedOwner ? currentChoice(queuedOwner, queuedOwner.runId) : undefined, () => undefined);
  const deferredLabel = queued && (queued.kind === 'model' ? modelCatalog.models : modelCatalog.efforts)
    .find(item => item.value === queued.value)?.label;
  const approval = useWorkbenchStore(state => !!(session && state.pendingApprovalsBySession[session]?.length));
  const lookupFailed = failure && !managed && !live && !separate && !blankPreview && !pendingAgent;
  const offeredModels = previewAgent ? directoryModels?.models ?? [] :
    native ? modelCatalog.models : canSwitch ? offered.models : null;
  // Existing rows can be painted immediately, but remain read-only until
  // the current session's engine check permits the selection.
  const preview = native && !!modelCatalog.models.length && !modelCatalog.unconfirmed &&
    (!thread || thread.agentId === agentId) && cuemeshClient.isCurrentModelCatalog(modelCatalog, agentId, session);
  const { direct, routes } = useMemo(() => modelChoices(offeredModels ?? [], selected, tab.id, query),
    [offeredModels, selected, tab.id, query]);
  const updatingOffers = !native && canSwitch && reading && retry > 0;
  const refreshActive = refreshing || updatingOffers || !!directoryModels?.pending || directory.checking;
  const busy = switching || refreshing || updatingOffers || !!runtimeChangePending || !!pendingModelWrite || !!pending ||
    !!(managed && modelCatalog.refreshing);
  // A separate registration validates its own catalog and session. Reading
  // the source's engine options must never swallow a blank composer's click.
  const externalBusy = busy || blocked || (reading && !managed && !blankPreview && !(beforeFirstMessage && separate));
  const showEffort = native && !live && !plan && !modelCatalog.unconfirmed && modelCatalog.source !== 'default' &&
    modelCatalog.efforts.length > 0 && !!modelCatalog.models.length;
  const target = canSwitch && catalog && offered ? { catalog, offered } : null;

  async function refreshModels() {
    if (refreshLock.current || busy || !online || live || !stillCurrent()) return;
    refreshLock.current = true;
    setRefreshing(true);
    setRefreshFailed(false);
    try {
      if (previewAgent && (!native || !session)) {
        if (pendingAgent) directory.refresh();
        await modelDirectory.load(connection, previewAgent, tab.id, true);
      } else if (native && (thread || !threadId) && !blocked) {
        await useWorkbenchStore.getState().reloadActiveModels(true);
        const fresh = useWorkbenchStore.getState().modelCatalog;
        if (mounted.current && stillCurrent()) setRefreshFailed(!!fresh.unconfirmed || !fresh.models.length);
      } else if (browseAgent && !separate) {
        directory.refresh();
      } else {
        setRetry(value => value + 1);
      }
    } catch {
      if (mounted.current && stillCurrent()) setRefreshFailed(true);
    } finally {
      refreshLock.current = false;
      if (mounted.current) setRefreshing(false);
    }
  }

  function finishPending(request?: ModelOptionItem) {
    if (request && useWorkbenchStore.getState().pendingDestinationModel?.model === request) {
      useWorkbenchStore.setState({ pendingDestinationModel: undefined });
    }
  }

  async function applyPreviewModel(model: ModelOptionItem) {
    if (!blankPreview || switchingRef.current || !stillCurrent() || blocked) return;
    switchingRef.current = true;
    setSwitching(true);
    const request = { ...model };
    let destination = owner;
    try {
      // A new chat may already be opening. Bind the click to the draft
      // before joining that request so a send cannot race the handoff.
      useWorkbenchStore.setState({ pendingDestinationModel: { owner: key, model: request } });
      if (owner.sessionId) {
        // The main timeline may already have an ID while the first catalog
        // is still loading. Reuse that read and never create a second chat.
        await useWorkbenchStore.getState().reloadActiveModels();
        if (!stillCurrent()) return;
      } else {
        const id = await useWorkbenchStore.getState().materializeDraftThread(thread?.id, request);
        if (!id) throw new Error('Missing model destination');
        destination = { agentId, threadId: id, sessionId: id, connection };
      }
      if (pendingFor(useWorkbenchStore.getState().pendingDestinationModel, destination) !== request) return;
      if (!useWorkbenchStore.getState().modelCatalog.models.length) throw new Error('No verified models');
      if (!(await selectDestinationModel(destination, request))) throw new Error('Pending choice was not confirmed');
      if (mounted.current) onClose();
    } catch {
      const now = useWorkbenchStore.getState();
      if (now.pendingDestinationModel?.model === request && connection === cuemeshClient.getConnectionRevision() &&
          (stillCurrent() || (destination.threadId === now.activeThreadId && destination.agentId === now.activeAgentId))) {
        now.showToast(t('runtimePicker.modelUnavailable'));
      }
    } finally {
      finishPending(request);
      switchingRef.current = false;
      if (mounted.current) setSwitching(false);
    }
  }

  function stillCurrent() {
    const state = useWorkbenchStore.getState();
    const liveThread = state.threads.find(item => item.id === state.activeThreadId);
    return ownerKey(engineOwner(liveThread, state.activeAgentId || state.leadAgentId, cuemeshClient.getConnectionRevision())) === key;
  }

  async function switchConversation(copyText: boolean, picked = crossChoice?.model) {
    if (!separate || missing || switchingRef.current || externalBusy || !stillCurrent()) return;
    switchingRef.current = true;
    setSwitching(true);
    setSwitchFailed(false);
    const request = picked && { ...picked };
    try {
      const opened = await openRuntimeConversation(separate, cuemeshClient, useWorkbenchStore.getState,
        () => mounted.current && stillCurrent(), {
          resume: peer || undefined, newChat: !peer, copyText, keepDraft: beforeFirstMessage, model: request,
        });
      if (opened && request && !(await selectDestinationModel(opened, request)) &&
          useWorkbenchStore.getState().pendingDestinationModel?.model === request &&
          useWorkbenchStore.getState().activeThreadId === opened.threadId && connection === cuemeshClient.getConnectionRevision()) {
        useWorkbenchStore.getState().showToast(t('runtimePicker.modelUnavailable'));
      }
      if (mounted.current && opened) onClose();
      else if (mounted.current && stillCurrent()) setSwitchFailed(true);
    } catch {
      if (mounted.current && stillCurrent()) setSwitchFailed(true);
    } finally {
      finishPending(request);
      switchingRef.current = false;
      if (mounted.current) setSwitching(false);
    }
  }

  function chooseRegistration(model?: ModelOptionItem) {
    if (!separate || externalBusy || !stillCurrent()) return;
    if (beforeFirstMessage) {
      void switchConversation(hasDraft, model);
      return;
    }
    setCrossChoice({ agent: separate.agentId, model });
  }

  function row(model: ModelOptionItem) {
    const chosen = tab.id === shownEngine && model.value === (plan && !live ? plan.model : selected);
    const inactive = previewAgent ? !!pendingAgent || externalBusy || !!model.disabled ||
      (native && !blankPreview) :
      native ? busy || disabled(model.value) || !!model.disabled ||
      (!live && ((reading && !managed) || lookupFailed || modelCatalog.modelReadOnly || modelCatalog.unconfirmed ||
        (managed && blocked && !during))) : externalBusy || !target || lookupFailed;
    return <button key={model.value} className="dcc-picker-row" role="option" type="button"
      data-model-value={model.value} aria-selected={chosen} disabled={inactive}
      title={model.label === model.value ? model.value : model.label + ' · ' + model.value}
      onClick={() => {
        if (inactive || !stillCurrent()) return;
        if (separate) {
          chooseRegistration(model);
          return;
        }
        if (blankPreview) {
          void applyPreviewModel(model);
          return;
        }
        if (!native && target) {
          const next = confirmedChoice(owner, target.catalog, target.offered.engine_id, model.value, 'none');
          if (!next || useEngineSelections.getState().plans.get(key) !== plan) return;
          const sameEngine = next.engine === shownEngine && target.catalog.current_engine === next.engine;
          const reuseBinding = sameEngine && target.catalog.execution_required && (!plan ||
            (plan.fingerprint === next.fingerprint && plan.engine === next.engine &&
              plan.status !== 'unverified' && plan.status !== 'admitted'));
          if (beforeFirstMessage || reuseBinding) {
            // The existing binding can take a model-only choice. Context sharing
            // is a separate, single-use decision and must not follow another model.
            if (!reuseBinding || plan?.model !== next.model) useEngineSelections.getState().select(next);
            onClose();
          } else {
            setCandidate(next);
          }
          return;
        }
        if (!live && useWorkbenchStore.getState().modelCatalog !== modelCatalog) return;
        if (during && model.value !== selected) {
          stageChoice(useWorkbenchStore.getState(), during.runId, 'model', model.value);
          return;
        }
        if (!live && plan) useEngineSelections.getState().replace(plan);
        if (model.value !== selected) onSelect(model.value);
        if (thread?.turns.length || !showEffort || model.value === selected) onClose();
      }}>
      <ModelProviderLogo modelId={model.value} size={16} />
      <span className="dcc-picker-name">{model.label || model.value}</span>
      {queued?.kind === 'model' && queued.value === model.value &&
        <span className="dcc-picker-meta shrink-0">{t('runtimePicker.nextTurn')}</span>}
      {previewAgent && model.value === directoryModels?.current
        ? <span className="dcc-picker-meta">{t('runtimePicker.defaultBadge')}</span>
        : chosen && <Check size={16} />}
    </button>;
  }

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
      <span className="dcc-picker-name" title={native ? name : tab.label}>{native ? name : tab.label}</span>
      <span className="dcc-picker-meta">{t(live ? 'runtimePicker.callModels' : 'runtimePicker.models')}</span>
      {!live && !confirming && <button type="button" data-testid="refresh-model-catalog"
        aria-label={t('runtimePicker.refreshModels')} title={t('runtimePicker.refreshModels')}
        aria-busy={refreshActive}
        disabled={!online || busy || (native && blocked) || refreshActive}
        onClick={() => void refreshModels()}>
        <RefreshCw size={15} className={refreshActive ? 'motion-safe:animate-spin' : ''} />
        <span>{t('runtimePicker.refreshShort')}</span>
      </button>}
      <button type="button" title={t('guidance.common.close')} aria-label={t('guidance.common.close')} onClick={onClose}>
        <X size={15} />
      </button>
    </header>
    <div className="dcc-picker-body">
      <div role="tablist" aria-orientation="vertical" aria-label={t('runtimePicker.engines')}
        className="dcc-runtime-list dcc-scroll-none"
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
              setCrossChoice(undefined);
              setRefreshFailed(false);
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
          {pendingAgent || (reading && !managed && (preview || separate))
            ? <span role="status" className="dcc-picker-meta">
              {t(pendingAgent && !directory.checking ? 'runtimePicker.needs_verification' : 'runtimePicker.checking')}
            </span>
            : tab.id === shownEngine && <span className="dcc-picker-meta">{t(plan?.status === 'selected' ? 'runtimePicker.nextTurn' : 'runtimePicker.current')}</span>}
        </div>
        {switchFailed && !confirming && <p role="alert" className="dcc-picker-note">
          {t(bound ? 'runtimePicker.hostUnavailable' : 'runtimePicker.switchFailed')}
        </p>}
        {switching && !confirming && <span role="status" className="dcc-picker-meta">{t('runtimePicker.switching')}</span>}
        {(refreshFailed || directoryModels?.error || (lookupFailed && target)) && !confirming &&
          <p role="alert" className="dcc-picker-note" data-testid="model-refresh-error">
            {t(offeredModels?.length
              ? 'runtimePicker.refreshFailed' : 'runtimePicker.modelsUnavailable')}
          </p>}
        {lookupFailed && !preview && !target ? <div className="dcc-picker-details">
          <p role="alert" className="dcc-picker-note">{t('runtimePicker.lookupError')}</p>
          <button type="button" onClick={() => setRetry(n => n + 1)}>{t('runtimePicker.tryAgain')}</button>
        </div>
          : reading && !managed && !preview && !previewAgent && !target ? <p role="status" className="dcc-picker-note">{t('runtimePicker.checking')}</p>
          : managed && modelCatalog.unconfirmed && !blankPreview && !modelCatalog.models.length && !directoryModels?.pending && !directoryModels?.models.length ? <div className="dcc-picker-details dcc-scroll-thin">
            <span role="status">{t('runtimePicker.lookupError')}</span>
            <button type="button" disabled={busy || blocked || !online || !thread}
              onClick={() => { if (stillCurrent()) void useWorkbenchStore.getState().reloadActiveModels(); }}>
              {t('runtimePicker.tryAgain')}
            </button>
          </div>
          : offeredModels && !confirming ? <>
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
          <div className="dcc-picker-results dcc-scroll-thin" role="listbox"
            aria-busy={busy || (reading && !managed) || !!directoryModels?.pending || directory.checking} aria-label={t('runtimePicker.models')}>
            {separate && !query && <button type="button" role="option" aria-selected="false"
              className="dcc-picker-row" data-testid={peerRow ? 'composer-runtime-resume' : 'composer-runtime-default'}
              disabled={externalBusy} onClick={() => chooseRegistration()}>
              <ExternalSourceIcon source={tab.id} size={16} />
              <span className="dcc-picker-name">{peerRow
                ? t('runtimePicker.resume', { name: peerRow.title || t('sidebar.newConversation') })
                : t('runtimePicker.defaultModel')}</span>
            </button>}
            {direct.map(row)}
            {routes.length > 0 && <div role="group" aria-label={t('runtimePicker.routes')}>
              <p className="dcc-picker-caption">{t('runtimePicker.routes')}</p>
              {routes.map(row)}
            </div>}
            {!direct.length && !routes.length && !directoryModels?.error && <p className="dcc-picker-note" role="status">
              {t(directoryModels?.pending ? 'chat.loadingModels' : previewAgent && !directoryModels?.models.length
                ? 'runtimePicker.modelsUnavailable' : offeredModels.length ? 'chat.noMatchingModels' :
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
          to={[cuemeshAgents.find(row => row.id === separate.agentId)?.name || tab.label, crossChoice?.model?.label].filter(Boolean).join(' · ')}
          blocked={blocked} disabled={externalBusy || missing} switching={switching}
          choices={choices} selected={peer ? peer.threadId : undefined}
          choose={row => {
            setSwitchFailed(false);
            setDestination(row ? engineOwner(row, row.agentId, connection) : null);
          }}
          offerText={!peer && !bound && hasDraft}
          failure={missing ? t('runtimePicker.stale') : switchFailed
            ? t(bound ? 'runtimePicker.hostUnavailable' : 'runtimePicker.switchFailed') : undefined}
          cancel={() => { setDestination(undefined); setCrossChoice(undefined); }}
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
