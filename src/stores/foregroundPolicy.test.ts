import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from '../api/cuemeshClient';
import { SessionPolicyError, type SessionPolicy } from '../api/sessionPolicy';
import { useEngineSelections, engineOwner } from './engineSelection';
import { canConfirmFullAccess, captureFullAccessGuard, sendForegroundPrompt } from './foregroundPolicy';
import { installReviewHost } from './foregroundPolicyHost.fixture';
import { publishedCatalog } from './modelCatalog.fixture';
import { confirmFullAccess, fullAccessConfirmed, useSessionPolicyStore } from './sessionPolicy';
import { useLiveCallStore } from './useLiveCallStore';
import { useWorkbenchStore as store, type WorkbenchState } from './useWorkbenchStore';

const mock = vi.hoisted(() => ({ start: vi.fn(), host: vi.fn(), request: vi.fn(), managed: vi.fn(), shell: vi.fn() }));
vi.mock('../api/foregroundPolicyClient', () => ({ foregroundPolicyClient: Object.freeze({ prepare: vi.fn() }) }));
vi.mock('../api/cuemeshClient', async load => {
  const actual = await load<typeof import('../api/cuemeshClient')>();
  const isolated = new actual.CueMeshClient('http://127.0.0.1:38621', 'http://127.0.0.1:38621');
  return { ...actual, cuemeshClient: Object.assign(isolated, { startConfirmedSessionRun: mock.start }) };
});
vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []), emitBuddyEvent: vi.fn(async () => true), getCueMeshHostStatus: mock.host,
}));
vi.mock('../api/tauriLoopbackFetch', () => ({ loopbackAwareFetch: mock.request }));
vi.mock('../platform/platformAdapter', async load => ({
  ...await load<typeof import('../platform/platformAdapter')>(),
  isTauriShell: mock.shell, usesManagedCueMeshOrigin: mock.managed,
}));

const initial = store.getState();
const state = store.getState;
const policies = useSessionPolicyStore.getState;
const scope = { sessionId: 'ses_graph', agentId: 'artist', connectionRevision: 0 };
const session = { id: scope.sessionId, agent_id: scope.agentId, status: 'open' };
const thread = {
  id: 'thread-1', cuemeshSessionId: session.id, agentId: session.agent_id, title: 'Graph', updatedAt: '',
  turns: [], running: false, eventCursor: -1,
};
const profile = {
  id: scope.agentId, name: 'Artist', can_chat: true, available: true, avatar: null, provider: 'codex',
  description: '', instructions: '', model: 'gpt-local',
};
const runtime = {
  agent_id: scope.agentId, available: true,
  entrypoints: { acp: { available: true, configured: true, protocol: 'codex-app-server', transport: 'stdio' } },
  runtime_contract: {
    id: 'codex', execution: 'native', registered: true, kind: 'agent', capabilities: { prompt: true },
    availability: { configured: true, can_submit: true },
  },
};
const full = { permission_mode: 'danger-full-access', sandbox: 'danger-full-access', approval_policy: 'never' };
function nativePolicy(): SessionPolicy {
  return {
    provider: 'codex-app-server', account_id: 'default', session_id: scope.sessionId, revision: 7,
    desired: { permission_mode: full.permission_mode }, configured: full, effective: null, sync_state: 'configured',
    revoked: false, proven_callable: false, last_source: 'http',
    capabilities: {
      provider: 'codex-app-server', full_access_per_run: true, can_readback_native: true, can_apply_permission_mode: true,
      can_apply_sandbox: true, can_apply_approval_policy: true, supported_permission_aliases: ['plan', 'approval'],
      supported_permission_modes: ['read-only', 'workspace-write', 'danger-full-access'],
      supported_sandboxes: ['read-only', 'workspace-write', 'danger-full-access'], supported_approval_policies: ['on-request', 'never'],
    },
  };
}

let policy: SessionPolicy;
let reads: number;
let onRead: () => void;
let registration: ReturnType<typeof installReviewHost>;
const receipt = { id: 'run_1', agent_id: session.agent_id, session_id: session.id, status: 'running' };
function chooseEngine() {
  useEngineSelections.getState().select({
    owner: engineOwner(thread, scope.agentId, 0), model: 'other', label: 'Other', engine: 'claude-code',
    status: 'selected', context: 'none', revision: 'same', fingerprint: 'synthetic',
  });
}

