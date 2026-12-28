import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import * as host from '../../api/workbenchCommands';
import * as platform from '../../platform/platformAdapter';
import {
  attachPersonalSidebar, isSidebarAvailable, manage_sidebar, sidebarPanel, type SidebarManifest,
} from '../../api/manageSidebar';
import i18n from '../../i18n';
import * as sidebarActivity from '../../lib/personalSidebar/activity';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { StudioRuntimeConfig, WorkbenchThread } from '../../types/workbench';
import { WorkspaceModeSidebar } from './WorkspaceModeSidebar';

const original = useWorkbenchStore.getState();
const language = i18n.language;
const manifest: SidebarManifest = {
  id: 'personal.review', version: 1, title: 'Shot review', view: 'review',
  placement: { modes: ['muse', 'studio', 'grok-bots'], order: 8 },
  dataSources: ['approvals', 'runs'], triggers: ['approval_requested', 'run_finished'],
};
const install = { operation: 'install', manifest };
const tabId = 'sidebar-tab-personal.review';
const fixture = new Map<string, string>();
const approval = {
  session_id: 'one', approval_id: 'request', run_id: 'r', title: 'Review lighting',
  detail: 'Private approval text', options: [],
};
const thread = (id: string): WorkbenchThread => ({
  id, cuemeshSessionId: id, title: 'Chat ' + id, agentId: 'lead', projectDir: '/' + id,
  turns: [], running: false, eventCursor: 0, updatedAt: new Date().toISOString(),
});

let view: ReturnType<typeof create>;
let generation: number;
let account: string;
const list = () => manage_sidebar({ operation: 'list' }).sidebar;
const find = (id: string) => view.root.findByProps({ 'data-testid': id });
const count = (id: string) => view.root.findAllByProps({ 'data-testid': id }).length;
const click = (id: string, isTrusted = true) => act(() => { find(id).props.onClick({ isTrusted }); });
const panel = () => find('personal-sidebar-tabs');
const textButton = (label: string) => panel().findAllByType('button').find(button => button.children.includes(label));
function request(params: unknown) {
  act(() => { expect(manage_sidebar(params).code).toBe('approval_required'); });
}

async function mount() {
  await act(async () => {
    view = create(createElement(WorkspaceModeSidebar), {
      createNodeMock(element) {
        if (element.props['data-testid'] === 'sidebar-review') return { scrollIntoView: vi.fn() };
        if (element.props['data-testid'] !== 'personal-sidebar-tabs') return null;
        return {
          querySelectorAll: () => view.root.findAllByType('button')
            .filter(row => row.props['data-personal-tab'])
            .map(row => ({ dataset: { personalTab: row.props['data-personal-tab'] } })),
        };
      },
    });
  });
}

beforeEach(async () => {
  generation = 3;
  account = 'fixture-A';
  fixture.clear();
  await i18n.changeLanguage('en-US');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No service access')));
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 1080, innerHeight: 720, setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: vi.fn(),
    localStorage: {
      getItem: (key: string) => fixture.get(key) ?? null,
      setItem: (key: string, value: string) => fixture.set(key, value),
      removeItem: (key: string) => fixture.delete(key),
    },
  }));
  vi.spyOn(cuemeshClient, 'getDisplayAccountScope').mockImplementation(async () => ({ revision: generation, account }));
  vi.spyOn(cuemeshClient, 'getConnectionRevision').mockImplementation(() => generation);
  useWorkbenchStore.setState({
    bootstrapPhase: 'ready', cuemeshOnline: true, liveRosterRevision: generation, railView: 'home',
    activeThreadId: 'one', threads: [thread('one'), thread('two')], leadAgentId: 'lead', activeAgentId: 'lead',
    workspaceMode: 'muse', sidebarCollapsed: false, layoutOverrides: {}, selectThread: vi.fn(),
    runtimeConfig: { personalAgentHomeDir: '/fixture' } as StudioRuntimeConfig,
    pendingApprovalsBySession: {}, resolvingApprovalIds: {}, lastResult: undefined,
  });
});

