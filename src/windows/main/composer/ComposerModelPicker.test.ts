import { act, createElement as h, Profiler } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { cuemeshClient } from '../../../api/cuemeshClient';
import type { EngineOptions } from '../../../api/engineOptions';
import { confirmedChoice, engineOwner, ownerKey, planFor, useEngineSelections } from '../../../stores/engineSelection';
import { ComposerModelPicker } from './ComposerModelPicker';
import { watchChoiceBoundary, nextChoices } from '../../../stores/nextSessionChoice';
import { currentRuntime, modelChoices } from './modelChoices';
import { modelDirectory } from './modelDirectory';

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const initial = useWorkbenchStore.getState();
const models = [
  { value: 'auto/team', label: 'Team' },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
];
const props = {
  agentId: 'lead', agentName: 'Offline QA', engine: 'claude-code',
  selected: 'sonnet', live: false, disabled: (value: string) => value === 'auto/team',
  onSelect: vi.fn(), onClose: vi.fn(),
};
let view: ReactTestRenderer;
function show(overrides: Partial<typeof props> = {}) {
  act(() => { view = create(h(ComposerModelPicker, { ...props, ...overrides })); });
}
function click(name: string) {
  act(() => view.root.findByProps({ 'data-testid': name }).props.onClick());
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network call'); }));
  const agent = { provider: null, avatar: null, description: '', instructions: '', model: null };
  useWorkbenchStore.setState({
    modelCatalog: { ...initial.modelCatalog, models, currentModel: 'sonnet', source: 'run_options' },
    leadAgentId: 'lead', activeAgentId: 'lead', selectAgent: vi.fn(), createNewThread: vi.fn(),
    switchAgentBackend: vi.fn(), setCustomizeSection: vi.fn(), setRailView: vi.fn(),
    cuemeshAgents: [
      { ...agent, id: 'lead', name: 'Offline QA' },
      { ...agent, id: 'studio', name: 'Studio', tags: ['custom-runtime'] },
    ],
  });
});
afterEach(() => {
  act(() => view?.unmount());
  useWorkbenchStore.setState(initial, true);
  useEngineSelections.setState({ plans: new Map() });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const engineCatalog: EngineOptions = {
  agent_id: 'lead', session_id: 'session', execution_required: false, current_engine: 'claude-code',
  engines: [
    { engine_id: 'codex', available: true, revision: 'revision', fingerprint: 'local-driver',
      models: [{ value: 'code-1', label: 'Code 1' }] },
  ],
};

it('matches onboarding metadata without advertising local presence as permission to switch', async () => {
  useWorkbenchStore.setState({
    detectedAgents: [{ id: 'codex.cmd', display_name: 'Codex', version: '', installed: false, connected: false,
      detected_from: ['local executable'], config_path: null, supported_ingress: [] }],
    cuemeshRuntimeDiscovery: [{ id: 'codex', installed: false }],
  });
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  click('composer-runtime-codex');
  expect(view.root.findByType('strong').children).toEqual(['runtimePicker.detected']);
  expect(view.root.findAllByProps({ role: 'option' })).toHaveLength(0);
  expect(props.onSelect).not.toHaveBeenCalled();
});

function selectOnlineThread(empty = false) {
  const thread = { id: 'thread', agentId: 'lead', cuemeshSessionId: 'session', running: false, title: 'Shot',
    turns: empty ? [] : [{ id: 'existing-message' } as never], historyLoaded: true, eventCursor: 0, updatedAt: '' };
  useWorkbenchStore.setState({ cuemeshOnline: true, activeThreadId: 'thread', threads: [thread],
    composerText: 'keep this draft' });
  return engineOwner(thread, 'lead', cuemeshClient.getConnectionRevision());
}

it('directly selects a model before the first message and shares no history', async () => {
  const owner = selectOnlineThread(true);
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(engineCatalog);
  await act(async () => { show(); });
  click('composer-runtime-codex');
  act(() => view.root.findByProps({ 'data-model-value': 'code-1' }).props.onClick());
  expect(view.root.findAllByProps({ 'data-testid': 'engine-accept' })).toHaveLength(0);
  expect(view.root.findAllByProps({ 'data-testid': 'agent-switch-confirm' })).toHaveLength(0);
  expect(planFor(owner)).toMatchObject({ engine: 'codex', model: 'code-1', context: 'none' });
  expect(props.onClose).toHaveBeenCalledOnce();
  expect(useWorkbenchStore.getState().composerText).toBe('keep this draft');
});

it.each(['claude-code', 'codebuddy', 'antigravity', 'workbuddy'] as const)(
  'skips the switch prompt for an empty composer even with a prior %s session', async engine => {
    selectOnlineThread(true);
    const id = engine === 'claude-code' ? 'dcc-main' : engine;
    const [original] = useWorkbenchStore.getState().threads;
    const old = { ...original, id: 'previous', cuemeshSessionId: 'previous', agentId: id,
      turns: [{ id: 'prior' } as never] };
    const agent = { ...useWorkbenchStore.getState().cuemeshAgents[0], id, name: engine, can_chat: true, available: true };
    const runtime = { agent_id: id, type: id === 'workbuddy' ? 'workbuddy' : 'generic', entrypoints: { acp: {
      protocol: id === 'dcc-main' ? 'claude-cli' : 'acp', available: true, configured: true, transport: 'command',
    } } };
    const create = vi.fn<typeof initial.createRuntimeThread>(async (_agent, connection, _current, options) => {
      const target = { ...original, id: 'new', cuemeshSessionId: 'new', agentId: id };
      useWorkbenchStore.setState({ activeAgentId: id, activeThreadId: 'new', composerText: '',
        pendingDestinationModel: options?.model && { model: options.model, owner: ownerKey(engineOwner(target, id, connection)) },
        threads: [target, original, old] });
      return 'new';
    });
    const resume = vi.fn();
    useWorkbenchStore.setState({ threads: [original, old], cuemeshAgents: [agent], cuemeshRuntimes: [runtime],
      createRuntimeThread: create, selectThread: resume });
    // A delayed source probe cannot prevent the first click on a registered model.
    vi.spyOn(cuemeshClient, 'getEngineOptions').mockImplementation(() => new Promise(() => {}));
    const revision = cuemeshClient.getConnectionRevision();
    const provider = engine === 'claude-code' ? 'claude-cli' : engine === 'antigravity' ? 'antigravity-acp' : 'workbuddy-code';
    vi.spyOn(cuemeshClient, 'getDisplayAccountScope').mockResolvedValue({ revision, account: 'fixture', userId: 'local' });
    vi.spyOn(cuemeshClient, 'browseModels').mockResolvedValue({ agent_id: id, provider, models, current_model: 'sonnet' });
    vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
    const write = vi.fn(async (model: string) => {
      useWorkbenchStore.setState(s => ({ modelCatalog: { ...s.modelCatalog, currentModel: model } }));
    });
    useWorkbenchStore.setState({ selectModelOption: write });
    await modelDirectory.load(revision, id, engine, true);
    vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([agent]);
    vi.spyOn(cuemeshClient, 'listRuntimes').mockResolvedValue({
      runtimes: [runtime], inventory: { installed: [], probes: [], pending: false }, installedCommands: [],
    });
    await act(async () => { show({engine:'codex'}); });
    click('composer-runtime-' + engine);
    const model = view.root.findByProps({ 'data-model-value': 'opus' });
    expect(model.props.disabled).toBe(false);
    await act(async () => { model.props.onClick(); });
    expect(view.root.findAllByProps({ 'data-testid': 'agent-switch-confirm' })).toHaveLength(0);
    expect(create).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledExactlyOnceWith('opus');
    expect(useWorkbenchStore.getState()).toMatchObject({ activeThreadId: 'new', composerText: 'keep this draft' });
  });

it('marks the selected model pending before an empty draft finishes opening', async () => {
  const revision = cuemeshClient.getConnectionRevision();
  selectOnlineThread(true);
  const initial = useWorkbenchStore.getState();
  const draft = { ...initial.threads[0], isDraft: true, id: 'draft:lead', cuemeshSessionId: 'draft:lead' };
  let finish!: (session: null) => void;
  const materialize = vi.fn(() => new Promise<null>(resolve => { finish = resolve; }));
  useWorkbenchStore.setState({ activeThreadId: draft.id, threads: [draft], materializeDraftThread: materialize,
    modelCatalog: { ...initial.modelCatalog, models: [], sessionManaged: true, unconfirmed: true }, showToast: vi.fn() });
  vi.spyOn(cuemeshClient, 'getDisplayAccountScope').mockResolvedValue({ revision, account: 'fixture', userId: 'local' });
  vi.spyOn(cuemeshClient, 'browseModels').mockResolvedValue({
    agent_id: 'lead', provider: 'claude-cli', models, current_model: 'sonnet',
  });
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockImplementation(() => new Promise(() => {}));
  await modelDirectory.load(revision, 'lead', 'claude-code', true);
  await act(async () => { show(); });
  const choose = view.root.findByProps({ 'data-model-value': 'opus' }).props.onClick;
  act(() => { choose(); choose(); });
  await act(async () => { await useWorkbenchStore.getState().sendPrompt(); });
  expect(materialize).toHaveBeenCalledOnce();
  expect(useWorkbenchStore.getState().pendingDestinationModel?.model.value).toBe('opus');
  await act(async () => { finish(null); });
  expect(useWorkbenchStore.getState().pendingDestinationModel).toBeUndefined();
  expect(useWorkbenchStore.getState().composerText).toBe('keep this draft');
  expect(props.onSelect).not.toHaveBeenCalled();
});

it.each(['confirmed', 'missing', 'changed', 'away-and-back', 'superseded'] as const)(
  'accepts the first preview click on an empty existing session and verifies its own catalog (%s)', async result => {
    const owner = selectOnlineThread(true);
    const connection = owner.connection;
    vi.spyOn(cuemeshClient, 'getDisplayAccountScope').mockResolvedValue({ revision: connection, account: 'fixture', userId: 'local' });
    vi.spyOn(cuemeshClient, 'browseModels').mockResolvedValue({
      agent_id: 'lead', provider: 'claude-cli', models, current_model: 'sonnet',
    });
    vi.spyOn(cuemeshClient, 'getEngineOptions').mockImplementation(() => new Promise(() => {}));
    vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
    const create = vi.spyOn(cuemeshClient, 'createSession');
    const materialize = vi.fn();
    const write = vi.fn(async (value: string) => {
      useWorkbenchStore.setState(s => ({ modelCatalog: { ...s.modelCatalog, currentModel: value } }));
    });
    let release!: () => void;
    const load = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const state = useWorkbenchStore.getState();
    useWorkbenchStore.setState({ selectModelOption: write, materializeDraftThread: materialize, reloadActiveModels: load,
      modelCatalog: { ...state.modelCatalog, models: [], sessionManaged: true, unconfirmed: true }, showToast: vi.fn() });
    await modelDirectory.load(connection, 'lead', 'claude-code', true);
    await act(async () => { show(); });
    const row = view.root.findByProps({ 'data-model-value': 'opus' });
    expect(row.props.disabled).toBe(false);
    act(() => { row.props.onClick(); row.props.onClick(); });
    expect(load).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().pendingDestinationModel?.model.value).toBe('opus');
    expect(write).not.toHaveBeenCalled();
    await act(async () => {
      if (result === 'away-and-back') useWorkbenchStore.setState({ activeThreadId: 'other' });
      if (result === 'superseded') useWorkbenchStore.setState({
        pendingDestinationModel: { owner: ownerKey(owner), model: { value: 'sonnet', label: 'Sonnet' } },
      });
      useWorkbenchStore.setState({ modelCatalog: { ...state.modelCatalog, models: result === 'missing' ? [] : models },
        activeThreadId: result === 'changed' ? 'another-chat' : owner.threadId });
      release();
    });
    expect(write).toHaveBeenCalledTimes(result === 'confirmed' ? 1 : 0);
    expect(props.onClose).toHaveBeenCalledTimes(result === 'confirmed' ? 1 : 0);
    if (result === 'superseded') expect(useWorkbenchStore.getState().pendingDestinationModel?.model.value).toBe('sonnet');
    else expect(useWorkbenchStore.getState().pendingDestinationModel).toBeUndefined();
    expect(useWorkbenchStore.getState().composerText).toBe('keep this draft');
    expect(materialize).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

it('keeps an offered list visible through a failed refresh and accepts only a new readback', async () => {
  selectOnlineThread(true);
  let fail!: (cause: Error) => void;
  const refreshed = { ...engineCatalog, engines: [{ ...engineCatalog.engines[0],
    models: [{ value: 'code-2', label: 'Code 2' }] }] };
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValueOnce(engineCatalog)
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; })).mockResolvedValueOnce(refreshed);
  await act(async () => { show(); });
  click('composer-runtime-codex');
  const old = () => view.root.findByProps({ 'data-model-value': 'code-1' });
  expect(old().props.disabled).toBe(false);
  await act(async () => { click('refresh-model-catalog'); });
  expect(view.root.findByProps({ 'data-testid': 'refresh-model-catalog' }).props['aria-busy']).toBe(true);
  expect(old().props.disabled).toBe(true);
  await act(async () => { fail(new Error('offline')); });
  expect(old().props.disabled).toBe(true);
  expect(view.root.findByProps({ 'data-testid': 'model-refresh-error' }).children).toContain('runtimePicker.refreshFailed');
  act(() => old().props.onClick());
  expect(useEngineSelections.getState().plans.size).toBe(0);
  await act(async () => { click('refresh-model-catalog'); });
  expect(view.root.findAllByProps({ 'data-model-value': 'code-1' })).toHaveLength(0);
  expect(view.root.findByProps({ 'data-model-value': 'code-2' }).props.disabled).toBe(false);
});

