import { publishedCatalog as catalog } from './modelCatalog.fixture';
import { policyFixtureResponse } from './sessionPolicy.fixture';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { createPrng } from '../../scripts/lib/chaos-explorer.mjs';
import { cuemeshClient as client, type CueMeshRawMessage } from '../api/cuemeshClient';
import { discoverLiveDccs } from '../api/workbenchCommands';
import type { WorkbenchThread, StudioRuntimeConfig } from '../types/workbench';
import { parsePersistedMessagesToTurns, useWorkbenchStore as store } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []),
  discoverHostModelsNative: vi.fn(async () => null),
  emitBuddyEvent: vi.fn(async () => true),
}));

const initial = store.getState();
const get = store.getState;
const runtime: StudioRuntimeConfig = {
  backend: 'claude-code', agentName: 'Team', cuemeshUrl: '', dccMcpGatewayUrl: '',
  customDccEndpoints: [], independentMcpServers: [], autoScanLocalPorts: false,
};
function thread(id: string): WorkbenchThread {
  return { id, cuemeshSessionId: id, title: id, agentId: 'agent-' + id,
    updatedAt: '', running: false, eventCursor: 0, turns: [] };
}
type Call = { session: string; model: string | null };
const sent: Call[] = [];
let faults: string[] = [];
let actions: string[] = [];
let history: CueMeshRawMessage[] = [];
const network = async (address: string, init?: RequestInit) => {
  const policy = policyFixtureResponse(address, init);
  if (policy) return policy;
  const path = new URL(address).pathname;
  const match = path.match(/^\/api\/v1\/sessions\/([^/]+)\/runs$/);
  if (match && init?.method === 'POST') {
    const data = JSON.parse(String(init.body));
    sent.push({ session: match[1], model: data.options?.model ?? null });
    return Response.json({ id: 'r' + sent.length, session_id: match[1], status: 'queued' }, { status: 201 });
  }
  if (path.endsWith('/messages')) return Response.json({ messages: history, event_cursor: 9 });
  if (path.endsWith('/run-options')) {
    const model = path.includes('/agent-b/') ? 'default-b' : 'default-a';
    return Response.json({ models: [model, 'other'] });
  }
  if (path === '/api/config' && init?.method === 'PUT') {
    faults.push('config:503');
    return Response.json({ error: 'offline' }, { status: 503 });
  }
  throw new Error('Unexpected offline request: ' + path);
};

