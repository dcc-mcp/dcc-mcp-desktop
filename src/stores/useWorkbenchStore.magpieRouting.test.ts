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

const launcherTab = {
  id: 'tab-magpie',
  fav: '✦',
  favBg: '#27231e',
  title: 'Magpie',
  kind: 'newtab' as const,
};

beforeEach(() => {
  useWorkbenchStore.setState({
    rightTabs: [{ ...launcherTab }],
    activeRightTabId: '',
    rightPaneCollapsed: true,
    railView: 'settings',
    browserAddressInput: '',
  });
  vi.mocked(ensureMagpieWeb).mockResolvedValue(running('http://127.0.0.1:17688/magpie'));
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
      expect(tab?.url).toBe('http://127.0.0.1:17688/magpie');
      expect(s.railView).toBe('home');
    });
  });

  it('preserves a right-pane-capable view while reusing an already open Magpie tab', async () => {
    useWorkbenchStore.setState({ railView: 'feed', rightPaneCollapsed: false });
    useWorkbenchStore.getState().openMagpieTab();
    await vi.waitFor(() => {
      expect(useWorkbenchStore.getState().activeRightTabId).toBe('tab-magpie');
    });
    expect(useWorkbenchStore.getState().railView).toBe('feed');
  });
});
