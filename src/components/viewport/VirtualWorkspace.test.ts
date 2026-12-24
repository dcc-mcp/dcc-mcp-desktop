import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayScope } from '../../api/privateDisplay';

const { accountMock, revisionMock, showcaseMock, scopesMock, monitorPropsMock, storeState } = vi.hoisted(() => ({
  accountMock: vi.fn(),
  revisionMock: vi.fn(() => 1),
  showcaseMock: vi.fn(),
  scopesMock: vi.fn(),
  monitorPropsMock: vi.fn(),
  storeState: {
    activeThreadId: 'thread-1',
    threads: [
      { id: 'thread-1', worktreePath: '/wt/a', projectDir: '/proj/a' },
      { id: 'thread-2', worktreePath: '', projectDir: '/proj/b' },
    ],
    instances: [],
    runningDccWindows: [],
    openDccLiveViewportTab: vi.fn(),
  },
}));

vi.mock('../../api/cuemeshClient', () => ({
  cuemeshClient: {
    getDisplayAccountScope: accountMock,
    getConnectionRevision: revisionMock,
  },
}));

vi.mock('../../api/privateDisplay', () => ({
  privateDisplay: {
    showcaseEnabled: showcaseMock,
    scopes: scopesMock,
  },
}));

vi.mock('../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: (selector: (s: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock('./PrivateDisplayMonitor', () => ({
  PrivateDisplayMonitor: (props: { scope: DisplayScope | null }) => {
    monitorPropsMock(props);
    return h('div', { 'data-mock': 'monitor', 'data-session': props.scope?.session ?? '' });
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import VirtualWorkspace from './VirtualWorkspace';

let ui: ReactTestRenderer | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  storeState.activeThreadId = 'thread-1';
  revisionMock.mockReturnValue(1);
  accountMock.mockResolvedValue({ revision: 1, account: JSON.stringify(['http://127.0.0.1:7474', 'local']) });
  showcaseMock.mockResolvedValue(false);
  scopesMock.mockResolvedValue([]);
});

afterEach(async () => {
  if (ui) {
    await act(async () => {
      ui?.unmount();
    });
    ui = undefined;
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('VirtualWorkspace dynamic CueMesh scoping', () => {
  it('derives scope from live CueMesh context without polling static showcase scopes', async () => {
    await act(async () => {
      ui = create(h(VirtualWorkspace, { showLocalSwitch: false }));
    });
    await flush();

    expect(scopesMock).not.toHaveBeenCalled();
    expect(showcaseMock).not.toHaveBeenCalled();
    const last = monitorPropsMock.mock.calls.at(-1)?.[0];
    expect(last.scope).toEqual({
      account: JSON.stringify(['http://127.0.0.1:7474', 'local']),
      workspace: '/wt/a',
      session: 'thread-1',
    });
  });

  it('drops the previous reader immediately when switching threads or connection revisions', async () => {
    await act(async () => {
      ui = create(h(VirtualWorkspace, { showLocalSwitch: false }));
    });
    await flush();
    expect(monitorPropsMock.mock.calls.at(-1)?.[0].scope?.session).toBe('thread-1');

    // Switch thread: scope clears immediately before async account resolution, then binds thread-2.
    storeState.activeThreadId = 'thread-2';
    let resolveSecond!: (value: { revision: number; account: string }) => void;
    accountMock.mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    await act(async () => {
      ui!.update(h(VirtualWorkspace, { showLocalSwitch: false }));
    });
    expect(monitorPropsMock.mock.calls.at(-1)?.[0].scope).toBeNull();

    resolveSecond({ revision: 1, account: JSON.stringify(['http://127.0.0.1:7474', 'local']) });
    await flush();
    expect(monitorPropsMock.mock.calls.at(-1)?.[0].scope).toEqual({
      account: JSON.stringify(['http://127.0.0.1:7474', 'local']),
      workspace: '/proj/b',
      session: 'thread-2',
    });

    // Connection revision bumps (endpoint/token change) — old scope is invalidated and re-resolved.
    revisionMock.mockReturnValue(2);
    accountMock.mockResolvedValueOnce({ revision: 2, account: JSON.stringify(['https://remote.example', 'account-u2']) });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    await flush();
    expect(monitorPropsMock.mock.calls.at(-1)?.[0].scope).toEqual({
      account: JSON.stringify(['https://remote.example', 'account-u2']),
      workspace: '/proj/b',
      session: 'thread-2',
    });
  });

  it('does not fall back to static showcase scopes when an active thread account lookup fails', async () => {
    accountMock.mockResolvedValueOnce(null);
    showcaseMock.mockResolvedValue(true);
    scopesMock.mockResolvedValue([
      { account: 'showcase', workspace: '/showcase', session: 's-1' },
    ]);

    await act(async () => {
      ui = create(h(VirtualWorkspace, { showLocalSwitch: false }));
    });
    await flush();

    expect(showcaseMock).not.toHaveBeenCalled();
    expect(scopesMock).not.toHaveBeenCalled();
    expect(monitorPropsMock.mock.calls.at(-1)?.[0].scope).toBeNull();
  });

  it('falls back to a single showcase scope only when no CueMesh thread is active', async () => {
    storeState.activeThreadId = '';
    const fallbackScope = { account: 'showcase', workspace: '/showcase', session: 's-1' };
    showcaseMock.mockResolvedValue(true);
    scopesMock.mockResolvedValue([fallbackScope]);

    await act(async () => {
      ui = create(h(VirtualWorkspace, { showLocalSwitch: false }));
    });
    await flush();

    expect(accountMock).not.toHaveBeenCalled();
    expect(showcaseMock).toHaveBeenCalled();
    expect(scopesMock).toHaveBeenCalled();
    expect(monitorPropsMock.mock.calls.at(-1)?.[0].scope).toEqual(fallbackScope);
  });
});