it.each(['draft', 'no thread'])('refreshes an existing agent list without creating a session (%s)', async kind => {
  selectOnlineThread(true);
  const before = useWorkbenchStore.getState();
  const draft = { ...before.threads[0], id: 'draft:lead', cuemeshSessionId: 'draft:lead', isDraft: true };
  const materialize = vi.fn();
  const activeThreadId = kind === 'draft' ? draft.id : null;
  useWorkbenchStore.setState({ activeThreadId, threads: activeThreadId ? [draft] : [], materializeDraftThread: materialize });
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue({ ...engineCatalog, session_id: null });
  const create = vi.spyOn(cuemeshClient, 'createSession');
  const discover = vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue({
    ...before.modelCatalog, models: [...models, { value: 'new-option', label: 'New option' }],
  });
  await act(async () => { show(); });
  expect(view.root.findByProps({ 'data-model-value': 'sonnet' })).toBeDefined();
  await act(async () => { click('refresh-model-catalog'); });
  expect(materialize).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(discover).toHaveBeenCalledOnce();
  expect(discover.mock.calls[0].slice(0, 2)).toEqual(['lead', undefined]);
  expect(discover.mock.calls[0][3]).toBe(true);
  expect(view.root.findByProps({ 'data-model-value': 'new-option' })).toBeDefined();
  expect(useWorkbenchStore.getState()).toMatchObject({ activeThreadId, composerText: 'keep this draft' });
});

