import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import type { BotChannelBinding, CueMeshAgentProfile, ImBotPlatform } from '../types/workbench';
import { useWorkbenchStore } from './useWorkbenchStore';

const offline = vi.hoisted(() => {
  const blocked = vi.fn(async () => { throw new Error('Unexpected network request'); });
  vi.stubGlobal('fetch', blocked);
  const cache = new Map<string, string>();
  const storage = {
    getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => { cache.set(key, value); },
    removeItem: (key: string) => { cache.delete(key); },
  };
  vi.stubGlobal('localStorage', storage);
  return { blocked, cache, storage, ipc: vi.fn(), http: vi.fn() };
});

vi.mock('@tauri-apps/api/core', async load => ({
  ...await load<typeof import('@tauri-apps/api/core')>(), invoke: offline.ipc,
}));
vi.mock('../api/tauriLoopbackFetch', () => ({ loopbackAwareFetch: offline.http }));

const state = useWorkbenchStore.getState;
const initial = state();
const cacheKey = 'dcc_buddy_bot_bindings_v1';
const mainId = 'fixture-main';
const specialistId = 'fixture-specialist';
const serviceId = 'fixture-service';
const model = 'fixture-model';
const webhookUrl = 'https://example.invalid/';
const secretSign = 'synthetic-signature';
const verificationToken = 'synthetic-verification';
const appId = 'fixture-application';
const privateFailure = new Error([webhookUrl, secretSign, verificationToken].join(' '));
const toast = vi.fn();
const thread = vi.fn();
const nativeSave = vi.fn();
const nativeDelete = vi.fn();
const nativeList = vi.fn();
const createInput = {
  templateId: serviceId, name: 'Review bot', avatar: 'fold' as const,
  description: 'Reviews synthetic reports', instructions: 'Review the supplied fixture.',
};
const specialist: CueMeshAgentProfile = {
  ...createInput, id: specialistId, isLead: false, role: 'specialist', provider: null, model: null,
};
const main: CueMeshAgentProfile = { ...specialist, id: mainId, name: 'DCC Buddy', isLead: true, role: 'lead' };

function binding(id: string, agentId: string, platform: ImBotPlatform): BotChannelBinding {
  return { id, agentId, platform, botName: 'Team updates', enabled: true, autoReply: false, callbackUrl: '', lastStatus: 'ready' };
}

const primary = binding('main-binding', mainId, 'wecom');
const other = binding('specialist-binding', specialistId, 'feishu');
const draft = {
  agentId: mainId, platform: 'wecom' as const, botName: primary.botName, enabled: true, autoReply: false,
  webhookUrl, secretSign, verificationToken,
};

function expectPublicOnly() {
  const visible = JSON.stringify([toast.mock.calls, state().botBindings, [...offline.cache.values()]]);
  for (const value of [webhookUrl, secretSign, verificationToken, appId]) expect(visible).not.toContain(value);
}

beforeEach(() => {
  expect(offline.blocked).not.toHaveBeenCalled();
  vi.clearAllMocks();
  offline.cache.clear();
  vi.stubGlobal('window', {
    __TAURI_INTERNALS__: {}, localStorage: offline.storage,
    location: { search: '', hostname: '127.0.0.1', origin: 'http://127.0.0.1:7474' },
  });
  nativeSave.mockReset().mockResolvedValue([]);
  nativeDelete.mockReset().mockResolvedValue([]);
  nativeList.mockReset().mockResolvedValue([]);
  offline.ipc.mockReset().mockImplementation(async (command, args) => {
    switch (command) {
      case 'save_bot_binding': return nativeSave(args.binding);
      case 'delete_bot_binding': return nativeDelete(args.bindingId);
      case 'list_bot_bindings': return nativeList();
      default: throw new Error('Unexpected IPC command: ' + command);
    }
  });
  offline.http.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/api/v1/agents' && init?.method === 'POST') {
      return Response.json({ id: specialistId, name: specialist.name, template_id: serviceId });
    }
    throw new Error('Unexpected HTTP operation');
  });
  // Native commands must own private writes. No Studio or metadata retry
  // is allowed, even if the store catches the rejected transport promise.
  vi.spyOn(cuemeshClient, 'saveBotBinding').mockRejectedValue(privateFailure);
  vi.spyOn(cuemeshClient, 'deleteBotBinding').mockRejectedValue(privateFailure);
  vi.spyOn(cuemeshClient, 'createSpecialistAgent');
  vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([main, specialist]);
  vi.spyOn(cuemeshClient, 'setAgentModel').mockResolvedValue(undefined);
  thread.mockReset().mockResolvedValue('fixture-thread');
  useWorkbenchStore.setState({
    leadAgentId: mainId, activeAgentId: mainId, cuemeshOnline: true, cuemeshAgents: [main, specialist],
    showToast: toast, createNewThread: thread, botBindings: [], specialistModalOpen: true,
    feedPreferences: {
      ...initial.feedPreferences,
      subscriptions: {
        enabled: true, channelIds: [primary.id, other.id], topicIds: [], autoPushOnRefresh: false,
        maxItemsPerPush: 1, scheduleExpr: '',
      },
    },
  });
});

