import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { listRunningDccWindows } from '../api/workbenchCommands';
import i18n from '../i18n';
import * as dccTarget from '../lib/dccRunTarget';
import type { DccRunIntent, WorkbenchThread } from '../types/workbench';
import { publishedCatalog } from './modelCatalog.fixture';
import { policyFixtureResponse } from './sessionPolicy.fixture';
import { useWorkbenchStore } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async (load) => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  emitBuddyEvent: vi.fn(async () => true),
  listRunningDccWindows: vi.fn(async () => []),
  listProgressiveSkills: vi.fn(async () => []),
}));

const agent = 'voxy-lead';
const personal = 'personal_' + agent;
const origin = 'http://127.0.0.1:7474';
const id = 'a0000001-0000-4000-8000-000000000001';
const row = {
  id, app: 'maya', host_pid: 101, label: 'Maya', instance_type: 'gui', access_mode: 'allow',
};
const other = { ...row, id: 'b0000002-0000-4000-8000-000000000002', host_pid: 202 };
const search = '?workbench=personal&surface=auroraview&dcc=maya&instanceId=' + id + '&dccPid=101';
const binding = { id, app: row.app, pid: row.host_pid };
const intent: DccRunIntent = { refs: [], target: { kind: 'instance', binding } };
const attrs = { gateway_session: id, instance_id: id, dcc_lock: id, pid: 101 };
const context = { kind: 'dcc', app: 'maya', attrs };
const state = useWorkbenchStore.getState;
const initial = state();
const inventory = vi.fn<() => unknown>();
const submitted = vi.fn<(url: string, body: Record<string, unknown>) => Response>();

function selectThread(session = 'work', running = false) {
  const thread: WorkbenchThread = {
    id: session, cuemeshSessionId: session, agentId: agent, title: 'Fixture', running,
    activeRunId: running ? 'existing' : undefined, eventCursor: 0, updatedAt: '', turns: [],
    isDraft: session.startsWith('draft:'),
  };
  useWorkbenchStore.setState({ activeThreadId: session, threads: [thread] });
}

