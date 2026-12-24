import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { emitTo, listen } from '@tauri-apps/api/event';
import { useTrayPublisher } from './useTrayPublisher';

vi.mock('@tauri-apps/api/event', () => ({ emitTo: vi.fn(), listen: vi.fn() }));

it('keeps one tray listener and publishes only semantic changes or explicit requests', async () => {
  const unlisten = vi.fn();
  vi.mocked(emitTo).mockResolvedValue(undefined);
  vi.mocked(listen).mockResolvedValue(unlisten);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let tree: ReturnType<typeof create>;
  const render = (revision: number, waiting = false) => h(TrayFixture, { revision, waiting });
  try {
    act(() => { tree = create(render(1)); });
    for (let i = 2; i <= 101; i++) act(() => tree.update(render(i)));
    expect(listen).toHaveBeenCalledOnce();
    expect(emitTo).toHaveBeenCalledTimes(2);
    act(() => tree.update(render(102, true)));
    expect(emitTo).toHaveBeenCalledTimes(4);
    expect(listen).toHaveBeenCalledOnce();
    const request = vi.mocked(listen).mock.calls[0][1];
    request({ event: 'request', id: 1, payload: undefined });
    expect(emitTo).toHaveBeenCalledTimes(6);
    expect(vi.mocked(emitTo).mock.calls[4][2]).toMatchObject({ revision: 102, main_agent: { state: 'waiting' } });
    await act(async () => { tree.update(render(103, true)); });
    expect(emitTo).toHaveBeenCalledTimes(6);
  } finally {
    await act(async () => { tree?.unmount(); });
    vi.unstubAllGlobals();
  }
  expect(unlisten).toHaveBeenCalledOnce();
});

function TrayFixture({ revision, waiting = false }: { revision: number; waiting?: boolean }) {
  useTrayPublisher(true, {
    schema_version: 1, revision, published_at: String(revision),
    context: { context_id: 'local', display_name: 'Local', state: 'connected' },
    main_agent: { id: 'lead', name: 'DCC Buddy', state: waiting ? 'waiting' : 'running' },
    recent_sessions: [],
  }, []);
  return null;
}

it.each([0, 1])('retries only rejected tray output %i on a semantically identical update', async failed => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(listen).mockResolvedValue(vi.fn());
  vi.mocked(emitTo).mockResolvedValue(undefined);
  if (failed) vi.mocked(emitTo).mockResolvedValueOnce(undefined);
  vi.mocked(emitTo).mockRejectedValueOnce(new Error('tray unavailable'));
  let tree: ReturnType<typeof create>;
  try {
    await act(async () => { tree = create(h(TrayFixture, { revision: 1 })); });
    await act(async () => { tree.update(h(TrayFixture, { revision: 2 })); });
    expect(emitTo).toHaveBeenCalledTimes(3);
    expect(vi.mocked(emitTo).mock.calls[2][1]).toBe(vi.mocked(emitTo).mock.calls[failed][1]);
    if (!failed) expect(vi.mocked(emitTo).mock.calls[2][2]).toMatchObject({ revision: 2 });
    await act(async () => { tree.update(h(TrayFixture, { revision: 3 })); });
    expect(emitTo).toHaveBeenCalledTimes(3);
    expect(listen).toHaveBeenCalledOnce();
  } finally {
    await act(async () => { tree?.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('ignores late delivery and rejection of an older projection while the latest needs a retry', async () => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(listen).mockResolvedValue(vi.fn());
  let succeed!: () => void;
  let fail!: (e: Error) => void;
  vi.mocked(emitTo)
    .mockResolvedValue(undefined)
    .mockReturnValueOnce(new Promise<void>(resolve => { succeed = resolve; }))
    .mockReturnValueOnce(new Promise<void>((_, reject) => { fail = reject; }))
    .mockRejectedValueOnce(new Error('latest snapshot failed'));
  let tree: ReturnType<typeof create>;
  try {
    await act(async () => { tree = create(h(TrayFixture, { revision: 1 })); });
    await act(async () => { tree.update(h(TrayFixture, { revision: 2 })); });
    expect(emitTo).toHaveBeenCalledTimes(2);
    await act(async () => { tree.update(h(TrayFixture, { revision: 3, waiting: true })); });
    await act(async () => { succeed(); fail(new Error('old news failed')); });
    await act(async () => { tree.update(h(TrayFixture, { revision: 4, waiting: true })); });
    expect(emitTo).toHaveBeenCalledTimes(5);
    expect(vi.mocked(emitTo).mock.calls[4][2]).toMatchObject({ revision: 4, main_agent: { state: 'waiting' } });
  } finally {
    await act(async () => { tree?.unmount(); });
    vi.unstubAllGlobals();
  }
});
