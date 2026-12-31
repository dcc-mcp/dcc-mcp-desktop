// @vitest-environment jsdom
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../components/ModelProviderLogo', () => ({ ModelProviderLogo: () => null }));
import { cuemeshClient } from '../../api/cuemeshClient';
import * as sessionPolicyApi from '../../api/sessionPolicy';
import { SessionPolicyError, type SessionPolicy } from '../../api/sessionPolicy';
import { pushClientSurfaceActionResult, pushClientSurfaceState, subscribeClientSurfaceActions,
  type ClientSurfaceActionEvent } from '../../api/surfaceBridgeClient';
import { conversationActions, conversationDisplayRequest, isConversationAction } from '../../lib/conversationDisplay';
import { INTERFACE_ACTION_CATALOG_VERSION, resolveInterfaceActionCatalog } from '../../lib/interfaceActionCatalog';
import { useSessionPolicyStore } from '../../stores/sessionPolicy';
import { parsePersistedMessagesToTurns, readSavedConversationDisplay, useWorkbenchStore as store } from '../../stores/useWorkbenchStore';
import { CenterChatPane } from './CenterChatPane';
import { boundConversation, conversationAction } from './assistant/conversationActions';
import { dispatchScopedAction } from './assistant/scopedActions';

const id = 'session';
const agentId = 'buddy';
const clientId = 'current';