it('ignores a late agent refresh when a session replaces the blank composer', async () => {
  selectOnlineThread(true);
  const { threads, modelCatalog, reloadActiveModels } = useWorkbenchStore.getState();
  useWorkbenchStore.setState({ activeThreadId: null, threads: [] });
  let finish!: (catalog: typeof modelCatalog) => void;
  vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const read = reloadActiveModels(true);
  expect(useWorkbenchStore.getState().modelCatalog).toMatchObject({ models, refreshing: true });
  useWorkbenchStore.setState({ activeThreadId: threads[0].id, threads, modelCatalog });
  finish({ ...modelCatalog, models: [{ value: 'late', label: 'Late' }] });
  await read;
  expect(useWorkbenchStore.getState().modelCatalog).toBe(modelCatalog);
});

it('keeps the active session list on repeated refresh failures and discards foreign previews', async () => {
  selectOnlineThread(true);
  const owned = vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
  const discover = vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockRejectedValue(new Error('unavailable'));
  useWorkbenchStore.setState(s => ({ modelCatalog: { ...s.modelCatalog, sessionManaged: true } }));
  const read = useWorkbenchStore.getState;
  for (let attempt = 0; attempt < 2; attempt++) {
    const request = read().reloadActiveModels(true);
    expect(read().modelCatalog).toMatchObject({ models, refreshing: true, modelReadOnly: true });
    await request;
    expect(read().modelCatalog).toMatchObject({ models, unconfirmed: true });
  }
  expect(discover.mock.calls.at(-1)?.slice(0, 2)).toEqual(['lead', 'session']);
  expect(discover.mock.calls.at(-1)?.[3]).toBe(true);
  owned.mockReturnValue(false);
  await read().reloadActiveModels(true);
  expect(read().modelCatalog.models).toEqual([]);
  expect(props.onSelect).not.toHaveBeenCalled();
});

it('paints the active choices immediately and waits for current admission before enabling a write', async () => {
  selectOnlineThread();
  let finish!: (value: EngineOptions) => void;
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  show();
  const option = () => view.root.findByProps({ 'data-model-value': 'opus' });
  expect(option().props.disabled).toBe(true);
  act(() => option().props.onClick());
  expect(props.onSelect).not.toHaveBeenCalled();
  await act(async () => { finish(engineCatalog); });
  expect(option().props.disabled).toBe(false);
});

it('ignores unrelated workbench ticks while the picker is open', () => {
  const paint = vi.fn();
  act(() => { view = create(h(Profiler, { id: 'picker', onRender: paint }, h(ComposerModelPicker, props))); });
  paint.mockClear();
  for (let i = 0; i < 30; i++) {
    act(() => useWorkbenchStore.setState({ sceneOutlinerRequestId: i + 1 }));
  }
  expect(paint).not.toHaveBeenCalled();
  click('composer-runtime-antigravity');
  expect(view.root.findByProps({ 'data-testid': 'composer-runtime-antigravity' }).props['aria-selected']).toBe(true);
});

it('opens a warmed engine directly on its models, refreshes in place and defers chat creation until confirmation', async () => {
  selectOnlineThread();
  const agent = { ...initial.cuemeshAgents[0], id: 'antigravity', type: 'generic', name: 'Antigravity', can_chat: true, available: true };
  useWorkbenchStore.setState({
    cuemeshAgents: [agent],
    cuemeshRuntimes: [{ agent_id: agent.id, entrypoints: { acp: { protocol: 'acp', transport: 'command', available: true, configured: true } } }],
  });
  const createChat = vi.spyOn(cuemeshClient, 'createSession');
  const revision = cuemeshClient.getConnectionRevision();
  const snapshot = (id: string) => ({ agent_id: agent.id, provider: 'antigravity-acp', current_model: id, models: [{ value: id, label: id }] });
  let update!: (value: unknown) => void;
  vi.spyOn(cuemeshClient, 'getDisplayAccountScope').mockResolvedValue({ revision, account: 'fixture', userId: 'local' });
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(engineCatalog);
  const browse = vi.spyOn(cuemeshClient, 'browseModels').mockResolvedValueOnce(snapshot('first'))
    .mockImplementationOnce(() => new Promise(resolve => { update = resolve; }));
  await modelDirectory.load(revision, agent.id, agent.id, true);
  await act(async () => { show(); });
  click('composer-runtime-antigravity');
  expect(view.root.findByProps({ 'data-model-value': 'first' }).props.disabled).toBe(false);
  expect(browse).toHaveBeenCalledTimes(1);
  expect(view.root.findAllByProps({ 'data-testid': 'agent-switch-confirm' })).toHaveLength(0);
  await act(async () => { click('refresh-model-catalog'); });
  expect(view.root.findByProps({ 'data-model-value': 'first' })).toBeDefined();
  expect(browse).toHaveBeenLastCalledWith(agent.id, true);
  await act(async () => { update(snapshot('second')); });
  expect(view.root.findAllByProps({ 'data-model-value': 'first' })).toHaveLength(0);
  act(() => { view.root.findByProps({ 'data-model-value': 'second' }).props.onClick(); });
  expect(view.root.findByProps({ 'data-testid': 'agent-switch-confirm' })).toBeDefined();
  expect(createChat).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().composerText).toBe('keep this draft');
  expect(useWorkbenchStore.getState().activeAgentId).toBe('lead');
});

it('offers a separately enrolled runner without mutating the current engine or sending the draft', async () => {
  selectOnlineThread();
  const target = { ...useWorkbenchStore.getState().cuemeshAgents[0], id: 'codex', can_chat: true, available: true };
  const runtimes = [{ agent_id: 'codex', entrypoints: { acp: {
    protocol: 'codex-app-server', available: true, configured: true,
  } } }];
  const createNewThread = vi.fn(async () => 'next');
  useWorkbenchStore.setState({ cuemeshAgents: [target], cuemeshRuntimes: runtimes, createRuntimeThread: createNewThread });
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue({ ...engineCatalog, engines: [] });
  vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([target]);
  let resolve!: (r: Awaited<ReturnType<typeof cuemeshClient.listRuntimes>>) => void;
  vi.spyOn(cuemeshClient, 'listRuntimes').mockImplementation(() => new Promise(done => { resolve = done; }));
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  click('composer-runtime-codex');
  expect(createNewThread).not.toHaveBeenCalled();
  expect(view.root.findAllByProps({ 'data-testid': 'agent-switch-confirm' })).toHaveLength(0);
  click('composer-runtime-default');
  expect(view.root.findByProps({ 'data-testid': 'agent-switch-confirm' })).toBeDefined();
  expect(view.root.findByProps({ type: 'checkbox' }).props.checked).toBe(false);
  click('composer-runtime-new-chat');
  click('composer-runtime-new-chat');
  expect(cuemeshClient.listRuntimes).toHaveBeenCalledTimes(1);
  expect(cuemeshClient.listRuntimes).toHaveBeenCalledWith(false, expect.any(AbortSignal), 'codex');
  expect(cuemeshClient.listAgents).toHaveBeenCalledWith(expect.any(AbortSignal), 'codex');
  await act(async () => {
    resolve({ runtimes, inventory: { installed: [], probes: [], pending: false }, installedCommands: [] });
  });
  expect(createNewThread).toHaveBeenCalledExactlyOnceWith('codex', expect.any(Number), expect.any(Function));
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().composerText).toBe('keep this draft');
});

