import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient as client, type CueMeshPromptEvent } from '../api/cuemeshClient';
import { EngineSelectionError, type EngineOptions } from '../api/engineOptions';
import type { SessionPolicy } from '../api/sessionPolicy';
import { beginEngineDraftHandoff, confirmedChoice, engineOwner, planFor, useEngineSelections } from './engineSelection';
import { EngineTurn } from './engineTurn';
import { useWorkbenchStore as store } from './useWorkbenchStore';
import { publishedCatalog } from './modelCatalog.fixture';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []),
  emitBuddyEvent: vi.fn(async () => true),
}));

const initial = store.getState();
const agentId = 'voxy-lead';
const target = { engine_id: 'codex' as const, models: [{ value: 'code-1', label: 'Code 1' }],
  fingerprint: 'approved-local', revision: 'original', available: true };

function fixture(sessionId: string, recent = false) {
  const thread = { id: sessionId, cuemeshSessionId: sessionId, agentId, updatedAt: '', title: 'QA',
    running: false, turns: [], eventCursor: -1 };
  const owner = engineOwner(thread, agentId, client.getConnectionRevision());
  const options: EngineOptions = { agent_id: agentId, session_id: sessionId,
    current_engine: 'claude-code', execution_required: false, engines: [target] };
  store.setState({
    activeThreadId: thread.id, activeAgentId: agentId, leadAgentId: agentId, threads: [thread],
    modelCatalog: publishedCatalog('sonnet'), cuemeshOnline: true, composerText: 'new input', instances: [],
    pendingFiles: [], pendingImages: [], pendingFeedRefs: [], pendingThreadRefs: [], pendingSkillIds: [],
    pendingDccRefs: [], activeBoundDccId: null, permissionMode: 'approval', persistentMode: false,
    autoFollowDccViewport: false, showToast: vi.fn(), refreshActiveLanes: vi.fn(), agentAffinities: {},
  });
  const choice = confirmedChoice(owner, options, target.engine_id, target.models[0].value, recent ? 'recent' : 'none')!;
  useEngineSelections.getState().select(choice);
  vi.spyOn(client, 'getEngineOptions').mockResolvedValue({ ...options, engines: [{ ...target, revision: 'renewed' }] });
  const receipt = { id: 'run', agent_id: agentId, session_id: sessionId, status: 'running',
    execution: { engine_id: target.engine_id, model: choice.model, revision: recent ? 'original' : 'renewed', context: choice.context } };
  vi.mocked(client.startSessionRun).mockResolvedValue(receipt);
  vi.mocked(client.startPersonalRun).mockResolvedValue(receipt);
  const accepted = { seq: 1, event_type: 'prompt.options.accepted', data: { run_id: receipt.id, attempt: 1,
    agent_id: agentId, session_id: sessionId, engine_id: 'codex', provider: 'codex-app-server', model: choice.model,
    revision: receipt.execution.revision } };
  const watch = vi.spyOn(client, 'watchSessionRun').mockImplementation(async request => {
    request.onEvents([accepted as CueMeshPromptEvent], 1);
    return { ...receipt, status: 'completed', output: 'checked' };
  });
  return { owner, choice, watch, accepted, receipt, options };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Offline only'); }));
  // Cross-engine sends must also verify the source session before and after catalog discovery.
  vi.spyOn(client, 'getSessionPolicy').mockImplementation(async (scope): Promise<SessionPolicy> => ({
    account_id: 'fixture', session_id: scope.sessionId, provider: 'claude-cli', revision: 0,
    sync_state: 'declared', desired: null, configured: null, effective: null, revoked: false, proven_callable: false,
    capabilities: {
      provider: 'claude-cli', can_readback_native: true, can_apply_permission_mode: true,
      can_apply_sandbox: false, can_apply_approval_policy: false, supported_permission_modes: ['default', 'plan'],
      supported_permission_aliases: ['approval', 'plan'], supported_sandboxes: [], supported_approval_policies: [],
    },
  }));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'startSessionRun');
  vi.spyOn(client, 'startPersonalRun');
  vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: -1 });
  vi.spyOn(client, 'setAgentModel').mockRejectedValue(new Error('No profile changes'));
  vi.spyOn(client, 'updateRuntimeConfig').mockRejectedValue(new Error('No global changes'));
});

