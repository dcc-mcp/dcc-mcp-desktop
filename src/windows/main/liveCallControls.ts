import { cuemeshClient } from '../../api/cuemeshClient';
import { matchesLiveConnection } from '../../api/liveCallClient';
import { liveSessionPermission } from '../../api/liveCallPolicy';
import { samePolicyPrincipal, SessionPolicyError, type SessionPolicy } from '../../api/sessionPolicy';
import { isIncompatibleModelBackendPair, resolveExecutionBackend } from '../../lib/modelCompatibility';
import { resolveDispatchCatalog } from '../../lib/runOptions';
import { liveAcpModel, type LiveAcpModel } from '../../stores/liveAcpModel';
import { callModelChoices } from '../../stores/liveCallModels';
import { confirmedModelChange } from '../../stores/modelChanges';
import type { LiveCallPermission } from '../../stores/liveCallOptions';
import { resolveSessionPolicyForDispatch, useSessionPolicyStore } from '../../stores/sessionPolicy';
import { useLiveCallStore, type StartCallOptions } from '../../stores/useLiveCallStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

type Chat = ReturnType<typeof useWorkbenchStore.getState>;
type Call = ReturnType<typeof useLiveCallStore.getState>;

function conversation(chat: Chat) {
  const thread = chat.threads.find(item => item.id === chat.activeThreadId);
  const agentId = thread?.agentId || chat.activeAgentId || chat.leadAgentId;
  const sessionId = thread?.cuemeshSessionId;
  const { modelCatalog: catalog } = chat;
  const profile = chat.cuemeshAgents.find(agent => agent.id === agentId);
  const backend = resolveExecutionBackend({
    agentId, runtimes: chat.cuemeshRuntimes,
    catalogBackend: catalog.preferenceScope?.backend, runtimeConfigBackend: chat.runtimeConfig?.backend,
  });
  const current = !!agentId && profile?.can_chat !== false &&
    cuemeshClient.isCurrentModelCatalog(catalog, agentId, sessionId);
  const runtime = chat.cuemeshRuntimes.find(item => item.agent_id === agentId);
  const protocol = runtime?.entrypoints?.acp?.protocol;
  const implicitAcp = catalog.source === 'acp_options' && (protocol
    ? !['codex-app-server', 'claude-cli'].includes(protocol)
    : backend !== 'codex' && backend !== 'claude-code');
  return { agentId, sessionId, profile, backend, current, implicitAcp, protocol };
}

/** Resolve again on every redial. A mutable chat preference is not a live call grant. */
async function resolveLiveChatPolicy(sessionId: string | null, agentId?: string | null): Promise<LiveCallPermission> {
  const chat = useWorkbenchStore.getState();
  const scope = conversation(chat);
  const revision = cuemeshClient.getConnectionRevision();
  const connection = () => cuemeshClient.getConnectionRevision() === revision &&
    matchesLiveConnection(cuemeshClient.getBaseUrl(), cuemeshClient.getAuthHeaders());
  const selected = () => {
    const next = useWorkbenchStore.getState();
    const active = conversation(next);
    return connection() && !next.runtimeChangePending && chat.activeThreadId === next.activeThreadId &&
      active.agentId === agentId && (active.sessionId ?? null) === sessionId && active.protocol === scope.protocol;
  };
  if (!agentId || !selected()) throw new SessionPolicyError('stale');
  const provider = scope.protocol === 'codex-app-server' || scope.protocol === 'claude-cli' ? scope.protocol : undefined;
  const read = (id: string | null, isCurrent: () => boolean) =>
    resolveSessionPolicyForDispatch({ client: cuemeshClient, sessionId: id, agentId, provider,
      permissionMode: chat.permissionMode, isCurrent });
  let { policy } = await read(sessionId, selected);
  const mode = liveSessionPermission(policy);
  let boundSession = sessionId;
  const matchesPolicy = (observed: SessionPolicy | null) => {
    if (!observed || !policy) return observed === policy;
    return samePolicyPrincipal(policy, observed) && observed.provider === policy.provider &&
      observed.session_id === boundSession && observed.revision >= policy.revision &&
      liveSessionPermission(observed) === mode;
  };
  const current = () => {
    if (!connection()) return false;
    const entry = useSessionPolicyStore.getState().state;
    // Browsing another chat does not transfer a running call's authority.
    if (!entry.scope || entry.scope.sessionId !== boundSession) return true;
    if (entry.scope.agentId !== agentId || entry.scope.connectionRevision !== revision) return false;
    if (entry.status === 'loading') return true;
    if (entry.status !== 'ready' && entry.status !== 'unsupported') return false;
    try {
      return matchesPolicy(entry.policy);
    } catch {
      return false;
    }
  };
  return {
    mode, current, selected,
    async verify(admittedSession) {
      if (boundSession && boundSession !== admittedSession) throw new SessionPolicyError('stale');
      const result = await read(admittedSession, current);
      const valid = boundSession ? matchesPolicy(result.policy) : liveSessionPermission(result.policy) === mode;
      if (!valid) throw new SessionPolicyError('unverified');
      boundSession = admittedSession;
      policy = result.policy;
    },
    watch: stop => useSessionPolicyStore.subscribe(() => { if (!current()) stop(); }),
  };
}