async function confirm() {
  const loaded = await policies().load(scope);
  const guard = captureFullAccessGuard(scope, loaded.policy);
  const result = await confirmFullAccess(scope, loaded.policy, guard);
  expect(result).toMatchObject({ status: 'ready', error: null });
  expect(fullAccessConfirmed(scope, result.policy)).toBe(true);
  return result.policy;
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network'); }));
  mock.shell.mockReturnValue(true);
  mock.managed.mockReturnValue(true);
  mock.host.mockResolvedValue({
    mode: 'inproc', online: true, lan_enabled: false, token_required: false,
    port: 38621, bind: '127.0.0.1:38621', loopback_url: 'http://127.0.0.1:38621',
  });
  policy = nativePolicy();
  reads = 0;
  onRead = () => {};
  const owner = { account_id: 'default', subject_id: 'local-owner', auth_method: 'loopback', roles: ['owner'], scopes: ['*'] };
  const resume = {
    session, needs_reconciliation: false, active_tasks: [], pending_approval_ids: [], unresolved_run_ids: [],
    truncated: { active_tasks: false, pending_approval_ids: false, unresolved_run_ids: false },
  };
  registration = installReviewHost(client, {
    scope, endpoint: client.getBaseUrl(), provider: 'codex-app-server',
    shell: mock.shell, managed: mock.managed, host: mock.host,
    owner: () => owner, sessions: () => [session], resume: () => resume,
    inspect: () => {
      reads++;
      onRead();
      return Response.json(policy);
    },
  });
  mock.request.mockImplementation(async (url: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') !== 'GET') throw new Error('Unexpected write');
    if (url.endsWith('/accounts/me')) return Response.json(owner);
    if (url.endsWith('/sessions')) return Response.json({ sessions: [session] });
    if (url.endsWith('/ses_graph/policy')) {
      reads++;
      return Response.json({ ...policy, capabilities: { ...policy.capabilities, full_access_per_run: undefined } });
    }
    throw new Error('Unexpected fixture route');
  });
  mock.start.mockImplementation(async request => {
    if (!request.stillCurrent()) throw new SessionPolicyError('stale');
    return receipt;
  });
  vi.spyOn(client, 'startSessionRun').mockRejectedValue(new Error('No normal submission'));
  vi.spyOn(client, 'startPersonalRun').mockRejectedValue(new Error('No personal submission'));
  vi.spyOn(client, 'steerPersonalRun').mockRejectedValue(new Error('No steering'));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: -1 });
  vi.spyOn(client, 'watchSessionRun').mockResolvedValue({ ...receipt, status: 'completed', output: 'done' });
  store.setState({
    bootstrapPhase: 'ready', cuemeshOnline: true, liveRosterRevision: 0, railView: 'home',
    activeAgentId: scope.agentId, activeThreadId: thread.id, threads: [thread], cuemeshAgents: [profile],
    cuemeshRuntimes: [runtime], modelCatalog: publishedCatalog('gpt-local'), pendingModelWrite: null,
    runtimeChangePending: false, composerText: 'synthetic input', persistentMode: false, permissionMode: 'auto',
    autoFollowDccViewport: false, showToast: vi.fn(), refreshActiveLanes: vi.fn(), instances: [],
    refreshSceneOutliner: vi.fn(), refreshLiveDccsAndFiles: vi.fn(), refreshPersonalMemory: vi.fn(),
    refreshRuntimeConfig: vi.fn(), refreshTraceLogs: vi.fn(), refreshAutomations: vi.fn(),
  });
});

