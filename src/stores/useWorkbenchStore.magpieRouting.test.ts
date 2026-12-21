import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureMagpieWeb, type MagpieWebStatus } from '../api/workbenchCommands';
import { useWorkbenchStore } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async (load) => ({
  ...(await load<typeof import('../api/workbenchCommands')>()),
  ensureMagpieWeb: vi.fn(),
}));

const initial = useWorkbenchStore.getState();
const running = (url: string): MagpieWebStatus => ({
  state: 'running',
  source: 'bundled',
  url,
});

const MAGPIE_URL = 'http://127.0.0.1:17688/magpie';

const launcherTab = {
  id: 'tab-magpie',
  fav: '✦',
  favBg: '#27231e',
  title: 'Magpie',
  kind: 'newtab' as const,
};

const browserTab = {
  ...launcherTab,
  kind: 'browser' as const,
  url: MAGPIE_URL,
};

beforeEach(() => {
  useWorkbenchStore.setState({
    rightTabs: [{ ...launcherTab }],
    activeRightTabId: '',
    rightPaneCollapsed: true,
    railView: 'settings',
    browserAddressInput: '',
  });
  vi.mocked(ensureMagpieWeb).mockResolvedValue(running(MAGPIE_URL));
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
});

describe('openMagpieTab routes into a visible right pane', () => {
  it('switches off settings so the embedded Magpie tab is actually shown', async () => {
    useWorkbenchStore.getState().openMagpieTab();
    // Synchronous branch: selecting the launcher must already reveal the pane.
    expect(useWorkbenchStore.getState().railView).toBe('home');
    expect(useWorkbenchStore.getState().rightPaneCollapsed).toBe(false);

    await vi.waitFor(() => {
      const s = useWorkbenchStore.getState();
      expect(s.activeRightTabId).toBe('tab-magpie');
      const tab = s.rightTabs.find((t) => t.id === 'tab-magpie');
      expect(tab?.kind).toBe('browser');
      expect(tab?.url).toBe(MAGPIE_URL);
      expect(s.railView).toBe('home');
    });
  });

  it('preserves a right-pane-capable view while reusing an already open Magpie tab', async () => {
    // Reuse must not create a duplicate tab: start with a real browser tab and
    // an unrelated tab, then assert the rightTabs length is unchanged.
    useWorkbenchStore.setState({
      rightTabs: [{ id: 'tab-diff', kind: 'diff', title: 'Changes', fav: '±', favBg: '#1c2c24' }, { ...browserTab }],
      railView: 'feed',
      rightPaneCollapsed: false,
    });
    useWorkbenchStore.getState().openMagpieTab();
    await vi.waitFor(() => {
      expect(useWorkbenchStore.getState().activeRightTabId).toBe('tab-magpie');
    });
    expect(useWorkbenchStore.getState().railView).toBe('feed');
    expect(useWorkbenchStore.getState().rightTabs).toHaveLength(2);
    expect(useWorkbenchStore.getState().rightTabs.filter((t) => t.id === 'tab-magpie')).toHaveLength(1);
    expect(useWorkbenchStore.getState().rightTabs.find((t) => t.id === 'tab-magpie')?.kind).toBe('browser');
  });

  it('rebuilds a closed tab-magpie and expands the right pane on reopen', async () => {
    // Close the launcher tab, then reopen from settings: the synchronous part
    // of openMagpieTab must recreate, activate and reveal the tab before the
    // sidecar resolves. Add a second tab because closeRightTab keeps the last.
    useWorkbenchStore.setState({
      rightTabs: [{ ...launcherTab }, { id: 'tab-diff', kind: 'diff', title: 'Changes', fav: '±', favBg: '#1c2c24' }],
      activeRightTabId: 'tab-magpie',
    });
    useWorkbenchStore.getState().closeRightTab('tab-magpie');
    expect(useWorkbenchStore.getState().rightTabs.some((t) => t.id === 'tab-magpie')).toBe(false);
    useWorkbenchStore.setState({ railView: 'settings', rightPaneCollapsed: true });

    useWorkbenchStore.getState().openMagpieTab();
    // Synchronous rebuild: the tab and visible pane exist before the sidecar resolves.
    expect(useWorkbenchStore.getState().rightTabs.some((t) => t.id === 'tab-magpie')).toBe(true);
    expect(useWorkbenchStore.getState().activeRightTabId).toBe('tab-magpie');
    expect(useWorkbenchStore.getState().railView).toBe('home');
    expect(useWorkbenchStore.getState().rightPaneCollapsed).toBe(false);

    await vi.waitFor(() => {
      const s = useWorkbenchStore.getState();
      const tab = s.rightTabs.find((t) => t.id === 'tab-magpie');
      expect(tab?.kind).toBe('browser');
      expect(tab?.url).toBe(MAGPIE_URL);
      expect(s.rightTabs.filter((t) => t.id === 'tab-magpie')).toHaveLength(1);
    });
  });

  it('does not resurrect a tab the user closed while the sidecar was starting', async () => {
    let resolveStart: (status: MagpieWebStatus) => void = () => {};
    vi.mocked(ensureMagpieWeb).mockImplementation(
      () => new Promise<MagpieWebStatus>((resolve) => { resolveStart = resolve; }),
    );
    useWorkbenchStore.setState({
      rightTabs: [{ ...launcherTab }, { id: 'tab-diff', kind: 'diff', title: 'Changes', fav: '±', favBg: '#1c2c24' }],
    });
    useWorkbenchStore.getState().openMagpieTab();
    // Close it again before the sidecar resolves and focus something else.
    useWorkbenchStore.getState().closeRightTab('tab-magpie');
    useWorkbenchStore.setState({ activeRightTabId: 'tab-diff', railView: 'settings', rightPaneCollapsed: true });
    resolveStart(running(MAGPIE_URL));

    await vi.waitFor(() => {
      expect(vi.mocked(ensureMagpieWeb).mock.results.length).toBeGreaterThan(0);
    });
    await Promise.resolve();
    const s = useWorkbenchStore.getState();
    expect(s.rightTabs.some((t) => t.id === 'tab-magpie')).toBe(false);
    expect(s.activeRightTabId).toBe('tab-diff');
    expect(s.railView).toBe('settings');
    expect(s.rightPaneCollapsed).toBe(true);
  });

  it('does not steal a different view when the sidecar resolves in the background', async () => {
    let resolveStart: (status: MagpieWebStatus) => void = () => {};
    vi.mocked(ensureMagpieWeb).mockImplementation(
      () => new Promise<MagpieWebStatus>((resolve) => { resolveStart = resolve; }),
    );
    useWorkbenchStore.setState({ railView: 'home' });
    useWorkbenchStore.getState().openMagpieTab();
    // User navigates to a different tab and view while Magpie boots.
    useWorkbenchStore.setState({
      activeRightTabId: 'tab-diff',
      rightTabs: [{ ...launcherTab }, { id: 'tab-diff', kind: 'diff', title: 'Changes', fav: '±', favBg: '#1c2c24' }],
      railView: 'feed',
      rightPaneCollapsed: true,
      browserAddressInput: 'user-typed',
    });
    resolveStart(running(MAGPIE_URL));
    await Promise.resolve();
    await Promise.resolve();

    const s = useWorkbenchStore.getState();
    expect(s.activeRightTabId).toBe('tab-diff');
    expect(s.railView).toBe('feed');
    expect(s.rightPaneCollapsed).toBe(true);
    expect(s.browserAddressInput).toBe('user-typed');
    // The resolved URL is still applied to the (now inactive) Magpie tab.
    expect(s.rightTabs.find((t) => t.id === 'tab-magpie')?.url).toBe(MAGPIE_URL);
  });
});