afterEach(() => {
  store.setState(initial, true);
  useEngineSelections.setState({ plans: new Map() });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(['personal_voxy-lead', 'ordinary'])('sends a confirmed engine choice with the original owner on %s', async session => {
  const { owner } = fixture(session, true);
  await store.getState().sendPrompt();
  const send = session === 'ordinary' ? client.startSessionRun : client.startPersonalRun;
  expect(send).toHaveBeenCalledOnce();
  const params = vi.mocked(send).mock.calls[0][0];
  expect(params).toMatchObject({ agentId, sessionId: session, content: 'new input' });
  expect(params.context).toEqual({ kind: 'other', app: 'desktop' });
  expect(params.options).toEqual({ model: 'code-1', execution: {
    engine_id: 'codex', agent_id: agentId, session_id: session, revision: 'original', confirmed: true, context: 'recent',
  } });
  expect(planFor(owner)).toMatchObject({ status: 'confirmed', context: 'none' });
  expect(store.getState()).toMatchObject({ composerText: '', activeThreadId: session, activeAgentId: agentId });
  expect(client.setAgentModel).not.toHaveBeenCalled();
  expect(client.updateRuntimeConfig).not.toHaveBeenCalled();
  expect(client.postTraceLog).not.toHaveBeenCalled();
});

it('blocks a cross-engine run if a stored full policy appears during engine discovery', async () => {
  fixture('ordinary');
  const original = await client.getSessionPolicy({ sessionId: 'ordinary', agentId, connectionRevision: client.getConnectionRevision() });
  const full = { permission_mode: 'bypassPermissions' };
  vi.mocked(client.getSessionPolicy).mockResolvedValueOnce(original).mockResolvedValueOnce({
    ...original, sync_state: 'configured', revision: 1, desired: full, configured: full,
  });
  await store.getState().sendPrompt();
  expect(client.getEngineOptions).toHaveBeenCalledOnce();
  expect(client.startSessionRun).not.toHaveBeenCalled();
  expect(client.startPersonalRun).not.toHaveBeenCalled();
  expect(store.getState().composerText).toBe('new input');
});

it('restores the draft on stale admission and never falls back to the old agent', async () => {
  const { owner } = fixture('s');
  vi.mocked(client.startSessionRun).mockRejectedValueOnce(new EngineSelectionError('stale', 409));
  await store.getState().sendPrompt();
  expect(store.getState().composerText).toBe('new input');
  expect(planFor(owner)?.status).toBe('unverified');
  await store.getState().sendPrompt();
  expect(client.startSessionRun).toHaveBeenCalledOnce();
  expect(client.startPersonalRun).not.toHaveBeenCalled();
});

it('never uploads or discards private inputs while switching a text-only conversation', async () => {
  fixture('s');
  const image = { id: 'image', kind: 'upload' as const, name: 'test.png', mimeType: 'image/png',
    dataUrl: 'data:image/png;base64,AA==', base64Data: 'AA==' };
  store.setState({ pendingImages: [image] });
  const upload = vi.spyOn(client, 'uploadSessionImage');
  await store.getState().sendPrompt();
  expect(upload).not.toHaveBeenCalled();
  expect(client.startSessionRun).not.toHaveBeenCalled();
  expect(store.getState().pendingImages).toEqual([image]);
  expect(store.getState().composerText).toBe('new input');
});

it('marks a missing or contradictory provider receipt as unverified', async () => {
  const { owner, watch, accepted } = fixture('s');
  watch.mockImplementation(async request => {
    request.onEvents([{ ...accepted, data: { ...accepted.data, model: 'not-selected' } } as CueMeshPromptEvent], 1);
    return { id: 'run', status: 'completed', output: 'ordinary text is not an acknowledgment' };
  });
  await store.getState().sendPrompt();
  expect(planFor(owner)).toMatchObject({ status: 'unverified', context: 'none' });
  expect(store.getState().threads[0].turns[0].modelUsed).toBeUndefined();
});

it('prevents a late catalog from sending in a different thread', async () => {
  fixture('s');
  vi.mocked(client.getEngineOptions).mockImplementationOnce(async () => {
    store.setState({ activeThreadId: 'other', composerText: 'keep the newer draft' });
    return null;
  });
  await store.getState().sendPrompt();
  expect(client.startSessionRun).not.toHaveBeenCalled();
  expect(store.getState().composerText).toBe('keep the newer draft');
});

function manual(recent = false) {
  const data = fixture('s', recent);
  const turn = new EngineTurn(data.choice, data.owner);
  const terminal = { ...data.receipt, status: 'completed' };
  return { ...data, turn, terminal };
}

it.each([true, false])('binds the actual posted revision and only a complete native receipt (recent=%s)', async recent => {
  const { turn, receipt, owner, terminal, accepted } = manual(recent);
  const posted = await turn.options(() => true);
  expect(posted.execution.revision).toBe(recent ? 'original' : 'renewed');
  expect(turn.admitted(receipt)).toBe(true);
  expect(planFor(owner)).toMatchObject({ status: 'admitted', revision: posted.execution.revision, context: 'none' });
  expect(turn.observe(receipt.id, { ...accepted, data: { ...accepted.data, run_id: 'unrelated' } })).toBeNull();
  expect(turn.observe('unrelated', { ...accepted, data: { ...accepted.data, run_id: 'unrelated' } })).toBeNull();
  expect(turn.observe(receipt.id, accepted)).toBe(true);
  expect(turn.observe(receipt.id, accepted)).toBeNull();
  expect(turn.finish(terminal)).toBe(true);
  expect(turn.observe(receipt.id, accepted)).toBeNull();
  expect(turn.finish(false)).toBe(false);
  expect(planFor(owner)).toMatchObject({ status: 'confirmed', context: 'none' });
  await expect(turn.options(() => true)).rejects.toMatchObject({ code: 'stale' });
  expect(client.getEngineOptions).toHaveBeenCalledOnce();
});

it.each(['agent', 'revision', 'model', 'provider', 'attempt', 'session', 'missing', 'different-run',
  'duplicate', 'unsequenced', 'reject-before', 'reject-after', 'wrong-callback'])(
  'does not claim native acceptance on %s', async kind => {
    const { turn, receipt, owner, terminal, accepted } = manual();
    await turn.options(() => true);
    turn.admitted(receipt);
    const invalid = { ...accepted, data: { ...accepted.data } };
    const rejected = { ...accepted, event_type: 'prompt.options.rejected' };
    if (kind === 'reject-before') turn.observe(receipt.id, rejected);
    if (kind === 'agent') invalid.data.agent_id = 'someone-else';
    if (kind === 'revision') invalid.data.revision = 'original';
    if (kind === 'model') invalid.data.model = 'some-model';
    if (kind === 'provider') invalid.data.provider = 'other';
    if (kind === 'session') invalid.data.session_id = 'other';
    if (kind === 'attempt') invalid.data.attempt = 2;
    if (kind === 'different-run') invalid.data.run_id = 'other';
    if (kind === 'unsequenced') invalid.seq = -1;
    if (kind !== 'missing') turn.observe(kind === 'wrong-callback' ? 'other' : receipt.id, invalid);
    if (kind === 'reject-after') turn.observe(receipt.id, { ...rejected, seq: 2 });
    if (kind === 'duplicate') turn.observe(receipt.id, { ...accepted, seq: 2 });
    if (['agent', 'revision', 'model', 'provider', 'attempt', 'session'].includes(kind)) {
      expect(turn.observe(receipt.id, { ...accepted, seq: 3 })).not.toBe(true);
    }
    expect(turn.finish(terminal)).toBe(false);
    expect(planFor(owner)?.status).toBe('unverified');
  },
);

it.each(['before-options', 'before-admission', 'missing-admission', 'duplicate-admission',
  'crossed-admission', 'wrong-admission-revision', 'wrong-terminal', 'wrong-terminal-revision',
  'missing-terminal', 'failed', 'connection', 'replaced'])('fails closed on %s', async kind => {
  const { turn, receipt, owner, terminal, accepted, choice } = manual();
  if (kind === 'before-options') turn.admitted(receipt);
  else await turn.options(() => true);
  if (kind === 'before-admission') expect(turn.observe(receipt.id, accepted)).not.toBe(true);
  if (kind === 'crossed-admission') turn.admitted({ ...receipt, session_id: 'other' });
  else if (kind === 'wrong-admission-revision') {
    turn.admitted({ ...receipt, execution: { ...receipt.execution, revision: 'original' } });
  } else if (kind !== 'missing-admission') turn.admitted(receipt);
  if (kind === 'duplicate-admission') turn.admitted(receipt);
  turn.observe(receipt.id, accepted);
  if (kind === 'wrong-terminal') terminal.id = 'different';
  if (kind === 'wrong-terminal-revision') terminal.execution = { ...terminal.execution, revision: 'different' };
  if (kind === 'failed') terminal.status = 'failed';
  if (kind === 'connection') vi.spyOn(client, 'getConnectionRevision').mockReturnValue(owner.connection + 1);
  const replacement = { ...choice };
  if (kind === 'replaced') useEngineSelections.getState().select(replacement);
  expect(turn.finish(kind === 'missing-terminal' ? null : terminal)).toBe(false);
  if (kind === 'replaced') expect(planFor(owner)).toBe(replacement);
  else expect(planFor(owner)?.status).toBe('unverified');
});

it('requires the handoff from the original draft and claims it once after the bound GET', async () => {
  const { owner, options, receipt, terminal, accepted } = manual();
  useEngineSelections.setState({ plans: new Map() });
  const draft = { ...owner, threadId: 'draft:qa', sessionId: null };
  const selected = confirmedChoice(draft, { ...options, session_id: null }, 'codex', 'code-1', 'none')!;
  useEngineSelections.getState().select(selected);
  const complete = beginEngineDraftHandoff(draft)!;
  expect(complete({ id: 's', status: 'open', agent_id: agentId }, owner.connection)).toBe(true);
  const first = new EngineTurn(selected, owner);
  const second = new EngineTurn(selected, owner);
  const attempts = await Promise.allSettled([first.options(() => true), second.options(() => true)]);
  expect(attempts.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
  expect(planFor(draft)).toBeUndefined();
  expect(planFor(owner)?.revision).toBe('renewed');
  second.finish(false);
  expect(first.admitted(receipt)).toBe(true);
  expect(first.observe(receipt.id, accepted)).toBe(true);
  expect(first.finish(terminal)).toBe(true);
  await expect(new EngineTurn(selected, owner).options(() => true)).rejects.toMatchObject({ code: 'stale' });
});

it('does not claim a different same-agent session or overwrite an existing target selection', async () => {
  const { owner, choice, options } = manual();
  const draft = { ...owner, threadId: 'draft:qa', sessionId: null };
  const selected = confirmedChoice(draft, { ...options, session_id: null }, 'codex', 'code-1', 'none')!;
  useEngineSelections.getState().select(selected);
  const complete = beginEngineDraftHandoff(draft)!;
  expect(complete({ id: 's', agent_id: agentId, status: 'open' }, owner.connection)).toBe(false);
  await expect(new EngineTurn(selected, owner).options(() => true)).rejects.toMatchObject({ code: 'stale' });
  expect(planFor(owner)).toBe(choice);
  expect(client.startSessionRun).not.toHaveBeenCalled();
});

function workbenchDraft() {
  const ready = fixture('created');
  const draftId = 'draft:workbench';
  const draft = { ...store.getState().threads[0], id: draftId, cuemeshSessionId: draftId, isDraft: true };
  const source = engineOwner(draft, agentId, client.getConnectionRevision());
  const preview = { ...ready.options, session_id: null };
  const choice = confirmedChoice(source, preview, 'codex', 'code-1', 'none')!;
  useEngineSelections.setState({ plans: new Map() });
  useEngineSelections.getState().select(choice);
  store.setState({ threads: [draft], activeThreadId: draftId, newChatThreadId: draftId });
  const created = { id: 'created', agent_id: agentId, status: 'open', updated_at: '' };
  const create = vi.spyOn(client, 'createSession').mockResolvedValue(created);
  vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(publishedCatalog('sonnet'));
  return { ...ready, source, draft, created, create };
}

it('materializes a real workbench draft and publishes the model only after verified completion', async () => {
  const { source, owner, create, receipt, watch, accepted } = workbenchDraft();
  watch.mockImplementationOnce(async request => {
    request.onEvents([accepted], 1);
    expect(store.getState().threads[0].turns[0].modelUsed).toBeUndefined();
    return { ...receipt, status: 'completed', output: 'ack' };
  });
  await store.getState().sendPrompt();
  expect(create).toHaveBeenCalledOnce();
  expect(client.getEngineOptions).toHaveBeenCalledWith(agentId, 'created');
  expect(client.startSessionRun).toHaveBeenCalledOnce();
  expect(client.startSessionRun).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: 'created', agentId, options: { model: 'code-1', execution: {
      agent_id: agentId, session_id: 'created', engine_id: 'codex', revision: 'renewed', context: 'none', confirmed: true,
    } },
  }));
  expect(planFor(source)).toBeUndefined();
  expect(planFor(owner)).toMatchObject({ status: 'confirmed', revision: 'renewed' });
  expect(store.getState().threads[0].turns[0]).toMatchObject({ replyMarkdown: 'ack', modelUsed: 'code-1' });
});

