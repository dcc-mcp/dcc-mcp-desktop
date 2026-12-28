import { act, createElement as h } from 'react';
import { create, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { botRuntimes, validOutgoingWebhook } from '../../components/guidance/botRuntime';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry, ModelOptionItem } from '../../types/workbench';
import { CreateSpecialistAgentModal } from './SpecialistAgentModals';

const fixture = vi.hoisted(() => ({
  agents: vi.fn(), runtimes: vi.fn(), models: vi.fn(), connection: vi.fn(), create: vi.fn(),
  close: vi.fn(), checklist: vi.fn(), push: vi.fn(), pop: vi.fn(),
}));
vi.mock('../../api/cuemeshClient', () => ({ cuemeshClient: {
  listAgents: fixture.agents, listRuntimes: fixture.runtimes, listAgentModels: fixture.models,
  getConnectionRevision: fixture.connection,
} }));
vi.mock('../../stores/useWorkbenchStore', async () => {
  const { create } = await import('zustand');
  return { useWorkbenchStore: create(() => ({})) };
});
vi.mock('../../stores/useGuidanceStore', () => ({
  useGuidanceStore: { getState: () => ({ markChecklistFlag: fixture.checklist }) },
}));
vi.mock('../../components/AssistantAvatar', () => ({ AssistantAvatar: () => null }));
vi.mock('../../components/ExternalSourceIcon', () => ({ ExternalSourceIcon: () => null }));
vi.mock('../../components/ModelProviderLogo', () => ({ ModelProviderLogo: () => null }));
vi.mock('./integrations/WeComBindingPanel', () => ({ WeComBindingPanel: () => null }));
vi.mock('./integrations/WeChatBindingPanel', () => ({ WeChatBindingPanel: () => null }));
vi.mock('../../utils/feedManager', () => ({
  SHARED_IM_CHANNEL_PLATFORMS: [{ id: 'webhook' }, { id: 'feishu' }, { id: 'wecom' }],
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, fallback?: string) => fallback || key,
}) }));

type Agent = CueMeshAgentProfile;
const makeAgent = (id: string, patch: Partial<Agent> = {}): Agent => ({
  id, name: 'Studio helper', type: 'generic', avatar: null, provider: null, description: '',
  instructions: '', model: null, can_chat: true, available: true, available_pending: false,
  capabilities: { acp: 'supported' }, isRuntimeTemplate: true, ...patch,
});
const local = (id: string): CueMeshRuntimeEntry => ({
  agent_id: id, type: 'generic', entrypoints: {
    acp: { configured: true, available: true, protocol: 'acp', transport: 'command' },
  },
});
const api = (id: string): CueMeshRuntimeEntry => ({
  agent_id: id, type: 'model-api', entrypoints: { model: {
    transport: 'model-api', protocol: 'model-api', configured: true, available: true,
    controls: { model: 'run_options' },
  } },
});
const lead = makeAgent('voxy-lead', { name: 'Voxy Lead (Default)', isLead: true, model: 'fixture' });
const remote = makeAgent('studio-2', {
  name: 'Studio service', type: 'model-api', capabilities: { acp: 'unsupported' }, model: 'studio/v1',
});
const inventory = { serviceDefault: lead.id, probes: [], installed: [], pending: false };
const rows = [{ value: 'studio/v1', label: 'Studio one' }, { value: 'studio/v2', label: 'Studio two' }];
const directory = { inventory, runtimes: [local(lead.id), api(remote.id)] };

let view: ReturnType<typeof create> | undefined;
const root = () => view!.root;
const find = (id: string) => root().findByProps({ 'data-testid': id });
const submit = () => find('create-bot-submit-btn');
const text = (node: ReactTestInstance): string => node.children.map(child =>
  typeof child === 'string' ? child : text(child)).join('');