beforeEach(() => {
  vi.stubGlobal('window', { location: new URL(origin + '/' + search) });
  inventory.mockReset().mockReturnValue({ instances: [other, row] });
  submitted.mockReset().mockImplementation((url, body) => Response.json({
    id: 'run-linked', agent_id: agent, status: 'queued', context: body.context,
    session_id: url.includes('/personal/') ? personal : 'work', dcc_lock: body.dcc_lock,
    ...(url.includes('/personal/') && { personal_session_id: personal }),
  }));
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (input === origin + '/api/v1/dcc/instances' && init?.method === 'GET') {
      return Response.json(await inventory());
    }
    if (init?.method === 'POST') return submitted(input, JSON.parse(String(init.body)));
    return policyFixtureResponse(input, init) ?? new Response(null, { status: 404 });
  }));
  vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ id: 'run-linked', status: 'completed' });
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
  vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(publishedCatalog());
  useWorkbenchStore.setState({
    leadAgentId: agent, activeAgentId: agent, modelCatalog: publishedCatalog(), showToast: vi.fn(),
    activeBoundDccId: other.id, composerText: 'Inspect the current scene', autoFollowDccViewport: false,
    refreshActiveLanes: vi.fn(async () => {}),
    // Secondary post-turn refreshes do not participate in run admission.
    refreshLiveDccsAndFiles: vi.fn(async () => {}),
    refreshSceneOutliner: vi.fn(async () => {}),
    refreshPersonalMemory: vi.fn(async () => {}),
    refreshRuntimeConfig: vi.fn(async () => {}),
    refreshTraceLogs: vi.fn(async () => {}),
  });
  selectThread();
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('linked DCC run requests', () => {
  it.each([
    ['work', 'empty'], [personal, 'empty'], ['work', '503'], [personal, '503'],
  ])('does not let an older poll replace two verified send reads on %s (%s)', async (session, fault) => {
    selectThread(session);
    let finish!: (response: Response) => void;
    const older = new Promise<Response>(resolve => { finish = resolve; });
    vi.mocked(fetch).mockImplementationOnce(() => older);
    const poll = state().refreshLiveDccs();
    inventory.mockReturnValueOnce({ instances: [row] }).mockImplementationOnce(async () => {
      finish(fault === '503' ? new Response(null, { status: 503 }) : Response.json({ instances: [] }));
      await poll;
      return { instances: [row] };
    });

    await state().sendPrompt();
    expect(inventory).toHaveBeenCalledTimes(2);
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(submitted.mock.calls[0][1].context).toMatchObject(context);
    expect(state().instances.map(item => item.id)).toEqual([id]);
    expect(cuemeshClient.watchSessionRun).toHaveBeenCalledTimes(1);
  });

  it('never lets a delayed positive poll resurrect an offline panel', async () => {
    let complete!: (data: unknown) => void;
    inventory.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }))
      .mockReturnValueOnce({ instances: [] });
    const older = state().refreshLiveDccs();
    await state().refreshLiveDccs();
    complete({ instances: [row] });
    await older;
    expect(state().instances).toEqual([]);
    expect(submitted).not.toHaveBeenCalled();
  });

  it('retires an in-flight read when the binding breaks, even if the URL is restored', async () => {
    let finish!: (data: unknown) => void;
    inventory.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const poll = state().refreshLiveDccs();
    window.location.search = search.replace(id, other.id);
    await state().refreshLiveDccs();
    window.location.search = search;
    finish({ instances: [row] });
    await poll;
    expect(inventory).toHaveBeenCalledTimes(1);
    expect(state().instances).toEqual([]);
  });

  it.each(['connection', 'origin', 'panel', 'pid'])('discards a poll after changing the %s', async change => {
    let finish!: (value: unknown) => void;
    inventory.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const poll = state().refreshLiveDccs();
    if (change === 'connection') {
      vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(cuemeshClient.getConnectionRevision() + 1);
    } else if (change === 'origin') {
      vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue('http://127.0.0.1:7555');
    } else {
      window.location.search = change === 'pid' ? search.replace('101', '202') : search.replace(id, other.id);
    }
    finish({ instances: [row] });
    await poll;
    expect(state().instances).toEqual([]);
    expect(submitted).not.toHaveBeenCalled();
  });

  it('applies the files but not a stale inventory or outliner reset from a full refresh', async () => {
    const files: Awaited<ReturnType<typeof cuemeshClient.searchWorkspaceFiles>> = [];
    let finish!: () => void;
    vi.spyOn(cuemeshClient, 'searchWorkspaceFiles').mockImplementationOnce(() =>
      new Promise(resolve => { finish = () => resolve(files); }));
    vi.spyOn(cuemeshClient, 'getWorkspaceGitDiff').mockRejectedValueOnce(new Error('fixture'));
    vi.spyOn(cuemeshClient, 'listInstalledSkills').mockResolvedValueOnce([]);
    vi.spyOn(cuemeshClient, 'listPlugins').mockResolvedValueOnce([]);
    vi.spyOn(cuemeshClient, 'listAutomations').mockResolvedValueOnce([]);
    const outliner = state().sceneOutlinerRequestId;
    inventory.mockReturnValueOnce({ instances: [] });
    const full = initial.refreshLiveDccsAndFiles();
    await state().refreshLiveDccs();
    finish();
    await full;
    expect(state().workspaceFiles).toBe(files);
    expect(state().instances.map(item => item.id)).toEqual([id]);
    expect(state().sceneOutlinerRequestId).toBe(outliner);
    expect(state().refreshSceneOutliner).not.toHaveBeenCalled();
  });

  it('keeps the display on failed polls, but clears it on a confirmed absence', async () => {
    await state().refreshLiveDccs();
    const display = state().instances;
    expect(display).toHaveLength(1);
    inventory.mockRejectedValueOnce(new TypeError('temporary failure'));
    await state().refreshLiveDccs();
    expect(state().instances).toBe(display);
    inventory.mockReturnValueOnce({ instances: [] });
    await state().refreshLiveDccs();
    expect(state().instances).toEqual([]);
  });

  it.each(['initial', 'final'])('never sends on cached data after a failed %s read', async phase => {
    await state().refreshLiveDccs();
    if (phase === 'final') inventory.mockReturnValueOnce({ instances: [row] });
    inventory.mockRejectedValueOnce(new Error('private transport detail'));
    await state().sendPrompt();
    expect(inventory).toHaveBeenCalledTimes(phase === 'final' ? 3 : 2);
    const failed = state().threads[0].turns[0];
    expect(failed.errorText).toMatch(/DCC/i);
    expect(failed.errorText).not.toBe(i18n.t('chat.dccTargetUnavailable'));
    expect(failed.errorText).not.toContain('private');
    expect(failed.runId).toBeUndefined();
    expect(state().composerText).toBe('Inspect the current scene');
    await state().refreshLiveDccs();
    expect(submitted).not.toHaveBeenCalled();
    expect(cuemeshClient.watchSessionRun).not.toHaveBeenCalled();
  });

  it.each(['offline', 'replacement', 'failure'])('does not let an older final check override a newer %s', async change => {
    inventory.mockReturnValueOnce({ instances: [row] }).mockImplementationOnce(async () => {
      if (change === 'failure') inventory.mockRejectedValueOnce(new Error('private'));
      else inventory.mockReturnValueOnce({ instances: change === 'offline' ? [] : [{ ...row, host_pid: 202 }] });
      await state().refreshLiveDccs();
      return { instances: [row] };
    });
    await state().sendPrompt();
    expect(inventory).toHaveBeenCalledTimes(3);
    expect(submitted).not.toHaveBeenCalled();
    expect(state().threads[0].turns[0].errorText).toMatch(/DCC/i);
    if (change !== 'failure') expect(state().instances).toEqual([]);
  });

  it('clears the previous registration when the final check confirms it is missing', async () => {
    inventory.mockReturnValueOnce({ instances: [row] }).mockReturnValueOnce({ instances: [] });
    await state().sendPrompt();
    expect(submitted).not.toHaveBeenCalled();
    expect(state().instances).toEqual([]);
    expect(state().threads[0].turns[0].errorText).toBe(i18n.t('chat.dccTargetUnavailable'));
  });

  it('keeps a newer matching poll without replaying the command or replacing its display data', async () => {
    inventory.mockReturnValueOnce({ instances: [row] }).mockImplementationOnce(async () => {
      inventory.mockReturnValueOnce({ instances: [{ ...row, scene: 'newer' }] });
      await state().refreshLiveDccs();
      return { instances: [{ ...row, scene: 'older' }] };
    });
    await state().sendPrompt();
    expect(inventory).toHaveBeenCalledTimes(3);
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(submitted.mock.calls[0][1].context).toMatchObject(context);
    expect(state().instances[0].scene).toBe('newer');
  });

  it.each([
    ['does not mistake a delayed window list for an offline host during the first check', [row], [row], 1],
    ['rejects a newer offline result before its window list is ready', [row], [], 0],
    ['never substitutes a newer matching poll for a missing first registration', [], [row], 0],
  ] as const)('%s', async (_, first, newer, posts) => {
    let finish!: () => void;
    let poll!: Promise<void>;
    // The first send response stays blocked until the poll has actually projected its rows.
    const project = dccTarget.liveDccInstances;
    const projected = new Promise<void>(resolve => {
      vi.spyOn(dccTarget, 'liveDccInstances').mockImplementationOnce(endpoints => {
        const result = project(endpoints);
        resolve();
        return result;
      });
    });
    vi.mocked(listRunningDccWindows).mockImplementationOnce(() =>
      new Promise(resolve => { finish = () => resolve([]); }));
    inventory.mockImplementationOnce(async () => {
      poll = state().refreshLiveDccs();
      await projected;
      return { instances: first };
    }).mockReturnValueOnce({ instances: newer })
      .mockReturnValueOnce({ instances: [{ ...row, scene: 'final' }] });
    try {
      await state().sendPrompt();
      expect(inventory).toHaveBeenCalledTimes(2 + posts);
      expect(submitted).toHaveBeenCalledTimes(posts);
      if (posts) expect(submitted.mock.calls[0][1].context).toMatchObject(context);
    } finally {
      finish();
      await poll;
    }
    expect(submitted).toHaveBeenCalledTimes(posts);
    expect(state().instances.map(item => item.id)).toEqual(newer.map(item => item.id));
    if (posts) expect(state().instances[0].scene).toBe('final');
  });

  it('requires the final read itself to succeed even if a newer poll verified the host', async () => {
    inventory.mockReturnValueOnce({ instances: [row] }).mockImplementationOnce(async () => {
      await state().refreshLiveDccs();
      throw new TypeError('fixture');
    });
    await state().sendPrompt();
    expect(state().instances.map(item => item.id)).toEqual([id]);
    expect(inventory).toHaveBeenCalledTimes(3);
    expect(submitted).not.toHaveBeenCalled();
    expect(cuemeshClient.watchSessionRun).not.toHaveBeenCalled();
  });

  it.each(['work', 'draft:voxy-lead', personal])('pins the actual POST on %s', async (session) => {
    selectThread(session);
    vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({ id: 'work', agent_id: agent, updated_at: '' });
    await state().sendPrompt();
    const path = session === personal ? '/personal/' + agent : '/sessions/work';
    expect(submitted.mock.calls.map(([url]) => url)).toEqual([origin + '/api/v1' + path + '/runs']);
    expect(submitted).toHaveBeenCalledWith(origin + '/api/v1' + path + '/runs',
      expect.objectContaining({
        content: 'Inspect the current scene',
        context: expect.objectContaining({ ...context, attrs: expect.objectContaining(attrs) }),
        ...(session === personal && { source: row.app, dcc_lock: id }),
      }));
    expect(inventory).toHaveBeenCalledTimes(2);
    expect(cuemeshClient.watchSessionRun).toHaveBeenCalledOnce();
  });

  it('queues an ordinary follow-up with its exact host and sends it only after completion', async () => {
    selectThread('work', true);
    await state().steerActiveTurn();
    expect(submitted).not.toHaveBeenCalled();
    expect(state().threads[0].activeRunId).toBe('existing');
    expect(state().queuedPrompts).toMatchObject([{ text: 'Inspect the current scene', dccRun: intent }]);
    selectThread();
    await state().sendPrompt('First turn');
    await vi.waitFor(() => expect(cuemeshClient.watchSessionRun).toHaveBeenCalledTimes(2));
    expect(submitted).toHaveBeenCalledTimes(2);
    expect(submitted.mock.calls[1][0]).toBe(origin + '/api/v1/sessions/work/runs');
    expect(submitted.mock.calls[1][1]).toMatchObject({ content: 'Inspect the current scene', context });
    expect(state().queuedPrompts).toEqual([]);
  });

  it('sends a new bound personal turn instead of steering the active dispatcher', async () => {
    selectThread(personal, true);
    await state().steerActiveTurn('Fresh note');
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(submitted.mock.calls[0][0]).toBe(origin + '/api/v1/personal/' + agent + '/runs');
    expect(submitted.mock.calls[0][1]).toMatchObject({ content: 'Fresh note', lane: 'parallel', dcc_lock: id, context });
    expect(state().composerText).toBe('Inspect the current scene');
  });

  it('does not cancel a run, steal a different thread or send a malformed panel action', async () => {
    selectThread('work', true);
    const onAborted = vi.fn();
    await state().steerActiveTurn(undefined, 'preempt', { onAborted });
    await state().steerActiveTurn(undefined, 'steer', { targetThreadId: 'other', onAborted });
    window.location.search = search + '&dccPid=202';
    await state().steerActiveTurn(undefined, 'steer', { onAborted });
    state().enqueueComposerPrompt();
    expect(onAborted).toHaveBeenCalledTimes(3);
    expect(state().composerText).toBe('Inspect the current scene');
    expect(state().queuedPrompts).toEqual([]);
    expect(state().showToast).toHaveBeenCalled();
    expect(submitted).not.toHaveBeenCalled();
    expect(inventory).not.toHaveBeenCalled();
  });

  it.each([
    ['unbound', { refs: [] }],
    ['app only', { refs: [], target: { kind: 'app', app: row.app } }],
    ['other process', { refs: [], target: { kind: 'instance', binding: { ...binding, pid: 202 } } }],
    ['other instance', { refs: [], target: { kind: 'instance', binding: { ...binding, id: other.id } } }],
    ['other app', { refs: [], target: { kind: 'instance', binding: { ...binding, app: 'blender' } } }],
    ['conflicting reference', { ...intent, refs: [other.id] }],
    ['missing', undefined],
  ] as const)('rejects %s history without borrowing the current host', async (_, saved) => {
    const recorded = saved as DccRunIntent | undefined;
    await state().sendPrompt('Retry', { dccRun: recorded });
    await state().sendPrompt('Drain', {}, { queuedDccRun: recorded });
    expect(state().showToast).toHaveBeenCalledTimes(2);
    expect(state().threads[0].turns).toEqual([]);
    expect(submitted).not.toHaveBeenCalled();
  });

  it('preserves an unverified queue entry on edit and drain', async () => {
    const item = { id: 'previous', threadId: 'work', text: 'Old', createdAt: '', dccRun: { refs: [] } };
    useWorkbenchStore.setState({ queuedPrompts: [item] });
    state().editQueuedPrompt(item.id);
    expect(state().composerText).toBe('Inspect the current scene');
    await state().sendPrompt();
    expect(state().queuedPrompts).toEqual([item]);
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(state().showToast).toHaveBeenCalledWith(expect.stringContaining('DCC'));
  });

  it('retains a verified failure when the editor is no longer available for a manual retry', async () => {
    vi.mocked(cuemeshClient.watchSessionRun).mockResolvedValueOnce({
      id: 'run-linked', status: 'failed', error: 'HTTP 503 · original private failure',
    });
    await state().sendPrompt();
    const failed = state().threads[0].turns[0];
    expect(failed.errorText).toBe('HTTP 503');
    expect(submitted).toHaveBeenCalledOnce();
    inventory.mockReturnValue({ instances: [other] });
    vi.spyOn(cuemeshClient, 'getRun').mockResolvedValueOnce({
      id: 'run-linked',
      session_id: state().threads[0].cuemeshSessionId,
      status: 'failed',
    });
    await state().retryFailedTurn(failed.id);
    expect(submitted).toHaveBeenCalledOnce();
    expect(state().threads[0].turns[0].errorText).toBe('HTTP 503');
    expect(state().threads[0].turns.at(-1)?.errorText).toContain('DCC');
  });

  it('does not replay a historical failure that only has display labels', async () => {
    await state().sendPrompt();
    const thread = state().threads[0];
    const historical = { ...thread.turns[0], errorText: 'Previous error', dccRun: undefined, dccRefs: [] };
    useWorkbenchStore.setState({ threads: [{ ...thread, turns: [historical] }] });
    await state().retryFailedTurn(historical.id);
    expect(submitted).toHaveBeenCalledOnce();
    expect(state().threads[0].turns).toEqual([historical]);
    expect(state().showToast).toHaveBeenCalledWith(expect.stringContaining('DCC'));
  });

  it('preserves a captured launch identity across an upload or permission wait', async () => {
    inventory.mockReturnValueOnce({ instances: [{ ...row, launch_id: 'first' }] })
      .mockReturnValueOnce({ instances: [{ ...row, launch_id: 'replacement' }] });
    await state().sendPrompt();
    expect(submitted).not.toHaveBeenCalled();
    expect(state().threads[0].turns[0].errorText).toContain('DCC');
  });

  it('rejects a changed origin before creating a session', async () => {
    selectThread('draft:voxy-lead');
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue('http://127.0.0.1:7555');
    await state().sendPrompt();
    expect(submitted).not.toHaveBeenCalled();
    expect(state().showToast).toHaveBeenCalled();
  });

  it('does not switch editors while creating a draft session', async () => {
    selectThread('draft:voxy-lead');
    vi.spyOn(cuemeshClient, 'createSession').mockImplementation(async () => {
      window.location.search = search.replace(id, other.id).replace('101', '202');
      return { id: 'work', agent_id: agent, updated_at: '' };
    });
    await state().sendPrompt();
    expect(submitted).not.toHaveBeenCalled();
    expect(state().showToast).toHaveBeenCalledWith(expect.stringContaining('DCC'));
  });

  it.each(['missing', 'restarted', 'changed panel'])('rechecks immediately before POST (%s)', async (change) => {
    inventory.mockReturnValueOnce({ instances: [row] }).mockImplementationOnce(() => {
      if (change === 'changed panel') window.location.search = '';
      return { instances: change === 'missing' ? [other] :
        [{ ...row, host_pid: change === 'restarted' ? 777 : row.host_pid }] };
    });
    await state().sendPrompt();
    expect(inventory).toHaveBeenCalledTimes(2);
    expect(submitted).not.toHaveBeenCalled();
    expect(state().threads[0].turns[0]).toMatchObject({ streaming: false, errorText: expect.stringContaining('DCC') });
  });

  it('does not watch or replay an unconfirmed admission or erase its failure', async () => {
    submitted.mockReturnValueOnce(Response.json({
      id: 'foreign', agent_id: agent, session_id: 'work', status: 'running',
      context: { ...context, attrs: { ...attrs, pid: 202 } },
    }));
    await state().sendPrompt();
    const failed = state().threads[0].turns[0];
    expect(failed.errorText).toBeTruthy();
    expect(failed.streaming).toBe(false);
    await state().retryFailedTurn(failed.id);
    expect(state().threads[0].turns[0].errorText).toBe(failed.errorText);
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(cuemeshClient.watchSessionRun).not.toHaveBeenCalled();
  });

  it('does not accept a dispatcher receipt with a different lock even if its context matches', async () => {
    selectThread(personal);
    submitted.mockReturnValueOnce(Response.json({
      id: 'foreign', agent_id: agent, session_id: personal, personal_session_id: personal,
      context, dcc_lock: other.id, status: 'running',
    }));
    await state().sendPrompt();
    expect(submitted).toHaveBeenCalledOnce();
    expect(cuemeshClient.watchSessionRun).not.toHaveBeenCalled();
    expect(state().threads[0].turns[0].errorText).toBeTruthy();
  });

  it('respects a stop during the final live check without sending or cancelling a different run', async () => {
    let finish!: (value: unknown) => void;
    inventory.mockReturnValueOnce({ instances: [row] }).mockImplementationOnce(() =>
      new Promise(resolve => { finish = resolve; }));
    const sending = state().sendPrompt();
    await vi.waitFor(() => expect(inventory).toHaveBeenCalledTimes(2));
    await state().cancelActiveRun();
    finish({ instances: [row] });
    await sending;
    expect(submitted).not.toHaveBeenCalled();
    expect(state().threads[0].running).toBe(false);
  });
});
