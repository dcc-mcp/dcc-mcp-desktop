import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import { notifyProjectRegistryChanged } from '../api/projectRegistry';
import {
  captureRegistration, materializeRegistration, registerFinishedTurn, registrationScope, useLibraryRegistration,
} from './libraryRegistration';

const io = vi.hoisted(() => ({
  managed: true, revision: 7, origin: 'http://127.0.0.1:32231',
  account: vi.fn(), post: vi.fn(), plain: vi.fn(), notify: vi.fn(), state: vi.fn(),
}));
vi.mock('../api/cuemeshClient', () => ({ cuemeshClient: {
  getConnectionRevision: () => io.revision, getBaseUrl: () => io.origin,
  getStudioBridgeUrl: () => 'http://127.0.0.1:32233', getAuthHeaders: () => ({}),
} }));
vi.mock('../api/desktopManagement', () => ({ desktopManaged: () => io.managed, desktopLibrary: io.post }));
vi.mock('../api/libraryIndex', () => ({
  hasLibraryCredential: () => true, libraryAccount: io.account, notifyLibraryChanged: io.notify,
}));
vi.mock('../api/cuemeshNextClient', () => ({ requestJson: io.plain }));
vi.mock('./useWorkbenchStore', () => ({ useWorkbenchStore: { getState: io.state } }));
vi.mock('../platform/platformAdapter', async original => ({
  ...await original<typeof import('../platform/platformAdapter')>(), resolveCueMeshOrigin: () => io.origin,
}));

let visible = false;
let focused = false;
let sequence = 0;
const fail = vi.fn();
const prefs = useLibraryRegistration.getState;
const active = () => true;

function completed(runId: string, path = 'outputs/shot.png'): ChatTurn {
  return {
    id: 'turn-' + runId, runId, agentId: 'lead', timestamp: '', streaming: false,
    userText: 'user input', replyMarkdown: '[external](https://example.invalid/input.png)',
    thoughtText: 'internal only', thoughtDurationSec: '', steeredNotes: [],
    fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [],
    inputOwner: { sessionId: 'session', agentId: 'lead', connection: 7 },
    steps: [{ id: 'write', toolName: 'export_file', text: 'private tool details', status: 'done',
      file: { id: 'file', path, name: 'shot', tag: 'M+' } }],
  };
}

function fixture() {
  const run = { id: 'run-' + ++sequence, session_id: 'session', agent_id: 'lead', status: 'completed' };
  const turn = completed(run.id);
  const thread: WorkbenchThread = {
    id: 'thread', agentId: 'lead', cuemeshSessionId: 'session', title: 'private title', projectDir: '/qa',
    worktreePath: '/qa/wt', turns: [completed('older', 'unrelated.png'), turn], running: false,
    eventCursor: 0, updatedAt: '',
  };
  const scope = registrationScope(thread, 7, thread.agentId);
  prefs().enable(scope, 'owner');
  const selected = captureRegistration(scope)!;
  const submit = (current = active) => registerFinishedTurn(selected, run, turn.id, thread, current, fail);
  return { selected, scope, run, turn, thread, submit };
}

async function settled() {
  await vi.dynamicImportSettled();
  await Promise.resolve();
}
function foreground() {
  visible = focused = true;
  window.dispatchEvent(new Event('focus'));
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  visible = focused = false;
  io.managed = true;
  io.revision = 7;
  const doc = Object.assign(new EventTarget(), { hasFocus: () => focused });
  Object.defineProperties(doc, {
    hidden: { get: () => !visible }, visibilityState: { get: () => visible ? 'visible' : 'hidden' },
  });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', doc);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Offline fixture'); }));
  io.account.mockResolvedValue('owner');
  const accept = async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return { session_id: body.session_id, run_id: body.run_id, registered: body.outputs.length, skipped: 0 };
  };
  io.post.mockImplementation(accept);
  io.plain.mockImplementation(accept);
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  useLibraryRegistration.setState({ choices: new Map() });
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it.each(['hidden', 'unfocused'])('waits while %s and posts only this turn once on foreground', async reason => {
  visible = reason === 'unfocused';
  focused = reason === 'hidden';
  const { submit, run } = fixture();
  submit();
  submit();
  window.dispatchEvent(new Event('focus'));
  document.dispatchEvent(new Event('visibilitychange'));
  await settled();
  expect(io.account).not.toHaveBeenCalled();
  expect(io.post).not.toHaveBeenCalled();
  foreground();
  foreground();
  await settled();
  expect(io.account).toHaveBeenCalledOnce();
  expect(io.post).toHaveBeenCalledOnce();
  expect(io.post.mock.calls[0][0]).toBe('/api/v1/library/items');
  expect(JSON.parse(io.post.mock.calls[0][1].body)).toEqual({
    session_id: 'session', agent_id: 'lead', run_id: run.id, project: '/qa/wt',
    outputs: [{ kind: 'image', path: 'outputs/shot.png' }],
  });
  expect(io.notify).toHaveBeenCalledExactlyOnceWith(7, 'session');
  expect(fail).not.toHaveBeenCalled();
});