describe('conversation action boundary', () => {
  it('advertises display control separately from permission changes', () => {
    const options = { cuemeshOnline: true, supportsRightPane: true, isMobile: false, targetedDispatch: true };
    const ids = (bound: boolean) => resolveInterfaceActionCatalog({ ...options, conversationSession: bound })
      .filter(row => isConversationAction(row.id) && row.currentlyAvailable).map(row => row.id);
    expect(ids(false)).toEqual([]);
    expect(ids(true)).toEqual(conversationActions);
    expect(conversationDisplayRequest('inspect_conversation', {})).toEqual({ kind: 'read' });
    expect(conversationDisplayRequest('inspect_conversation', { sessionId: 'other' })).toBeNull();
    expect(conversationDisplayRequest('set_conversation_display', { display: 'expanded' })).toBeNull();
    expect(conversationDisplayRequest('set_conversation_display', { display: 'unknown', expected_display: 'hidden' })).toBeNull();
    expect(conversationDisplayRequest('set_conversation_display', {
      display: 'expanded', expected_display: 'hidden', permission: 'full',
    })).toBeNull();
  });

  it('refuses a broadcast or a different session before any transport is called', async () => {
    const initial = store.getState();
    const request: ClientSurfaceActionEvent = {
      seq: 1, id: 'action', agentId, sessionId: id, runId: 'call', createdAt: new Date().toISOString(),
      action: 'set_conversation_display', params: { display: 'expanded', expected_display: 'hidden' },
    };
    try {
      store.setState({ cuemeshOnline: true, bootstrapPhase: 'ready', railView: 'home', activeThreadId: id,
        activeAgentId: agentId, liveRosterRevision: cuemeshClient.getConnectionRevision(), reasoningDisplayMode: 'hidden',
        threads: [{ id, agentId, cuemeshSessionId: id, title: '', updatedAt: '', turns: [], eventCursor: 0, running: false }] });
      expect(boundConversation(store.getState())).toMatchObject({ sessionId: id, agentId });
      for (const override of [{}, { targetClientId: 'other' }, { targetClientId: clientId, agentId: 'other' },
        { targetClientId: clientId, sessionId: 'other' }, { targetClientId: clientId, runId: undefined }]) {
        expect(await dispatchScopedAction({ ...request, ...override }, clientId, () => true))
          .toEqual({ ok: false, error: 'denied' });
      }
      expect(store.getState().reasoningDisplayMode).toBe('hidden');
      const [row] = store.getState().threads;
      store.setState({ threads: [{ ...row, running: true, activeRunId: 'different' }] });
      expect(await dispatchScopedAction({ ...request, targetClientId: clientId }, clientId, () => true))
        .toEqual({ ok: false, error: 'denied' });
      store.setState({ threads: [row, { ...row, id: 'second' }] });
      expect(boundConversation(store.getState())).toBeNull();
    } finally { store.setState(initial, true); }
  });

  it('handles conversation read, write, conflicts, persistence failures, and access review errors', async () => {
    const initial = store.getState();
    const policyInitial = useSessionPolicyStore.getState().state;
    const saved = cuemeshClient.getBaseUrl();
    const origin = 'http://127.0.0.1:18789';
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    const samplePolicy: SessionPolicy = {
      session_id: id,
      account_id: 'acct-1',
      provider: 'codex-app-server',
      revision: 3,
      sync_state: 'effective',
      desired: null,
      configured: null,
      effective: null,
      revoked: false,
      proven_callable: true,
      can_write: true,
      capabilities: {
        provider: 'codex-app-server',
        can_readback_native: true,
        can_apply_permission_mode: true,
        can_apply_sandbox: true,
        can_apply_approval_policy: true,
        supported_permission_modes: [],
        supported_permission_aliases: [],
        supported_sandboxes: [],
        supported_approval_policies: [],
      },
    };

    const makeEvent = (
      action: ClientSurfaceActionEvent['action'],
      params: Record<string, unknown>,
      createdAt = new Date().toISOString(),
    ): ClientSurfaceActionEvent => ({
      seq: 1, id: 'action', agentId, sessionId: id, runId: 'call', targetClientId: clientId,
      createdAt, action, params,
    });

    const seedState = (display: 'hidden' | 'expanded' = 'hidden') => {
      store.setState({
        cuemeshOnline: true, bootstrapPhase: 'ready', railView: 'home', activeThreadId: id,
        activeAgentId: agentId, leadAgentId: agentId, liveRosterRevision: cuemeshClient.getConnectionRevision(),
        reasoningDisplayMode: display, reasoningDisplayModeExplicit: true, persistentMode: false,
        threads: [{ id, agentId, cuemeshSessionId: id, title: '', updatedAt: '', turns: [], eventCursor: 0, running: false }],
      });
    };

    try {
      localStorage.clear();
      localStorage.setItem('cuemesh_base_url', origin);
      cuemeshClient.setEndpoint(origin, '', origin);
      const rev = cuemeshClient.getConnectionRevision();
      seedState('hidden');

      // Invalid params & expired event
      expect(await conversationAction(makeEvent('inspect_conversation', { extra: true }), clientId, () => true))
        .toEqual({ ok: false, error: 'invalid_params' });
      expect(await conversationAction(
        makeEvent('inspect_conversation', {}, new Date(Date.now() - 10_000).toISOString()), clientId, () => true,
      )).toEqual({ ok: false, error: 'stale' });

      const acctSpy = vi.spyOn(cuemeshClient, 'getDisplayAccountScope')
        .mockResolvedValue({ account: 'acct-1', revision: rev });
      const metaSpy = vi.spyOn(cuemeshClient, 'getSessionMeta')
        .mockResolvedValue({ id, agent_id: agentId, status: 'open', archived: false } as never);
      const policySpy = vi.spyOn(cuemeshClient, 'getSessionPolicy')
        .mockResolvedValue(samplePolicy);

      // Happy-path read without selected policy (no native host in jsdom)
      const readRes = await conversationAction(makeEvent('inspect_conversation', {}), clientId, () => true);
      expect(readRes.ok).toBe(true);
      expect(readRes.result?.display).toBe('hidden');
      expect((readRes.result?.fullAccess as { reason?: string } | undefined)?.reason).toBe('hostRequired');

      // Selected policy with stale revision reports stale review when host inspection passes
      const reviewSpy = vi.spyOn(sessionPolicyApi, 'inspectSessionReview').mockResolvedValue(null);
      useSessionPolicyStore.setState({
        state: {
          ...policyInitial,
          scope: { connectionRevision: rev, agentId, sessionId: id },
          policy: { ...samplePolicy, revision: 2 },
        },
      });
      const stalePolicyRes = await conversationAction(makeEvent('inspect_conversation', {}), clientId, () => true);
      expect(stalePolicyRes.ok).toBe(true);
      expect((stalePolicyRes.result?.fullAccess as { reason?: string } | undefined)?.reason).toBe('stale');

      // Unselected scope reuses shared workbench blockers (voice activity, continuation mode)
      useSessionPolicyStore.setState({ state: policyInitial });
      store.setState({ voiceListening: true });
      const voiceRes = await conversationAction(makeEvent('inspect_conversation', {}), clientId, () => true);
      expect((voiceRes.result?.fullAccess as { reason?: string } | undefined)?.reason).toBe('inCall');
      store.setState({ voiceListening: false, persistentMode: true });
      const contRes = await conversationAction(makeEvent('inspect_conversation', {}), clientId, () => true);
      expect((contRes.result?.fullAccess as { reason?: string } | undefined)?.reason).toBe('continuous');
      store.setState({ persistentMode: false });
      reviewSpy.mockRestore();

      // Error mappings in inspectAccess
      for (const [err, expectedReason] of [
        [new SessionPolicyError('forbidden'), 'readOnly'],
        [new SessionPolicyError('legacy'), 'provider'],
        [new SessionPolicyError('conflict'), 'stale'],
        [new Error('boom'), 'readFailed'],
      ] as const) {
        policySpy.mockRejectedValueOnce(err);
        const res = await conversationAction(makeEvent('inspect_conversation', {}), clientId, () => true);
        expect(res.ok).toBe(true);
        expect((res.result?.fullAccess as { reason?: string } | undefined)?.reason).toBe(expectedReason);
      }

      // Denied on archived session
      metaSpy.mockResolvedValueOnce({ id, agent_id: agentId, status: 'open', archived: true } as never);
      expect(await conversationAction(makeEvent('inspect_conversation', {}), clientId, () => true))
        .toEqual({ ok: false, error: 'denied' });

      // Write conflict and not_rendered
      expect(await conversationAction(
        makeEvent('set_conversation_display', { display: 'expanded', expected_display: 'minimal' }),
        clientId, () => true,
      )).toEqual({ ok: false, error: 'display_conflict' });
      expect(await conversationAction(
        makeEvent('set_conversation_display', { display: 'expanded', expected_display: 'hidden' }),
        clientId, () => true,
      )).toEqual({ ok: false, error: 'not_rendered' });

      // Mounted write happy path
      flushSync(() => root.render(<CenterChatPane mobile />));
      const writeRes = await conversationAction(
        makeEvent('set_conversation_display', { display: 'expanded', expected_display: 'hidden' }),
        clientId, () => true,
      );
      expect(writeRes.ok).toBe(true);
      expect(writeRes.result?.display).toBe('expanded');
      expect(readSavedConversationDisplay()).toBe('expanded');

      // Transport error maps to unavailable
      acctSpy.mockRejectedValueOnce(new Error('network down'));
      expect(await conversationAction(makeEvent('inspect_conversation', {}), clientId, () => true))
        .toEqual({ ok: false, error: 'unavailable' });

      acctSpy.mockRestore();
      metaSpy.mockRestore();
      policySpy.mockRestore();
    } finally {
      root.unmount();
      localStorage.clear();
      cuemeshClient.setEndpoint(saved, '', saved);
      useSessionPolicyStore.setState({ state: policyInitial });
      store.setState(initial, true);
      vi.restoreAllMocks();
    }
  });

  it('retries unavailable activity history synchronously and waits until ready', async () => {
    const initial = store.getState();
    const saved = cuemeshClient.getBaseUrl();
    const origin = 'http://127.0.0.1:18789';
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    let resolveRetry!: (value: {
      events: Array<{ seq: number; session_id: string; event_type: string; data: Record<string, unknown> }>;
      next_after: number;
      has_more: boolean;
    }) => void;
    const retriedEvents = new Promise<{
      events: Array<{ seq: number; session_id: string; event_type: string; data: Record<string, unknown> }>;
      next_after: number;
      has_more: boolean;
    }>(resolve => { resolveRetry = resolve; });

    try {
      localStorage.clear();
      localStorage.setItem('cuemesh_base_url', origin);
      cuemeshClient.setEndpoint(origin, '', origin);
      const rev = cuemeshClient.getConnectionRevision();
      const eventsSpy = vi.spyOn(cuemeshClient, 'getSessionEvents')
        .mockRejectedValueOnce(new Error('temporary offline'))
        .mockReturnValueOnce(retriedEvents as never);
      const acctSpy = vi.spyOn(cuemeshClient, 'getDisplayAccountScope')
        .mockResolvedValue({ account: 'acct-1', revision: rev });
      const metaSpy = vi.spyOn(cuemeshClient, 'getSessionMeta')
        .mockResolvedValue({ id, agent_id: agentId, status: 'open', archived: false } as never);
      const policySpy = vi.spyOn(cuemeshClient, 'getSessionPolicy')
        .mockRejectedValue(new SessionPolicyError('legacy'));

      store.setState({
        cuemeshOnline: true, bootstrapPhase: 'ready', railView: 'home', activeThreadId: id,
        activeAgentId: agentId, leadAgentId: agentId, liveRosterRevision: rev,
        reasoningDisplayMode: 'expanded', reasoningDisplayModeExplicit: true,
        threads: [{
          id, agentId, cuemeshSessionId: id, title: '', updatedAt: '', eventCursor: 3, running: false,
          turns: [{
            id: 'turn-retry', runId: 'run-retry', agentId, userText: 'Run', timestamp: '',
            streaming: false, thoughtText: '', thoughtDurationSec: '', steps: [], replyMarkdown: 'Recovered answer',
            skillChips: [], fileRefs: [], dccRefs: [], imageRefs: [], steeredNotes: [],
          }],
        }],
      });

      flushSync(() => root.render(<CenterChatPane mobile />));
      await vi.waitFor(() => {
        expect(document.querySelector('[data-activity-history]')?.getAttribute('data-activity-history')).toBe('unavailable');
      });

      const writePromise = conversationAction({
        seq: 2, id: 'action-retry', agentId, sessionId: id, runId: 'call', targetClientId: clientId,
        createdAt: new Date().toISOString(), action: 'set_conversation_display',
        params: { display: 'steps_only', expected_display: 'expanded' },
      }, clientId, () => true);

      // Flush microtasks so settleHistory calls retryActivityHistory() and switches state to pending.
      await vi.waitFor(() => {
        expect(eventsSpy).toHaveBeenCalledTimes(2);
        expect(document.querySelector('[data-activity-history]')?.getAttribute('data-activity-history')).toBe('pending');
      });

      let settled = false;
      void writePromise.then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);

      resolveRetry({
        events: [
          {
            seq: 1,
            session_id: id,
            event_type: 'prompt.tool.started',
            data: { run_id: 'run-retry', attempt: 1, tool_id: 'c1', kind: 'commandExecution', title: 'git status' },
          },
          {
            seq: 2,
            session_id: id,
            event_type: 'prompt.tool.completed',
            data: {
              run_id: 'run-retry', attempt: 1, tool_id: 'c1',
              command_receipt: {
                schema: 'cuemesh.command_receipt.v1', state: 'exited', attempt: 1,
                command_id: 'c1', run_id: 'run-retry', exit_code: 1, elapsed_ms: 50, output_summary: 'Failed',
              },
            },
          },
          {
            seq: 3,
            session_id: id,
            event_type: 'prompt.failed',
            data: { run_id: 'run-retry', attempt: 1 },
          },
        ],
        next_after: 3,
        has_more: false,
      });

      const res = await writePromise;
      expect(res.ok).toBe(true);
      expect(res.result?.display).toBe('steps_only');
      expect((res.result?.render as { state?: string } | undefined)?.state).toBe('applied');
      expect(document.querySelector('[data-activity-history]')?.getAttribute('data-activity-history')).toBe('ready');
      expect(store.getState().threads[0].turns[0].errorText).toBe('Run failed');

      eventsSpy.mockRestore();
      acctSpy.mockRestore();
      metaSpy.mockRestore();
      policySpy.mockRestore();
    } finally {
      root.unmount();
      localStorage.clear();
      cuemeshClient.setEndpoint(saved, '', saved);
      store.setState(initial, true);
      vi.restoreAllMocks();
    }
  });
});

