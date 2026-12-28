import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import { captureRegistration, materializeRegistration, registerFinishedTurn,
  registrationScope, useLibraryRegistration } from '../stores/libraryRegistration';
import { registerOutputs, publicationClaims } from './registerOutputs';

const io = vi.hoisted(() => ({
  origin: 'http://127.0.0.1:32231', studio: 'http://127.0.0.1:32233',
  revision: 7, request: vi.fn(), account: vi.fn(), notify: vi.fn(),
}));
vi.mock('./cuemeshClient', () => ({ cuemeshClient: {
  getBaseUrl: () => io.origin, getStudioBridgeUrl: () => io.studio,
  getConnectionRevision: () => io.revision, getAuthHeaders: () => ({}),
} }));
vi.mock('./libraryIndex', () => ({
  hasLibraryCredential: () => true, libraryAccount: io.account, notifyLibraryChanged: io.notify,
}));
vi.mock('./cuemeshNextClient', () => ({ requestJson: io.request }));
vi.mock('../platform/platformAdapter', async original => ({
  ...await original<typeof import('../platform/platformAdapter')>(), resolveCueMeshOrigin: () => io.origin,
}));

const file = (path: string, toolName = 'export_file'): ChatTurn['steps'][number] => ({
  id: 'typed', status: 'done', text: 'Private trace', toolName,
  file: { name: 'Private filename', path, tag: 'M+', id: path },
});
const result: ChatTurn = {
  id: 'turn', runId: 'run', agentId: 'lead', timestamp: '', streaming: false,
  userText: 'Private prompt /artifacts/input.png', thoughtText: 'Private thoughts',
  thoughtDurationSec: '', dccRefs: [], skillChips: [], steeredNotes: [],
  replyMarkdown: '[input](input.png) [external](https://example.invalid/private)',
  fileRefs: [], imageRefs: [], steps: [file('renders/chair.png')],
  inputOwner: { sessionId: 'session', agentId: 'lead', connection: 7 },
};
const thread: WorkbenchThread = {
  id: 'thread', cuemeshSessionId: 'session', agentId: 'lead', title: 'Private title',
  projectDir: '/demo', worktreePath: '/demo/chair', eventCursor: 0, updatedAt: '', turns: [result], running: false,
};
const run = { id: 'run', session_id: 'session', agent_id: 'lead', status: 'completed' };
const scope = registrationScope(thread, 7, 'lead');
const enable = () => {
  useLibraryRegistration.getState().enable(scope, 'owner');
  return captureRegistration(scope)!;
};
const active = () => true;
const accepted = { session_id: 'session', run_id: 'run', registered: 1, skipped: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  io.revision = 7;
  io.account.mockResolvedValue('owner');
  io.request.mockResolvedValue(accepted);
});
afterEach(() => useLibraryRegistration.setState({ choices: new Map() }));

it('is off by default and does not read or send historical content', async () => {
  expect(captureRegistration(scope)).toBeUndefined();
  registerFinishedTurn(undefined, run, 'turn', thread, active, vi.fn());
  await Promise.resolve();
  expect(io.request).not.toHaveBeenCalled();
  expect(io.account).not.toHaveBeenCalled();
});

it('keeps project and single-chat opt-ins separate and moves only the exact materialized draft', () => {
  enable();
  expect(captureRegistration(registrationScope({ ...thread, id: 'another' }, 7, 'lead'))).toBeDefined();
  expect(captureRegistration(registrationScope({ ...thread, worktreePath: undefined }, 7, 'lead'))).toBeUndefined();
  expect(captureRegistration(registrationScope(thread, 8, 'lead'))).toBeUndefined();
  const draft = registrationScope(undefined, 7, 'lead');
  useLibraryRegistration.getState().enable(draft, 'owner');
  const selected = captureRegistration(draft);
  const next = { ...thread, projectDir: '', worktreePath: '' };
  expect(materializeRegistration(selected, thread, 7)).toBeUndefined();
  const moved = materializeRegistration(selected, next, 7);
  expect(moved?.scope.key).toBe(registrationScope(next, 7, 'lead').key);
  expect(captureRegistration(draft)).toBeUndefined();
  expect(captureRegistration(registrationScope({ ...next, cuemeshSessionId: 'other' }, 7, 'lead'))).toBeUndefined();
});