it.each(['off', 'reenabled', 'owner', 'connection', 'managed', 'pagehide'])(
  'discards pending work on %s before account or registration I/O', async reason => {
    const { scope, submit } = fixture();
    let current = true;
    submit(() => current);
    if (reason === 'off' || reason === 'reenabled') prefs().disable(scope);
    if (reason === 'reenabled') prefs().enable(scope, 'owner');
    if (reason === 'owner') current = false;
    if (reason === 'connection') { io.revision++; notifyProjectRegistryChanged(io.revision); }
    if (reason === 'managed') io.managed = false;
    if (reason === 'pagehide') window.dispatchEvent(new Event('pagehide'));
    foreground();
    await settled();
    expect(io.account).not.toHaveBeenCalled();
    expect(io.post).not.toHaveBeenCalled();
    expect(io.plain).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
    if (reason === 'connection') expect(captureRegistration(scope)).toBeUndefined();
  },
);

it('never transfers an existing unbound chat or a pending draft to another agent or channel', () => {
  const { thread } = fixture();
  const chat = { ...thread, worktreePath: undefined, projectDir: undefined };
  const original = registrationScope(chat, 7, 'lead');
  prefs().enable(original, 'owner');
  const enabled = captureRegistration(original);
  expect(materializeRegistration(enabled, { ...chat, cuemeshSessionId: 'other' }, 7)).toBeUndefined();
  expect(captureRegistration(original)).toBeDefined();
  const draft = registrationScope(undefined, 7, 'lead');
  prefs().enable(draft, 'owner');
  const choice = captureRegistration(draft);
  for (const change of [{ agentId: 'other' }, { cuemeshSessionId: 'personal_lead' },
    { cuemeshSessionId: 'draft:lead:other' }, { sourceChannel: 'wechat' as const }, { external_id: 'outside', importSource: 'external' }]) {
    expect(materializeRegistration(choice, { ...chat, cuemeshSessionId: 'fresh', ...change }, 7)).toBeUndefined();
  }
  expect(captureRegistration(draft)).toEqual(choice);
  const fresh = { ...chat, cuemeshSessionId: 'fresh' };
  const moved = materializeRegistration(choice, fresh, 7);
  expect(moved?.scope.key).toBe(registrationScope(fresh, 7, 'lead').key);
  expect(captureRegistration(draft)).toBeUndefined();
  expect(materializeRegistration(choice, { ...chat, cuemeshSessionId: 'late' }, 7)).toBeUndefined();
});

it('does not replay an uncertain POST after another focus or duplicate completion', async () => {
  const { submit } = fixture();
  io.post.mockRejectedValueOnce(new Error('unknown outcome'));
  submit();
  foreground();
  await settled();
  expect(fail).toHaveBeenCalledOnce();
  submit();
  foreground();
  await settled();
  expect(io.post).toHaveBeenCalledOnce();
  expect(io.notify).not.toHaveBeenCalled();
});

it('rechecks the account before posting and retires the obsolete consent', async () => {
  const { scope, submit } = fixture();
  io.account.mockResolvedValueOnce('replacement');
  submit();
  foreground();
  await settled();
  expect(io.account).toHaveBeenCalledOnce();
  expect(io.post).not.toHaveBeenCalled();
  expect(captureRegistration(scope)).toBeUndefined();
  expect(fail).toHaveBeenCalledOnce();
});

it('does not let a slow account check regain permission after off and on', async () => {
  visible = focused = true;
  let finish!: (account: string) => void;
  io.account.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
  const { submit, scope } = fixture();
  submit();
  await vi.waitFor(() => expect(io.account).toHaveBeenCalledOnce());
  prefs().disable(scope);
  prefs().enable(scope, 'owner');
  finish('owner');
  await settled();
  foreground();
  await settled();
  expect(io.post).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
});