// The opt-in gate refuses to report success without the host's own receipts.
if (process.env.DCC_BUDDY_DISPLAY_ROOT) {
  it('round trips through the production desktop bridge and a running CueMesh server', async () => {
    const container = realpathSync(process.env.DCC_BUDDY_DISPLAY_ROOT!);
    // The launcher sets the child's temporary home to the owned root.
    if (container !== realpathSync(tmpdir()) || !/^dcc-buddy-contract-[a-z0-9]{6}$/i.test(basename(container))) {
      throw new Error('Invalid isolated root');
    }
    const info = JSON.parse(readFileSync(join(container, 'ready.json'), 'utf8'));
    const { DCC_BUDDY_DISPLAY_ORIGIN: origin, DCC_BUDDY_DISPLAY_TOKEN: token, DCC_BUDDY_DISPLAY_PID: pid } = process.env;
    if (!origin || info.origin !== origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
        info.pid !== Number(pid) || !token || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid isolated endpoint');
    const initial = store.getState();
    const saved = cuemeshClient.getBaseUrl();
    const receipts: string[] = [];
    const errors: string[] = [];
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    const transport = globalThis.fetch;
    // Narrow the network boundary without substituting any responses.
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (url.origin !== origin || !url.pathname.startsWith('/api/v1/')) throw new Error('Unexpected destination');
      return transport(input, init);
    });
    let stop = () => {};
    try {
      localStorage.setItem('cuemesh_base_url', origin);
      localStorage.setItem('cuemesh_token', token);
      cuemeshClient.setEndpoint(origin, token, origin);
      const history = await cuemeshClient.getSessionMessages(id);
      expect(history.messages).toHaveLength(2);
      const turns = parsePersistedMessagesToTurns(history.messages, agentId);
      expect(turns).toHaveLength(1);
      expect(turns[0].steps).toHaveLength(0);
      expect(turns[0].runId).toBe('run_history');
      store.setState({
        cuemeshOnline: true, bootstrapPhase: 'ready', railView: 'home', activeThreadId: id,
        activeAgentId: agentId, leadAgentId: 'lead', liveRosterRevision: cuemeshClient.getConnectionRevision(),
        threads: [{ id, agentId, cuemeshSessionId: id, title: '', updatedAt: '', turns, eventCursor: history.event_cursor, running: false }],
      });
      store.getState().setReasoningDisplayMode('hidden');
      flushSync(() => root.render(<CenterChatPane mobile />));
      expect(document.body.textContent).toContain('Recorded reply');
      expect(document.querySelector('.dcc-activity-trace')).toBeNull();
      const actions = resolveInterfaceActionCatalog({ cuemeshOnline: true, isMobile: false,
        supportsRightPane: true, targetedDispatch: true, conversationSession: !!boundConversation(store.getState()) })
        .filter(item => item.currentlyAvailable && isConversationAction(item.id));
      stop = subscribeClientSurfaceActions(async (event, source) => {
        if (!source || !isConversationAction(event.action)) { errors.push('unexpected_action'); return; }
        try {
          const response = await dispatchScopedAction(event, clientId, source.isCurrent);
          const code = response.error ?? String(response.result?.display);
          if (!response.ok && code !== 'display_conflict') errors.push(code);
          receipts.push(code);
          const accepted = await pushClientSurfaceActionResult({
            ...response, action: event.action, actionId: event.id, seq: event.seq,
          }, source);
          if (!accepted) errors.push('receipt_rejected');
        } catch { errors.push('dispatch_error'); }
      }, { clientId, onBinding: source => {
        if (!source) return;
        void pushClientSurfaceState({
          clientId, appName: 'DCC Buddy', activeSessionId: id, activeAgentId: agentId, activeView: 'home',
          sidebarCollapsed: false, rightPaneCollapsed: true, openTabs: [], onlineDccs: [], hotspots: [],
          actionCatalogVersion: INTERFACE_ACTION_CATALOG_VERSION, actionCatalog: actions,
          supportedActions: actions.map(row => row.id),
        }, source).then(ok => { if (!ok) errors.push('binding_rejected'); });
      } });
      await vi.waitFor(() => {
        if (!errors.length && !existsSync(join(container, 'verified'))) throw new Error('Missing receipts: ' + receipts.join(','));
      }, { timeout: 15000, interval: 50 });
      expect(errors).toEqual([]);
      expect(receipts).toEqual(['hidden', 'expanded', 'steps_only', 'minimal', 'hidden', 'expanded', 'display_conflict', 'expanded']);
      expect(readSavedConversationDisplay()).toBe('expanded');
      expect(document.querySelectorAll('.av-agent-streaming-toggle[aria-expanded="true"]')).toHaveLength(2);
      expect(document.body.textContent).toContain('Checking files');
      expect(document.body.textContent).toContain('Recorded reply');
    } finally {
      stop();
      root.unmount();
      localStorage.clear();
      cuemeshClient.setEndpoint(saved, '', saved);
      store.setState(initial, true);
      vi.unstubAllGlobals();
    }
  }, 25000);
}
