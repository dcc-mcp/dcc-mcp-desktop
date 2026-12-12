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
  function Fixture({ revision, waiting }: { revision: number; waiting: boolean }) {
    useTrayPublisher(true, {
      schema_version: 1, revision, published_at: String(revision),
      context: { context_id: 'local', display_name: 'Local', state: 'connected' },
      main_agent: { id: 'lead', name: 'DCC Buddy', state: waiting ? 'waiting' : 'running' },
      recent_sessions: [],
    }, []);
    return null;
  }
  let tree: ReturnType<typeof create>;
  const render = (revision: number, waiting = false) => h(Fixture, { revision, waiting });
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
  } finally {
    await act(async () => { tree?.unmount(); });
    vi.unstubAllGlobals();
  }
  expect(unlisten).toHaveBeenCalledOnce();
});