it('can select a verified existing chat while excluding placeholders and unrelated sessions', async () => {
  selectOnlineThread();
  const state = useWorkbenchStore.getState();
  const agent = { ...state.cuemeshAgents[0], id: 'codex', can_chat: true, available: true };
  const runtimes = [{ agent_id: 'codex', entrypoints: { acp: {
    protocol: 'codex-app-server', available: true, configured: true,
  } } }];
  const original = { ...state.threads[0], id: 'origin', cuemeshSessionId: 'ses_original' };
  const existing = { ...original, id: 'target', cuemeshSessionId: 'ses_target', agentId: agent.id, title: 'Scene' };
  const hidden = [{ personalPlaceholder: true }, { isDraft: true }, { boundDccId: 'view' },
    { importSource: 'history' }, { scheduledJobId: 'scheduled' }, { threadKind: 'voice' as const }]
    .map((item, i) => ({ ...existing, ...item, id: 'excluded-' + i, cuemeshSessionId: 'ses_' + i }));
  const start = vi.fn(async () => null);
  const select = vi.fn(async () => {
    useWorkbenchStore.setState({ activeThreadId: existing.id, activeAgentId: agent.id });
  });
  useWorkbenchStore.setState({ cuemeshAgents: [agent], cuemeshRuntimes: runtimes,
    activeThreadId: original.id, threads: [original, ...hidden, existing], createRuntimeThread: start, selectThread: select });
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue({ ...engineCatalog, engines: [] });
  vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([agent]);
  vi.spyOn(cuemeshClient, 'listRuntimes').mockResolvedValue({
    runtimes, inventory: { installed: [], probes: [], pending: false }, installedCommands: [],
  });
  const meta = vi.spyOn(cuemeshClient, 'getSessionMeta').mockResolvedValue({
    id: existing.cuemeshSessionId, agent_id: agent.id, updated_at: '2026-01-01T00:00:00Z', status: 'open',
  });
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  click('composer-runtime-codex');
  click('composer-runtime-default');
  const options = () => view.root.findByProps({ 'aria-label': 'runtimePicker.destination' }).findAllByType('button');
  expect(options()).toHaveLength(2);
  expect(options()[0].props['aria-pressed']).toBe(true);
  act(() => view.root.findByProps({ type: 'checkbox' }).props.onChange({ currentTarget: { checked: true } }));
  act(() => options()[1].props.onClick());
  expect(options()[1].props['aria-pressed']).toBe(true);
  expect(view.root.findAllByProps({ type: 'checkbox' })).toHaveLength(0);
  expect(select).not.toHaveBeenCalled();
  act(() => options()[0].props.onClick());
  expect(view.root.findByProps({ type: 'checkbox' }).props.checked).toBe(false);
  act(() => options()[1].props.onClick());
  act(() => useWorkbenchStore.setState({ threads: [original] }));
  expect(view.root.findByProps({ 'data-testid': 'composer-runtime-new-chat' }).props.disabled).toBe(true);
  act(() => useWorkbenchStore.setState({ threads: [original, existing] }));
  await act(async () => { click('composer-runtime-new-chat'); });
  expect(meta).toHaveBeenCalledExactlyOnceWith(existing.cuemeshSessionId);
  expect(select).toHaveBeenCalledExactlyOnceWith(existing.id, { focusComposer: true });
  expect(start).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('offers the exact paired chat before either side sends another message', async () => {
  selectOnlineThread();
  const current = useWorkbenchStore.getState();
  const first = { ...current.threads[0], agentId: 'workbuddy', id: 'pair-a', cuemeshSessionId: 'ses_pair_a' };
  const other = { ...first, id: 'unrelated', cuemeshSessionId: 'ses_unrelated', title: 'Another conversation' };
  const empty = { ...first, agentId: 'codex', id: 'pair-b', cuemeshSessionId: 'ses_pair_b', turns: [] };
  const agents = ['workbuddy', 'codex'].map(id => ({
    ...current.cuemeshAgents[0], id, name: id, can_chat: true, available: true,
  }));
  const runtimes = agents.map(({ id }) => ({ agent_id: id, type: id, entrypoints: { acp: {
    protocol: id === 'codex' ? 'codex-app-server' : 'acp', transport: 'command', available: true, configured: true,
  } } }));
  const createChat = vi.fn(async () => {
    useWorkbenchStore.setState({ activeThreadId: empty.id, activeAgentId: empty.agentId,
      composerText: '', threads: [other, empty, first] });
    return empty.id;
  });
  const resume = vi.fn(async (threadId: string) => {
    useWorkbenchStore.setState({ activeThreadId: threadId, activeAgentId: first.agentId });
  });
  useWorkbenchStore.setState({ activeThreadId: first.id, activeAgentId: first.agentId, threads: [other, first],
    cuemeshAgents: agents, cuemeshRuntimes: runtimes, createRuntimeThread: createChat, selectThread: resume });
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue({ ...engineCatalog, current_engine: 'other', engines: [] });
  vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue(agents);
  vi.spyOn(cuemeshClient, 'listRuntimes').mockResolvedValue({
    runtimes, inventory: { installed: [], probes: [], pending: false }, installedCommands: [],
  });
  vi.spyOn(cuemeshClient, 'getSessionMeta').mockResolvedValue({
    id: first.cuemeshSessionId, agent_id: first.agentId, updated_at: '2026-01-01T00:00:00Z', status: 'open',
  });
  await act(async () => { show({ engine: first.agentId, agentId: first.agentId }); });
  click('composer-runtime-codex');
  click('composer-runtime-default');
  await act(async () => { click('composer-runtime-new-chat'); });
  expect(createChat).toHaveBeenCalledOnce();
  act(() => view.unmount());
  await act(async () => { show({ engine: empty.agentId, agentId: empty.agentId }); });
  click('composer-runtime-workbuddy');
  expect(view.root.findAllByProps({ 'data-testid': 'composer-runtime-default' })).toHaveLength(0);
  expect(createChat).toHaveBeenCalledOnce();
  click('composer-runtime-resume');
  const choices = view.root.findByProps({ 'aria-label': 'runtimePicker.destination' }).findAllByType('button');
  expect(choices.find(button => button.props['aria-pressed'])?.props.title).toBe(first.title);
  expect(resume).not.toHaveBeenCalled();
  await act(async () => { click('composer-runtime-new-chat'); });
  expect(resume).toHaveBeenCalledExactlyOnceWith(first.id, { focusComposer: true });
  expect(createChat).toHaveBeenCalledOnce();
});

it('leaves the running model selected while a next-turn change is staged and cancellable', async () => {
  selectOnlineThread();
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(null);
  vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
  const scope = { agentId: 'lead', sessionId: 'session', connectionRevision: cuemeshClient.getConnectionRevision() };
  const release = watchChoiceBoundary(scope, 'run');
  useWorkbenchStore.setState(state => ({
    threads: state.threads.map(t => ({ ...t, running: true, activeRunId: 'run' })),
    modelCatalog: { ...state.modelCatalog, source: 'acp_options', sessionManaged: true, modelConfigId: 'model' },
  }));
  try {
    await act(async () => { view = create(h(ComposerModelPicker, props)); });
    const pick = () => {
      const row = view.root.findByProps({ 'data-model-value': 'opus' });
      expect(row.props.disabled).toBeFalsy();
      act(() => row.props.onClick());
      expect(view.root.findAllByProps({ 'data-testid': 'model-switch-confirm' })).toHaveLength(0);
    };
    pick();
    expect(view.root.findByProps({ 'data-model-value': 'sonnet' }).props['aria-selected']).toBe(true);
    expect(nextChoices.get(scope)).toMatchObject({ value: 'opus', runId: 'run' });
    expect(nextChoices.take(scope, 'foreign')).toBeUndefined();
    act(() => view.root.findByProps({ children: 'runtimePicker.cancelChange' }).props.onClick());
    expect(nextChoices.get(scope)).toBeUndefined();
    pick();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().composerText).toBe('keep this draft');
    act(() => { expect(release()).toMatchObject({ value: 'opus', expectedModel: 'sonnet' }); });
    expect(release()).toBeUndefined();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  } finally { act(() => { release(); }); }
});

it('keeps a staged next-turn choice visible and cancellable while an approval blocks new changes', async () => {
  selectOnlineThread();
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(null);
  vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
  const scope = { agentId: 'lead', sessionId: 'session', connectionRevision: cuemeshClient.getConnectionRevision() };
  const release = watchChoiceBoundary(scope, 'run');
  useWorkbenchStore.setState(state => ({
    threads: state.threads.map(t => ({ ...t, running: true, activeRunId: 'run' })),
    modelCatalog: { ...state.modelCatalog, source: 'acp_options', sessionManaged: true, modelConfigId: 'model' },
  }));
  try {
    await act(async () => { view = create(h(ComposerModelPicker, props)); });
    act(() => view.root.findByProps({ 'data-model-value': 'opus' }).props.onClick());
    expect(nextChoices.get(scope)).toMatchObject({ value: 'opus', runId: 'run' });
    await act(async () => {
      useWorkbenchStore.setState({
        pendingApprovalsBySession: { session: [{ id: 'approval-1' } as never] },
      });
    });
    expect(view.root.findByProps({ 'data-model-value': 'opus' }).props.disabled).toBe(true);
    expect(view.root.findByProps({ children: 'runtimePicker.nextTurn' })).toBeDefined();
    act(() => view.root.findByProps({ children: 'runtimePicker.cancelChange' }).props.onClick());
    expect(nextChoices.get(scope)).toBeUndefined();
  } finally { act(() => { release(); }); }
});

it('chooses a model directly with visible history and closes the picker without a confirmation', () => {
  const state = useWorkbenchStore.getState();
  const thread = { id: 'original', cuemeshSessionId: 'original', title: 'Original',
    agentId: 'lead', running: false, eventCursor: 1, updatedAt: '', turns: [{ id: 'visible' }] };
  useWorkbenchStore.setState({ activeThreadId: thread.id, threads: [thread as typeof state.threads[number]] });
  show();
  act(() => view.root.findByProps({ 'data-model-value': 'opus' }).props.onClick());
  expect(view.root.findAllByProps({ 'data-testid': 'model-switch-confirm' })).toHaveLength(0);
  expect(props.onSelect).toHaveBeenCalledExactlyOnceWith('opus');
  expect(props.onClose).toHaveBeenCalledOnce();
});

it('checks only on an explicit refresh when a profile is missing and never starts a conversation', async () => {
  selectOnlineThread();
  const row = { ...useWorkbenchStore.getState().cuemeshAgents[0], id: 'codex', can_chat: true, available: true };
  const runtimes = [{ agent_id: row.id, entrypoints: { acp: {
    protocol: 'codex-app-server', available: true, configured: true,
  } } }];
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(null);
  const profiles = vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([row]);
  const refresh = vi.spyOn(cuemeshClient, 'listRuntimes').mockResolvedValue({
    runtimes, inventory: { installed: [], probes: [], pending: false }, installedCommands: [],
  });
  const createSession = vi.spyOn(cuemeshClient, 'createSession');
  await act(async () => { show(); });
  click('composer-runtime-codex');
  expect(profiles).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => {
    view.root.findByProps({ children: 'runtimePicker.refreshAgents' }).props.onClick();
  });
  expect(refresh.mock.calls.map(([force]) => force)).toEqual([true, false]);
  expect(profiles).toHaveBeenCalledTimes(1);
  click('composer-runtime-default');
  expect(view.root.findByProps({ 'data-testid': 'agent-switch-confirm' })).toBeDefined();
  expect(useWorkbenchStore.getState().activeAgentId).toBe('lead');
  expect(createSession).not.toHaveBeenCalled();
});

