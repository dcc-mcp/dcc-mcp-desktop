import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { cuemeshClient } from '../../../api/cuemeshClient.js';
import { completeTarget, HomeRequestError, supportsHomeConnection, type AgentGuidance } from '../../../api/homeSkillPreferences.js';
import { subscribeProjectRegistry } from '../../../api/projectRegistry.js';
import { captureDccBinding, captureDccRun, resolveDccRun } from '../../../lib/dccRunTarget.js';
import { linkedDcc } from '../../../platform/linkedDcc.js';
import { engineOwner, ownerKey, useEngineSelections } from '../../../stores/engineSelection.js';
import { selectedEngine } from '../../../stores/engineTurn.js';
import {
  captureDraftGuard, currentRunReview, resolveWorkbenchHost, useWorkbenchStore, type WorkbenchState,
} from '../../../stores/useWorkbenchStore.js';
import { homeSkillSync, useHomePreferences, type HomePreferences } from '../homePreferences.js';
import { withSuggestion } from '../homeSuggestions.js';
import { isNewChat } from '../useChatLayout.js';
import { enabledAgent, hostKey, pinKey, recommendSkills, registeredSkills, type Phase, type SkillScope, type StageAction } from './rules.js';
import type { SkillOwner } from './sync.js';

const noHost = { host: '', instanceId: '', pid: 0, instance: '' };

// An embedded surface declares its own identity. On Desktop only an explicit,
// still-live binding may replace Desktop. Never pick the first running app.
function stageHost(state: WorkbenchState) {
  const surface = resolveWorkbenchHost();
  const panel = linkedDcc();
  if (panel === null || (panel && panel.origin !== cuemeshClient.getBaseUrl())) return noHost;
  const dock = surface.isEmbeddedDcc;
  const host = dock ? hostKey(surface.hostId) : 'desktop';
  if (!host) return noHost;
  // Consult the same draft selection as sendPrompt, without promoting a catalog
  // label or a single running app to a binding. A dock keeps its own identity.
  const target = panel || !dock || state.pendingDccRefs.length || state.activeBoundDccId
    ? captureDccRun(state, panel?.app ?? 'desktop').target : undefined;
  if (target && target.kind !== 'instance') return noHost;
  const selected = target?.kind === 'instance' ? target.binding : undefined;
  if (dock && selected && (hostKey(selected.app) !== host ||
      (surface.instanceId && surface.instanceId !== selected.id))) return noHost;
  if (!selected && !(dock && surface.instanceId)) return { ...noHost, host };
  const binding = selected ?? captureDccBinding(state.instances, surface.instanceId);
  if (!binding) return noHost;
  const live = resolveDccRun({ refs: [], target: { kind: 'instance', binding } }, state.instances);
  if (live.kind !== 'online') return noHost;
  const app = hostKey(live.instance.dccApp);
  if (!app || (dock && host !== app)) return noHost;
  return {
    host: app, instanceId: binding.id, pid: live.pid,
    instance: JSON.stringify([binding.id, live.pid, live.instance.launchId]),
  };
}

function snapshot(state: WorkbenchState) {
  const thread = state.threads.find(row => row.id === state.activeThreadId);
  const agentId = thread?.agentId || state.activeAgentId;
  const connection = cuemeshClient.getConnectionRevision();
  const live = state.cuemeshOnline && state.bootstrapPhase === 'ready' && state.liveRosterRevision === connection;
  return {
    ...stageHost(state), agentId, agents: state.cuemeshAgents, skills: state.skills, connection, live,
    owner: ownerKey(engineOwner(thread, agentId, connection)), generation: state.draftGeneration,
    editable: live && !!thread && state.activeAgentId === agentId && state.railView === 'home' &&
      state.cuemeshAgents.some(agent => agent.id === agentId && enabledAgent(agent)) &&
      !state.runtimeChangePending && state.pendingModelWrite !== agentId && !currentRunReview(thread) && isNewChat(state),
  };
}

type Verified = SkillScope['verified'];
interface CatalogRequest<T> {
  owner: SkillOwner;
  selected: () => boolean;
  read: (current: () => boolean) => Promise<T>;
}

/** Invalidate both the displayed result and an outstanding click on scope changes. */
function useCatalogRead<T>(request?: CatalogRequest<T>) {
  const [result, setResult] = useState<{ request: CatalogRequest<T>; value?: T }>();
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    if (!request) return;
    const ticket = ++sequence.current;
    const current = () => ticket === sequence.current && homeSkillSync.state.getState().owner === request.owner &&
      request.selected();
    const value = await request.read(current).catch(error => {
      if (current() && error instanceof HomeRequestError && error.code === 'stale') homeSkillSync.refresh();
      return undefined;
    });
    if (!current()) return;
    setResult({ request, value });
    return value;
  }, [request]);
  useEffect(() => {
    void refresh();
    return () => { sequence.current++; };
  }, [refresh]);
  return { value: result?.request === request ? result?.value : undefined, refresh };
}

function useInstanceCatalog(scope: ReturnType<typeof snapshot>, owner?: SkillOwner) {
  return useCatalogRead(useMemo<CatalogRequest<Verified> | undefined>(() => {
    const target = { id: scope.instanceId, app: scope.host, pid: scope.pid };
    if (!owner || !completeTarget(target)) return;
    return {
      owner, selected: () => stageHost(useWorkbenchStore.getState()).instance === scope.instance,
      read: async current => ({ target, states: await owner.api.skills(owner.account, target, current) }),
    };
  }, [owner, scope.instance, scope.instanceId, scope.host, scope.pid]));
}

