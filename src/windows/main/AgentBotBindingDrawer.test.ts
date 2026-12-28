import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { BotChannelBinding, CueMeshAgentProfile } from '../../types/workbench';
import { AgentBotBindingDrawer } from './SpecialistAgentModals';

const fixture = vi.hoisted(() => ({
  connection: vi.fn(() => 4), refresh: vi.fn(), save: vi.fn(), remove: vi.fn(), send: vi.fn(), toast: vi.fn(),
  scan: vi.fn((_kind: string, _props: object) => null),
  list: vi.fn(), focus: vi.fn(),
  host: vi.fn(), managed: vi.fn(), base: vi.fn(), primary: vi.fn(), bridge: vi.fn(), auth: vi.fn(),
  network: vi.fn(() => { throw new Error('Unexpected request'); }),
  show: vi.fn(), close: vi.fn(), push: vi.fn(), pop: vi.fn(),
}));
vi.mock('../../stores/useWorkbenchStore', async () => {
  const { create } = await import('zustand');
  return { useWorkbenchStore: create(() => ({})) };
});
vi.mock('../../api/cuemeshClient', () => ({ cuemeshClient: {
  getConnectionRevision: fixture.connection, getBaseUrl: fixture.base, getStudioBridgeUrl: fixture.bridge,
  getAuthHeaders: fixture.auth,
} }));
vi.mock('../../api/ecosystemClient', () => ({
  listWechatInstallations: (agentId: string) => fixture.list('wechat', agentId),
  listWecomInstallations: (agentId: string) => fixture.list('wecom', agentId),
}));
vi.mock('../../api/workbenchCommands', () => ({
  getCueMeshHostStatus: fixture.host, isTauriRuntime: () => true,
}));
vi.mock('../../platform/platformAdapter', () => ({
  usesManagedCueMeshOrigin: fixture.managed, resolveCueMeshOrigin: fixture.primary,
  resolveLocalStudioBridgeOrigin: fixture.bridge,
}));
vi.mock('../../stores/useGuidanceStore', () => ({ useGuidanceStore: {} }));
vi.mock('../../components/AssistantAvatar', () => ({ AssistantAvatar: () => null }));
vi.mock('../../components/guidance/AgentEnginePicker', () => ({ AgentEnginePicker: () => null, RuntimeIcon: () => null }));
vi.mock('./integrations/WeComBindingPanel', () => ({
  WeComBindingPanel: (props: object) => fixture.scan('wecom', props),
}));
vi.mock('./integrations/WeChatBindingPanel', () => ({
  WeChatBindingPanel: (props: object) => fixture.scan('wechat', props),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, args?: { agent?: string; count?: number }) =>
    [key, args?.agent, args?.count].filter(v => v !== undefined).join(' ') }),
}));

const localOrigin = 'http://127.0.0.1:19876';
const localHost = {
  online: true, mode: 'inproc', token_required: false, lan_enabled: false, port: 19876,
  loopback_url: localOrigin, bind: '127.0.0.1:19876',
};
const expectedPanels: Array<[string, object]> = [];
const lead = 'main-fixture';
const specialist = 'lighting-fixture';
const url = 'https://example.invalid/hooks/qa?key=test-only';
const signingKey = 'synthetic-signing-key';
const failure = new Error(url + signingKey);
const binding = (id: string, agentId: string, extra: Partial<BotChannelBinding> = {}): BotChannelBinding => ({
  id, agentId, platform: 'feishu', botName: id, enabled: true, autoReply: false, callbackUrl: '', ...extra,
});
function dialogFixture() {
  const opener = { isConnected: true, focus: vi.fn() };
  const doc = { activeElement: opener as unknown, body: {} };
  const closeButton = { tagName: 'BUTTON' };
  const dialog = {
    ownerDocument: doc,
    showModal() { fixture.show(); doc.activeElement = closeButton; },
    close() {
      fixture.close();
      if (doc.activeElement === closeButton) doc.activeElement = doc.body;
    },
  };
  return { dialog, doc, opener };
}