it.each(['changed-selection', 'competing-draft', 'existing-session', 'personal-fallback', 'closed-session'])(
  'does not move the draft choice on %s during creation', async change => {
    const { source, draft, created, create } = workbenchDraft();
    create.mockImplementationOnce(async () => {
      if (change === 'changed-selection') useEngineSelections.getState().select({ ...planFor(source)! });
      if (change === 'competing-draft') {
        const next = { ...draft, id: 'draft:other', cuemeshSessionId: 'draft:other' };
        store.setState({ activeThreadId: next.id, threads: [draft, next], composerText: 'keep this one' });
      }
      if (change === 'existing-session' || change === 'personal-fallback') {
        const id = change === 'personal-fallback' ? 'personal_voxy-lead' : created.id;
        store.setState({ threads: [draft, { ...draft, id, cuemeshSessionId: id, isDraft: false }] });
        if (change === 'personal-fallback') throw new Error('CueMesh HTTP 404 (/api/v1/sessions)');
      }
      return change === 'closed-session' ? { ...created, status: 'closed' } : created;
    });
    await store.getState().sendPrompt();
    expect(create).toHaveBeenCalledOnce();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(client.startPersonalRun).not.toHaveBeenCalled();
    expect(store.getState().composerText).toBe(change === 'competing-draft' ? 'keep this one' : 'new input');
  },
);