function useAgentCatalog(agentId: string, owner: SkillOwner | undefined, configuring: boolean) {
  return useCatalogRead(useMemo<CatalogRequest<AgentGuidance> | undefined>(() => {
    if (!owner) return;
    return {
      owner, selected: () => {
        const state = useWorkbenchStore.getState();
        return (configuring || state.activeAgentId === agentId) &&
          state.cuemeshOnline && state.liveRosterRevision === owner.revision &&
          state.cuemeshAgents.some(agent => agent.id === agentId && enabledAgent(agent));
      },
      read: current => owner.api.guidance(owner.account, agentId, current),
    };
  }, [agentId, owner, configuring]));
}

const revisionOf = () => cuemeshClient.getConnectionRevision();
export function useStageCatalog(settings = false, settingsAgentId?: string) {
  const revision = useSyncExternalStore(subscribeProjectRegistry, revisionOf);
  const selected = useWorkbenchStore(useShallow(snapshot));
  const { skillPins: pins, shortcuts, gallery } = useHomePreferences();
  const connected = selected.live && revision === selected.connection && supportsHomeConnection(cuemeshClient);
  useLayoutEffect(() => {
    if (connected) return homeSkillSync.attach(cuemeshClient, revision);
  }, [connected, revision]);
  const sync = useStore(homeSkillSync.state);
  const owner = connected && sync.owner?.revision === revision ? sync.owner : undefined;
  const ready = !connected || (!!owner && sync.status !== 'error');
  const requested = settings || pins.some(pin => pin.host === selected.host && pin.agentId === selected.agentId);
  const { value: verified, refresh } = useInstanceCatalog(selected, ready && requested ? owner : undefined);
  const showAgent = settings || (selected.editable && (shortcuts.visible || gallery.visible));
  const catalogAgent = settings && settingsAgentId ? settingsAgentId : selected.agentId;
  const canReadAgent = ready && showAgent && selected.agents.some(a => a.id === catalogAgent && enabledAgent(a));
  const { value: guidance, refresh: refreshGuidance } = useAgentCatalog(catalogAgent, canReadAgent ? owner : undefined, settings);
  const scope = { ...selected, verified, guidance, editable: selected.editable && ready };
  const catalog = useMemo(() => registeredSkills(scope.skills, verified?.states, guidance), [scope.skills, verified, guidance]);
  return { scope, catalog, refresh, refreshGuidance, sync, ready };
}

function choices(preferences: HomePreferences, scope: ReturnType<typeof snapshot> & SkillScope,
  catalog: ReturnType<typeof registeredSkills>) {
  return {
    ...recommendSkills(preferences.skillPins, catalog, scope, preferences.skillPhase, group => preferences[group].visible),
    showAll: preferences.shortcuts.visible && scope.skills.length > 0,
  };
}

export function useStageActions(preferences: HomePreferences) {
  const { scope, catalog, refresh, refreshGuidance, sync } = useStageCatalog();
  const textOnly = useEngineSelections(state => state.plans.has(scope.owner));
  const { pins, stages, showAll } = scope.editable && !textOnly ? choices(preferences, scope, catalog) :
    { pins: [], stages: new Set<Phase>(), showAll: false };
  const sameDraft = captureDraftGuard(useWorkbenchStore.getState());

  function validDraft(state: WorkbenchState) {
    const current = snapshot(state);
    return scope.editable && sameDraft(state) && current.editable && current.agentId === scope.agentId &&
      current.host === scope.host && current.instance === scope.instance &&
      homeSkillSync.state.getState().owner === sync.owner && !selectedEngine(state, current.connection);
  }

  function prepareSkill(pin: StageAction | 'all', prompt: string, focus: () => void) {
    const state = useWorkbenchStore.getState();
    if (!validDraft(state)) return;
    if (pin === 'all') {
      if (!useHomePreferences.getState().shortcuts.visible || !state.skills.length) return;
      if (!/(?:^|\s)\$$/.test(state.composerText)) {
        state.setComposerText(state.composerText + (state.composerText && !/\s$/.test(state.composerText) ? ' $' : '$'));
      }
      focus();
      return;
    }
    const apply = (verified = scope.verified, guidance = scope.guidance) => {
      const current = useWorkbenchStore.getState();
      if (!validDraft(current)) return;
      const available = choices(useHomePreferences.getState(), { ...snapshot(current), verified, guidance },
        registeredSkills(current.skills, verified?.states, guidance));
      if (!available.pins.some(item => pinKey(item) === pinKey(pin) && item.source === pin.source &&
          item.automatic === pin.automatic)) return;
      if (!current.pendingSkillIds.includes(pin.skillId)) {
        if (pin.source === 'guidance') void current.togglePendingSkill(pin.skillId, 'guidance');
        else if (pin.source === 'instance') void current.togglePendingSkill(pin.skillId, 'instance');
        else void current.togglePendingSkill(pin.skillId);
      }
      const draft = useWorkbenchStore.getState();
      if (!sameDraft(draft) || !draft.pendingSkillIds.includes(pin.skillId) ||
          draft.pendingScopedSkills.find(item => item.id === pin.skillId)?.kind !== pin.source) return;
      const text = withSuggestion(draft.composerText, prompt);
      if (text !== draft.composerText) draft.setComposerText(text);
      focus();
    };
    if (pin.source === 'guidance') {
      void refreshGuidance().then(fresh => { if (fresh) apply(scope.verified, fresh); });
    } else if (pin.source === 'instance') {
      void refresh().then(fresh => { if (fresh?.states.get(pin.skillId) === 'available') apply(fresh); });
    } else apply();
  }

  return { pins, catalog, stages, showAll, prepareSkill };
}
