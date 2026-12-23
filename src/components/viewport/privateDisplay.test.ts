import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import enUS from '../../locales/en-US.json';
import jaJP from '../../locales/ja-JP.json';
import zhCN from '../../locales/zh-CN.json';
import { isX11ShowcaseEnabled, resolveIsolatedMonitorScope } from '../../api/privateDisplay';
import { resolveWorkbenchEntrySurface } from '../../platform/platformAdapter';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

const initialState = useWorkbenchStore.getState();

beforeEach(() => {
  useWorkbenchStore.setState({
    rightTabs: [],
    activeRightTabId: '',
    rightPaneCollapsed: true,
    instances: [],
  });
});

afterEach(() => {
  useWorkbenchStore.setState(initialState, true);
  vi.restoreAllMocks();
});

describe('isolated virtual monitor routing', () => {
  const validId = '0123456789abcdef0123456789abcdef';

  it('routes window=monitor to the monitor entry surface', () => {
    expect(resolveWorkbenchEntrySurface({ search: `?window=monitor&session=${validId}` })).toBe('monitor');
    expect(resolveWorkbenchEntrySurface({ search: '?window=pet' })).toBe('pet');
  });

  it('validates the isolated session scope tuple strictly', () => {
    expect(resolveIsolatedMonitorScope(`?window=monitor&session=${validId}`)).toEqual({
      account: 'local',
      workspace: 'isolated',
      session: validId,
    });
    expect(resolveIsolatedMonitorScope(`?window=monitor&session=${validId.toUpperCase()}`)).toBeNull();
    expect(resolveIsolatedMonitorScope('?window=monitor&session=invalid')).toBeNull();
    expect(resolveIsolatedMonitorScope('?window=monitor')).toBeNull();
  });

  it('allows ?dcc_buddy_x11=1 only for non-Tauri loopback HTTP origins', () => {
    expect(
      isX11ShowcaseEnabled({ protocol: 'http:', hostname: '127.0.0.1', search: '?dcc_buddy_x11=1' }, false),
    ).toBe(true);
    expect(
      isX11ShowcaseEnabled({ protocol: 'http:', hostname: 'localhost', search: '?dcc_buddy_x11=1' }, false),
    ).toBe(true);
    expect(
      isX11ShowcaseEnabled({ protocol: 'http:', hostname: '[::1]', search: '?dcc_buddy_x11=1' }, false),
    ).toBe(true);
    expect(
      isX11ShowcaseEnabled({ protocol: 'http:', hostname: '127.0.0.1', search: '?dcc_buddy_x11=1' }, true),
    ).toBe(false);
    expect(
      isX11ShowcaseEnabled({ protocol: 'https:', hostname: '127.0.0.1', search: '?dcc_buddy_x11=1' }, false),
    ).toBe(false);
    expect(
      isX11ShowcaseEnabled({ protocol: 'http:', hostname: '192.168.1.5', search: '?dcc_buddy_x11=1' }, false),
    ).toBe(false);
    expect(
      isX11ShowcaseEnabled({ protocol: 'https:', hostname: 'example.com', search: '?dcc_buddy_x11=1' }, false),
    ).toBe(false);
    expect(
      isX11ShowcaseEnabled({ protocol: 'http:', hostname: '127.0.0.1', search: '' }, false),
    ).toBe(false);
  });
});

describe('screen tab isolation and auto-follow guard', () => {
  it('clears stale local dccApp and dccPid when opening the virtual display tab', () => {
    useWorkbenchStore.getState().openDccLiveViewportTab('blender', 'Blender', 4321);
    const localTab = useWorkbenchStore.getState().rightTabs.find((tab) => tab.id === 'tab-screen');
    expect(localTab?.monitorSource).toBe('local');
    expect(localTab?.dccApp).toBe('blender');
    expect(localTab?.dccPid).toBe(4321);

    useWorkbenchStore.getState().openPrivateDisplayTab();
    const virtualTab = useWorkbenchStore.getState().rightTabs.find((tab) => tab.id === 'tab-screen');
    expect(virtualTab?.monitorSource).toBe('virtual');
    expect(virtualTab?.dccApp).toBeUndefined();
    expect(virtualTab?.dccPid).toBeUndefined();
    expect('dccApp' in (virtualTab ?? {})).toBe(false);
    expect('dccPid' in (virtualTab ?? {})).toBe(false);
  });

  it('does not overwrite an open virtual screen tab on auto-follow, but allows explicit switch', () => {
    useWorkbenchStore.getState().openPrivateDisplayTab();
    useWorkbenchStore.getState().openDccLiveViewportTab('maya', 'Maya Live', 900, { autoFollow: true });
    const preserved = useWorkbenchStore.getState().rightTabs.find((tab) => tab.id === 'tab-screen');
    expect(preserved?.monitorSource).toBe('virtual');
    expect(preserved?.dccApp).toBeUndefined();

    useWorkbenchStore.getState().openDccLiveViewportTab('maya', 'Maya Live', 900);
    const switched = useWorkbenchStore.getState().rightTabs.find((tab) => tab.id === 'tab-screen');
    expect(switched?.monitorSource).toBe('local');
    expect(switched?.dccApp).toBe('maya');
    expect(switched?.dccPid).toBe(900);
  });
});

describe('private display locale coverage', () => {
  const requiredStages = [
    'connecting',
    'ready',
    'opening',
    'listening',
    'upload',
    'whisper',
    'planning',
    'preview',
    'dispatch',
    'building',
    'verified',
    'cancelled',
    'failed',
    'clarify',
    'running',
  ];

  it('defines all allowed monitor stage labels and screen source labels in every locale', () => {
    for (const catalog of [enUS, jaJP, zhCN]) {
      const states = catalog.displayMonitor.states as Record<string, string>;
      for (const stage of requiredStages) {
        expect(states[stage], `missing stage ${stage}`).toBeTruthy();
      }
      expect(catalog.screen.tabTitle).toBeTruthy();
      expect(catalog.screen.sourceLabel).toContain('{{source}}');
      expect(catalog.screen.sources.virtual).toBeTruthy();
      expect(catalog.screen.sources.local).toBeTruthy();
      expect(catalog.screen.sources.remote).toBeTruthy();
    }
  });
});