afterEach(async () => {
  act(() => { view?.unmount(); });
  view = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useWorkbenchStore.setState(original, true);
  await i18n.changeLanguage(language);
});

describe('personal tabs on the actual workspace sidebar', () => {
  it('keeps the same native profile across port changes without inheriting an unrelated endpoint', async () => {
    let port = 7501;
    let subject = 'local';
    let home = '/qa/one';
    const origin = () => 'http://127.0.0.1:' + port;
    const managed = vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockReturnValue(true);
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockImplementation(origin);
    vi.mocked(cuemeshClient.getDisplayAccountScope).mockImplementation(async () => ({
      revision: generation, account: JSON.stringify([origin(), subject]), userId: subject,
    }));
    const status = vi.spyOn(host, 'getCueMeshHostStatus').mockImplementation(async () => ({
      online: true, mode: 'inproc', bind: '127.0.0.1:' + port, loopback_url: origin(), port,
      home_dir: home, token_required: false, web_bundle_hosted: false, lan_enabled: false, version: 'fixture',
    }));
    const restart = async () => {
      act(() => { view.unmount(); });
      useWorkbenchStore.setState({ liveRosterRevision: ++generation });
      await mount();
    };
    await mount();
    request(install);
    click('sidebar-allow');
    expect(count(tabId)).toBe(1);
    port = 7639;
    await restart();
    expect(count(tabId)).toBe(1);
    subject = 'account-second';
    await restart();
    expect(count(tabId)).toBe(0);
    subject = 'local';
    home = '/qa/two';
    await restart();
    expect(count(tabId)).toBe(0);
    home = '/qa/one';
    status.mockResolvedValueOnce(null);
    await restart();
    expect(count(tabId)).toBe(0);
    managed.mockReturnValue(false);
    await restart();
    expect(count(tabId)).toBe(0);
    managed.mockReturnValue(true);
    await restart();
    expect(count(tabId)).toBe(1);
  });

  it('keeps long personal labels accessible between fixed icon and indicator slots', async () => {
    const title = 'Production review · 需要核对的长标题 · 制作レビュー';
    await mount();
    request({ ...install, manifest: { ...manifest, title } });
    click('sidebar-allow');
    for (const workspaceMode of ['muse', 'studio'] as const) {
      act(() => useWorkbenchStore.setState({ workspaceMode }));
      const tab = find(tabId);
      expect(tab.props.title).toBe(title);
      expect(tab.props['aria-label']).toBe(title);
      expect(tab.props.className).toContain('dcc-sidebar-row');
      const label = tab.findAllByType('span').find(node => node.children.includes(title));
      expect(label?.props.className).toContain('min-w-0');
      expect(label?.props.className).toContain('truncate');
      const icons = tab.findAllByType('svg');
      expect(icons.map(node => node.props.width)).toEqual([16, 14]);
      expect(icons.every(node => node.props.className.includes('shrink-0'))).toBe(true);
    }
  });

  it('shows only a local review until accepted, preserves native navigation in every mode and records committed IDs', async () => {
    expect(manage_sidebar({ operation: 'list' }).code).toBe('unavailable');
    await mount();
    expect(isSidebarAvailable()).toBe(true);
    expect(count('personal-sidebar-tabs')).toBe(0);
    expect(manage_sidebar({ ...install, approved: true }).code).toBe('invalid_input');
    request(install);
    expect(find('sidebar-review').props['aria-label']).toBe('Review sidebar change');
    expect(JSON.stringify(view.toJSON())).toContain('Badge on new approval requests');
    expect(count(tabId)).toBe(0);
    click('sidebar-allow', false);
    expect(list().tabs).toHaveLength(0);
    click('sidebar-deny');
    expect(list().lastDecision.code).toBe('denied');
    request(install);
    click('sidebar-allow');
    expect(list().renderedIds).toEqual([manifest.id]);
    expect(list().registrations).toHaveLength(1);
    const native = { muse: 'sidebar-nav-files', studio: 'studio-nav-feed', 'grok-bots': 'grok-nav-assay' };
    for (const workspaceMode of manifest.placement.modes) {
      act(() => { useWorkbenchStore.setState({ workspaceMode }); });
      const buttons = view.root.findAllByType('button').map(item => item.props['data-testid']);
      expect(buttons.indexOf(native[workspaceMode])).toBeGreaterThanOrEqual(0);
      expect(buttons.indexOf(native[workspaceMode])).toBeLessThan(buttons.indexOf(tabId));
      expect(count(tabId)).toBe(1);
      expect(list().renderedIds).toEqual([manifest.id]);
      expect(list().registrations).toHaveLength(1);
    }
    act(() => { useWorkbenchStore.setState({ sidebarCollapsed: true }); });
    expect(list().renderedIds).toBeNull();
    expect(list().registrations).toHaveLength(1);
    act(() => { useWorkbenchStore.setState({ sidebarCollapsed: false }); });
    expect(list().renderedIds).toEqual([manifest.id]);
    act(() => { view.unmount(); });
    expect(isSidebarAvailable()).toBe(false);
    await mount();
    expect(count(tabId)).toBe(1);
    expect(list().pending).toBeNull();
  });

  it('reacts to real store transitions and only navigates on explicit user activation', async () => {
    await mount();
    request({ ...install, scope: 'project' });
    click('sidebar-allow');
    const state = useWorkbenchStore.getState();
    const detach = attachPersonalSidebar();
    detach();
    act(() => {
      useWorkbenchStore.setState({ lastResult: { sessionId: 'two', runId: 'outside', state: 'success' } });
    });
    expect(sidebarPanel.getSnapshot().registrations[0].unread).toBe(0);
    act(() => {
      useWorkbenchStore.setState({ pendingApprovalsBySession: { one: [approval] } });
      useWorkbenchStore.setState({ lastResult: { sessionId: 'one', runId: 'run', state: 'success' } });
      useWorkbenchStore.setState({ lastResult: { sessionId: 'one', runId: 'run', state: 'success' } });
    });
    expect(state.selectThread).not.toHaveBeenCalled();
    expect(find(tabId).findByProps({ 'aria-label': 'Unread 2' })).toBeTruthy();
    expect(JSON.stringify(list())).not.toMatch(/Private|lighting|Unread|one/);
    click(tabId);
    expect(sidebarPanel.getSnapshot().registrations[0].unread).toBe(0);
    expect(find(tabId).props['aria-selected']).toBe(true);
    act(() => { panel().findByProps({ title: 'Review lighting' }).props.onClick(); });
    expect(state.selectThread).toHaveBeenCalledWith('one');
    act(() => { panel().findByProps({ title: 'Chat one' }).props.onClick(); });
    expect(state.selectThread).toHaveBeenCalledTimes(2);
    expect(useWorkbenchStore.getState().pendingApprovalsBySession.one).toEqual([approval]);
    click(tabId);
    await act(async () => { useWorkbenchStore.setState({ activeThreadId: 'two' }); });
    expect(count(tabId)).toBe(0);
    expect(list().registrations).toEqual([]);
    await act(async () => { useWorkbenchStore.setState({ activeThreadId: 'one' }); });
    expect(count(tabId)).toBe(1);
    expect(sidebarPanel.getSnapshot().registrations[0].unread).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('clears expired approvals in an open tab and times out an unanswered local proposal', async () => {
    vi.useFakeTimers();
    await mount();
    request(install);
    act(() => { vi.advanceTimersByTime(120_001); });
    expect(list().lastDecision.code).toBe('expired');
    expect(count('sidebar-review')).toBe(0);
    request(install);
    click('sidebar-allow');
    const expiring = { ...approval, expires_at: new Date(Date.now() + 500).toISOString() };
    act(() => { useWorkbenchStore.setState({ pendingApprovalsBySession: { one: [expiring] } }); });
    click(tabId);
    expect(panel().findByProps({ title: approval.title })).toBeTruthy();
    act(() => { vi.advanceTimersByTime(501); });
    expect(panel().findAllByProps({ title: approval.title })).toHaveLength(0);
    expect(useWorkbenchStore.getState().pendingApprovalsBySession.one).toEqual([expiring]);
  });

  it('keeps a single keyboard-selected tab and panel with wrapping navigation', async () => {
    await mount();
    request(install);
    click('sidebar-allow');
    request({ ...install, manifest: { ...manifest, id: 'personal.runs', title: 'Runs', view: 'activity', dataSources: ['runs'], triggers: [] } });
    click('sidebar-allow');
    const other = 'sidebar-tab-personal.runs';
    const controls = [{ focus: vi.fn() }, { focus: vi.fn() }];
    const keydown = (id: string, key: string) => act(() => {
      find(id).props.onKeyDown({
        key, preventDefault: vi.fn(), stopPropagation: vi.fn(),
        currentTarget: { parentElement: { querySelectorAll: () => controls } },
      });
    });
    expect(find(tabId).props.tabIndex).toBe(0);
    keydown(tabId, 'ArrowUp');
    expect(controls[1].focus).toHaveBeenCalled();
    expect(find(other).props['aria-selected']).toBe(true);
    expect(panel().findByProps({ role: 'tabpanel' }).props['aria-labelledby']).toBe(find(other).props.id);
    keydown(other, 'ArrowDown');
    expect(find(other).props.tabIndex).toBe(-1);
    expect(find(tabId).props['aria-selected']).toBe(true);
    keydown(tabId, 'End');
    keydown(other, 'Home');
    keydown(tabId, 'Escape');
    expect(panel().findAllByProps({ role: 'tabpanel' })).toHaveLength(0);
  });

  it('isolates a failed personal view from built-in navigation and sibling tabs', async () => {
    await mount();
    request(install);
    click('sidebar-allow');
    request({ ...install, manifest: { ...manifest, id: 'personal.backup', title: 'Backup' } });
    click('sidebar-allow');
    const project = sidebarActivity.sidebarRows;
    vi.spyOn(sidebarActivity, 'sidebarRows').mockImplementation((tab, state, now) => {
      if (tab.id === manifest.id) throw new Error('Fixture render failure');
      return project(tab, state, now);
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    click(tabId);
    expect(panel().findByProps({ role: 'alert' }).children).toEqual(['Tab unavailable']);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
    click('sidebar-tab-personal.backup');
    expect(panel().findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(find('sidebar-tab-personal.backup').props['aria-selected']).toBe(true);
    click('sidebar-nav-feed');
    expect(useWorkbenchStore.getState().railView).toBe('feed');
    expect(list().tabs).toHaveLength(2);
  });

  it('offers accessible management, recovery and localized copy without changing the shared dictionaries', async () => {
    await mount();
    request(install);
    click('sidebar-allow');
    click(tabId);
    expect(JSON.stringify(view.toJSON())).toContain('No sessions to show');
    click('sidebar-manage-tabs');
    const form = panel().findByType('form');
    act(() => {
      form.props.onSubmit({ preventDefault: vi.fn(), currentTarget: { elements: { namedItem: () => ({ valueAsNumber: 2 }) } } });
    });
    expect(list().pending.operation).toBe('reorder');
    click('sidebar-allow');
    expect(list().effective[0].manifest.placement.order).toBe(2);
    act(() => { textButton('Disable').props.onClick(); });
    click('sidebar-allow');
    expect(list().registrations).toEqual([]);
    expect(count(tabId)).toBe(0);
    act(() => { textButton('Install').props.onClick(); });
    click('sidebar-allow');
    expect(count(tabId)).toBe(1);
    act(() => { textButton('Remove').props.onClick(); });
    click('sidebar-allow');
    expect(list().tabs).toEqual([]);
    expect(list().registrations).toEqual([]);
    act(() => { panel().findByProps({ title: 'All projects in this profile · personal.review' }).props.onClick(); });
    click('sidebar-allow');
    expect(count(tabId)).toBe(1);
    for (const [locale, label] of [['zh-CN', '管理个人标签'], ['ja-JP', '個人タブを管理']]) {
      await act(async () => { await i18n.changeLanguage(locale); });
      expect(find('sidebar-manage-tabs').props['aria-label']).toBe(label);
    }
  });

  it('discards a pending approval on project, account, profile, or connection changes', async () => {
    await mount();
    request({ ...install, scope: 'project' });
    const staleToken = sidebarPanel.getSnapshot().review.token;
    await act(async () => { useWorkbenchStore.setState({ activeThreadId: 'two' }); });
    expect(sidebarPanel.decide(staleToken, true).code).toBe('stale_review');
    expect(list().tabs).toEqual([]);
    request(install);
    click('sidebar-allow');
    await act(async () => {
      useWorkbenchStore.setState({ runtimeConfig: { personalAgentHomeDir: '/different' } as StudioRuntimeConfig });
    });
    expect(list().tabs).toEqual([]);
    await act(async () => {
      useWorkbenchStore.setState({ runtimeConfig: { personalAgentHomeDir: '/fixture' } as StudioRuntimeConfig });
    });
    expect(count(tabId)).toBe(1);
    request({ operation: 'disable', id: manifest.id });
    const token = sidebarPanel.getSnapshot().review.token;
    generation++;
    account = 'fixture-B';
    act(() => { expect(sidebarPanel.decide(token, true).code).toBe('stale_review'); });
    expect(manage_sidebar({ operation: 'list' }).code).toBe('unavailable');
    await act(async () => { useWorkbenchStore.setState({ liveRosterRevision: generation }); });
    expect(list().tabs).toEqual([]);
    act(() => { useWorkbenchStore.setState({ cuemeshOnline: false }); });
    expect(count(tabId)).toBe(0);
    expect(isSidebarAvailable()).toBe(false);
    account = 'fixture-A';
    generation++;
    await act(async () => { useWorkbenchStore.setState({ liveRosterRevision: generation, cuemeshOnline: true }); });
    expect(list().registrations).toHaveLength(1);
  });

  it('ignores stale asynchronous owner resolutions and recovers after account resolution fails', async () => {
    let finish: (value: { revision: number; account: string }) => void;
    const late = new Promise<{ revision: number; account: string }>(resolve => { finish = resolve; });
    vi.mocked(cuemeshClient.getDisplayAccountScope).mockReturnValueOnce(late).mockResolvedValueOnce(null);
    await mount();
    expect(isSidebarAvailable()).toBe(false);
    await act(async () => { useWorkbenchStore.setState({ activeThreadId: 'two' }); });
    await act(async () => { finish({ revision: generation, account: 'stale' }); });
    expect(isSidebarAvailable()).toBe(false);
    await act(async () => {
      expect(manage_sidebar(install).code).toBe('profile_unavailable');
    });
    expect(isSidebarAvailable()).toBe(true);
    request(install);
    click('sidebar-allow');
    expect([...fixture.keys()].some(key => key.includes('stale'))).toBe(false);
    expect([...fixture.keys()].some(key => key.includes('fixture-A'))).toBe(true);
  });

  it('reconciles external revocation and preserves new storage formats without exposing raw fields', async () => {
    await mount();
    request(install);
    click('sidebar-allow');
    const key = [...fixture.keys()].find(name => name.startsWith('dcc_buddy_personal_sidebar_v1:'));
    const record = JSON.parse(fixture.get(key));
    record.entries[0].manifest.version = 17;
    record.entries[0].manifest.body = 'Private script';
    fixture.set(key, JSON.stringify(record));
    act(() => { window.dispatchEvent(new Event('storage')); });
    expect(list().registrations).toEqual([]);
    expect(count(tabId)).toBe(0);
    expect(JSON.stringify(panel().children.map(node => node.props?.role))).toContain('status');
    expect(JSON.stringify(list())).not.toContain('Private script');
    fixture.set(key, '{"version":2}');
    act(() => { window.dispatchEvent(new Event('storage')); });
    expect(isSidebarAvailable()).toBe(false);
    await act(async () => { expect(manage_sidebar(install).code).toBe('storage_incompatible'); });
    expect(fixture.get(key)).toBe('{"version":2}');
    fixture.delete(key);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(list().tabs).toEqual([]);
  });
});