let surface: ReturnType<typeof dialogFixture>;
let view: ReturnType<typeof create>;
const root = () => view.root;
const content = () => JSON.stringify(view.toJSON());
const field = (id: string) => root().findByProps({ 'data-testid': 'im-' + id });
const change = (id: string, value: string) => act(() => { field(id).props.onChange({ target: { value } }); });
const tab = (id: string) => act(() => { root().findByProps({ 'data-testid': 'bot-channel-tab-' + id }).props.onClick(); });
function setBindings(...botBindings: BotChannelBinding[]) {
  act(() => { useWorkbenchStore.setState({ botBindings }); });
}
const button = (label: string) => root().findAllByType('button').find(node => node.props['aria-label'] === label)!;
const open = async (agentId: string | null) => {
  await act(async () => { useWorkbenchStore.getState().setBotDrawerAgentId(agentId); });
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fixture.network);
  surface = dialogFixture();
  expectedPanels.length = 0;
  fixture.connection.mockReturnValue(4);
  fixture.host.mockReset().mockResolvedValue(localHost);
  fixture.list.mockReset().mockResolvedValue({ installations: [], scan_install_supported: true });
  fixture.base.mockReturnValue(localOrigin);
  fixture.primary.mockReturnValue(localOrigin);
  fixture.bridge.mockReturnValue(localOrigin);
  fixture.managed.mockImplementation((origin: string) => origin === localOrigin);
  fixture.auth.mockReturnValue({});
  fixture.save.mockReset().mockResolvedValue(true);
  fixture.remove.mockReset().mockResolvedValue(undefined);
  fixture.refresh.mockReset().mockResolvedValue(undefined);
  useWorkbenchStore.setState({
    bootstrapPhase: 'ready', cuemeshOnline: true, liveRosterRevision: 4, leadAgentId: lead, activeAgentId: lead, botDrawerAgentId: null, botBindings: [],
    cuemeshAgents: [{ id: lead, name: 'Main roster', isLead: true, role: 'lead' },
      { id: specialist, name: 'Lighting', role: 'specialist' }] as CueMeshAgentProfile[],
    runtimeConfig: { agentName: 'Studio' } as ReturnType<typeof useWorkbenchStore.getState>['runtimeConfig'],
    refreshBotBindings: fixture.refresh, saveBotBinding: fixture.save, deleteBotBinding: fixture.remove,
    testBotChannelMessage: fixture.send, showToast: fixture.toast,
    setBotDrawerAgentId: botDrawerAgentId => useWorkbenchStore.setState({ botDrawerAgentId }),
    pushOverlayOcclusion: fixture.push, popOverlayOcclusion: fixture.pop,
  });
  act(() => {
    view = create(h(AgentBotBindingDrawer), {
      createNodeMock: node => {
        if (node.type === 'dialog') return surface.dialog;
        if (node.type === 'button') return { focus: () => fixture.focus(node.props['data-testid']) };
        return null;
      },
    });
  });
});

afterEach(() => {
  act(() => { view.unmount(); });
  vi.unstubAllGlobals();
  expect(fixture.network).not.toHaveBeenCalled();
  expect(fixture.scan.mock.calls).toEqual(expectedPanels);
  expect(fixture.send).not.toHaveBeenCalled();
});

describe('IM drawer ownership', () => {
  it('refreshes on every open and owner switch and never mixes specialist and unscoped bindings', async () => {
    setBindings(
      binding('Primary channel', lead), binding('Lighting channel', specialist), binding('No owner', ''),
    );
    expect(fixture.refresh).not.toHaveBeenCalled();
    await open(specialist);
    expect(content()).toContain('Lighting channel');
    expect(content()).not.toMatch(/Studio|Primary channel|No owner/);
    expect(fixture.refresh).toHaveBeenCalledTimes(1);
    await open(lead);
    expect(content()).toContain('Studio');
    expect(content()).toContain('Primary channel');
    expect(content()).not.toMatch(/Lighting|No owner/);
    await open(null);
    expect(view.toJSON()).toBeNull();
    await open(specialist);
    expect(fixture.refresh).toHaveBeenCalledTimes(3);
  });

  it('never renders a generated callback, arbitrary status, hidden credentials or a simulated dispatch', async () => {
    setBindings(
      binding('Outgoing', specialist, { callbackUrl: url, lastStatus: signingKey, lastRunId: signingKey }),
      binding('Managed', specialist, {
        cuemeshChannelId: 'remote', autoReply: true, lastStatus: 'ready',
        callbackUrl: 'https://example.invalid/api/v1/channels/remote/ingress',
      }),
    );
    await open(specialist);
    expect(content()).not.toMatch(/example\.invalid|synthetic-signing-key|bots\.test|callbackUrl/);
    expect(content()).toContain('bots.im.outboundOnly');
    expect(content()).toContain('bots.im.managed');
    expect(root().findAllByType('button').filter(b => b.props.title === 'bots.deleteBtn')).toHaveLength(1);
  });
});

