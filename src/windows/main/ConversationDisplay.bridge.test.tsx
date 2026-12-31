// @vitest-environment jsdom
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { pushClientSurfaceActionResult, pushClientSurfaceState, subscribeClientSurfaceActions,
  type ClientSurfaceActionEvent } from '../../api/surfaceBridgeClient';
import { conversationActions, conversationDisplayRequest, isConversationAction } from '../../lib/conversationDisplay';
import { INTERFACE_ACTION_CATALOG_VERSION, resolveInterfaceActionCatalog } from '../../lib/interfaceActionCatalog';
import { parsePersistedMessagesToTurns, readSavedConversationDisplay, useWorkbenchStore as store } from '../../stores/useWorkbenchStore';
import { CenterChatPane } from './CenterChatPane';
import { boundConversation } from './assistant/conversationActions';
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