it('consumes a manual refresh once even when the agent stays unavailable', async () => {
  selectOnlineThread();
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(null);
  vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([]);
  const inventory = { runtimes: [], inventory: { installed: [], probes: [], pending: false }, installedCommands: [] };
  const refresh = vi.spyOn(cuemeshClient, 'listRuntimes')
    .mockResolvedValueOnce(inventory).mockResolvedValueOnce(inventory)
    .mockRejectedValue(new Error('unexpected repeated probe'));
  await act(async () => { show(); });
  click('composer-runtime-codex');
  const reload = () => view.root.findByProps({ children: 'runtimePicker.refreshAgents' });
  await act(async () => { reload().props.onClick(); });
  expect(refresh.mock.calls.map(([force]) => force)).toEqual([true, false]);
  expect(reload().props.disabled).toBe(false);
  expect(view.root.findAllByProps({ 'data-testid': 'agent-switch-confirm' })).toHaveLength(0);
});

it('shows warmed models immediately while validating a local registration and enables only the verified target', async () => {
  const { connection } = selectOnlineThread(true);
  const profile = { ...useWorkbenchStore.getState().cuemeshAgents[0], id: 'codex', can_chat: true, available: true };
  const runtime = { agent_id: profile.id, entrypoints: { acp: {
    protocol: 'codex-app-server', transport: 'command', configured: true, available: true,
  } } };
  const create = vi.spyOn(cuemeshClient, 'createSession');
  vi.spyOn(cuemeshClient, 'getDisplayAccountScope').mockResolvedValue({ revision: connection, account: 'local-preview' });
  const browse = vi.spyOn(cuemeshClient, 'browseModels').mockResolvedValue({
    agent_id: profile.id, provider: 'codex-app-server', models: [{ value: 'ready-model', label: 'Ready model' }],
  });
  await modelDirectory.load(connection, profile.id, 'codex', true);
  let finish!: (profiles: typeof profile[]) => void;
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockImplementation(() => new Promise(() => {}));
  vi.spyOn(cuemeshClient, 'listAgents').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  vi.spyOn(cuemeshClient, 'listRuntimes').mockResolvedValue({
    runtimes: [runtime], inventory: { installed: [], probes: [], pending: false }, installedCommands: [],
  });
  useWorkbenchStore.setState({ liveRosterRevision: connection, cuemeshRuntimes: [runtime],
    cuemeshAgents: [{ ...profile, available: false, available_pending: true }] });
  await act(async () => { show(); });
  click('composer-runtime-codex');
  const row = () => view.root.findByProps({ 'data-model-value': 'ready-model' });
  expect(row().props.disabled).toBe(true);
  act(() => row().props.onClick());
  expect(view.root.findAllByProps({ 'data-testid': 'agent-switch-confirm' })).toHaveLength(0);
  expect(view.root.findAllByProps({ 'data-testid': 'composer-runtime-default' })).toHaveLength(0);
  await act(async () => { finish([profile]); });
  expect(row().props.disabled).toBe(false);
  expect(browse).toHaveBeenCalledOnce();
  expect(create).not.toHaveBeenCalled();
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().composerText).toBe('keep this draft');
});

it('refreshes a checking registration and confirms the agent even if the in-chat engine list is unavailable', async () => {
  selectOnlineThread();
  const agent = { ...useWorkbenchStore.getState().cuemeshAgents[0], id: 'codex', can_chat: true, available: true };
  const runtimes = [{ agent_id: 'codex', entrypoints: { acp: {
    protocol: 'codex-app-server', available: true, configured: true,
  } } }];
  useWorkbenchStore.setState({ cuemeshAgents: [{ ...agent, available_pending: true }], cuemeshRuntimes: runtimes });
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockRejectedValue(new Error('unavailable'));
  vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([agent]);
  vi.spyOn(cuemeshClient, 'listRuntimes').mockResolvedValue({
    runtimes, inventory: { installed: [], probes: [], pending: false }, installedCommands: [],
  });
  const create = vi.spyOn(cuemeshClient, 'createSession');
  await act(async () => { show(); });
  await act(async () => { click('composer-runtime-codex'); });
  click('composer-runtime-default');
  expect(view.root.findByProps({ 'data-testid': 'agent-switch-confirm' })).toBeDefined();
  expect(cuemeshClient.listRuntimes).toHaveBeenCalledExactlyOnceWith(false, expect.any(AbortSignal));
  act(() => view.root.findByProps({ children: 'runtimePicker.cancel' }).props.onClick());
  expect(create).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().composerText).toBe('keep this draft');
});