const submit = () => root().findByType('form').props.onSubmit({ preventDefault: vi.fn() });
const enter = () => {
  change('name', ' QA team ');
  change('url', ' ' + url + ' ');
  change('signing-key', signingKey);
};
const expectBlank = () => {
  for (const input of root().findAllByType('input')) expect(input.props.value).toBe('');
};

describe('outgoing channel setup', () => {
  it.each(['feishu', 'dingtalk', 'wecom', 'wechat', 'webhook'])(
    'only saves an outgoing endpoint for %s without sending a message or starting a login',
    async platform => {
      await open(specialist);
      tab(platform);
      if (platform === 'wechat') {
        expect(root().findAllByType('form')).toHaveLength(0);
        expect(content()).toContain('bots.pair.bridgeHelp');
        act(() => { field('bridge').props.onClick(); });
      }
      expect(content()).toContain('bots.im.' + platform + 'Help');
      expect(field('url').props).toMatchObject({ type: 'password', autoComplete: 'off', spellCheck: false });
      const supportsSigning = ['feishu', 'dingtalk'].includes(platform);
      const passwords = root().findAllByProps({ type: 'password' });
      expect(passwords).toHaveLength(supportsSigning ? 2 : 1);
      change('name', ' QA team ');
      change('url', ' ' + url + ' ');
      if (supportsSigning) change('signing-key', signingKey);
      await act(async () => { await submit(); });
      expect(fixture.save).toHaveBeenCalledExactlyOnceWith({
        agentId: specialist, platform, botName: 'QA team', enabled: true, autoReply: false,
        webhookUrl: url, ...(supportsSigning && { secretSign: signingKey }),
      });
      expectBlank();
      expect(content()).toContain('bots.im.saved');
      expect(content()).not.toContain('bots.im.saveFailed');
    },
  );

  it.each(['http://example.invalid', 'https://user:pass@example.invalid', 'https://@example.invalid',
    'https://example.invalid/#private', 'https:///example.invalid', 'https://bad host', 'not a URL'])(
    'refuses unsafe input %s even on direct form submission',
    async endpoint => {
      await open(lead);
      change('url', endpoint);
      expect(field('save').props.disabled).toBe(true);
      await act(async () => { await submit(); });
      expect(fixture.save).not.toHaveBeenCalled();
      expect(field('url').props['aria-invalid']).toBe(true);
    },
  );

  it('derives the optional display name from the selected owner and never sends a blank secret', async () => {
    for (const [id, name] of [[lead, 'Studio'], [specialist, 'Lighting']]) {
      await open(id);
      change('url', 'https://example.invalid/events?label=qa@example.invalid');
      await act(async () => { await submit(); });
      const request = fixture.save.mock.calls.at(-1)![0];
      expect(request).toMatchObject({ agentId: id, botName: name + ' · bots.im.feishu', autoReply: false });
      expect(request).not.toHaveProperty('secretSign');
      expect(request).not.toHaveProperty('callbackUrl');
      expect(request).not.toHaveProperty('appId');
    }
  });

  it('does not accept an absent receipt or allow a previous save to clear a reopened form', async () => {
    await open(lead);
    enter();
    fixture.save.mockResolvedValueOnce(undefined);
    await act(async () => { await submit(); });
    expect(field('url').props.value.trim()).toBe(url);
    expect(root().findByProps({ role: 'alert' }).children).toEqual(['bots.im.saveFailed']);
    let finish!: (saved: boolean) => void;
    fixture.save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    act(() => { void submit(); });
    await open(null);
    await open(lead);
    expectBlank();
    change('name', 'Reopened');
    await act(async () => { finish(true); });
    expect(field('name').props.value).toBe('Reopened');
    expect(content()).not.toContain('bots.im.saved');
  });

  it('keeps secrets out of the display name used in save notifications', async () => {
    await open(lead);
    enter();
    for (const value of [url, 'QA ' + signingKey]) {
      change('name', value);
      await act(async () => { await submit(); });
      expect(fixture.save).not.toHaveBeenCalled();
      expect(field('name').props['aria-invalid']).toBe(true);
    }
  });

  it('preserves drafts on a negative or rejected receipt without displaying the raw error', async () => {
    fixture.save.mockResolvedValueOnce(false).mockRejectedValueOnce(failure);
    await open(specialist);
    enter();
    for (let retry = 0; retry < 2; retry++) {
      await act(async () => { await submit(); });
      expect(field('url').props.value.trim()).toBe(url);
      expect(field('signing-key').props.value).toBe(signingKey);
      expect(field('name').props.value).toBe(' QA team ');
      expect(root().findByProps({ role: 'alert' }).children).toEqual(['bots.im.saveFailed']);
      expect(field('save').props.disabled).toBe(false);
      expect(fixture.toast).not.toHaveBeenCalled();
    }
    await act(async () => { await submit(); });
    expectBlank();
    expect(root().findAllByProps({ role: 'alert' })).toHaveLength(0);
  });

  it('forgets credentials when changing platform, owner or closing and reopening', async () => {
    await open(specialist);
    enter();
    tab('wecom');
    expectBlank();
    tab('feishu');
    expectBlank();
    enter();
    await open(lead);
    expectBlank();
    enter();
    act(() => { button('guidance.common.close').props.onClick(); });
    expect(view.toJSON()).toBeNull();
    await open(lead);
    expectBlank();
    expect(fixture.save).not.toHaveBeenCalled();
  });

  it('blocks repeated submissions and ignores a stale save completion for a different owner', async () => {
    let finish!: (saved: boolean) => void;
    fixture.save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await open(specialist);
    enter();
    act(() => { void submit(); void submit(); });
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(field('save').props.disabled).toBe(true);
    expect(field('url').props.disabled).toBe(true);
    await open(lead);
    change('url', 'https://example.invalid/other');
    await act(async () => { finish(true); });
    expect(field('url').props.value).toBe('https://example.invalid/other');
    expect(content()).not.toContain('bots.im.saved');
  });
});