/** Use the same verified conversation catalog for settings, dial and redial. */
export function callExecutionModels(chat: Chat, scope = conversation(chat)) {
  if (scope.implicitAcp) return null;
  if (!scope.current || chat.runtimeChangePending || chat.pendingModelWrite) return [];
  return callModelChoices(chat.modelCatalog.models, scope.backend)
    .filter(choice => !choice.disabled && !/^(default|auto)$/i.test(choice.value))
    .map(({ value, label }) => ({ value, label }));
}

/** Both dial buttons resolve the confirmed catalog after draft materialization. */
export function liveChatOptions(sessionId: string | null): Pick<StartCallOptions,
  'sessionId' | 'model' | 'modelLabel' | 'effort' | 'resolvePolicy' | 'callModels'> {
  const chat = useWorkbenchStore.getState();
  const scope = conversation(chat);
  const catalog = scope.current && scope.sessionId === sessionId
    ? resolveDispatchCatalog(chat.modelCatalog, scope.profile?.model) : null;
  // Managed ACP already has a picker. Sending it as a per-turn override can reject the entire dial.
  const callModels = scope.sessionId === sessionId ? callExecutionModels(chat, scope) : [];
  const base = { sessionId, resolvePolicy: resolveLiveChatPolicy, callModels };
  if (scope.implicitAcp) return { ...base, model: null, effort: null };
  if (!catalog || isIncompatibleModelBackendPair(catalog.currentModel, scope.backend)) {
    return base;
  }
  return {
    ...base, model: catalog.currentModel,
    modelLabel: catalog.models.find(item => item.value === catalog.currentModel)?.label ?? catalog.currentModel,
    effort: catalog.currentEffort,
  };
}

function matches(call: Call, scope: ReturnType<typeof conversation>) {
  return !!call.activeSessionId && scope.sessionId === call.activeSessionId &&
    (!call.activeAgentId || call.activeAgentId === scope.agentId);
}

function acpSession(chat: Chat, call: Call, scope: ReturnType<typeof conversation>) {
  const catalog = chat.modelCatalog;
  if (catalog.source !== 'acp_options' || !scope.current || !matches(call, scope) ||
      !call.activeAgentId || !catalog.modelConfigId || !scope.sessionId) return;
  const { activeThreadId } = chat;
  const { audioStream, activeAgentId } = call;
  return liveAcpModel({
    sessionId: scope.sessionId, agentId: call.activeAgentId, configId: catalog.modelConfigId,
    initialModel: catalog.currentModel,
    selected: () => {
      const next = useWorkbenchStore.getState();
      const active = useLiveCallStore.getState();
      const owner = conversation(next);
      return next.activeThreadId === activeThreadId && active.audioStream === audioStream &&
        owner.sessionId === scope.sessionId && owner.agentId === scope.agentId &&
        owner.backend === scope.backend && owner.current && matches(active, owner) &&
        active.activeAgentId === activeAgentId && !next.runtimeChangePending && !next.pendingModelWrite &&
        next.modelCatalog.source === 'acp_options' && next.modelCatalog.models === catalog.models &&
        next.modelCatalog.modelConfigId === catalog.modelConfigId;
    },
  });
}

