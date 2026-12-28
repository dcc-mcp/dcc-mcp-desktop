import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from '../api/cuemeshClient';
import { useWorkbenchStore as store } from './useWorkbenchStore';
import { policyFixtureResponse } from './sessionPolicy.fixture';
import type { WorkbenchThread } from '../types/workbench';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []),
  emitBuddyEvent: vi.fn(async () => true),
}));

const initial = store.getState();
const get = store.getState;
const personal = 'personal_voxy-lead';
const file = { id: 'f', name: 'test.txt', path: 'test.txt', relativePath: 'test.txt', sizeBytes: 4,
  previewContent: 'text', ext: '.txt', language: 'text' };
const thread = (id: string): WorkbenchThread => ({
  id, cuemeshSessionId: id, agentId: 'voxy-lead', turns: [], title: 'test', running: false,
  updatedAt: '', eventCursor: -1,
});

function pendingResponse() {
  let resolve!: (response: Response) => void;
  let started!: () => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const received = new Promise<void>(done => { started = done; });
  const requests: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const policy = policyFixtureResponse(url, init);
    if (policy) return policy;
    if (!url.endsWith('/runs') || init.method !== 'POST') throw new Error('Unexpected fixture request');
    requests.push(url);
    started();
    return pending;
  }));
  return { received, requests, resolve };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Offline fixture'); }));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  store.setState({
    threads: [thread(personal), thread('work')], activeThreadId: personal,
    activeAgentId: 'voxy-lead', leadAgentId: 'voxy-lead',
    modelCatalog: { ...initial.modelCatalog, currentModel: 'sonnet', source: 'run_options',
      models: [{ value: 'sonnet', label: 'Sonnet' }] },
    composerText: 'original', pendingFiles: [file], quotedSelection: 'a note',
    autoFollowDccViewport: false, instances: [], showToast: vi.fn(), refreshActiveLanes: vi.fn(),
  });
});
afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('refused turn input recovery', () => {
  it.each([personal, 'work'])('restores only the original inputs for %s on rejection', async owner => {
    store.setState({ activeThreadId: owner });
    const transport = pendingResponse();
    const sending = get().sendPrompt();
    await transport.received;
    transport.resolve(new Response('Invalid field: options.effort: invalid type: map', { status: 422 }));
    await sending;
    expect(transport.requests).toHaveLength(1);
    expect(get().composerText).toBe('original');
    expect(get().pendingFiles).toEqual([file]);
    expect(get().draftsByThreadId[owner]).toBe('original');
    expect(get().quotedSelection).toBe('a note');
    const active = get().threads.find(t => t.id === owner)!;
    expect(active.running).toBe(false);
    expect(active.turns[0].errorText).toContain('options.effort');
    expect(active.turns[0].runId).toBeUndefined();
  });

  it('keeps a newer draft and does not attach the failed files to it', async () => {
    const transport = pendingResponse();
    const sending = get().sendPrompt();
    await transport.received;
    get().setComposerText('new draft');
    transport.resolve(new Response('invalid', { status: 422 }));
    await sending;
    expect(get().composerText).toBe('new draft');
    expect(get().pendingFiles).toEqual([]);
    expect(get().threads[0].turns[0].fileRefs).toEqual([file]);
  });

  it('never fills another conversation after switching while admission is pending', async () => {
    const transport = pendingResponse();
    const sending = get().sendPrompt();
    await transport.received;
    store.setState({ activeThreadId: 'work', composerText: 'other draft' });
    transport.resolve(new Response('invalid', { status: 422 }));
    await sending;
    expect(get().composerText).toBe('other draft');
    expect(get().pendingFiles).toHaveLength(0);
    expect(get().draftsByThreadId[personal]).toBe('original');
    expect(get().threads[1].turns).toHaveLength(0);
  });

  it('refuses a new session belonging to a different agent', async () => {
    const draft = { ...thread('draft:fixture'), isDraft: true };
    store.setState({ threads: [draft], activeThreadId: draft.id });
    vi.spyOn(client, 'createSession').mockResolvedValue({ id: 'foreign', agent_id: 'other', updated_at: '' });
    const submit = vi.spyOn(client, 'startSessionRun');
    await get().sendPrompt();
    expect(submit).not.toHaveBeenCalled();
    expect(get().activeThreadId).toBe(draft.id);
    expect(get().composerText).toBe('original');
    expect(get().pendingFiles).toEqual([file]);
  });

  it('does not submit an empty session identifier or consume the draft', async () => {
    store.setState({ threads: [{ ...thread('work'), cuemeshSessionId: ' ' }], activeThreadId: 'work' });
    const send = vi.spyOn(client, 'startSessionRun').mockRejectedValue(new Error('unexpected'));
    await get().sendPrompt();
    expect(send).not.toHaveBeenCalled();
    expect(get().composerText).toBe('original');
    expect(get().pendingFiles).toEqual([file]);
  });
});