describe('local-only incoming channels', () => {
  const selectPairing = async (kind: 'wechat' | 'wecom') => {
    await act(async () => { await field('pair-' + kind).props.onClick(); });
  };

  it('keeps the drawer and platform tabs read-only until the user requests pairing', async () => {
    await open(lead);
    for (const platform of ['wechat', 'wecom', 'dingtalk', 'webhook', 'feishu']) {
      tab(platform);
      expect(field('pair-wechat').props.type).toBe('button');
      expect(field('pair-wecom').props.type).toBe('button');
    }
    expect(fixture.host).not.toHaveBeenCalled();
    expect(fixture.list).not.toHaveBeenCalled();
    expect(fixture.save).not.toHaveBeenCalled();
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.scan).not.toHaveBeenCalled();
  });

  it.each(['wechat', 'wecom'] as const)('only mounts the explicitly requested %s panel for the verified local lead', async kind => {
    await open(lead);
    enter();
    expectedPanels.push([kind, { agentId: lead, agentName: 'Studio' }]);
    await selectPairing(kind);
    expect(fixture.host).toHaveBeenCalledOnce();
    expect(fixture.list).toHaveBeenCalledExactlyOnceWith(kind, lead);
    expect(fixture.scan.mock.calls).toEqual(expectedPanels);
    expect(root().findAllByType('form')).toHaveLength(0);
    expect(content()).not.toContain('example.invalid');
    expect(fixture.save).not.toHaveBeenCalled();
    act(() => { field('pair-back').props.onClick(); });
    expect(fixture.focus).toHaveBeenLastCalledWith('im-pair-' + kind);
    expectBlank();
    await open(null);
    await open(lead);
    expect(root().findAllByType('form')).toHaveLength(1);
    expect(fixture.scan).toHaveBeenCalledOnce();
  });

  it('never substitutes a personal account for a specialist or a specialist selected as lead', async () => {
    await open(specialist);
    expect(content()).toContain('bots.pair.primaryOnly');
    expect(root().findAllByProps({ 'data-testid': 'im-pair-wechat' })).toHaveLength(0);
    act(() => { useWorkbenchStore.setState({ leadAgentId: specialist }); });
    expect(content()).toContain('bots.pair.primaryOnly');
    expect(root().findAllByProps({ 'data-testid': 'im-pair-wecom' })).toHaveLength(0);
    expect(fixture.host).not.toHaveBeenCalled();
    expect(fixture.save).not.toHaveBeenCalled();
  });

  it.each(['remote', 'pinned', 'fallback', 'bridge', 'offline', 'cached', 'authenticated'])(
    'offers a read-only explanation on a %s connection without probing or pairing',
    async reason => {
      if (reason === 'remote') fixture.base.mockReturnValue('https://remote.invalid');
      if (reason === 'pinned') fixture.managed.mockReturnValue(false);
      if (reason === 'fallback') fixture.primary.mockReturnValue('https://fallback.invalid');
      if (reason === 'bridge') fixture.bridge.mockReturnValue('http://127.0.0.1:19877');
      if (reason === 'authenticated') fixture.auth.mockReturnValue({ Authorization: 'fixture' });
      if (reason === 'offline') useWorkbenchStore.setState({ cuemeshOnline: false });
      if (reason === 'cached') act(() => { useWorkbenchStore.setState({ liveRosterRevision: undefined }); });
      await open(lead);
      expect(content()).toContain('bots.pair.localOnly');
      expect(root().findAllByProps({ 'data-testid': 'im-pair-wechat' })).toHaveLength(0);
      expect(fixture.host).not.toHaveBeenCalled();
      expect(fixture.save).not.toHaveBeenCalled();
    },
  );

  it.each([null, { mode: 'external' }, { lan_enabled: true }, { token_required: true },
    { online: false }, { port: 19877 }, { loopback_url: 'https://remote.invalid' }])(
    'refuses to load a panel without a matching in-process host receipt %j', async patch => {
      fixture.host.mockResolvedValueOnce(patch && { ...localHost, ...patch });
      await open(lead);
      await selectPairing('wecom');
      expect(content()).toContain('bots.pair.unavailable');
      expect(fixture.list).not.toHaveBeenCalled();
      expect(fixture.scan).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['wechat', { installations: [], scan_install_supported: false }],
    ['wechat', { installations: [] }],
    ['wechat', { installations: [{ agent_id: specialist }], scan_install_supported: true }],
    ['wecom', { installations: [], scan_install_supported: true, official_qc_source_configured: false }],
    ['wecom', { installations: [], scan_install_supported: true, install_supported: false }],
    ['wecom', { scan_install_supported: true }],
  ] as const)('does not start %s pairing with an unsupported or mismatched installation list %j', async (kind, data) => {
    fixture.list.mockResolvedValueOnce(data);
    await open(lead);
    await selectPairing(kind);
    expect(fixture.list).toHaveBeenCalledExactlyOnceWith(kind, lead);
    expect(content()).toContain('bots.pair.unavailable');
    expect(fixture.scan).not.toHaveBeenCalled();
  });

  it('drops an unavailable service response and requires a new explicit click after a connection change', async () => {
    fixture.list.mockRejectedValueOnce(failure);
    await open(lead);
    await selectPairing('wechat');
    expect(content()).toContain('bots.pair.unavailable');
    expect(content()).not.toMatch(/example\.invalid|synthetic-signing-key/);
    fixture.list.mockImplementationOnce(async () => {
      fixture.connection.mockReturnValue(6);
      return { installations: [], scan_install_supported: true };
    });
    await selectPairing('wechat');
    expect(fixture.scan).not.toHaveBeenCalled();
  });

  it('lets Escape cancel a read-only availability check without closing the drawer or mounting a panel', async () => {
    let finish!: (response: object) => void;
    fixture.list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await open(lead);
    await selectPairing('wecom');
    expect(field('pair-wecom').props.disabled).toBe(true);
    const key = { key: 'Escape', nativeEvent: {}, stopPropagation: vi.fn(), preventDefault: vi.fn() };
    act(() => { root().findByType('dialog').props.onKeyDown(key); });
    expect(key.preventDefault).toHaveBeenCalledOnce();
    expect(field('pair-wecom').props.disabled).toBe(false);
    expect(fixture.focus).toHaveBeenLastCalledWith('im-pair-wecom');
    await act(async () => { finish({ installations: [], scan_install_supported: true }); });
    expect(fixture.scan).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().botDrawerAgentId).toBe(lead);
  });

  it('discards a mounted panel when the local scope is lost and never auto-pairs after recovery', async () => {
    await open(lead);
    expectedPanels.push(['wecom', { agentId: lead, agentName: 'Studio' }]);
    await selectPairing('wecom');
    act(() => { useWorkbenchStore.setState({ cuemeshOnline: false }); });
    expect(content()).toContain('bots.pair.localOnly');
    act(() => { useWorkbenchStore.setState({ cuemeshOnline: true }); });
    expect(field('pair-wecom').props.disabled).toBe(false);
    expect(fixture.host).toHaveBeenCalledOnce();
    expect(fixture.scan).toHaveBeenCalledOnce();
  });

  it('keeps read-only and explicitly disabled profiles out of pairing', async () => {
    const roster = useWorkbenchStore.getState().cuemeshAgents;
    await open(lead);
    for (const access of [{ read_only: true }, { can_edit: false }, { enabled: false }]) {
      act(() => { useWorkbenchStore.setState({ cuemeshAgents: [{ ...roster[0], ...access }] }); });
      expect(content()).toContain('bots.pair.localOnly');
      expect(root().findAllByProps({ 'data-testid': 'im-pair-wechat' })).toHaveLength(0);
    }
    expect(fixture.host).not.toHaveBeenCalled();
  });

  it('does not expose a failed host check or turn failure into an automatic retry', async () => {
    fixture.host.mockRejectedValueOnce(failure);
    await open(lead);
    await selectPairing('wechat');
    expect(content()).toContain('bots.pair.unavailable');
    expect(content()).not.toMatch(/example\.invalid|synthetic-signing-key/);
    tab('wechat');
    expect(fixture.host).toHaveBeenCalledOnce();
  });

  it.each(['close', 'owner', 'connection', 'fallback', 'offline'])(
    'cancels a pending check on %s and ignores a second simultaneous request', async reason => {
      let finish!: (value: typeof localHost) => void;
      fixture.host.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      await open(lead);
      act(() => {
        void field('pair-wechat').props.onClick();
        void field('pair-wecom').props.onClick();
      });
      expect(fixture.host).toHaveBeenCalledOnce();
      expect(field('pair-wecom').props.disabled).toBe(true);
      if (reason === 'owner') await open(specialist);
      if (reason === 'close') { await open(null); await open(lead); }
      if (reason === 'connection') fixture.connection.mockReturnValue(5);
      if (reason === 'fallback') fixture.primary.mockReturnValue('https://changed.invalid');
      if (reason === 'offline') act(() => { useWorkbenchStore.setState({ cuemeshOnline: false }); });
      await act(async () => { finish(localHost); });
      expect(fixture.scan).not.toHaveBeenCalled();
    },
  );

  it('returns from pairing on Escape while preserving IME and previously handled keys', async () => {
    await open(lead);
    expectedPanels.push(['wechat', { agentId: lead, agentName: 'Studio' }]);
    await selectPairing('wechat');
    const escape = (keyCode: number, defaultPrevented = false) => {
      const event = { key: 'Escape', nativeEvent: { keyCode }, defaultPrevented,
        stopPropagation: vi.fn(), preventDefault: vi.fn() };
      act(() => { root().findByType('dialog').props.onKeyDown(event); });
      return event;
    };
    escape(229);
    escape(27, true);
    expect(field('pair-back').props.type).toBe('button');
    const key = escape(27);
    expect(key.preventDefault).toHaveBeenCalledOnce();
    expect(key.stopPropagation).toHaveBeenCalledOnce();
    expect(fixture.focus).toHaveBeenLastCalledWith('im-pair-wechat');
    expect(useWorkbenchStore.getState().botDrawerAgentId).toBe(lead);
    expect(root().findAllByType('form')).toHaveLength(1);
  });
});