export function liveCallControls(chat: Chat, call: Call) {
  const scope = conversation(chat);
  const ownsChat = matches(call, scope);
  const execution = call.liveModelRevision == null ? acpSession(chat, call, scope) : undefined;
  // A named call model is authoritative even before runtime discovery finishes.
  const inheritsPicker = ownsChat && scope.implicitAcp && call.liveModelRevision != null && !call.activeModel;
  const connected = call.phase === 'live' || call.phase === 'thinking';
  const choices = ownsChat && scope.current ? callModelChoices(chat.modelCatalog.models, scope.backend) : [];
  let modelUnavailable: 'conversation' | 'busy' | 'unavailable' | null = null;
  if (!ownsChat) modelUnavailable = 'conversation';
  else if (!connected || chat.runtimeChangePending || chat.pendingModelWrite) modelUnavailable = 'busy';
  else if (inheritsPicker || !choices.some(choice => !choice.disabled) ||
      (call.liveModelRevision == null && chat.modelCatalog.source === 'acp_options' &&
        !execution?.current())) modelUnavailable = 'unavailable';
  const modelValue = call.activeModel ?? (inheritsPicker && scope.current ? chat.modelCatalog.currentModel : 'default');
  const brainModelLabel = choices.find(choice => choice.value === modelValue)?.label ||
    call.activeModelLabel || call.activeModel;
  const retryElsewhere = !!call.retrySessionId && call.retrySessionId !== scope.sessionId;
  const connection = cuemeshClient.getConnectionRevision();
  const onSelectModel = (value: string) => {
    const choice = choices.find(item => item.value === value);
    if (modelUnavailable || !choice || choice.disabled || call.pendingModel) return;
    const next = useWorkbenchStore.getState();
    const active = useLiveCallStore.getState();
    const owner = conversation(next);
    if (!owner.current || !matches(active, owner) || next.activeThreadId !== chat.activeThreadId ||
        owner.agentId !== scope.agentId || owner.backend !== scope.backend || owner.protocol !== scope.protocol ||
        active.activeAgentId !== call.activeAgentId || active.activeSessionId !== call.activeSessionId ||
        active.audioStream !== call.audioStream || active.liveModelRevision !== call.liveModelRevision ||
        active.pendingModel || (active.phase !== 'live' && active.phase !== 'thinking') ||
        next.modelCatalog.models !== chat.modelCatalog.models || next.runtimeChangePending || next.pendingModelWrite ||
        cuemeshClient.getConnectionRevision() !== connection || (execution && !execution.current())) return;
    void call.syncRunOptions({
      sessionId: call.activeSessionId, model: value, modelLabel: choice.label,
      ...(execution && { execution }),
    });
  };
  const activePermission: 'read-only' | 'workspace-write' | null =
    ownsChat && connected && call.activeAgentId === scope.agentId &&
    (call.activePermissionMode === 'read-only' || call.activePermissionMode === 'workspace-write') &&
    (typeof window === 'undefined' || !!window.location?.protocol) &&
    matchesLiveConnection(cuemeshClient.getBaseUrl(), cuemeshClient.getAuthHeaders())
      ? call.activePermissionMode : null;
  return {
    ownsChat, activePermission,
    props: {
      brainModelLabel, activeEffort: ownsChat ? call.activeEffort : null,
      modelValue, modelUnavailable, choices, onSelectModel,
      pendingModelLabel: ownsChat ? call.pendingModelLabel : null,
      modelFeedback: ownsChat ? call.modelFeedback : null,
      retryElsewhere,
      retryDisabled: chat.voiceListening,
      onRetry: () => {
        if (retryElsewhere) {
          const thread = chat.threads.find(item => item.cuemeshSessionId === call.retrySessionId);
          chat.setRailView('home');
          void chat.selectThread(thread?.id ?? call.retrySessionId);
          return;
        }
        void call.retryCall(liveChatOptions(call.retrySessionId));
      },
      onDismiss: call.dismissDisconnect,
    },
  };
}

/**
 * Keep the selected chat's dispatch catalog aligned with the confirmed call.
 * A session-local change must not write an agent-wide profile or borrow the
 * model of another conversation when the sidebar changes.
 */