const click = async (node: ReactTestInstance) => {
  await act(async () => { node.props.onClick(); });
};
const change = (node: ReactTestInstance, value: string) => {
  act(() => node.props.onChange({ target: { value } }));
};
async function save() {
  await act(async () => { root().findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
}
async function mount() {
  await act(async () => { view = create(h(CreateSpecialistAgentModal)); });
}
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.connection.mockReturnValue(4);
  fixture.agents.mockResolvedValue([lead, remote]);
  fixture.runtimes.mockResolvedValue(directory);
  fixture.models.mockResolvedValue(rows);
  fixture.create.mockResolvedValue({ id: 'custom-fixture' });
  useWorkbenchStore.setState({
    cuemeshOnline: true, liveRosterRevision: 4, specialistModalOpen: true,
    setSpecialistModalOpen: fixture.close, createSpecialistAgent: fixture.create,
    pushOverlayOcclusion: fixture.push, popOverlayOcclusion: fixture.pop,
  });
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

describe('new bot runtime admission', () => {
  it('requires exact and unique template membership, a chat capability and the matching runtime entry', () => {
    const copied = makeAgent('custom-copy', { templateId: lead.id, isRuntimeTemplate: false });
    const fake = makeAgent('codex-alike', { name: 'Codex', provider: 'openai' });
    const mcpOnly = makeAgent('tool', { can_chat: false });
    const legacy = makeAgent('old', { isRuntimeTemplate: undefined });
    const noAcp = makeAgent('no-chat', { capabilities: { acp: 'unsupported' } });
    const inputs = [lead, remote, copied, fake, mcpOnly, legacy, noAcp];
    const runtimes = [local('codex'), api(remote.id), local(lead.id), ...[copied, mcpOnly, legacy, noAcp].map(a => local(a.id))];
    expect(botRuntimes(inputs, runtimes, inventory).map(c => c.templateId)).toEqual(['voxy-lead', 'studio-2']);
    expect(botRuntimes([lead, lead], [local(lead.id)], inventory)).toEqual([]);
    expect(botRuntimes([lead], [local(lead.id), local(lead.id)], inventory)).toEqual([]);
    expect(botRuntimes([lead], [api(lead.id)], inventory)).toEqual([]);
    expect(botRuntimes([remote], [local(remote.id)], inventory)).toEqual([]);
  });

  it('never treats an installed command or another capability as a ready chat runtime', () => {
    const info = { ...inventory, installed: [lead.id] };
    for (const acp of [
      { configured: false, available: true }, { configured: true, available: false }, { configured: true },
    ]) {
      const entry = { ...local(lead.id), entrypoints: {
        acp: { ...acp, transport: 'command' }, mcp: { configured: true, available: true },
      } };
      expect(botRuntimes([lead], [entry], info)[0].status).toBe('installedDisconnected');
    }
    expect(botRuntimes([lead], directory.runtimes,
      { ...info, probes: [{ id: lead.id, availability: 'needs_login' }] })[0].status).toBe('installedDisconnected');
    expect(botRuntimes([{ ...lead, available_pending: true }], directory.runtimes, info)[0].status).toBe('checking');
    expect(botRuntimes([{ ...remote, available: false }], directory.runtimes, info)[0].status).toBe('disconnected');
    const blocked = { ...api(remote.id), access_mode: 'disabled' };
    expect(botRuntimes([remote], [blocked], info)[0].status).toBe('unavailable');
  });

  it('does not confuse a saved profile override with the cloned runtime default', () => {
    const configured = { ...api(remote.id), model: 'manifest/v1' };
    expect(botRuntimes([remote], [configured], inventory)[0].defaultModel).toBe('manifest/v1');
    expect(botRuntimes([remote], [{ ...configured, model: null }], inventory)[0].defaultModel).toBeUndefined();
    const disconnected = { ...local(lead.id), availability: 'needs_login' as const };
    const seen = { ...inventory, probes: [{ id: lead.id, availability: 'available' as const }] };
    expect(botRuntimes([lead], [disconnected], seen)[0].status).toBe('installedDisconnected');
  });

  it('rejects unsafe or incomplete outgoing endpoints without invoking anything', () => {
    for (const url of ['', 'http://example.invalid/receive', 'https://', 'https:///missing',
      'https://name:password@example.invalid', 'https://example.invalid/a b', 'https://example.invalid/a#url']) {
      expect(validOutgoingWebhook(url)).toBe(false);
    }
    expect(validOutgoingWebhook('https://example.invalid/receive?key=fixture')).toBe(true);
  });
});

describe('new bot form with synthetic authenticated catalogs', () => {
  it('does no discovery while closed and keeps the runtime-only lead default without creating a model override', async () => {
    useWorkbenchStore.setState({ specialistModalOpen: false });
    await mount();
    expect(fixture.agents).not.toHaveBeenCalled();
    await act(async () => useWorkbenchStore.setState({ specialistModalOpen: true }));
    expect(fixture.push).toHaveBeenCalledOnce();
    expect(text(find('create-bot-engine-trigger'))).toContain('DCC Buddy');
    expect(text(find('bot-runtime-default'))).toBe('fixture');
    expect(text(root())).not.toMatch(/CueMesh|Voxy Lead|Terminal|[Rr]easoning|[Ww]indows|WSL/);
    expect(root().findAllByType('select')).toHaveLength(0);
    expect(fixture.models).not.toHaveBeenCalled();
    change(find('create-bot-name-input'), '  Layout  ');
    change(root().findByType('textarea'), '  Inspect the selected shapes.  ');
    await save();
    expect(fixture.create).toHaveBeenCalledExactlyOnceWith({
      name: 'Layout', templateId: 'voxy-lead', avatar: 'fold', description: '',
      instructions: 'Inspect the selected shapes.',
    });
    expect(fixture.checklist).toHaveBeenCalledWith('createdSpecialist');
  });

  it('offers only published IDs and passes the selected model as separate metadata', async () => {
    fixture.models.mockResolvedValue([...rows, rows[1], { value: 'default', label: 'Default' },
      { value: 'auto', label: 'Auto' }, { value: 'Example Name', label: 'not an ID' },
      { value: 'withdrawn', label: 'Hidden', available: false }, { value: 'denied', disabled: true }]);
    await mount();
    await click(find('engine-platform-studio-2'));
    expect(fixture.models).toHaveBeenCalledWith('studio-2', expect.any(AbortSignal));
    expect(root().findAllByType('button').map(b => b.props['data-model-id']).filter(Boolean))
      .toEqual(['studio/v1', 'studio/v2']);
    await click(root().findByProps({ 'data-model-id': 'studio/v2' }));
    change(find('create-bot-name-input'), 'Review');
    await save();
    expect(fixture.create).toHaveBeenCalledExactlyOnceWith({
      name: 'Review', templateId: 'studio-2', avatar: 'fold', description: '', instructions: '', model: 'studio/v2',
    });
  });

  it('disables creation when no agent can be verified and refreshes without installing or guessing', async () => {
    fixture.agents.mockResolvedValueOnce([{ ...lead, available: false }, { ...remote, available_pending: true }]);
    await mount();
    change(find('create-bot-name-input'), 'Review');
    expect(submit().props.disabled).toBe(true);
    expect(find('engine-platform-voxy-lead').props.disabled).toBe(true);
    expect(text(root())).toContain('No chat assistant is available');
    await save();
    expect(fixture.create).not.toHaveBeenCalled();
    await click(root().findByProps({ 'aria-label': 'Refresh' }));
    expect(submit().props.disabled).toBe(false);
    expect(fixture.runtimes.mock.calls.every(call => call.length === 0)).toBe(true);
  });

  it('keeps a disconnected account closed to writes and discards delayed results on disconnect', async () => {
    useWorkbenchStore.setState({ cuemeshOnline: false });
    await mount();
    expect(text(find('create-bot-engine-trigger'))).toBe('Disconnected');
    expect(fixture.agents).not.toHaveBeenCalled();
    const delayed = pending<Agent[]>();
    fixture.agents.mockReturnValueOnce(delayed.promise);
    await act(async () => useWorkbenchStore.setState({ cuemeshOnline: true }));
    act(() => useWorkbenchStore.setState({ cuemeshOnline: false }));
    await act(async () => delayed.resolve([lead]));
    change(find('create-bot-name-input'), 'Review');
    expect(submit().props.disabled).toBe(true);
    await save();
    expect(fixture.create).not.toHaveBeenCalled();
  });

  it('omits model metadata when the chosen ID already is the template default', async () => {
    await mount();
    await click(find('engine-platform-studio-2'));
    await click(root().findByProps({ 'data-model-id': 'studio/v2' }));
    await click(root().findByProps({ 'data-model-id': 'studio/v1' }));
    change(find('create-bot-name-input'), 'Review');
    await save();
    expect(fixture.create.mock.calls[0][0].templateId).toBe(remote.id);
    expect(fixture.create.mock.calls[0][0]).not.toHaveProperty('model');
  });

  it('requires review if a model is withdrawn on refresh and permits a fresh runtime choice', async () => {
    await mount();
    await click(find('engine-platform-studio-2'));
    await click(root().findByProps({ 'data-model-id': 'studio/v2' }));
    change(find('create-bot-name-input'), 'Review');
    fixture.models.mockResolvedValue([]);
    await click(root().findByProps({ 'aria-label': 'Refresh' }));
    expect(submit().props.disabled).toBe(true);
    expect(text(root().findByProps({ role: 'alert' }))).toContain('Choose again');
    await click(find('engine-platform-studio-2'));
    expect(submit().props.disabled).toBe(false);
    expect(root().findAllByProps({ 'data-model-id': 'studio/v2' })).toHaveLength(0);
  });

  it('blocks a changed default and a failed verification without echoing private errors', async () => {
    await mount();
    change(find('create-bot-name-input'), 'Review');
    fixture.agents.mockResolvedValueOnce([{ ...lead, model: 'new-model' }]);
    await save();
    expect(submit().props.disabled).toBe(true);
    await click(find('engine-platform-voxy-lead'));
    fixture.agents.mockRejectedValueOnce(new Error('private fixture detail'));
    await save();
    expect(submit().props.disabled).toBe(true);
    expect(text(root())).not.toContain('private fixture detail');
    expect(fixture.create).not.toHaveBeenCalled();
  });

  it('requires an explicit selection when the advertised default is not a verified template', async () => {
    fixture.runtimes.mockResolvedValue({ ...directory, inventory: { ...inventory, serviceDefault: 'codex' } });
    await mount();
    change(find('create-bot-name-input'), 'Review');
    expect(submit().props.disabled).toBe(true);
    expect(text(find('create-bot-engine-trigger'))).toBe('Choose a chat assistant');
    await click(find('engine-platform-voxy-lead'));
    expect(submit().props.disabled).toBe(false);
  });

  it('does not retain a stale model when selection moves during a slow read', async () => {
    const slow = pending<ModelOptionItem[]>();
    fixture.models.mockReturnValueOnce(slow.promise);
    await mount();
    await click(find('engine-platform-studio-2'));
    await click(find('engine-platform-voxy-lead'));
    await act(async () => slow.resolve(rows));
    expect(text(root())).not.toContain('studio/v2');
    change(find('create-bot-name-input'), 'Retained');
    await save();
    expect(fixture.create.mock.calls[0][0]).toMatchObject({ templateId: lead.id });
    expect(fixture.create.mock.calls[0][0]).not.toHaveProperty('model');
  });

  it.each(['template', 'model', 'account'])('blocks a stale %s before a write', async reason => {
    await mount();
    await click(find('engine-platform-studio-2'));
    await click(root().findByProps({ 'data-model-id': 'studio/v2' }));
    change(find('create-bot-name-input'), 'Retained');
    if (reason === 'model') fixture.models.mockResolvedValue([rows[0]]);
    if (reason === 'template') fixture.agents.mockResolvedValue([lead]);
    if (reason === 'account') fixture.connection.mockReturnValue(5);
    await save();
    expect(fixture.create).not.toHaveBeenCalled();
    expect(fixture.checklist).not.toHaveBeenCalled();
    expect(find('create-bot-name-input').props.value).toBe('Retained');
  });

  it('keeps a configured ACP template ID even when its protocol has a branded icon', async () => {
    const template = makeAgent('review-seat-42', { name: 'Review seat' });
    const runtime = local(template.id);
    runtime.entrypoints!.acp.protocol = 'codex-app-server';
    runtime.entrypoints!.acp.controls = { model: 'session_options' };
    fixture.agents.mockResolvedValue([template]);
    fixture.runtimes.mockResolvedValue({ inventory, runtimes: [runtime] });
    await mount();
    await click(find('engine-platform-review-seat-42'));
    await click(root().findByProps({ 'data-model-id': 'studio/v2' }));
    change(find('create-bot-name-input'), 'Review');
    await save();
    expect(fixture.models).toHaveBeenCalledWith(template.id, expect.any(AbortSignal));
    expect(fixture.create).toHaveBeenCalledExactlyOnceWith({
      templateId: template.id, name: 'Review', avatar: 'fold', description: '', instructions: '', model: 'studio/v2',
    });
  });

  it('fails closed if the same ID now targets another chat runtime', async () => {
    await mount();
    change(find('create-bot-name-input'), 'Retained');
    const switched = local(lead.id);
    switched.entrypoints!.acp.protocol = 'claude-cli';
    fixture.runtimes.mockResolvedValueOnce({ inventory, runtimes: [switched] });
    await save();
    expect(fixture.create).not.toHaveBeenCalled();
    expect(submit().props.disabled).toBe(true);
    expect(text(root().findByProps({ role: 'alert' }))).toContain('Choose again');
  });

  it('does not reuse the first catalog when switching away and back before a new response', async () => {
    await mount();
    await click(find('engine-platform-studio-2'));
    expect(text(root())).toContain('studio/v2');
    await click(find('engine-platform-voxy-lead'));
    const pendingModels = pending<ModelOptionItem[]>();
    fixture.models.mockReturnValueOnce(pendingModels.promise);
    await click(find('engine-platform-studio-2'));
    expect(text(root())).not.toContain('studio/v2');
    expect(text(root())).toContain('Loading available models');
    await act(async () => pendingModels.resolve([]));
    expect(text(find('bot-runtime-default'))).toBe('studio/v1');
  });

  it('rejects a result after the modal is closed mid-validation', async () => {
    await mount();
    change(find('create-bot-name-input'), 'No longer active');
    const delay = pending<Agent[]>();
    fixture.agents.mockReturnValueOnce(delay.promise);
    await save();
    expect(submit().props.disabled).toBe(true);
    act(() => useWorkbenchStore.setState({ specialistModalOpen: false }));
    await act(async () => delay.resolve([lead]));
    expect(fixture.create).not.toHaveBeenCalled();
    expect(fixture.checklist).not.toHaveBeenCalled();
  });

  it('never maps a role preset to an engine or appends routing hints', async () => {
    await mount();
    await click(find('engine-platform-studio-2'));
    await click(root().findByProps({ 'data-model-id': 'studio/v2' }));
    await click(root().findByType('footer').findAllByType('button')[0]);
    await click(find('create-bot-presets').findAllByType('button')[2]);
    const description = root().findByProps({ 'aria-label': 'agents.descLabel' }).props.value;
    const instructions = root().findByType('textarea').props.value;
    await save();
    expect(fixture.create.mock.calls[0][0]).toMatchObject({
      templateId: remote.id, model: 'studio/v2', description, instructions, avatar: 'param',
    });
    expect(instructions).not.toMatch(/Execution engine|host=|reasoning=|mode=/);
  });

  it('separates a failed catalog read from an empty catalog without inventing a model', async () => {
    fixture.models.mockRejectedValueOnce(new Error('private endpoint detail'));
    await mount();
    await click(find('engine-platform-studio-2'));
    expect(text(root())).toContain('Couldn’t load the model list');
    expect(text(root())).not.toContain('private endpoint detail');
    expect(text(find('bot-runtime-default'))).toBe('studio/v1');
    expect(root().findAllByType('button').filter(node => node.props['data-model-id'])).toHaveLength(0);
    change(find('create-bot-name-input'), 'Studio');
    await save();
    expect(fixture.create.mock.calls[0][0].templateId).toBe('studio-2');
    expect(fixture.create.mock.calls[0][0]).not.toHaveProperty('model');
  });

  it('submits model and outbound metadata together without changing the role or requesting replies', async () => {
    await mount();
    change(find('create-bot-name-input'), ' Review ');
    change(root().findByType('textarea'), 'Check the layout.');
    await click(find('engine-platform-studio-2'));
    await click(root().findByProps({ 'data-model-id': 'studio/v2' }));
    await click(find('create-bot-outgoing'));
    change(root().findByType('select'), 'feishu');
    change(find('create-bot-webhook'), 'https://example.invalid/send');
    change(find('create-bot-channel-name'), '  ');
    await save();
    expect(fixture.create).not.toHaveBeenCalled();
    change(find('create-bot-channel-name'), ' Reports ');
    await save();
    expect(fixture.create).toHaveBeenCalledExactlyOnceWith({
      templateId: 'studio-2', name: 'Review', model: 'studio/v2', avatar: 'fold',
      description: '', instructions: 'Check the layout.', bindPlatform: 'feishu',
      botName: 'Reports', webhookUrl: 'https://example.invalid/send',
    });
  });

  it('refuses a roster from another connection until the authenticated snapshot is current', async () => {
    useWorkbenchStore.setState({ liveRosterRevision: 3 });
    await mount();
    await click(root().findByProps({ 'aria-label': 'Refresh' }));
    expect(fixture.agents).not.toHaveBeenCalled();
    expect(submit().props.disabled).toBe(true);
    await act(async () => useWorkbenchStore.setState({ liveRosterRevision: 4 }));
    expect(fixture.agents).toHaveBeenCalledOnce();
    expect(text(find('create-bot-engine-trigger'))).toContain('DCC Buddy');
  });

  it('requires an explicit name and HTTPS endpoint and sends only the outbound intent', async () => {
    await mount();
    change(find('create-bot-name-input'), 'Review');
    await click(find('create-bot-outgoing'));
    change(root().findByType('select'), 'webhook');
    expect(submit().props.disabled).toBe(true);
    change(find('create-bot-channel-name'), ' News ');
    change(find('create-bot-webhook'), 'http://example.invalid/out');
    await save();
    expect(fixture.create).not.toHaveBeenCalled();
    expect(find('create-bot-webhook').props.type).toBe('password');
    change(find('create-bot-webhook'), ' https://example.invalid/out ');
    await click(find('create-bot-outgoing'));
    await save();
    expect(fixture.create).toHaveBeenCalledExactlyOnceWith({
      templateId: lead.id, avatar: 'fold', name: 'Review', description: '', instructions: '',
      bindPlatform: 'webhook', botName: 'News', webhookUrl: 'https://example.invalid/out',
    });
  });

  it('forgets outbound fields on a channel change, cancellation and reopen', async () => {
    await mount();
    await click(find('create-bot-outgoing'));
    change(root().findByType('select'), 'webhook');
    change(find('create-bot-webhook'), 'https://example.invalid/private');
    change(root().findByType('select'), 'feishu');
    expect(find('create-bot-webhook').props.value).toBe('');
    change(find('create-bot-webhook'), 'https://example.invalid/other');
    act(() => useWorkbenchStore.setState({ specialistModalOpen: false }));
    expect(fixture.pop).toHaveBeenCalledOnce();
    await act(async () => useWorkbenchStore.setState({ specialistModalOpen: true }));
    await click(find('create-bot-outgoing'));
    expect(root().findByType('select').props.value).toBe('none');
    change(find('create-bot-name-input'), 'Only local');
    await save();
    expect(fixture.create.mock.calls[0][0]).not.toHaveProperty('webhookUrl');
  });

  it('ignores IME confirmation, repeated shortcuts and reentrant submits', async () => {
    const saving = pending<{ id: string }>();
    fixture.create.mockReturnValue(saving.promise);
    await mount();
    change(find('create-bot-name-input'), 'Review');
    const enter = (extra = {}) => window.dispatchEvent(Object.assign(new Event('keydown'), {
      key: 'Enter', ctrlKey: true, ...extra,
    }));
    await act(async () => {
      enter({ isComposing: true });
      enter({ repeat: true });
    });
    expect(fixture.create).not.toHaveBeenCalled();
    await act(async () => { enter(); enter(); });
    expect(fixture.create).toHaveBeenCalledOnce();
    expect(submit().props.disabled).toBe(true);
    await act(async () => saving.resolve({ id: 'created' }));
    expect(fixture.checklist).toHaveBeenCalledOnce();
  });
});