it('does not silently switch a listed conversation while its history is still loading', async () => {
  const owner = selectOnlineThread(true);
  useWorkbenchStore.setState(s => ({ threads: s.threads.map(row => ({ ...row, historyLoaded: false, eventCursor: -1 })) }));
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(engineCatalog);
  await act(async () => { show(); });
  click('composer-runtime-codex');
  act(() => view.root.findByProps({ 'data-model-value': 'code-1' }).props.onClick());
  expect(view.root.findByProps({ 'data-testid': 'engine-accept' })).toBeDefined();
  expect(planFor(owner)).toBeUndefined();
  expect(props.onClose).not.toHaveBeenCalled();
});

it.each([true, false])('stages an exact choice only after confirmation with explicit history=%s', async include => {
  const owner = selectOnlineThread();
  const browse = vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(engineCatalog);
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  expect(browse).toHaveBeenCalledWith('lead', 'session', expect.any(AbortSignal));
  click('composer-runtime-codex');
  const choose = () => act(() => view.root.findByProps({ 'data-model-value': 'code-1' }).props.onClick());
  choose();
  expect(planFor(owner)).toBeUndefined();
  click('engine-cancel');
  expect(planFor(owner)).toBeUndefined();
  choose();
  const share = view.root.findByProps({ type: 'checkbox' });
  expect(share.props.checked).toBe(false);
  if (include) act(() => share.props.onChange({ target: { checked: true } }));
  click('engine-accept');
  expect(planFor(owner)).toMatchObject({ model: 'code-1', engine: 'codex', status: 'selected', context: include ? 'recent' : 'none' });
  expect(props.onClose).toHaveBeenCalledOnce();
  expect(props.onSelect).not.toHaveBeenCalled();
  const state = useWorkbenchStore.getState();
  expect(state.activeThreadId).toBe('thread');
  expect(state.composerText).toBe('keep this draft');
  expect(state.modelCatalog.currentModel).toBe('sonnet');
  expect(state.createNewThread).not.toHaveBeenCalled();
  expect(state.selectAgent).not.toHaveBeenCalled();
  expect(state.switchAgentBackend).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('discards an open confirmation when the thread changes', async () => {
  const owner = selectOnlineThread();
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(engineCatalog);
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  click('composer-runtime-codex');
  act(() => view.root.findByProps({ 'data-model-value': 'code-1' }).props.onClick());
  await act(async () => { useWorkbenchStore.setState({ activeThreadId: 'other' }); });
  expect(view.root.findAllByProps({ 'data-testid': 'engine-accept' })).toHaveLength(0);
  expect(planFor(owner)).toBeUndefined();
  expect(props.onSelect).not.toHaveBeenCalled();
});

it('does not query another runtime when discovery fails or selection belongs to an ongoing call', async () => {
  selectOnlineThread();
  const read = vi.spyOn(cuemeshClient, 'getEngineOptions').mockRejectedValue(new Error('do not expose raw diagnostics'));
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  click('composer-runtime-codex');
  expect(view.root.findByProps({ role: 'alert' }).children).toContain('runtimePicker.lookupError');
  expect(read).toHaveBeenCalledOnce();
  expect(view.root.findAllByProps({ role: 'option' })).toHaveLength(0);
  act(() => view.unmount());
  show({ live: true });
  expect(read).toHaveBeenCalledOnce();
});

it('lists code runtimes beside models and searches without dispatching a chat', () => {
  show();
  expect(view.root.findAllByProps({ 'data-testid': 'composer-runtime-codex' })).toHaveLength(1);
  expect(view.root.findAllByProps({ role: 'tab' })).toHaveLength(6);
  expect(view.root.findAllByProps({ 'data-testid': 'composer-agent-studio' })).toHaveLength(0);
  expect(view.root.findAllByProps({ 'data-testid': 'composer-custom-runtimes-section' })).toHaveLength(1);
  const choices = () => view.root.findAllByProps({ role: 'option' });
  expect(choices().map(row => row.props['aria-selected'])).toEqual([true, false, false]);
  expect(choices()[2].props.disabled).toBe(true);
  act(() => view.root.findByType('input').props.onChange({ target: { value: ' OPUs ' } }));
  expect(choices()).toHaveLength(1);
  act(() => choices()[0].props.onClick());
  expect(props.onSelect).toHaveBeenCalledWith('opus');
  expect(props.onClose).toHaveBeenCalledOnce();
  expect(useWorkbenchStore.getState().createNewThread).not.toHaveBeenCalled();
});

it('never replaces an agent, starts a thread or edits a profile just to browse another runtime', () => {
  const draft = 'notes still in this thread';
  useWorkbenchStore.setState({ composerText: draft, activeThreadId: 'original' });
  show();
  click('composer-runtime-codex');
  const codex = view.root.findByProps({ 'data-testid': 'composer-runtime-codex' });
  expect(codex.props['aria-selected']).toBe(true);
  expect(codex.props['aria-current']).toBeUndefined();
  expect(view.root.findByProps({ 'data-testid': 'composer-runtime-claude-code' }).props['aria-current']).toBe('true');
  expect(view.root.findAllByProps({ role: 'option' })).toHaveLength(0);
  expect(view.root.findAllByProps({ 'data-testid': 'composer-runtime-opt-studio' })).toHaveLength(0);
  expect(props.onClose).not.toHaveBeenCalled();
  expect(props.onSelect).not.toHaveBeenCalled();
  click('composer-runtime-claude-code');
  expect(view.root.findAllByProps({ role: 'option' })).toHaveLength(3);
  const state = useWorkbenchStore.getState();
  expect(state.createNewThread).not.toHaveBeenCalled();
  expect(state.switchAgentBackend).not.toHaveBeenCalled();
  expect(state.selectAgent).not.toHaveBeenCalled();
  expect(state).toMatchObject({ activeAgentId: 'lead', activeThreadId: 'original', composerText: draft });
  click('composer-picker-manage');
  expect(state.setCustomizeSection).toHaveBeenCalledWith('runtimes');
  expect(state.setRailView).toHaveBeenCalledWith('settings');
});

it('uses the actual current protocol ahead of an old wrapper identity or a cached global default', () => {
  const runtimes = [{ agent_id: 'voxy-lead', entrypoints: { acp: { protocol: 'codex-app-server', available: true, configured: true } } }];
  expect(currentRuntime('voxy-lead', runtimes, 'claude-code', 'claude-code')).toBe('codex');
  expect(currentRuntime('custom-helper', runtimes, undefined, 'claude-code')).toBe('current');
  expect(currentRuntime('custom-helper', [{ agent_id: 'custom-helper', provider: 'codebuddy' }], undefined, 'codex')).toBe('codebuddy');
});

it('shows the confirmed call selection and never changes the call owner from the model list', () => {
  show({ live: true, selected: 'opus' });
  expect(view.root.findByProps({ 'data-model-value': 'opus' }).props['aria-selected']).toBe(true);
  expect(view.root.findAllByProps({ role: 'tab' })).toHaveLength(1);
  expect(view.root.findAllByProps({ 'data-testid': 'composer-runtime-codex' })).toHaveLength(0);
  expect(view.root.findAllByProps({ 'data-testid': 'composer-picker-agents' })).toHaveLength(0);
  act(() => view.root.findByProps({ 'data-model-value': 'sonnet' }).props.onClick());
  expect(props.onSelect).toHaveBeenCalledWith('sonnet');
});

it('keeps model IDs searchable and provider order stable without changing the catalog', () => {
  expect(modelChoices(models, 'sonnet', 'claude-code', 'team').routes).toEqual([models[0]]);
  expect(modelChoices(models, 'sonnet', 'claude-code', 'missing')).toEqual({ direct: [], routes: [] });
  expect(modelChoices(models, 'sonnet', 'claude-code', '').direct).toEqual([models[2], models[1]]);
  expect(models[0].value).toBe('auto/team');
});

function keyEvent(key: string, rows: object[], target: object = {}, isComposing = false) {
  return {
    key, target, nativeEvent: { isComposing }, preventDefault: vi.fn(), stopPropagation: vi.fn(),
    currentTarget: { querySelectorAll: vi.fn(() => rows) },
  };
}

it('wraps keyboard browsing across runtime tabs without changing the active engine or selecting a model', () => {
  show();
  const tabs = view.root.findAllByProps({ role: 'tab' });
  const rows = tabs.map(tab => ({ focus: vi.fn(), click: vi.fn(() => tab.props.onClick()) }));
  const first = tabs.findIndex(tab => tab.props['aria-selected']);
  const previous = (first + rows.length - 1) % rows.length;
  const navigate = (key: string, index: number) => {
    const event = keyEvent(key, rows, rows[index]);
    act(() => view.root.findByProps({ role: 'tablist' }).props.onKeyDown(event));
    expect(event.currentTarget.querySelectorAll).toHaveBeenCalledWith('[role="tab"]');
    expect(event.preventDefault).toHaveBeenCalledOnce();
  };
  navigate('ArrowUp', first);
  expect(rows[previous].focus).toHaveBeenCalledOnce();
  expect(rows[previous].click).toHaveBeenCalledOnce();
  expect(tabs[previous].props['aria-selected']).toBe(true);
  expect(tabs[first].props['aria-current']).toBe('true');
  navigate('ArrowDown', previous);
  expect(tabs[first].props['aria-selected']).toBe(true);
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().switchAgentBackend).not.toHaveBeenCalled();
});

it('moves focus through enabled choices and clears search on Escape only outside composition', () => {
  const focus = vi.fn();
  act(() => {
    view = create(h(ComposerModelPicker, props), {
      createNodeMock: element => element.type === 'input' ? { focus } : null,
    });
  });
  const keyDown = (event: ReturnType<typeof keyEvent>) =>
    act(() => view.root.findByProps({ role: 'tabpanel' }).props.onKeyDown(event));
  const rows = view.root.findAllByProps({ role: 'option' }).filter(row => !row.props.disabled)
    .map(() => ({ focus: vi.fn(), click: vi.fn() }));
  expect(rows).toHaveLength(2);
  const enter = keyEvent('ArrowDown', rows);
  keyDown(enter);
  expect(enter.currentTarget.querySelectorAll).toHaveBeenCalledWith('[role="option"]:enabled');
  expect(rows[0].focus).toHaveBeenCalledOnce();
  keyDown(keyEvent('ArrowUp', rows, rows[0]));
  expect(rows[1].focus).toHaveBeenCalledOnce();
  keyDown(keyEvent('ArrowUp', rows));
  expect(rows[1].focus).toHaveBeenCalledTimes(2);
  for (const row of rows) expect(row.click).not.toHaveBeenCalled();

  const search = () => view.root.findByProps({ type: 'search' });
  act(() => search().props.onChange({ target: { value: 'no such model' } }));
  expect(view.root.findByProps({ role: 'status' }).children).toEqual(['chat.noMatchingModels']);
  const empty = keyEvent('ArrowDown', []);
  keyDown(empty);
  expect(empty.preventDefault).not.toHaveBeenCalled();
  const composing = keyEvent('Escape', [], {}, true);
  keyDown(composing);
  expect(composing.preventDefault).not.toHaveBeenCalled();
  expect(search().props.value).toBe('no such model');
  const escape = keyEvent('Escape', []);
  keyDown(escape);
  expect(escape.preventDefault).toHaveBeenCalledOnce();
  expect(escape.stopPropagation).toHaveBeenCalledOnce();
  expect(search().props.value).toBe('');
  expect(focus).toHaveBeenCalledOnce();
  const dismiss = keyEvent('Escape', rows);
  keyDown(dismiss);
  expect(dismiss.stopPropagation).not.toHaveBeenCalled();
  expect(dismiss.preventDefault).not.toHaveBeenCalled();
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
});

it.each(['legacy', 'blocked'])('returns from a locally available but %s runtime without granting a switch', async reason => {
  const owner = selectOnlineThread();
  useWorkbenchStore.setState({
    cuemeshRuntimes: [{ agent_id: 'codex', entrypoints: { acp: { available: true, protocol: 'codex-app-server' } } }],
    detectedAgents: [], cuemeshRuntimeDiscovery: [],
  });
  const unavailable: EngineOptions = { ...engineCatalog, engines: [{
    engine_id: 'codex', models: [], available: false, revision: '', fingerprint: '', reason: 'incompatible_policy',
  }] };
  const read = vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(reason === 'legacy' ? null : unavailable);
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  click('composer-runtime-codex');
  expect(view.root.findByType('strong').children).toEqual([
    reason === 'legacy' ? 'runtimePicker.incompatible' : 'runtimePicker.blocked',
  ]);
  expect(view.root.findAllByProps({ role: 'option' })).toHaveLength(0);
  const status = view.root.findByProps({ role: 'status' });
  expect(status.findByProps({ children: 'runtimePicker.refreshAgents' }).props.disabled).toBe(false);
  const back = status.findByProps({ children: 'runtimePicker.back' });
  expect(back.type).toBe('button');
  act(() => back.props.onClick());
  const selected = view.root.findByProps({ 'data-model-value': 'sonnet' });
  expect(selected.props['aria-selected']).toBe(true);
  expect(read).toHaveBeenCalledOnce();
  expect(planFor(owner)).toBeUndefined();
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('discards only the staged engine for this thread and preserves the draft and native preference', async () => {
  const owner = selectOnlineThread();
  const other = { ...owner, threadId: 'other', sessionId: 'other' };
  const staged = confirmedChoice(owner, engineCatalog, 'codex', 'code-1', 'recent')!;
  const untouched = confirmedChoice(other, { ...engineCatalog, session_id: 'other' }, 'codex', 'code-1', 'none')!;
  useEngineSelections.getState().select(staged);
  useEngineSelections.getState().select(untouched);
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(engineCatalog);
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  expect(view.root.findByProps({ 'data-model-value': 'code-1' }).props['aria-selected']).toBe(true);
  const discard = view.root.findByProps({ 'data-testid': 'composer-custom-runtimes-section' })
    .findByProps({ children: 'runtimePicker.discard' });
  act(() => discard.props.onClick());
  expect(planFor(owner)).toBeUndefined();
  expect(planFor(other)).toBe(untouched);
  expect(props.onClose).toHaveBeenCalledOnce();
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState()).toMatchObject({
    activeThreadId: 'thread', composerText: 'keep this draft', modelCatalog: { currentModel: 'sonnet' },
  });
});

it('rejects an open confirmation after the connection changes even when agent and session IDs match', async () => {
  const owner = selectOnlineThread();
  const revision = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(owner.connection);
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(engineCatalog);
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  click('composer-runtime-codex');
  act(() => view.root.findByProps({ 'data-model-value': 'code-1' }).props.onClick());
  act(() => view.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }));
  revision.mockReturnValue(owner.connection + 1);
  click('engine-accept');
  expect(useEngineSelections.getState().plans.size).toBe(0);
  expect(props.onClose).not.toHaveBeenCalled();
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().composerText).toBe('keep this draft');
});