export function bindLiveChatModels() {
  let attached: LiveAcpModel | undefined;
  let projection: {
    threadId: Chat['activeThreadId'];
    original: Chat['modelCatalog'];
    applied: Chat['modelCatalog'];
  } | undefined;

  function restore() {
    const previous = projection;
    projection = undefined;
    // Never restore over a catalog installed by navigation, rediscovery or another writer.
    const chat = useWorkbenchStore.getState();
    if (previous && chat.activeThreadId === previous.threadId && chat.modelCatalog === previous.applied) {
      useWorkbenchStore.setState({ modelCatalog: previous.original });
    }
  }

  function project(previousModel?: string | null) {
    const call = useLiveCallStore.getState();
    const chat = useWorkbenchStore.getState();
    if (!call.activeSessionId || chat.pendingModelWrite || chat.runtimeChangePending) return;
    const scope = conversation(chat);
    const catalog = chat.modelCatalog;
    if (!scope.current || !matches(call, scope)) return;
    // A revisioned call owns its selection. The saved picker is only a legacy authority.
    if (catalog.source === 'acp_options' && call.liveModelRevision == null) {
      if (!attached?.current()) {
        attached = acpSession(chat, call, scope);
        if (attached?.current()) void call.syncRunOptions({ sessionId: scope.sessionId, execution: attached });
        return;
      }
    } else if (attached && catalog.source === 'run_options') {
      attached = undefined;
      void call.syncRunOptions({ sessionId: scope.sessionId, execution: null });
    }
    if (!call.activeModel || catalog.currentModel === call.activeModel ||
        !catalog.models.some(item => item.value === call.activeModel) ||
        isIncompatibleModelBackendPair(call.activeModel, scope.backend)) return;
    const next = { ...catalog, currentModel: call.activeModel };
    if (call.liveModelRevision != null) {
      const original = projection?.applied === catalog ? projection.original : catalog;
      projection = { threadId: chat.activeThreadId, original, applied: next };
    } else if (!call.modelFeedback) {
      cuemeshClient.rememberModelSelection(next, scope.agentId, scope.sessionId);
    }
    useWorkbenchStore.setState({ modelCatalog: next,
      ...(previousModel === catalog.currentModel && !call.pendingModel &&
        confirmedModelChange(chat, cuemeshClient.getConnectionRevision(), catalog, next)),
    });
  }

  const stopCall = useLiveCallStore.subscribe((next, previous) => {
    if (next.activeSessionId !== previous.activeSessionId || next.activeAgentId !== previous.activeAgentId) {
      attached = undefined;
      restore();
    }
    if (next.liveModelRevision !== previous.liveModelRevision || next.activeModel !== previous.activeModel ||
        next.activeSessionId !== previous.activeSessionId ||
        next.pendingModel !== previous.pendingModel || next.modelFeedback !== previous.modelFeedback) {
      const changed = next.activeSessionId === previous.activeSessionId && next.activeAgentId === previous.activeAgentId &&
        !!previous.activeModel && next.activeModel !== previous.activeModel;
      project(changed ? previous.activeModel : undefined);
    }
  });
  const stopChat = useWorkbenchStore.subscribe((chat, previous) => {
    const call = useLiveCallStore.getState();
    if (chat.activeThreadId !== previous.activeThreadId) attached = undefined;
    if (!call.activeSessionId || (chat.modelCatalog === previous.modelCatalog &&
        chat.activeThreadId === previous.activeThreadId &&
        chat.pendingModelWrite === previous.pendingModelWrite && chat.runtimeChangePending === previous.runtimeChangePending)) return;
    const scope = conversation(chat);
    if (!scope.current || !matches(call, scope)) return;
    const catalog = chat.modelCatalog;
    const before = previous.modelCatalog;
    // Catalog discovery after navigation is a read, not a user selection.
    if (chat.activeThreadId !== previous.activeThreadId || !before.models.length ||
        catalog.models !== before.models || chat.runtimeChangePending) {
      project();
      return;
    }
    const modelChanged = call.liveModelRevision == null && catalog.currentModel !== before.currentModel &&
      catalog.currentModel !== call.activeModel;
    const effortChanged = catalog.currentEffort !== before.currentEffort;
    if (modelChanged || effortChanged) {
      const choice = catalog.models.find(item => item.value === catalog.currentModel);
      void call.syncRunOptions({
        sessionId: scope.sessionId,
        ...(modelChanged && choice && !isIncompatibleModelBackendPair(choice.value, scope.backend) &&
          { model: choice.value, modelLabel: choice.label }),
        ...(effortChanged && { effort: catalog.currentEffort }),
      });
    }
    project();
  });
  project();
  return () => { stopChat(); stopCall(); restore(); };
}