afterEach(() => {
  policies().clear();
  store.setState(initial, true);
  useLiveCallStore.setState({ phase: 'idle' });
  useEngineSelections.setState({ plans: new Map() });
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('explicit foreground admission', () => {
  it('refuses a public-only owner when the reviewed registration is absent', async () => {
    registration.active = false;
    const loaded = await policies().load(scope);
    expect(loaded.policy.can_write).toBe(true);
    expect(canConfirmFullAccess(scope, loaded.policy)).toBe(false);
    expect((await confirmFullAccess(scope, loaded.policy, () => true)).error).toBe('forbidden');
    await sendForegroundPrompt();
    expect(mock.start).not.toHaveBeenCalled();
    expect(client.startSessionRun).not.toHaveBeenCalled();
  });

  it('cannot replay the last consent when the approved private registration is lost', async () => {
    const reviewed = await confirm();
    registration.active = false;
    expect(fullAccessConfirmed(scope, reviewed)).toBe(false);
    await sendForegroundPrompt();
    expect(mock.start).not.toHaveBeenCalled();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(state().composerText).toBe('synthetic input');
  });

  it('uses a fresh check twice and the dedicated session transport exactly once, without making defaults persistent', async () => {
    await confirm();
    const before = reads;
    let checkedBeforeStart = 0;
    mock.start.mockImplementationOnce(async request => {
      checkedBeforeStart = reads - before;
      if (!registration.active || !request.stillCurrent() || request.content !== 'synthetic input' ||
          policy.capabilities.full_access_per_run !== true) throw new SessionPolicyError('stale');
      return { ...receipt, full_access: {
        session_id: session.id, agent_id: session.agent_id, account_id: 'default',
        provider: 'codex-app-server', expected_revision: policy.revision,
      } };
    });
    await sendForegroundPrompt();
    expect(mock.start).toHaveBeenCalledOnce();
    expect(checkedBeforeStart).toBe(2);
    expect((await mock.start.mock.results[0].value).full_access).toStrictEqual(mock.start.mock.calls[0][0].fullAccess);
    expect(mock.start.mock.calls[0][0]).toMatchObject({
      agentId: scope.agentId, sessionId: scope.sessionId, content: 'synthetic input',
      fullAccess: { agent_id: scope.agentId, session_id: scope.sessionId, account_id: 'default',
        provider: 'codex-app-server', expected_revision: 7 },
    });
    expect(mock.start.mock.calls[0][0].options).toStrictEqual({ model: 'gpt-local', tier: 'standard' });
    expect(state()).toMatchObject({ persistentMode: false, permissionMode: 'auto', composerText: '' });
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(client.startPersonalRun).not.toHaveBeenCalled();
    expect(mock.request.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET')
      .map(([url, init]) => [new URL(url).pathname, init?.method])).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each(['revoked', 'capability', 'other thread', 'voice', 'engine plan', 'queued', 'persistent', 'cancelled'])(
    'withdraws an unsubmitted turn on %s during the last policy read', async change => {
      await confirm();
      const before = reads;
      onRead = () => {
        if (reads !== before + 2) return;
        if (change === 'revoked') policy.revoked = true;
        if (change === 'capability') delete policy.capabilities.full_access_per_run;
        if (change === 'other thread') store.setState({ activeThreadId: 'other', composerText: 'newer draft' });
        if (change === 'voice') useLiveCallStore.setState({ phase: 'connecting' });
        if (change === 'engine plan') chooseEngine();
        if (change === 'queued') store.setState({ queuedPrompts: [{ id: 'queued', threadId: thread.id, text: 'other', createdAt: '' }] });
        if (change === 'persistent') store.setState({ persistentMode: true });
        if (change === 'cancelled') void state().cancelActiveRun();
      };
      await sendForegroundPrompt();
      expect(reads - before).toBe(2);
      expect(mock.start).not.toHaveBeenCalled();
      expect(client.startSessionRun).not.toHaveBeenCalled();
      expect(state().composerText).toBe(change === 'other thread' ? 'newer draft' : 'synthetic input');
    },
  );

  it.each(['plain', 'history', 'queue', 'retry', 'steer', 'voice', 'parallel', 'engine plan'])(
    'rejects %s after confirmation without a second transport or consuming the draft', async action => {
      await confirm();
      if (action === 'history') await state().sendPrompt('history', undefined, { preservePendingInputs: true });
      if (action === 'queue') state().enqueueComposerPrompt();
      if (action === 'retry') await state().sendPrompt('retry', { fileRefs: [] });
      if (action === 'plain') await state().sendPrompt();
      if (action === 'steer') await state().steerActiveTurn('follow-up');
      if (action === 'voice') {
        useLiveCallStore.setState({ phase: 'live' });
        await sendForegroundPrompt();
      }
      if (action === 'parallel') {
        store.setState({ threads: [{ ...thread, running: true }] });
        await sendForegroundPrompt();
      }
      if (action === 'engine plan') {
        chooseEngine();
        await sendForegroundPrompt();
      }
      expect(mock.start).not.toHaveBeenCalled();
      expect(client.startSessionRun).not.toHaveBeenCalled();
      expect(client.startPersonalRun).not.toHaveBeenCalled();
      expect(client.steerPersonalRun).not.toHaveBeenCalled();
      expect(state().queuedPrompts).toEqual([]);
      expect(state().composerText).toBe('synthetic input');
    },
  );

  it.each(['pendingFiles', 'pendingImages', 'pendingThreadRefs', 'pendingFeedRefs', 'pendingSkillIds',
    'pendingScopedSkills', 'pendingDccRefs', 'quotedSelection', 'activeBoundDccId'] as const)(
    'keeps unsupported %s in the editor before any confirmed send', async field => {
      await confirm();
      const attachment = field === 'quotedSelection' || field === 'activeBoundDccId' ? 'fixture' : ['fixture'];
      store.setState({ [field]: attachment });
      const upload = vi.spyOn(client, 'uploadSessionImage');
      await sendForegroundPrompt();
      expect(mock.start).not.toHaveBeenCalled();
      expect(client.startSessionRun).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
      expect(state().composerText).toBe('synthetic input');
      expect(state()[field]).toBe(attachment);
      expect(state().threads[0].turns).toEqual([]);
      expect(state().showToast).toHaveBeenCalled();
    },
  );

  it('restores the draft without a failed turn when the local operator declines the final confirmation', async () => {
    await confirm();
    mock.start.mockRejectedValueOnce(new SessionPolicyError('cancelled'));
    await sendForegroundPrompt();
    expect(mock.start).toHaveBeenCalledOnce();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(client.watchSessionRun).not.toHaveBeenCalled();
    expect(state().threads[0]).toMatchObject({ title: thread.title, running: false, turns: [] });
    expect(state().composerText).toBe('synthetic input');
    expect(fullAccessConfirmed(scope, policies().state.policy)).toBe(false);
  });

  it('keeps a copyable unsent turn when a new draft is typed during the native confirmation', async () => {
    await confirm();
    mock.start.mockImplementationOnce(async () => {
      state().setComposerText('a newer draft');
      throw new SessionPolicyError('cancelled');
    });
    await sendForegroundPrompt();
    expect(state().composerText).toBe('a newer draft');
    expect(state().threads[0].running).toBe(false);
    expect(state().threads[0].turns).toHaveLength(1);
    expect(state().threads[0].turns[0]).toMatchObject({ userText: 'synthetic input', localUnsent: true, streaming: false });
    expect(state().threads[0].turns[0].errorText).toBeFalsy();
    expect(client.startSessionRun).not.toHaveBeenCalled();
  });

  it('never reuses a captured composer gesture or downgrades a rejected dedicated request', async () => {
    await confirm();
    const submit = vi.spyOn(state(), 'sendPrompt');
    mock.start.mockRejectedValueOnce(new SessionPolicyError('conflict'));
    await sendForegroundPrompt();
    expect(mock.start).toHaveBeenCalledOnce();
    const marker = submit.mock.calls[0][2];
    await state().sendPrompt(undefined, undefined, marker);
    await state().sendPrompt(undefined, undefined, { ...marker });
    expect(mock.start).toHaveBeenCalledOnce();
    expect(fullAccessConfirmed(scope, policies().state.policy)).toBe(false);
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(state().composerText).toBe('synthetic input');
  });

  it('drops the dialog and its confirmation on away-and-back navigation', async () => {
    const saved = await confirm();
    const move = () => {
      store.setState({ activeThreadId: 'other' });
      store.setState({ activeThreadId: thread.id });
    };
    move();
    expect(fullAccessConfirmed(scope, saved)).toBe(false);
    const old = await policies().load(scope);
    const guard = captureFullAccessGuard(scope, old.policy);
    move();
    expect(guard()).toBe(false);
    expect((await confirmFullAccess(scope, old.policy, guard)).error).toBe('stale');
    await sendForegroundPrompt();
    expect(mock.start).not.toHaveBeenCalled();
    expect(client.startSessionRun).not.toHaveBeenCalled();
  });

  it('does not clear a newer confirmation when an earlier request fails late', async () => {
    const previous = await confirm();
    let fail!: (reason: Error) => void;
    let started!: () => void;
    const inFlight = new Promise<void>(resolve => { started = resolve; });
    mock.start.mockImplementationOnce(() => new Promise((_, reject) => {
      fail = reject;
      started();
    }));
    const old = sendForegroundPrompt();
    await inFlight;
    store.setState({ activeThreadId: 'another' });
    store.setState({ activeThreadId: thread.id, threads: [thread], composerText: 'newer draft' });
    policy.revision++;
    const next = await confirm();
    fail(new Error('private transport message'));
    await old;
    expect(fullAccessConfirmed(scope, previous)).toBe(false);
    expect(fullAccessConfirmed(scope, next)).toBe(true);
    expect(state().composerText).toBe('newer draft');
    expect(JSON.stringify(state().threads)).not.toContain('private transport message');
  });

  it('does not turn an absent or legacy personal policy into permission for automatic work', async () => {
    vi.spyOn(client, 'getSessionPolicy').mockRejectedValue(new SessionPolicyError('legacy'));
    const task = vi.spyOn(client, 'runAutonomyTaskNow').mockRejectedValue(new Error('No real job'));
    const schedule = vi.spyOn(client, 'runAutomationNow').mockRejectedValue(new Error('No schedule'));
    await state().runAutonomyTask('pending');
    await state().runAutomationJobNow('unknown-owner');
    expect(task).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();
  });

  it('keeps the displayed draft and artifact when a personal schedule receives a run', async () => {
    const sessionId = 'personal_artist';
    policy.desired = { permission_mode: 'plan' };
    policy.configured = { permission_mode: 'read-only', sandbox: 'read-only', approval_policy: 'on-request' };
    vi.spyOn(client, 'getSessionPolicy').mockResolvedValue({ ...policy, session_id: sessionId });
    const schedule = {
      id: 'daily', name: 'Report', schedule_expr: '0 9 * * *', prompt: 'Draft', revision: 2, enabled: true,
    };
    mock.request
      .mockResolvedValueOnce(Response.json({ schedules: [schedule] }))
      .mockResolvedValueOnce(Response.json({
        ok: true, session_id: sessionId, run_id: 'render-run',
        schedules: [{ ...schedule, last_run_id: 'render-run' }],
      }));
    const automations = await client.listAutomations('artist');
    const artifact = { id: 'daily', title: 'Report', kind: 'artifact' as const, artifactId: 'draft', fav: '', favBg: '' };
    const bootstrap = vi.fn();
    const select = vi.fn();
    store.setState({ automations, rightTabs: [artifact], activeRightTabId: artifact.id,
      bootstrapEcosystem: bootstrap, selectThread: select });
    await state().runAutomationJobNow('daily');
    expect(state().automations[0]).toMatchObject({ lastSessionId: sessionId, lastRunId: 'render-run' });
    expect(state().activeThreadId).toBe(thread.id);
    expect(state().composerText).toBe('synthetic input');
    expect(state().rightTabs).toEqual([artifact]);
    expect(state().activeRightTabId).toBe(artifact.id);
    expect(bootstrap).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it.each(['agent', 'session', 'missing identity', 'execution', 'invalid id'])(
    'refuses a contradictory foreground run receipt with %s and never starts a watcher or retries', async issue => {
      await confirm();
      mock.start.mockResolvedValueOnce({
        ...receipt,
        ...(issue === 'agent' && { agent_id: 'other' }),
        ...(issue === 'session' && { session_id: 'other' }),
        ...(issue === 'missing identity' && { agent_id: null }),
        ...(issue === 'execution' && { execution: { engine_id: 'other' } }),
        ...(issue === 'invalid id' && { id: '../unsafe' }),
      });
      await sendForegroundPrompt();
      expect(mock.start).toHaveBeenCalledOnce();
      expect(client.watchSessionRun).not.toHaveBeenCalled();
      expect(client.startSessionRun).not.toHaveBeenCalled();
      expect(fullAccessConfirmed(scope, policies().state.policy)).toBe(false);
    },
  );

  it('uses the original bounded path for an ordinary manual submit', async () => {
    policy.desired = { permission_mode: 'plan' };
    policy.configured = { permission_mode: 'read-only', sandbox: 'read-only', approval_policy: 'on-request' };
    await policies().load(scope);
    vi.mocked(client.startSessionRun).mockResolvedValueOnce(receipt);
    await sendForegroundPrompt();
    expect(mock.start).not.toHaveBeenCalled();
    expect(client.startSessionRun).toHaveBeenCalledOnce();
    expect(vi.mocked(client.startSessionRun).mock.calls[0][0].options).not.toHaveProperty('permission_mode');
    expect(client.watchSessionRun).toHaveBeenCalledOnce();
  });
});

describe('foreground eligibility', () => {
  it.each(['offline', 'pending roster', 'pending model', 'pending runtime', 'voice input', 'live', 'pending approvals',
    'pending task', 'active lane', 'automation', 'queue', 'engine', 'background', 'other agent', 'draft',
    'personal', 'scheduled', 'bot', 'review', 'remote', 'unverified', 'offline QA', 'offline model',
    'not native', 'wrong provider', 'ambiguous session', 'missing client', 'missing server capability', 'continuous'])(
    'refuses %s even when the policy itself is writable', async issue => {
      const loaded = await policies().load(scope);
      expect(canConfirmFullAccess(scope, loaded.policy)).toBe(true);
      const change = (patch: Partial<WorkbenchState>) => store.setState(patch);
      if (issue === 'offline') change({ cuemeshOnline: false });
      if (issue === 'pending roster') change({ liveRosterRevision: undefined });
      if (issue === 'pending model') change({ pendingModelWrite: scope.agentId });
      if (issue === 'pending runtime') change({ runtimeChangePending: true });
      if (issue === 'voice input') change({ voiceListening: true });
      if (issue === 'live') useLiveCallStore.setState({ phase: 'thinking' });
      if (issue === 'pending approvals') change({ pendingApprovalsBySession: { [session.id]: [{} as never] } });
      if (issue === 'pending task') change({ personalMemory: {
        agent_id: scope.agentId, autonomy_tasks: [{ status: 'pending' }],
      } as WorkbenchState['personalMemory'] });
      if (issue === 'active lane') change({ activeLanes: [{ status: 'running' } as never] });
      if (issue === 'automation') change({ automations: [{ agentId: scope.agentId, enabled: true } as never] });
      if (issue === 'queue') change({ queuedPrompts: [{ id: 'q', createdAt: '', text: 'queued' }] });
      if (issue === 'engine') chooseEngine();
      if (issue === 'background') change({ railView: 'plugins' });
      if (issue === 'other agent') change({ activeAgentId: 'another' });
      if (issue === 'draft') change({ threads: [{ ...thread, isDraft: true }] });
      if (issue === 'personal') {
        const id = 'personal_voxy-lead';
        change({ threads: [{ ...thread, cuemeshSessionId: id }] });
        expect(canConfirmFullAccess({ ...scope, sessionId: id }, { ...loaded.policy, session_id: id })).toBe(false);
      }
      if (issue === 'scheduled') change({ threads: [{ ...thread, scheduledJobId: 'background' }] });
      if (issue === 'bot') change({ threads: [{ ...thread, sourceChannel: 'feishu' }] });
      if (issue === 'review') change({ threads: [{ ...thread, runReview: {
        sessionId: session.id, agentId: session.agent_id, connection: 0,
      } }] });
      if (issue === 'remote') {
        const remote = { ...runtime, runtime_contract: { ...runtime.runtime_contract, execution: 'remote' } };
        change({ cuemeshRuntimes: [remote] });
      }
      if (issue === 'unverified') mock.managed.mockReturnValue(false);
      if (issue === 'offline QA') change({ cuemeshAgents: [{ ...profile, name: 'Offline QA' }] });
      if (issue === 'offline model') change({ modelCatalog: publishedCatalog('offline-qa') });
      if (issue === 'not native') change({ cuemeshRuntimes: [{ agent_id: scope.agentId, entrypoints: runtime.entrypoints }] });
      if (issue === 'wrong provider') change({ cuemeshRuntimes: [{
        ...runtime, entrypoints: { acp: { ...runtime.entrypoints.acp, protocol: 'claude-cli' } },
      }] });
      if (issue === 'ambiguous session') change({ threads: [thread, { ...thread, id: 'other' }] });
      if (issue === 'continuous') change({ persistentMode: true });
      if (issue === 'missing server capability') delete loaded.policy.capabilities.full_access_per_run;
      if (issue === 'missing client') Object.assign(client, { startConfirmedSessionRun: undefined });
      try {
        expect(canConfirmFullAccess(scope, loaded.policy)).toBe(false);
        expect(captureFullAccessGuard(scope, loaded.policy)()).toBe(false);
        expect(mock.start).not.toHaveBeenCalled();
      } finally {
        if (issue === 'missing client') Object.assign(client, { startConfirmedSessionRun: mock.start });
      }
    },
  );
});

describe('no inherited permission after restart', () => {
  it.each(['manual', 'queue drain', 'engine', 'history'])('does not dispatch stored full access from %s', async action => {
    expect(policies().state.policy).toBeNull();
    if (action === 'manual') await sendForegroundPrompt();
    if (action === 'queue drain') await state().sendPrompt('queued', { fileRefs: [] });
    if (action === 'history') await state().sendPrompt('from history', undefined, { preservePendingInputs: true });
    if (action === 'engine') {
      chooseEngine();
      const catalog = vi.spyOn(client, 'getEngineOptions').mockRejectedValue(new Error('No discovery'));
      await state().sendPrompt();
      expect(catalog).not.toHaveBeenCalled();
    }
    expect(reads).toBe(1);
    expect(mock.start).not.toHaveBeenCalled();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(client.startPersonalRun).not.toHaveBeenCalled();
    expect(state().composerText).toBe('synthetic input');
  });

  it.each(['pulse', 'task', 'schedule', 'steer', 'parallel'])('does not reuse a personal full policy on %s', async action => {
    const personal = 'personal_voxy-lead';
    const agentId = 'voxy-lead';
    const read = vi.spyOn(client, 'getSessionPolicy').mockResolvedValue({ ...nativePolicy(), session_id: personal });
    const pulse = vi.spyOn(client, 'triggerProactivePulse').mockRejectedValue(new Error('No pulse'));
    const task = vi.spyOn(client, 'runAutonomyTaskNow').mockRejectedValue(new Error('No task'));
    const schedule = vi.spyOn(client, 'runAutomationNow').mockRejectedValue(new Error('No schedule'));
    store.setState({
      activeThreadId: personal, activeAgentId: agentId,
      threads: [{ ...thread, id: personal, cuemeshSessionId: personal, agentId, running: true, activeRunId: 'busy' }],
      cuemeshAgents: [{ ...profile, id: agentId }], cuemeshRuntimes: [{ ...runtime, agent_id: agentId }],
      automations: [{ id: 'timer', agentId } as never],
    });
    if (action === 'pulse') await state().triggerProactiveCheckIn();
    if (action === 'task') await state().runAutonomyTask('job');
    if (action === 'schedule') await state().runAutomationJobNow('timer');
    if (action === 'steer') await state().steerActiveTurn('follow up');
    if (action === 'parallel') await state().sendPrompt();
    expect(read).toHaveBeenCalledWith({ sessionId: personal, agentId, connectionRevision: 0 });
    for (const call of [mock.start, pulse, task, schedule, client.startSessionRun, client.startPersonalRun, client.steerPersonalRun]) {
      expect(call).not.toHaveBeenCalled();
    }
  });
});