it('keeps a staged change when a native row is disabled and clears it only on an explicit return', async () => {
  const owner = selectOnlineThread();
  const staged = confirmedChoice(owner, engineCatalog, 'codex', 'code-1', 'none')!;
  useEngineSelections.getState().select(staged);
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(engineCatalog);
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  click('composer-runtime-claude-code');
  const disabled = view.root.findByProps({ 'data-model-value': 'auto/team' });
  expect(disabled.props.disabled).toBe(true);
  act(() => disabled.props.onClick());
  expect(planFor(owner)).toBe(staged);
  expect(props.onClose).not.toHaveBeenCalled();
  act(() => view.root.findByProps({ 'data-model-value': 'sonnet' }).props.onClick());
  expect(planFor(owner)).toBeUndefined();
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(props.onClose).toHaveBeenCalledOnce();
});

it('changes only the model of an already bound engine without a second dialog or context grant', async () => {
  const owner = selectOnlineThread();
  const catalog: EngineOptions = { ...engineCatalog, current_engine: 'codex', execution_required: true,
    engines: [{ ...engineCatalog.engines[0], models: [{ value: 'code-1', label: 'First' },
      { value: 'code-2', label: 'Second' }] }] };
  const staged = confirmedChoice(owner, catalog, 'codex', 'code-1', 'recent')!;
  useEngineSelections.getState().select(staged);
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(catalog);
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  act(() => view.root.findByProps({ 'data-model-value': 'code-2' }).props.onClick());
  expect(planFor(owner)).toMatchObject({ context: 'none', model: 'code-2', status: 'selected' });
  expect(view.root.findAllByProps({ 'data-testid': 'engine-confirm' })).toHaveLength(0);
  expect(props.onClose).toHaveBeenCalledOnce();
  expect(props.onSelect).not.toHaveBeenCalled();
});