describe('IM drawer keyboard dismissal', () => {
  const keyDown = (options: { path?: object[]; key?: string; code?: number; consumed?: boolean; repeat?: boolean } = {}) => {
    const { dialog } = surface;
    const path = options.path ?? [dialog];
    const event = {
      key: options.key ?? 'Escape', repeat: options.repeat, defaultPrevented: options.consumed,
      currentTarget: dialog, target: path[0], preventDefault: vi.fn(), stopPropagation: vi.fn(),
      nativeEvent: { keyCode: options.code ?? 0, composedPath: () => path },
    };
    act(() => { root().findByType('dialog').props.onKeyDown(event); });
    return event;
  };

  it.each([0, 27])('closes exactly once on Escape (%i) without relying on a subsequent native cancel', async code => {
    await open(specialist);
    const setDrawer = vi.fn(useWorkbenchStore.getState().setBotDrawerAgentId);
    act(() => { useWorkbenchStore.setState({ setBotDrawerAgentId: setDrawer }); });
    const event = keyDown({ code, path: [{ tagName: 'INPUT', type: 'password' }, surface.dialog] });
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(setDrawer).toHaveBeenCalledExactlyOnceWith(null);
    expect(view.toJSON()).toBeNull();
    expect(fixture.close).toHaveBeenCalledOnce();
    expect(surface.opener.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(fixture.pop).toHaveBeenCalledOnce();
    expect(fixture.save).not.toHaveBeenCalled();
  });

  it('keeps the keyboard local on an unavailable refresh and never re-focuses a removed trigger', async () => {
    fixture.refresh.mockResolvedValueOnce('unavailable');
    await open(lead);
    expect(content()).toContain('bots.im.loadFailed');
    surface.opener.isConnected = false;
    keyDown();
    expect(view.toJSON()).toBeNull();
    expect(surface.opener.focus).not.toHaveBeenCalled();
  });

  it('does not interfere with Tab, a handled Escape or a held key after returning from a child surface', async () => {
    await open(specialist);
    for (const event of [keyDown({ key: 'Tab' }), keyDown({ consumed: true })]) {
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopPropagation).not.toHaveBeenCalled();
    }
    keyDown({ repeat: true });
    expect(useWorkbenchStore.getState().botDrawerAgentId).toBe(specialist);
    expect(fixture.close).not.toHaveBeenCalled();
  });

  it('leaves the first Escape to native pickers, nested dialogs and the active top modal', async () => {
    await open(lead);
    const { dialog, doc } = surface;
    const nested = { tagName: 'DIALOG', open: true };
    const paths = [
      [{ tagName: 'SELECT' }, dialog],
      [{ tagName: 'INPUT', type: 'date' }, dialog],
      [{ tagName: 'INPUT', type: 'file' }, dialog],
      [{ tagName: 'BUTTON' }, nested, {}, dialog],
      [{ tagName: 'INPUT' }, { getAttribute: (key: string) => key === 'aria-modal' ? 'true' : null }, dialog],
      [{ tagName: 'BUTTON' }, nested, doc.body],
    ];
    for (const path of paths) {
      const event = keyDown({ path });
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopPropagation).not.toHaveBeenCalled();
    }
    doc.activeElement = { closest: () => nested };
    const backgroundEscape = keyDown();
    expect(backgroundEscape.preventDefault).not.toHaveBeenCalled();
    expect(backgroundEscape.stopPropagation).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().botDrawerAgentId).toBe(lead);
    expect(surface.opener.focus).not.toHaveBeenCalled();
  });

  it('ignores child and consumed cancel events and preserves focus chosen by another surface', async () => {
    await open(lead);
    const { dialog, doc, opener } = surface;
    const onCancel = root().findByType('dialog').props.onCancel;
    const cancel = { currentTarget: dialog, target: dialog, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    act(() => { onCancel({ ...cancel, target: { tagName: 'DIALOG' } }); });
    act(() => { onCancel({ ...cancel, defaultPrevented: true }); });
    expect(fixture.close).not.toHaveBeenCalled();
    expect(cancel.preventDefault).not.toHaveBeenCalled();
    doc.activeElement = { focus: vi.fn() };
    await open(null);
    expect(opener.focus).not.toHaveBeenCalled();
  });
});

