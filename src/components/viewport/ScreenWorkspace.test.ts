import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RightTab } from '../../types/workbench';

const { openLocalMock, openVirtualMock, virtualPropsMock, storeState } = vi.hoisted(() => ({
  openLocalMock: vi.fn(),
  openVirtualMock: vi.fn(),
  virtualPropsMock: vi.fn(),
  storeState: {
    instances: [
      { dccApp: 'maya', name: 'Maya · pid 100', online: true, source: 'cuemesh_gateway', transport: 'cuemesh_gateway' as const },
      { dccApp: 'blender', name: 'Blender · pid 200', online: true, source: 'local', transport: 'mcp' as const },
    ],
    runningDccWindows: [],
  },
}));

vi.mock('../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: () => ({
    ...storeState,
    openDccLiveViewportTab: openLocalMock,
    openPrivateDisplayTab: openVirtualMock,
  }),
}));

vi.mock('./DccLiveViewportSurface', () => ({
  DccLiveViewportSurface: ({ tab }: { tab: RightTab }) => h('div', { 'data-mock': 'local-viewport', 'data-dcc': tab.dccApp }),
}));

vi.mock('./VirtualWorkspace', () => ({
  default: (props: { showLocalSwitch?: boolean }) => {
    virtualPropsMock(props);
    return h('div', { 'data-mock': 'virtual-workspace' });
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { source?: string; defaultValue?: string }) =>
      options?.defaultValue ?? (options?.source ? `${key}:${options.source}` : key),
  }),
}));

import { ScreenWorkspace } from './ScreenWorkspace';

let ui: ReactTestRenderer | undefined;

afterEach(async () => {
  if (ui) {
    await act(async () => {
      ui?.unmount();
    });
    ui = undefined;
  }
  vi.clearAllMocks();
});

describe('ScreenWorkspace', () => {
  it('binds the source badge and switch action to the tab dccApp and dccPid', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const tab: RightTab = {
      id: 'tab-screen',
      fav: '◈',
      favBg: '#1e293b',
      title: 'Screen',
      kind: 'dcc-viewport',
      dccApp: 'blender',
      dccPid: 200,
      monitorSource: 'local',
    };
    await act(async () => {
      ui = create(h(ScreenWorkspace, { tab }));
    });

    const text = JSON.stringify(ui!.toJSON());
    expect(text).toContain('Source · Local');
    expect(text).not.toContain('远程');
    expect(text).not.toContain('本地');
    expect(text).not.toContain('虚拟屏');

    const localBtn = ui!.root.findAllByType('button').find((btn) => btn.props['aria-pressed'] === true)!;
    await act(async () => {
      localBtn.props.onClick();
    });
    expect(openLocalMock).toHaveBeenCalledWith('blender', 'Blender · pid 200', 200);
  });

  it('hides the redundant inner local switch when rendering VirtualWorkspace', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const tab: RightTab = {
      id: 'tab-screen',
      fav: '◈',
      favBg: '#1e293b',
      title: 'Screen',
      kind: 'dcc-viewport',
      monitorSource: 'virtual',
    };
    await act(async () => {
      ui = create(h(ScreenWorkspace, { tab }));
    });
    expect(virtualPropsMock).toHaveBeenCalledWith({ showLocalSwitch: false });
  });
});