it('requires new confirmation to return to a bound engine and refuses it while a run is active', async () => {
  const owner = selectOnlineThread();
  const catalog: EngineOptions = { ...engineCatalog, current_engine: 'codex', execution_required: true,
    engines: [...engineCatalog.engines, { engine_id: 'claude-code', available: true, revision: 'bound',
      fingerprint: 'claude-driver', models: [{ value: 'bound-model', label: 'bound-model' }] }] };
  const staged = confirmedChoice(owner, catalog, 'codex', 'code-1', 'none')!;
  useEngineSelections.getState().select(staged);
  vi.spyOn(cuemeshClient, 'getEngineOptions').mockResolvedValue(catalog);
  await act(async () => { view = create(h(ComposerModelPicker, props)); });
  expect(view.root.findAllByProps({ children: 'runtimePicker.discard' })).toHaveLength(0);
  click('composer-runtime-claude-code');
  expect(view.root.findAllByProps({ 'data-model-value': 'sonnet' })).toHaveLength(0);
  const row = view.root.findByProps({ 'data-model-value': 'bound-model' });
  expect(row.props.title).toBe('bound-model');
  act(() => row.props.onClick());
  expect(view.root.findByProps({ type: 'checkbox' }).props.checked).toBe(false);
  act(() => { useWorkbenchStore.setState(state => ({ threads: state.threads.map(thread => ({ ...thread, running: true })) })); });
  expect(view.root.findByProps({ 'data-testid': 'engine-accept' }).props.disabled).toBe(true);
  click('engine-accept');
  expect(planFor(owner)).toBe(staged);
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
});

it('ignores obsolete discovery and never exposes the prior thread’s choices in a new draft', async () => {
  const oldOwner = selectOnlineThread();
  let resolveOld!: (catalog: EngineOptions) => void;
  const read = vi.spyOn(cuemeshClient, 'getEngineOptions')
    .mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
    .mockResolvedValueOnce({ ...engineCatalog, session_id: null, engines: [{ ...engineCatalog.engines[0],
      models: [{ value: 'draft-only', label: 'Draft' }] }] });
  show();
  expect(view.root.findByProps({ role: 'status' }).children).toEqual(['runtimePicker.checking']);
  const signal = read.mock.calls[0][2]!;
  const draft = { ...useWorkbenchStore.getState().threads[0], turns: [], id: 'draft:lead', cuemeshSessionId: 'draft:lead', isDraft: true };
  await act(async () => { useWorkbenchStore.setState({ activeThreadId: draft.id, threads: [draft] }); });
  expect(signal.aborted).toBe(true);
  expect(read).toHaveBeenLastCalledWith('lead', undefined, expect.any(AbortSignal));
  await act(async () => { resolveOld(engineCatalog); });
  click('composer-runtime-codex');
  expect(view.root.findAllByProps({ 'data-model-value': 'code-1' })).toHaveLength(0);
  act(() => view.root.findByProps({ 'data-model-value': 'draft-only' }).props.onClick());
  expect(view.root.findAllByProps({ type: 'checkbox' })).toHaveLength(0);
  expect(view.root.findAllByProps({ 'data-testid': 'engine-accept' })).toHaveLength(0);
  const owner = engineOwner(draft, 'lead', cuemeshClient.getConnectionRevision());
  expect(planFor(owner)).toMatchObject({ model: 'draft-only', context: 'none', status: 'selected' });
  expect(planFor(oldOwner)).toBeUndefined();
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('shows effort inside the active model panel without dismissing it or switching identity', () => {
  const selectEffortOption = vi.fn().mockResolvedValue(undefined);
  const state = useWorkbenchStore.getState();
  useWorkbenchStore.setState({ selectEffortOption, modelCatalog: { ...state.modelCatalog,
    efforts: [{value: 'high', label: 'High'}, {value: 'max', label: 'Maximum'}], currentEffort: 'high' } });
  show();
  const root = view.root;
  expect(root.findByProps({ type: 'range' }).props['aria-valuetext']).toBe('High');
  act(() => root.findByProps({ 'data-model-value': 'opus' }).props.onClick());
  expect(props.onSelect).toHaveBeenCalledWith('opus');
  expect(props.onClose).not.toHaveBeenCalled();
  act(() => root.findByProps({ type: 'range' }).props.onInput({ currentTarget: { value: '1' } }));
  expect(selectEffortOption).toHaveBeenCalledWith('max');
  expect(state.selectAgent).not.toHaveBeenCalled();
  act(() => useWorkbenchStore.setState({ pendingModelWrite: 'lead' }));
  expect(root.findByType('fieldset').props.disabled).toBe(true);
  click('composer-runtime-codex');
  expect(root.findAllByType('fieldset')).toHaveLength(0);
  act(() => view.update(h(ComposerModelPicker, { ...props, live: true })));
  expect(root.findAllByType('fieldset')).toHaveLength(0);
});

it('does not report or remember a refused ACP effort as selected', async () => {
  const thread = { id: 'thread', cuemeshSessionId: 's1', agentId: 'lead',
    title: 'Draft', turns: [], eventCursor: 0, updatedAt: '', running: false };
  const state = useWorkbenchStore.getState();
  const showToast = vi.fn();
  const write = vi.spyOn(cuemeshClient, 'setSessionAcpOption').mockRejectedValue(new Error('not applied'));
  const save = vi.spyOn(cuemeshClient, 'rememberModelSelection').mockImplementation(() => {});
  useWorkbenchStore.setState({ showToast, activeThreadId: 'thread', threads: [thread],
    modelCatalog: { ...state.modelCatalog, source: 'acp_options', preferenceScope: undefined, effortConfigId: 'level',
      efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }], currentEffort: 'low' },
  });
  await state.selectEffortOption('invalid');
  expect(write).not.toHaveBeenCalled();
  await state.selectEffortOption('high');
  expect(write).toHaveBeenCalledWith('s1', 'level', 'high');
  expect(useWorkbenchStore.getState().modelCatalog.currentEffort).toBe('low');
  expect(useWorkbenchStore.getState().pendingModelWrite).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(showToast).toHaveBeenCalledOnce();
});