function reset() {
  store.setState(initial, true);
  const a = thread('a');
  store.setState({
    activeThreadId: a.id, activeAgentId: a.agentId, leadAgentId: a.agentId, threads: [a, thread('b')],
    composerText: 'fixture draft', draftsByThreadId: { a: 'fixture draft' },
    modelCatalog: catalog('default-a'), runtimeConfig: runtime, cuemeshAgents: [],
    autoSpeakReplies: false, autoFollowDccViewport: false, instances: [], queuedPrompts: [],
    refreshSessionApprovals: vi.fn(), refreshTraceLogs: vi.fn(), refreshActiveLanes: vi.fn(),
    refreshLiveDccsAndFiles: vi.fn(), refreshPersonalMemory: vi.fn(), refreshRuntimeConfig: vi.fn(),
    refreshAutomations: vi.fn(), showToast: vi.fn(),
  });
  sent.length = 0;
  history = [];
  faults = [];
  actions = [];
  vi.mocked(discoverLiveDccs).mockReset().mockResolvedValue([]);
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'watchSessionRun').mockImplementation(async ({ runId, sessionId }) => ({
    id: runId, session_id: sessionId, status: 'completed', output: 'done',
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { location: { search: '', hostname: 'localhost', pathname: '/' },
    setTimeout, clearTimeout, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('fetch', network);
  reset();
});

afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function assertRetained() {
  expect(sent).toEqual([]);
  expect(get().composerText).toBe('fixture draft');
  expect(get().threads[0].turns).toEqual([]);
  expect(get().queuedPrompts).toEqual([]);
}

const cases = {
  async 'published-default'() {
    actions.push('discover agent-a defaults', 'submit without a manual pick');
    const models = await client.discoverModelCatalog('agent-a', 'a');
    store.setState({ modelCatalog: models });
    await get().sendPrompt();
    expect(sent).toEqual([{ session: 'a', model: 'default-a' }]);
    expect(get().threads[0].turns[0]).toMatchObject({ userText: 'fixture draft', replyMarkdown: 'done' });
  },
  async 'no-model'() {
    actions.push('receive empty model catalog', 'submit draft');
    store.setState({ modelCatalog: { ...catalog(''), models: [] } });
    await get().sendPrompt();
    assertRetained();
  },
  async 'model-rejected'() {
    actions.push('select other', 'reject model write', 'read selection');
    faults.push('model:rejected');
    vi.spyOn(client, 'setAgentModel').mockRejectedValue(new Error('rejected'));
    const remember = vi.spyOn(client, 'rememberModelSelection');
    await get().selectModelOption('other');
    expect(get().modelCatalog.currentModel).toBe('default-a');
    expect(remember).not.toHaveBeenCalled();
    assertRetained();
  },
  async 'model-pending'() {
    actions.push('start selecting other', 'submit while pending', 'confirm selection');
    const write = deferred<void>();
    vi.spyOn(client, 'setAgentModel').mockReturnValue(write.promise);
    const pending = get().selectModelOption('other');
    await get().sendPrompt();
    write.resolve(undefined);
    await pending;
    assertRetained();
    expect(get().modelCatalog.currentModel).toBe('other');
  },
  async 'runtime-rejected'() {
    actions.push('switch runtime', 'return HTTP 503', 'read backend and model');
    vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(catalog('replacement'));
    vi.spyOn(client, 'listAgents').mockResolvedValue([]);
    const switching = get().switchAgentBackend('codex');
    await vi.advanceTimersByTimeAsync(450);
    await switching;
    expect(faults).toEqual(['config:503']);
    expect(get().runtimeConfig?.backend).toBe(runtime.backend);
    expect(get().modelCatalog.currentModel).toBe('default-a');
    assertRetained();
  },
  async 'stale-history'() {
    actions.push('open a', 'open b', 'finish b', 'release late a');
    const historyA = deferred<{ messages: CueMeshRawMessage[]; event_cursor: number }>();
    vi.spyOn(client, 'getSessionMessages').mockImplementation(async id =>
      id === 'a' ? historyA.promise : { messages: [], event_cursor: 0 });
    vi.spyOn(client, 'discoverModelCatalog').mockImplementation(async agent => catalog(agent));
    const a = get().selectThread('a');
    await get().selectThread('b');
    historyA.resolve({ messages: [], event_cursor: 0 });
    await a;
    expect(get().activeThreadId).toBe('b');
    expect(get().modelCatalog.currentModel).toBe('agent-b');
  },
  async 'draft-during-discovery'() {
    actions.push('submit in a', 'switch to b before inventory returns', 'finish request');
    const gate = deferred<Awaited<ReturnType<typeof discoverLiveDccs>>>();
    vi.mocked(discoverLiveDccs).mockReturnValue(gate.promise);
    const sending = get().sendPrompt();
    store.setState({ activeThreadId: 'b', activeAgentId: 'agent-b', composerText: 'other draft', modelCatalog: catalog('model-b') });
    gate.resolve([]);
    await sending;
    expect(sent).toEqual([{ session: 'a', model: 'default-a' }]);
    expect(get().composerText).toBe('other draft');
    expect(get().threads[1].turns).toHaveLength(0);
  },
  async 'message-ownership'(variant: number) {
    actions.push('receive interleaved replies', 'repeat a message', 'receive foreign record', 'project history');
    const msg = (id: string, role: string, content: string, run: string, session = 'a') =>
      ({ id, role, content, run_id: run, session_id: session });
    const first = msg('1', 'user', 'first', 'r1');
    const second = msg('2', 'user', 'second', 'r2');
    const reply = msg('3', 'assistant', 'reply', 'r2');
    const other = msg('4', 'assistant', 'other', 'r1');
    const foreign = msg('5', 'assistant', 'foreign', 'r1', 'b');
    history = [first, second, ...(variant % 2 ? [other, reply] : [reply, other]), reply,
      msg('6', 'assistant', 'reply', 'r2'), foreign];
    const response = await client.getSessionMessages('a');
    const turns = parsePersistedMessagesToTurns(response.messages, 'agent-a');
    expect(turns.map(t => [t.agentId, t.userText, t.replyMarkdown])).toEqual([
      ['agent-a', 'first', 'other'], ['agent-a', 'second', 'reply\n\nreply'],
    ]);
  },
  async 'agent-default'(variant: number) {
    actions.push('load agent profile', 'use declared default without user choice');
    const model = 'profile-' + variant;
    store.setState({
      modelCatalog: initial.modelCatalog,
      cuemeshAgents: [{ id: 'agent-a', name: 'test', model, provider: null, avatar: null, description: '', instructions: '' }],
    });
    await get().sendPrompt();
    expect(sent).toEqual([{ session: 'a', model }]);
    expect(get().threads[0].turns[0].modelUsed).toBe(model);
  },
  async 'empty-auto'() {
    actions.push('load placeholder without a runtime default', 'submit');
    store.setState({ modelCatalog: initial.modelCatalog });
    await get().sendPrompt();
    assertRetained();
  },
  async 'acp-refusal'() {
    actions.push('open session catalog', 'reject session option', 'inspect agent defaults');
    faults.push('session option:rejected');
    store.setState({ modelCatalog: { ...catalog('default-a'), source: 'acp_options', modelConfigId: 'model' } });
    vi.spyOn(client, 'setSessionAcpOption').mockRejectedValue(new Error('unavailable'));
    const agent = vi.spyOn(client, 'setAgentModel').mockResolvedValue(undefined);
    await get().selectModelOption('other');
    expect(agent).not.toHaveBeenCalled();
    expect(get().modelCatalog.currentModel).toBe('default-a');
    assertRetained();
  },
  async 'stale-choice'(variant: number) {
    actions.push('select in a', 'open b', 'resolve late model selection');
    const write = deferred<void>();
    vi.spyOn(client, 'setAgentModel').mockReturnValue(write.promise);
    const pending = get().selectModelOption('other');
    const model = 'model-' + variant;
    store.setState({ activeThreadId: 'b', activeAgentId: 'agent-b', modelCatalog: catalog(model) });
    write.resolve(undefined);
    await pending;
    expect(get().modelCatalog.currentModel).toBe(model);
    expect(sent).toHaveLength(0);
  },
  async 'partial-runtime'() {
    actions.push('switch runtime', 'receive incomplete acknowledgement');
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) => {
      if (new URL(address).pathname !== '/api/config') return network(address, init);
      faults.push('config:partial');
      return Response.json({ config: { agentName: 'Team' } });
    });
    vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(catalog('replacement'));
    vi.spyOn(client, 'listAgents').mockResolvedValue([]);
    const pending = get().switchAgentBackend('codex');
    await vi.advanceTimersByTimeAsync(450);
    await pending;
    expect(faults).toEqual(['config:partial']);
    expect(get().runtimeConfig?.backend).toBe(runtime.backend);
    expect(get().modelCatalog.currentModel).toBe('default-a');
    assertRetained();
  },
  async 'confirmed-auto'() {
    actions.push('load server-published automatic runtime option', 'submit');
    store.setState({ modelCatalog: catalog('default') });
    await get().sendPrompt();
    expect(sent).toEqual([{ session: 'a', model: null }]);
    expect(get().composerText).toBe('');
  },
  async 'new-agent-draft'() {
    actions.push('open a scoped catalog', 'create a draft for b', 'submit under b');
    store.setState({ modelCatalog: await client.discoverModelCatalog('agent-a', 'a') });
    const create = vi.spyOn(client, 'createSession').mockResolvedValue({
      id: 'fresh-b', agent_id: 'agent-b', updated_at: '',
    });
    await get().createNewThread('agent-b');
    get().setComposerText('new b');
    await get().sendPrompt();
    expect(create).toHaveBeenCalledOnce();
    expect(sent).toEqual([{ session: 'fresh-b', model: 'default-b' }]);
    expect(get().activeThreadId).toBe('fresh-b');
  },
  async 'stale-retry'() {
    actions.push('retry failed a', 'open b before reconciliation', 'complete reconciliation');
    const a = thread('a');
    const failed = { id: 'previous', userText: 'failed in a', errorText: 'rejected' };
    a.turns = [failed as WorkbenchThread['turns'][number]];
    store.setState({ threads: [a, thread('b')] });
    const gate = deferred<Awaited<ReturnType<typeof client.getUnresolvedRuns>>>();
    vi.spyOn(client, 'getUnresolvedRuns').mockReturnValue(gate.promise);
    const retry = get().retryFailedTurn('previous');
    store.setState({ activeThreadId: 'b', activeAgentId: 'agent-b', composerText: 'draft in b', modelCatalog: catalog('model-b') });
    gate.resolve([]);
    await retry;
    expect(sent).toEqual([]);
    expect(get().composerText).toBe('draft in b');
    expect(get().threads[0].turns[0].errorText).toBe('rejected');
    expect(get().threads[1].turns).toHaveLength(0);
  },
  async 'retry-after-model-rejection'() {
    actions.push('reject model switch', 'explicitly submit using confirmed model');
    vi.spyOn(client, 'setAgentModel').mockRejectedValue(new Error('offline'));
    faults.push('model:offline');
    await get().selectModelOption('other');
    await get().sendPrompt();
    expect(sent).toEqual([{ session: 'a', model: 'default-a' }]);
  },
  async 'agent-save-failure'() {
    actions.push('accept session selection', 'skip optional agent save', 'check confirmed session model');
    store.setState({ modelCatalog: { ...catalog('default-a'), source: 'acp_options', modelConfigId: 'model' } });
    const session = vi.spyOn(client, 'setSessionAcpOption').mockResolvedValue(undefined);
    const agent = vi.spyOn(client, 'setAgentModel').mockRejectedValue(new Error('offline'));
    await get().selectModelOption('other');
    expect(session.mock.calls).toEqual([['a', 'model', 'other']]);
    expect(agent).not.toHaveBeenCalled();
    expect(get().modelCatalog.currentModel).toBe('other');
    assertRetained();
  },
  async 'missing-runtime-route'(variant: number) {
    const status = variant % 2 ? 404 : 405;
    actions.push('switch runtime', 'receive unsupported route', 'check persistent configuration');
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) => {
      if (new URL(address).pathname !== '/api/config') return network(address, init);
      faults.push('config:' + status);
      return Response.json({ error: 'unsupported' }, { status });
    });
    await expect(client.updateRuntimeConfig({ backend: 'codex' })).rejects.toThrow();
    expect(faults).toEqual(['config:' + status]);
    assertRetained();
  },
  async 'admission-during-switch'() {
    actions.push('start a runtime switch', 'submit before the server confirms', 'reject switch');
    const response = deferred<Response>();
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) => {
      if (new URL(address).pathname !== '/api/config') return network(address, init);
      faults.push('config:pending');
      return response.promise;
    });
    vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(catalog('replacement'));
    vi.spyOn(client, 'listAgents').mockResolvedValue([]);
    const changing = get().switchAgentBackend('codex');
    await vi.advanceTimersByTimeAsync(5);
    await get().sendPrompt();
    response.resolve(Response.json({ error: 'offline' }, { status: 503 }));
    await vi.advanceTimersByTimeAsync(450);
    await changing;
    expect(faults).toEqual(['config:pending']);
    expect(get().activeThreadId).toBe('a');
    expect(get().modelCatalog.currentModel).toBe('default-a');
    assertRetained();
  },
  async 'slow-catalog'() {
    actions.push('open b', 'submit before catalog finishes', 'confirm b', 'submit again');
    const choice = deferred<ReturnType<typeof catalog>>();
    vi.spyOn(client, 'discoverModelCatalog').mockReturnValue(choice.promise);
    const opening = get().selectThread('b');
    get().setComposerText('draft in b');
    await get().sendPrompt();
    const before = { sent: sent.slice(), draft: get().composerText };
    choice.resolve(catalog('default-b'));
    await opening;
    expect(before).toEqual({ sent: [], draft: 'draft in b' });
    await get().sendPrompt();
    expect(sent).toEqual([{ session: 'b', model: 'default-b' }]);
  },
  async 'rollback-unconfirmed'() {
    actions.push('accept session model', 'fail post-switch persistence and rollback', 'try submitting unconfirmed model');
    store.setState({ modelCatalog: { ...catalog('default-a'), source: 'acp_options', modelConfigId: 'model' } });
    const session = vi.spyOn(client, 'setSessionAcpOption')
      .mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
    const agent = vi.spyOn(client, 'setAgentModel').mockRejectedValue(new Error('rejected'));
    vi.spyOn(client, 'rememberModelSelection').mockImplementationOnce(() => {
      throw new Error('storage unavailable');
    });
    faults.push('persistence:rejected', 'session recovery:unconfirmed');
    await get().selectModelOption('other');
    await get().sendPrompt();
    expect(agent).not.toHaveBeenCalled();
    expect(session).toHaveBeenCalledTimes(2);
    expect(get().modelCatalog.currentModel).toBe('');
    expect(get().modelCatalog.models).toEqual([]);
    assertRetained();
  },
  async 'session-ledger'(variant: number) {
    actions.push('interleave same-id messages and retries', 'read both session ledgers');
    const rng = createPrng(variant + 1);
    const expected = new Map<string, CueMeshRawMessage[]>();
    for (const session of ['a', 'b']) expected.set(session, []);
    for (let i = 0; i < 32; i++) {
      const session = rng() < .5 ? 'a' : 'b';
      const rows = expected.get(session)!;
      const id = String(rows.length);
      const record = { id, session_id: session, role: rows.length % 2 ? 'assistant' : 'user',
        content: session + '-' + id, run_id: 'run-' + Math.floor(rows.length / 2) };
      rows.push(record);
      history.push(record);
      if (rng() < .5) history.push({ ...rows[Math.floor(rng() * rows.length)] });
    }
    for (const [session, records] of expected) {
      const result = await client.getSessionMessages(session);
      expect(result.messages).toEqual(records);
      expect(result.event_cursor).toBe(9);
    }
  },
  async 'pending-queue'() {
    actions.push('start a', 'queue a follow-up', 'remove the available model before admission returns');
    const gate = deferred<Awaited<ReturnType<typeof discoverLiveDccs>>>();
    vi.mocked(discoverLiveDccs).mockReturnValue(gate.promise);
    const first = get().sendPrompt('first');
    await get().sendPrompt('queued');
    store.setState({ modelCatalog: { ...catalog(''), models: [] } });
    gate.resolve([]);
    await first;
    expect(sent).toEqual([{ session:'a', model:'default-a' }]);
    expect(get().queuedPrompts.map(q => [q.threadId, q.text])).toEqual([['a', 'queued']]);
  },
  async 'collaboration-role'(variant: number) {
    const roles = variant % 2 ? ['worker', 'reviewer'] : ['reviewer', 'worker'];
    actions.push('open two child sessions', 'reopen first session', 'inspect parent and role');
    const sessions = ['a', 'b'].map((id, index) => ({
      sessionId: id, parentSessionId: 'parent-' + id, role: roles[index], agentId: 'agent-' + id, label: 'shared',
    }));
    for (const child of [...sessions, sessions[0]]) get().openSessionTab(child);
    const tabs = get().rightTabs.filter(t => t.kind === 'session');
    expect(tabs.map(t => [t.sessionId, t.parentSessionId, t.agentId, t.subagentRole])).toEqual([
      ['a', 'parent-a', 'agent-a', roles[0]], ['b', 'parent-b', 'agent-b', roles[1]],
    ]);
    expect(get().activeRightTabId).toBe(tabs[0].id);
  },
};