it('fences the newly created session after a failed revalidation instead of falling back on the next click', async () => {
  const { owner, options } = workbenchDraft();
  vi.mocked(client.getEngineOptions).mockResolvedValueOnce({ ...options, engines: [{ ...target, fingerprint: 'replaced' }] });
  await store.getState().sendPrompt();
  expect(planFor(owner)).toMatchObject({ status: 'unverified', context: 'none' });
  expect(store.getState().composerText).toBe('new input');
  await store.getState().sendPrompt();
  expect(client.startSessionRun).not.toHaveBeenCalled();
  expect(client.startPersonalRun).not.toHaveBeenCalled();
});

it('ignores late callbacks from a competing turn while its owner awaits admission', async () => {
  const { turn, receipt, owner, accepted, terminal } = manual();
  await turn.options(() => true);
  const competing = new EngineTurn(planFor(owner)!, owner);
  await expect(competing.options(() => true)).rejects.toMatchObject({ code: 'stale' });
  competing.finish(false);
  expect(turn.admitted(receipt)).toBe(true);
  expect(turn.observe(receipt.id, accepted)).toBe(true);
  expect(turn.finish(terminal)).toBe(true);
});

it('does not authorize a late catalog after an early abort', async () => {
  const { turn, owner, options, accepted, receipt, terminal } = manual();
  let resolve!: (result: EngineOptions) => void;
  vi.mocked(client.getEngineOptions).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const pending = turn.options(() => true);
  expect(turn.finish(false)).toBe(false);
  resolve(options);
  await expect(pending).rejects.toMatchObject({ code: 'stale' });
  expect(turn.admitted(receipt)).toBe(false);
  expect(turn.observe(receipt.id, accepted)).toBeNull();
  expect(turn.finish(terminal)).toBe(false);
  expect(planFor(owner)?.status).toBe('unverified');
});

it('does not display a model after a second acceptance on a later event page', async () => {
  const { owner, watch, accepted, receipt } = fixture('s');
  watch.mockImplementationOnce(async request => {
    request.onEvents([accepted], 1);
    request.onEvents([{ ...accepted, seq: 2 }], 2);
    return { ...receipt, status: 'completed', output: 'answer without proof' };
  });
  await store.getState().sendPrompt();
  expect(planFor(owner)?.status).toBe('unverified');
  expect(store.getState().threads[0].turns[0]).toMatchObject({ replyMarkdown: 'answer without proof' });
  expect(store.getState().threads[0].turns[0].modelUsed).toBeUndefined();
  expect(client.startSessionRun).toHaveBeenCalledOnce();
});