afterEach(() => {
  const studioWrites = [
    ...vi.mocked(cuemeshClient.saveBotBinding).mock.calls,
    ...vi.mocked(cuemeshClient.deleteBotBinding).mock.calls,
  ].length;
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
  expect(studioWrites).toBe(0);
  expect(offline.blocked).not.toHaveBeenCalled();
  expect(offline.ipc.mock.calls.map(([command]) => command).filter(command =>
    !['save_bot_binding', 'delete_bot_binding', 'list_bot_bindings'].includes(command))).toEqual([]);
  expect(offline.http.mock.calls.filter(([url, init]) =>
    new URL(url).pathname !== '/api/v1/agents' || init?.method !== 'POST')).toEqual([]);
});

afterAll(() => { vi.unstubAllGlobals(); });

describe('Desktop IM binding receipts', () => {
  it.each(['wecom', 'feishu', 'dingtalk', 'webhook'] as const)('confirms an assigned %s id for the intended agent only', async platform => {
    const agentId = platform === 'wecom' || platform === 'webhook' ? mainId : specialistId;
    const owner = binding('assigned-' + platform, agentId, platform);
    const peer = binding('peer-' + platform, agentId === mainId ? specialistId : mainId, platform);
    useWorkbenchStore.setState({ botBindings: [peer] });
    nativeSave.mockResolvedValue([peer, owner]);
    nativeList.mockResolvedValue([peer, owner]);
    const request = { ...draft, agentId, platform };
    const confirmed = await state().saveBotBinding(request);
    expect(nativeSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(request));
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expect(confirmed).toBe(true);
    expect(state().botBindings).toEqual(expect.arrayContaining([
      expect.objectContaining(owner), expect.objectContaining(peer),
    ]));
    expectPublicOnly();
  });

  it.each([
    ['empty', []],
    ['blank id', [{ ...primary, id: ' ' }]],
    ['wrong agent', [{ ...primary, agentId: specialistId }]],
    ['wrong platform', [{ ...primary, platform: 'feishu' }]],
    ['wrong name', [{ ...primary, botName: 'Someone else' }]],
    ['different enabled flag', [{ ...primary, enabled: false }]],
    ['unexpected automatic reply', [{ ...primary, autoReply: true }]],
    ['duplicate assigned id', [primary, { ...other, id: primary.id }]],
    ['ambiguous new records', [primary, { ...primary, id: 'second-id' }]],
  ] as const)('does not confirm %s from local metadata', async (_reason, rows) => {
    offline.storage.setItem(cacheKey, JSON.stringify([primary]));
    nativeSave.mockResolvedValue(rows);
    nativeList.mockResolvedValue(rows);
    expect(await state().saveBotBinding(draft)).toBe(false);
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it('distinguishes a new assigned id from an unchanged existing match', async () => {
    const added = { ...primary, id: 'assigned-new' };
    useWorkbenchStore.setState({ botBindings: [primary, other] });
    nativeSave.mockResolvedValueOnce([primary, other]).mockResolvedValueOnce([primary, other, added]);
    nativeList.mockResolvedValueOnce([primary, other]).mockResolvedValueOnce([primary, other, added]);
    expect(await state().saveBotBinding(draft)).toBe(false);
    expect(await state().saveBotBinding(draft)).toBe(true);
    expect(state().botBindings.map(row => row.id).sort()).toEqual([primary.id, other.id, added.id].sort());
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it('updates only the specified binding even when another agent uses the same name and platform', async () => {
    const peer = { ...primary, id: 'peer-id', agentId: specialistId };
    const updated = { ...primary, enabled: false };
    useWorkbenchStore.setState({ botBindings: [primary, peer] });
    nativeSave.mockResolvedValue([peer, updated]);
    nativeList.mockResolvedValue([peer, updated]);
    const request = {
      id: primary.id, agentId: mainId, platform: primary.platform,
      botName: primary.botName, enabled: false, autoReply: false,
    };
    expect(await state().saveBotBinding(request)).toBe(true);
    expect(nativeSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(request));
    const [sent] = nativeSave.mock.calls[0];
    for (const key of ['appId', 'secretSign', 'verificationToken', 'webhookUrl']) {
      expect(sent).not.toHaveProperty(key);
    }
    expect(state().botBindings).toEqual(expect.arrayContaining([
      expect.objectContaining(updated), expect.objectContaining(peer),
    ]));
    expectPublicOnly();
  });

  it('cannot confirm an edit from a same-name record with another id', async () => {
    useWorkbenchStore.setState({ botBindings: [primary] });
    const wrong = { ...primary, id: 'unrelated' };
    nativeSave.mockResolvedValue([wrong]);
    nativeList.mockResolvedValue([wrong]);
    expect(await state().saveBotBinding({ ...draft, id: primary.id })).toBe(false);
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it.each(['remote', 'manual'])('does not use native binding commands for a %s connection', async source => {
    useWorkbenchStore.setState({ botBindings: [primary] });
    if (source === 'remote') {
      vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue('https://example.invalid');
    } else {
      window.location.search = '?cuemesh=' + encodeURIComponent(cuemeshClient.getBaseUrl());
    }
    expect(await state().saveBotBinding(draft)).toBe(false);
    await state().deleteBotBinding(primary.id);
    expect(offline.ipc).not.toHaveBeenCalled();
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expect(cuemeshClient.deleteBotBinding).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it('does not reassign an existing specialist binding to the lead agent', async () => {
    useWorkbenchStore.setState({ botBindings: [other] });
    expect(await state().saveBotBinding({ ...draft, id: other.id, platform: other.platform })).toBe(false);
    expect(nativeSave).not.toHaveBeenCalled();
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expect(state().botBindings).toEqual([other]);
  });

  it('ignores a late save receipt without changing the new account', async () => {
    const revision = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(11);
    nativeSave.mockImplementationOnce(async () => {
      revision.mockReturnValue(12);
      useWorkbenchStore.setState({ botBindings: [other] });
      offline.storage.setItem(cacheKey, JSON.stringify([other]));
      return [primary];
    });
    expect(await state().saveBotBinding(draft)).toBe(false);
    expect(nativeSave).toHaveBeenCalledOnce();
    expect(state().botBindings).toEqual([other]);
    expect(offline.storage.getItem(cacheKey)).toBe(JSON.stringify([other]));
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it('refreshes both agents using only public native metadata and honors an empty list', async () => {
    const stale = { ...primary, id: 'deleted-before-refresh' };
    offline.storage.setItem(cacheKey, JSON.stringify([stale]));
    nativeList.mockResolvedValueOnce([
      { ...primary, appId, secretSign, webhookUrl, verificationToken, lastStatus: privateFailure.message },
      { ...other, callbackUrl: webhookUrl, webhookUrl },
    ]).mockResolvedValueOnce([]);
    await state().refreshBotBindings();
    expect(state().botBindings.map(({ id, agentId }) => ({ id, agentId }))).toEqual(expect.arrayContaining([
      { id: primary.id, agentId: mainId }, { id: other.id, agentId: specialistId },
    ]));
    expect(state().botBindings).toHaveLength(2);
    expectPublicOnly();
    await state().refreshBotBindings();
    expect(state().botBindings).toEqual([]);
    expect(cuemeshClient.readLocalBotBindings()).toEqual([]);
    expect(nativeList).toHaveBeenCalledTimes(2);
  });

  it('cannot restore stale local rows when the native list is unavailable', async () => {
    offline.storage.setItem(cacheKey, JSON.stringify([primary]));
    nativeList.mockRejectedValue(privateFailure);
    await state().refreshBotBindings();
    expect(nativeList).toHaveBeenCalledOnce();
    expect(state().botBindings).toEqual([]);
    expect(offline.http).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it('never displays a private native failure on the toast or in the cache', async () => {
    nativeSave.mockRejectedValue(privateFailure);
    await state().saveBotBinding(draft);
    expect(toast).toHaveBeenCalled();
    expectPublicOnly();
  });

  it.each(['denied', 'unavailable'])('never replays a private save to Studio or the cache when native is %s', async failure => {
    useWorkbenchStore.setState({ botBindings: [other] });
    offline.storage.setItem(cacheKey, JSON.stringify([other]));
    if (failure === 'denied') nativeSave.mockRejectedValue(privateFailure);
    else nativeSave.mockResolvedValue(null);
    const result = await state().saveBotBinding(draft);
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expect(result).toBe(false);
    expect(state().botBindings).toEqual([other]);
    expect(offline.storage.getItem(cacheKey)).toBe(JSON.stringify([other]));
    expect(toast).toHaveBeenCalled();
    expectPublicOnly();
  });

  it.each(['denied', 'unavailable'])('keeps subscriptions and bindings when native delete is %s', async failure => {
    useWorkbenchStore.setState({ botBindings: [primary, other] });
    if (failure === 'denied') nativeDelete.mockRejectedValue(privateFailure);
    else nativeDelete.mockResolvedValue(null);
    await state().deleteBotBinding(primary.id);
    expect(nativeDelete).toHaveBeenCalledExactlyOnceWith(primary.id);
    expect(cuemeshClient.deleteBotBinding).not.toHaveBeenCalled();
    expect(state().botBindings).toEqual([primary, other]);
    expect(state().feedPreferences.subscriptions?.channelIds).toEqual([primary.id, other.id]);
    expectPublicOnly();
  });

  it('does not drop subscriptions when the delete receipt still contains the target', async () => {
    useWorkbenchStore.setState({ botBindings: [primary, other] });
    nativeDelete.mockResolvedValue([primary, other]);
    await state().deleteBotBinding(primary.id);
    expect(nativeDelete).toHaveBeenCalledExactlyOnceWith(primary.id);
    expect(state().botBindings).toEqual([primary, other]);
    expect(state().feedPreferences.subscriptions?.channelIds).toEqual([primary.id, other.id]);
    expect(cuemeshClient.deleteBotBinding).not.toHaveBeenCalled();
  });

  it('does not replay a stale refresh into memory or the display cache after a confirmed delete', async () => {
    useWorkbenchStore.setState({ botBindings: [primary, other] });
    offline.storage.setItem(cacheKey, JSON.stringify([primary, other]));
    // Freeze the older list response until the delete has committed to both
    // the store and the cache. No timers or background tasks are involved.
    let release!: (rows: BotChannelBinding[]) => void;
    const pending = new Promise<BotChannelBinding[]>(resolve => { release = resolve; });
    nativeList.mockReturnValueOnce(pending).mockResolvedValue([other]);
    nativeDelete.mockResolvedValue([other]);
    const refresh = state().refreshBotBindings();
    expect(nativeList).toHaveBeenCalledOnce();
    await state().deleteBotBinding(primary.id);
    release([primary, other]);
    await refresh;
    expect(nativeDelete).toHaveBeenCalledExactlyOnceWith(primary.id);
    expect(state().botBindings.map(row => row.id)).toEqual([other.id]);
    expect(cuemeshClient.readLocalBotBindings().map(row => row.id)).not.toContain(primary.id);
    expectPublicOnly();
  });

  it('keeps a late native refresh out of the new account cache', async () => {
    const revision = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(30);
    nativeList.mockImplementationOnce(async () => {
      revision.mockReturnValue(31);
      useWorkbenchStore.setState({ botBindings: [other] });
      offline.storage.setItem(cacheKey, JSON.stringify([other]));
      return [primary];
    });
    await state().refreshBotBindings();
    expect(nativeList).toHaveBeenCalledOnce();
    expect(state().botBindings).toEqual([other]);
    expect(offline.storage.getItem(cacheKey)).toBe(JSON.stringify([other]));
  });

  it('does not resurrect a deleted binding from the display cache on refresh', async () => {
    useWorkbenchStore.setState({ botBindings: [primary, other] });
    offline.storage.setItem(cacheKey, JSON.stringify([primary, other]));
    nativeDelete.mockResolvedValue([other]);
    nativeList.mockResolvedValue([other]);
    await state().deleteBotBinding(primary.id);
    expect(cuemeshClient.deleteBotBinding).not.toHaveBeenCalled();
    expect(state().botBindings.map(row => row.id)).toEqual([other.id]);
    expect(state().feedPreferences.subscriptions?.channelIds).toEqual([other.id]);
    await state().refreshBotBindings();
    expect(state().botBindings).toEqual([expect.objectContaining(other)]);
    expect(cuemeshClient.readLocalBotBindings().map(row => row.id)).not.toContain(primary.id);
    expectPublicOnly();
  });
});

describe('specialist creation and optional outbound IM', () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      cuemeshAgents: [main], botBindings: [primary],
      saveBotBinding: vi.fn(initial.saveBotBinding),
    });
  });

  function expectSingleCreate() {
    expect(cuemeshClient.createSpecialistAgent).toHaveBeenCalledTimes(1);
    const posts = offline.http.mock.calls.filter(([url, init]) =>
      new URL(url).pathname === '/api/v1/agents' && init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0][1].body)).toEqual({
      template_id: serviceId, name: createInput.name, avatar: createInput.avatar,
      description: createInput.description, instructions: createInput.instructions,
    });
  }

  it('passes the selected service template through the real client without defaulting a model or IM', async () => {
    const created = await state().createSpecialistAgent({ ...createInput, bindPlatform: 'none' });
    expectSingleCreate();
    expect(created).toMatchObject({ id: specialistId, templateId: serviceId });
    expect(cuemeshClient.setAgentModel).not.toHaveBeenCalled();
    expect(state().saveBotBinding).not.toHaveBeenCalled();
    expect(nativeSave).not.toHaveBeenCalled();
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expect(state().botBindings).toEqual([primary]);
    expect(state().specialistModalOpen).toBe(false);
  });

  it('writes the optional model to the newly assigned bot before the same store binding action', async () => {
    nativeSave.mockResolvedValue([primary, other]);
    nativeList.mockResolvedValue([primary, other]);
    const input = {
      ...createInput, model, bindPlatform: other.platform, botName: other.botName, webhookUrl,
    };
    const created = await state().createSpecialistAgent(input);
    expectSingleCreate();
    expect(cuemeshClient.setAgentModel).toHaveBeenCalledExactlyOnceWith(specialistId, model);
    expect(cuemeshClient.setAgentModel).toHaveBeenCalledBefore(vi.mocked(state().saveBotBinding));
    expect(created?.model).toBe(model);
    const expected = expect.objectContaining({
      agentId: specialistId, platform: other.platform, botName: other.botName,
      webhookUrl, enabled: true, autoReply: false,
    });
    expect(state().saveBotBinding).toHaveBeenCalledExactlyOnceWith(expected);
    expect(nativeSave).toHaveBeenCalledExactlyOnceWith(expected);
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expect(created?.id).toBe(specialistId);
    expect(state().botBindings).toEqual(expect.arrayContaining([
      expect.objectContaining(primary), expect.objectContaining(other),
    ]));
    expectPublicOnly();
  });

  it('creates an outbound-only webhook using the template default model', async () => {
    const outbound = binding('assigned-webhook', specialistId, 'webhook');
    nativeSave.mockResolvedValue([primary, outbound]);
    nativeList.mockResolvedValue([primary, outbound]);
    const created = await state().createSpecialistAgent({
      ...createInput, bindPlatform: 'webhook', botName: outbound.botName, webhookUrl,
    });
    expectSingleCreate();
    expect(created?.id).toBe(specialistId);
    expect(cuemeshClient.setAgentModel).not.toHaveBeenCalled();
    expect(state().saveBotBinding).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agentId: specialistId, platform: 'webhook', botName: outbound.botName,
      webhookUrl, enabled: true, autoReply: false,
    }));
    expect(nativeSave).toHaveBeenCalledOnce();
    expect(state().botBindings).toContainEqual(expect.objectContaining(outbound));
    expectPublicOnly();
  });

  it.each(['model', 'binding', 'refresh'])('preserves the new bot when the subsequent %s operation fails', async step => {
    if (step === 'model') vi.mocked(cuemeshClient.setAgentModel).mockRejectedValue(privateFailure);
    if (step === 'binding') nativeSave.mockRejectedValue(privateFailure);
    if (step === 'refresh') vi.mocked(cuemeshClient.listAgents).mockRejectedValue(privateFailure);
    const input = {
      ...createInput,
      ...(step === 'model' && { model }),
      ...(step === 'binding' && { bindPlatform: other.platform, botName: other.botName, webhookUrl }),
    };
    const created = await state().createSpecialistAgent(input);
    expectSingleCreate();
    if (step === 'model') expect(cuemeshClient.setAgentModel).toHaveBeenCalledExactlyOnceWith(specialistId, model);
    if (step === 'binding') expect(state().saveBotBinding).toHaveBeenCalledTimes(1);
    expect(created?.id).toBe(specialistId);
    expect(state().cuemeshAgents.filter(agent => agent.id === specialistId)).toHaveLength(1);
    expect(state().cuemeshAgents.some(agent => agent.id === mainId)).toBe(true);
    expect(state().specialistModalOpen).toBe(false);
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it('assigns an explicit model without saving IM when no platform was selected', async () => {
    const input = { ...createInput, model, botName: other.botName, webhookUrl };
    const created = await state().createSpecialistAgent(input);
    expectSingleCreate();
    expect(created?.id).toBe(specialistId);
    expect(cuemeshClient.setAgentModel).toHaveBeenCalledExactlyOnceWith(specialistId, model);
    expect(state().saveBotBinding).not.toHaveBeenCalled();
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expect(nativeSave).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it.each([
    { id: '', template_id: serviceId },
    { id: serviceId, template_id: serviceId },
    { id: specialistId, template_id: 'other-service' },
  ])('blocks follow-up writes for an unverified creation receipt %o', async receipt => {
    offline.http.mockResolvedValueOnce(Response.json(receipt));
    const input = { ...createInput, model, bindPlatform: other.platform, botName: other.botName, webhookUrl };
    expect(await state().createSpecialistAgent(input)).toBeNull();
    expectSingleCreate();
    expect(cuemeshClient.setAgentModel).not.toHaveBeenCalled();
    expect(state().saveBotBinding).not.toHaveBeenCalled();
    expect(cuemeshClient.saveBotBinding).not.toHaveBeenCalled();
    expect(thread).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it('cannot configure the lead agent if a create response reuses its id', async () => {
    offline.http.mockResolvedValueOnce(Response.json({ id: mainId, template_id: serviceId }));
    const input = { ...createInput, model, bindPlatform: other.platform, botName: other.botName, webhookUrl };
    expect(await state().createSpecialistAgent(input)).toBeNull();
    expectSingleCreate();
    expect(cuemeshClient.setAgentModel).not.toHaveBeenCalled();
    expect(nativeSave).not.toHaveBeenCalled();
    expect(thread).not.toHaveBeenCalled();
    expect(state().cuemeshAgents).toEqual([main]);
    expectPublicOnly();
  });

  it('does not repeat creation or lose the committed bot when the refreshed list lags', async () => {
    vi.mocked(cuemeshClient.listAgents).mockResolvedValueOnce([main]);
    const created = await state().createSpecialistAgent(createInput);
    expectSingleCreate();
    expect(created?.id).toBe(specialistId);
    expect(state().cuemeshAgents.map(agent => agent.id).sort()).toEqual([mainId, specialistId].sort());
    expect(state().specialistModalOpen).toBe(false);
  });

  it('does not bind the new bot on a different connection while saving its model', async () => {
    const revision = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(17);
    vi.mocked(cuemeshClient.setAgentModel).mockImplementationOnce(async () => {
      revision.mockReturnValue(18);
    });
    const input = { ...createInput, model, bindPlatform: other.platform, botName: other.botName, webhookUrl };
    const created = await state().createSpecialistAgent(input);
    expectSingleCreate();
    expect(created?.id).toBe(specialistId);
    expect(cuemeshClient.setAgentModel).toHaveBeenCalledExactlyOnceWith(specialistId, model);
    expect(state().saveBotBinding).not.toHaveBeenCalled();
    expect(nativeSave).not.toHaveBeenCalled();
    expect(thread).not.toHaveBeenCalled();
    expectPublicOnly();
  });

  it('keeps a committed bot when opening its first thread fails', async () => {
    thread.mockRejectedValueOnce(privateFailure);
    const created = await state().createSpecialistAgent(createInput);
    expectSingleCreate();
    expect(thread).toHaveBeenCalledExactlyOnceWith(specialistId);
    expect(created?.id).toBe(specialistId);
    expect(state().cuemeshAgents.filter(row => row.id === specialistId)).toHaveLength(1);
    expect(state().specialistModalOpen).toBe(false);
    expectPublicOnly();
  });

  it('does not configure a different bot when creation fails', async () => {
    vi.mocked(cuemeshClient.createSpecialistAgent).mockRejectedValue(privateFailure);
    const input = { ...createInput, model, bindPlatform: other.platform, botName: other.botName, webhookUrl };
    expect(await state().createSpecialistAgent(input)).toBeNull();
    expect(cuemeshClient.setAgentModel).not.toHaveBeenCalled();
    expect(state().saveBotBinding).not.toHaveBeenCalled();
    expect(thread).not.toHaveBeenCalled();
    expect(state().cuemeshAgents).toEqual([main]);
    expectPublicOnly();
  });
});