type Scenario = keyof typeof cases;
type Step = { scenario: Scenario; variant: number };
type Observation = Step & {
  step: number;
  actions: string[];
  faults: string[];
  sent: Call[];
  active: string | null;
  model: string;
  backend?: string;
  draftRetained: boolean;
  priorDraftRetained: boolean;
  queued: number;
  ok: boolean;
};

function plan(seed: number, count: number): Step[] {
  const rng = createPrng(seed);
  const pool: Scenario[] = [];
  return Array.from({ length: count }, () => {
    if (!pool.length) pool.push(...Object.keys(cases) as Scenario[]);
    const [scenario] = pool.splice(Math.floor(rng() * pool.length), 1);
    return { scenario, variant: Math.floor(rng() * 10000) };
  });
}

const schema = 'workbench-chaos/v1';
const suite = createHash('sha256');
for (const path of ['src/stores/workbenchChaos.test.ts', 'src/stores/modelCatalog.fixture.ts', 'scripts/lib/chaos-explorer.mjs']) {
  suite.update(readFileSync(path, 'utf8').replaceAll('\r\n', '\n'));
}
const suiteHash = suite.digest('hex');
const options = process.env.DCC_BUDDY_CHAOS_OPTIONS;
const settings = options ? JSON.parse(options) : { seed: 70448363, steps: Object.keys(cases).length };
const replay = settings.replay ? JSON.parse(readFileSync(settings.replay, 'utf8')) : null;
const seed = replay?.seed ?? settings.seed;
const schedule: Step[] = replay ? replay.schedule : plan(seed, settings.steps);
const fingerprint = createHash('sha256').update(JSON.stringify(schedule)).digest('hex');
if (replay && (replay.schema !== schema || replay.suiteHash !== suiteHash || replay.fingerprint !== fingerprint ||
    !Number.isInteger(seed) || seed < 1 || seed > 0xffffffff ||
    !Array.isArray(schedule) || !schedule.length || schedule.length > 500 ||
    schedule.some(s => !s || !Object.hasOwn(cases, s.scenario) || !Number.isInteger(s.variant) || s.variant < 0 || s.variant > 9999))) {
  throw new Error('Invalid or incompatible workbench replay');
}
const trace: Observation[] = [];

afterAll(() => {
  if (!settings.out) return;
  const path = resolve(settings.out);
  mkdirSync(dirname(path), { recursive: true });
  const firstFailure = trace.find(row => !row.ok) ?? null;
  writeFileSync(path, JSON.stringify({
    schema, seed, suiteHash, fingerprint, schedule, firstFailure, trace,
  }, null, 2) + '\n', { flag: 'wx' });
});

describe('offline workbench transitions', () => {
  it.each(schedule.map((entry, i) => ({ ...entry, step: i + 1 })))(
    '$step $scenario', async ({ scenario, variant, step }) => {
      let ok = false;
      try {
        await cases[scenario](variant);
        ok = true;
      } finally {
        trace.push({
          step, scenario, variant, actions, faults, sent: sent.slice(),
          active: get().activeThreadId, model: get().modelCatalog.currentModel,
          backend: get().runtimeConfig?.backend, draftRetained: get().composerText === 'fixture draft',
          priorDraftRetained: get().draftsByThreadId.a === 'fixture draft',
          queued: get().queuedPrompts.length, ok,
        });
      }
    },
  );
});