it.each(['unmanaged', 'ssr', 'foreground'])('preserves immediate registration for %s', async kind => {
  const { submit } = fixture();
  if (kind === 'unmanaged') io.managed = false;
  if (kind === 'ssr') { vi.stubGlobal('window', undefined); vi.stubGlobal('document', undefined); }
  if (kind === 'foreground') visible = focused = true;
  submit();
  await settled();
  expect(io.account).toHaveBeenCalledOnce();
  expect(kind === 'unmanaged' ? io.plain : io.post).toHaveBeenCalledOnce();
});

it('retains the newest eight completed turns, releases listeners and never sends an evicted run', async () => {
  const { thread, scope } = fixture();
  const selected = captureRegistration(scope)!;
  const submitted: string[] = [];
  const add = vi.spyOn(window, 'addEventListener');
  const remove = vi.spyOn(window, 'removeEventListener');
  for (let i = 0; i < 10; i++) {
    const runId = 'batch-' + i;
    const turn = completed(runId);
    submitted.push(runId);
    registerFinishedTurn(selected, { id: runId, agent_id: 'lead', session_id: 'session', status: 'completed' },
      turn.id, { ...thread, turns: [turn] }, active, fail);
  }
  expect(add.mock.calls.filter(([name]) => name === 'focus')).toHaveLength(1);
  expect(io.account).not.toHaveBeenCalled();
  foreground();
  await settled();
  const posted = io.post.mock.calls.map(([, init]) => JSON.parse(init.body).run_id);
  expect(posted.sort()).toEqual(submitted.slice(-8));
  expect(remove.mock.calls.filter(([name]) => name === 'focus')).toHaveLength(1);
  foreground();
  await settled();
  expect(io.post).toHaveBeenCalledTimes(8);
});

it('keeps the original session and project through the delay, even when project consent is shared', async () => {
  const { selected, run, turn, thread, submit } = fixture();
  const foreign = { ...thread, id: 'another', cuemeshSessionId: 'other',
    turns: [{ ...turn, inputOwner: { ...turn.inputOwner!, sessionId: 'other' } }] };
  registerFinishedTurn(selected, { ...run, session_id: 'other' }, turn.id, foreign, active, fail);
  registerFinishedTurn(selected, run, turn.id, { ...thread, worktreePath: '/different' }, active, fail);
  registerFinishedTurn(selected, run, turn.id, {
    ...thread, turns: [{ ...turn, inputOwner: { ...turn.inputOwner!, connection: 6 } }],
  }, active, fail);
  foreground();
  await settled();
  expect(io.account).not.toHaveBeenCalled();
  expect(io.post).not.toHaveBeenCalled();
  submit();
  await settled();
  expect(io.post).toHaveBeenCalledOnce();
});

it('cancels another project on account change but ignores same-connection list refreshes', async () => {
  const { submit, scope } = fixture();
  submit();
  notifyProjectRegistryChanged(io.revision);
  expect(captureRegistration(scope)).toBeDefined();
  prefs().enable(registrationScope(undefined, 7, 'lead', '/another'), 'other');
  expect(captureRegistration(scope)).toBeUndefined();
  foreground();
  await settled();
  expect(io.account).not.toHaveBeenCalled();
  expect(io.post).not.toHaveBeenCalled();
});

it('an in-flight failure cannot revoke a replacement choice or schedule a retry', async () => {
  const { submit, scope } = fixture();
  let reject!: (error: Error) => void;
  io.post.mockImplementationOnce(() => new Promise((_resolve, refuse) => { reject = refuse; }));
  submit();
  foreground();
  await vi.waitFor(() => expect(io.post).toHaveBeenCalledOnce());
  prefs().disable(scope);
  prefs().enable(scope, 'owner');
  const fresh = captureRegistration(scope);
  reject(new Error('Owner changed'));
  await settled();
  foreground();
  await settled();
  expect(fail).not.toHaveBeenCalled();
  expect(io.post).toHaveBeenCalledOnce();
  expect(captureRegistration(scope)?.choice).toBe(fresh?.choice);
});