it('only claims actual structured deliverables, deduplicates and never exposes raw URLs, prompts or paths', () => {
  const row: ChatTurn = { ...result, steps: [
    file('renders/chair.png'), file('/demo/chair/renders/chair.png'),
    file('input.png', 'read_file'), file('/demo/chair-extra/wrong.docx'),
    file('/artifacts/tile.webp?auth=sample'), file('/artifacts/model.glb'),
    file('secret.png'), file('../escape.txt'), file('C:/foreign/demo.png'), file('file:///etc/hosts'),
    { ...file('cancelled.md'), cancelled: true }, { ...file('working.md'), status: 'running' },
    { ...file('error.md'), status: 'failed' }, { ...file('failed.cmd'), command: { exitCode: 12 } },
  ] };
  const items = publicationClaims({ ...thread, turns: [row] }, io.studio, io.origin, io.revision);
  expect(items.map(item => item.path)).toContain('renders/chair.png');
  expect(items.filter(item => item.path === 'renders/chair.png')).toHaveLength(1);
  expect(items.map(item => item.path)).toContain('/artifacts/model.glb');
  expect(JSON.stringify(items)).not.toMatch(/Private|input|foreign|wrong|auth|secret|escape|working|error|cancelled|failed|file:/);
});

it('registers one public file from one completed run and invalidates only that source', async () => {
  const expected = { session_id: 'session', agent_id: 'lead', run_id: 'run', project: '/demo/chair',
    outputs: [{ path: 'renders/chair.png', kind: 'image' }] };
  const history = { ...result, id: 'older', runId: 'old', steps: [file('old.png')] };
  registerFinishedTurn(enable(), run, 'turn', { ...thread, turns: [history, result] }, active, vi.fn());
  await vi.waitFor(() => expect(io.notify).toHaveBeenCalledExactlyOnceWith(7, 'session'));
  expect(io.request).toHaveBeenCalledExactlyOnceWith('/api/v1/library/items',
    expect.objectContaining({ method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store' }));
  expect(JSON.parse(io.request.mock.calls[0][1].body)).toEqual(expected);
});

it.each([{ status: 'cancelled' }, { status: 'running' }, { status: 'failed' }, { session_id: 'other' },
  { agent_id: 'other' }, { id: 'old' }])('skips unverified completions %j', patch => {
  const check = vi.fn(active);
  registerFinishedTurn(enable(), { ...run, ...patch }, 'turn', thread, check, vi.fn());
  expect(check).not.toHaveBeenCalled();
});

it('disabling then enabling cannot restore consent for an in-flight run', () => {
  const old = enable();
  useLibraryRegistration.getState().disable(scope);
  enable();
  const stale = () => useLibraryRegistration.getState().choices.get(scope.key) === old.choice;
  expect(stale()).toBe(false);
  registerFinishedTurn(old, run, 'turn', thread, active, vi.fn());
  expect(io.request).not.toHaveBeenCalled();
});

it.each([{...accepted, run_id: 'old'}, { ...accepted, session_id: 'other' },
  { ...accepted, registered: 0 }, { ...accepted, registered: -1, skipped: 2 },
  { ...accepted, registered: 0, skipped: 1 }])('refuses a missing, rejected or mismatched receipt %j', async receipt => {
  io.request.mockResolvedValue(receipt);
  await expect(registerOutputs(thread, 'run', enable(), active)).rejects.toThrow();
  expect(io.request).toHaveBeenCalledOnce();
  expect(io.notify).not.toHaveBeenCalled();
});

it('does not dispatch when the verified owner changes or the endpoint is replaced', async () => {
  io.account.mockResolvedValueOnce('other');
  await expect(registerOutputs(thread, 'run', enable(), active)).rejects.toThrow();
  io.account.mockImplementationOnce(() => { io.revision = 8; return 'owner'; });
  await registerOutputs(thread, 'run', enable(), active);
  expect(io.request).not.toHaveBeenCalled();
});

it('bounds each batch and reports a partial result without resubmitting accepted entries', async () => {
  const steps = Array.from({ length: 69 }, (_, i) => file('renders/chair-' + i + '.png'));
  io.request.mockResolvedValueOnce({ ...accepted, registered: 64 }).mockResolvedValueOnce({
    ...accepted, registered: 4, skipped: 1,
  });
  await expect(registerOutputs({ ...thread, turns: [{ ...result, steps }] }, 'run', enable(), active)).rejects.toThrow();
  expect(io.request.mock.calls.map(([, init]) => JSON.parse(init.body).outputs.length)).toEqual([64, 5]);
  expect(io.notify).toHaveBeenCalledTimes(2);
});