describe('drawer boundaries', () => {
  it('uses the native modal lifecycle and keeps backdrop, IME, and cancel handling separate', async () => {
    await open(specialist);
    expect(fixture.show).toHaveBeenCalledOnce();
    expect(fixture.push).toHaveBeenCalledOnce();
    const dialog = root().findByType('dialog');
    const heading = root().findByType('h2');
    expect(dialog.props['aria-labelledby']).toBe(heading.props.id);
    expect(button('guidance.common.close').props.title).toBe('guidance.common.close');
    act(() => { dialog.props.onClick({ target: {}, currentTarget: {} }); });
    for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
      const event = { key: 'Escape', nativeEvent, stopPropagation: vi.fn(), preventDefault: vi.fn() };
      act(() => { dialog.props.onKeyDown(event); });
      expect(event.stopPropagation).toHaveBeenCalledOnce();
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(useWorkbenchStore.getState().botDrawerAgentId).toBe(specialist);
    }
    const cancel = { target: surface.dialog, currentTarget: surface.dialog, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    act(() => { dialog.props.onCancel(cancel); });
    expect(cancel.preventDefault).toHaveBeenCalledOnce();
    expect(cancel.stopPropagation).toHaveBeenCalledOnce();
    expect(fixture.close).toHaveBeenCalledOnce();
    expect(fixture.pop).toHaveBeenCalledOnce();
    await open(lead);
    const target = {};
    act(() => { root().findByType('dialog').props.onClick({ target, currentTarget: target }); });
    expect(view.toJSON()).toBeNull();
  });

  it('shows no bindings or writable form for a missing, ambiguous or stale owner', async () => {
    setBindings(binding('Unverified team', specialist));
    const roster = useWorkbenchStore.getState().cuemeshAgents;
    await open('missing');
    expect(content()).toContain('bots.im.unavailable');
    expect(content()).not.toContain('Studio');
    await open(specialist);
    enter();
    act(() => { useWorkbenchStore.setState({ cuemeshAgents: [...roster, roster[1]] }); });
    expect(root().findAllByType('form')).toHaveLength(0);
    expect(content()).not.toContain('Unverified team');
    act(() => { useWorkbenchStore.setState({ cuemeshAgents: roster, liveRosterRevision: 3 }); });
    expect(content()).toContain('bots.im.unavailable');
    act(() => { useWorkbenchStore.setState({ liveRosterRevision: 4 }); });
    expectBlank();
    fixture.connection.mockReturnValue(5);
    change('url', url);
    await act(async () => { await submit(); });
    expect(fixture.save).not.toHaveBeenCalled();
    await act(async () => { useWorkbenchStore.setState({ liveRosterRevision: 5 }); });
    expectBlank();
  });

  it('does not expose cached rows while refreshing or reveal a rejected refresh reason', async () => {
    let fail!: (reason: Error) => void;
    fixture.refresh.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    setBindings(binding('Old target', lead));
    await open(lead);
    expect(content()).toContain('bots.im.loading');
    expect(content()).not.toContain('Old target');
    expect(field('url').props.disabled).toBe(true);
    await act(async () => { fail(failure); });
    expect(content()).toContain('bots.im.loadFailed');
    expect(content()).not.toMatch(/Old target|example\.invalid|synthetic-signing-key/);
    await open(null);
    await open(lead);
    expect(content()).toContain('Old target');
  });

  it('rejects ambiguous and noncanonical IDs before native deletion can trim them into another owner', async () => {
    setBindings(
      binding('collision', lead), binding('collision', specialist),
      binding('padded', lead), binding(' padded ', specialist),
      binding(' ', specialist), binding('duplicate', specialist), binding('duplicate', specialist),
      binding('status', specialist, { autoReply: true, enabled: false }),
      binding('managed', specialist, { cuemeshChannelId: 'external' }),
    );
    await open(specialist);
    expect(content()).not.toMatch(/collision|padded|duplicate/);
    expect(content()).toContain('bots.im.disabled');
    expect(button('bots.deleteBtn').props.title).toBe('bots.deleteBtn');
    const oldDelete = button('bots.deleteBtn').props.onClick;
    setBindings(binding('status', lead));
    await act(async () => { oldDelete(); });
    expect(fixture.remove).not.toHaveBeenCalled();
  });

  it('disables pending removal, reports an unconfirmed deletion and only removes a confirmed row', async () => {
    const own = binding('own', specialist);
    const other = binding('other', lead);
    setBindings(own, other);
    await open(specialist);
    let finish!: () => void;
    fixture.remove.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const remove = button('bots.deleteBtn').props.onClick;
    act(() => { remove(); remove(); });
    expect(fixture.remove).toHaveBeenCalledExactlyOnceWith('own');
    expect(button('bots.deleteBtn').props.disabled).toBe(true);
    await act(async () => { finish(); });
    expect(content()).toContain('bots.im.removeFailed');
    fixture.remove.mockImplementationOnce(async () => useWorkbenchStore.setState({ botBindings: [other] }));
    await act(async () => { button('bots.deleteBtn').props.onClick(); });
    expect(content()).toContain('bots.im.noBindings');
    expect(content()).not.toContain('bots.im.removeFailed');
    expect(useWorkbenchStore.getState().botBindings).toEqual([other]);
  });

  it('does not turn cached status or automatic replies into a claim of working ingress', async () => {
    setBindings(binding('Cached', lead, { lastStatus: 'local_only' }),
      binding('Setup', lead, { lastStatus: 'unconfigured', enabled: false }),
      binding('Legacy', lead, { lastStatus: 'ready', autoReply: true }));
    await open(lead);
    for (const status of ['localOnly', 'unconfigured', 'unverified']) expect(content()).toContain('bots.im.' + status);
    expect(content()).not.toContain('bots.testSendBtn');
    expect(root().findAllByType('a')).toHaveLength(0);
  });
});