it('does not promote untrusted Markdown, proactive text or an unsuccessful tool into output metadata', async () => {
  const { selected, thread, run, turn } = fixture();
  const onlyLinks = { ...turn, steps: [{ ...turn.steps[0], status: 'failed' as const }] };
  registerFinishedTurn(selected, run, turn.id, { ...thread, turns: [onlyLinks] }, active, fail);
  const proactive = { ...turn, source: 'proactive', runId: run.id + '-proactive' };
  registerFinishedTurn(selected, { ...run, id: proactive.runId }, turn.id, { ...thread, turns: [proactive] }, active, fail);
  foreground();
  await settled();
  expect(io.account).not.toHaveBeenCalled();
  expect(io.post).not.toHaveBeenCalled();
});

it('refuses project draft materialization by another agent and protects an existing target opt-in', () => {
  const { thread } = fixture();
  const draft = registrationScope({ ...thread, id: 'draft:lead:1', cuemeshSessionId: 'draft:lead:1', isDraft: true }, 7, 'lead');
  const selected = captureRegistration(draft);
  expect(materializeRegistration(selected, { ...thread, agentId: 'other' }, 7)).toBeUndefined();
  expect(materializeRegistration(selected, thread, 8)).toBeUndefined();
  expect(materializeRegistration(selected, thread, 7)?.scope.key).toBe(draft.key);
  const chat = { ...thread, projectDir: '', worktreePath: '' };
  const source = registrationScope(undefined, 7, 'lead');
  const target = registrationScope(chat, 7, 'lead');
  prefs().enable(source, 'owner');
  prefs().enable(target, 'owner');
  const original = captureRegistration(target);
  expect(materializeRegistration(captureRegistration(source), chat, 7)).toBeUndefined();
  expect(captureRegistration(target)?.choice).toBe(original?.choice);
});

it('captures only completed publication metadata before later mutations of the original turn', async () => {
  const { submit, turn, thread } = fixture();
  submit();
  turn.steps[0].file!.path = 'late.png';
  turn.steps.push(...completed('second', 'next.png').steps);
  thread.turns.push(completed('third', 'private.png'));
  foreground();
  await settled();
  expect(io.post).toHaveBeenCalledOnce();
  expect(JSON.parse(io.post.mock.calls[0][1].body).outputs).toEqual([{ path: 'outputs/shot.png', kind: 'image' }]);
});

it('returns to the queue if focus is lost while loading the sender, before any attempt', async () => {
  const { submit } = fixture();
  visible = focused = true;
  submit();
  focused = false;
  await settled();
  expect(io.account).not.toHaveBeenCalled();
  foreground();
  await settled();
  expect(io.post).toHaveBeenCalledOnce();
});

it('drops both listeners immediately when consent is disabled and allows a different later run', async () => {
  const { submit, scope } = fixture();
  const removeWindow = vi.spyOn(window, 'removeEventListener');
  const removeDocument = vi.spyOn(document, 'removeEventListener');
  submit();
  prefs().disable(scope);
  expect(removeWindow).toHaveBeenCalledWith('focus', expect.any(Function));
  expect(removeDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  const fresh = fixture();
  fresh.submit();
  foreground();
  await settled();
  expect(io.post).toHaveBeenCalledOnce();
  expect(JSON.parse(io.post.mock.calls[0][1].body).run_id).toBe(fresh.run.id);
});

it.each([true, false])('revalidates the live workbench when deferred callbacks are collected (same owner=%s)', async matches => {
  const { thread, submit } = fixture();
  io.state.mockReturnValue({
    cuemeshOnline: true, liveRosterRevision: 7,
    threads: [{ ...thread, worktreePath: matches ? thread.worktreePath : '/unrelated' }],
  });
  const native = WeakRef;
  try {
    vi.stubGlobal('WeakRef', class { deref() { return undefined; } });
    submit();
  } finally {
    vi.stubGlobal('WeakRef', native);
  }
  expect(io.state).not.toHaveBeenCalled();
  foreground();
  await settled();
  expect(io.state).toHaveBeenCalled();
  expect(io.account).toHaveBeenCalledTimes(matches ? 1 : 0);
  expect(io.post).toHaveBeenCalledTimes(matches ? 1 : 0);
});

it('declines an obsolete generation without waiting for a wakeup event', async () => {
  const { submit } = fixture();
  submit();
  io.revision++;
  foreground();
  await settled();
  expect(io.account).not.toHaveBeenCalled();
  expect(io.post).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
});
