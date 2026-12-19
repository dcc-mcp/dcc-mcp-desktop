import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { read } from '../main/cuemesh/client';
import { localOrigin } from './quickPanelContract';
import { checkTask, submitTask, taskOwner, type DesktopJob, type DesktopTarget } from './desktopTasks';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../main/cuemesh/client', () => ({ read: vi.fn() }));
const target: DesktopTarget = { pid: 71, hwnd: 932, appId: 'blender.exe', name: 'Blender', title: 'private project title' };
const owner = { context: 'cuemesh-local', agent: 'lead', origin: 'http://127.0.0.1:7474' };
const run = { id: 'run-1', session_id: 's1', agent_id: owner.agent, status: 'running' };
const job: DesktopJob = { owner, sessionId: 's1', runId: 'run-1', target, state: 'running' };
const skillCatalog = { skills: { status: 'supported', items: [
  { id: 'dcc-cua', enabled: false }, { id: 'cua-cli', enabled: true, drift: true },
  { id: 'dcc-cua-computer-use:cua-cli', enabled: true, drift: false },
] } };
const newSession = { id: 's1', agent_id: owner.agent, updated_at: 'now' };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(invoke).mockImplementation(async (name: string) =>
    (name === 'cuemesh_discover' ? { base_url: owner.origin } : target) as never);
});

describe('desktop task dispatch', () => {
  it('accepts only an exact local endpoint and a connected owner', () => {
    expect(localOrigin(owner.origin + '/')).toBe(owner.origin);
    for (const url of ['http://localhost:7474/path', 'http://user@127.0.0.1:7474', 'http://example.com:7474', 'http://127.0.0.1:7474/?x=1']) {
      expect(localOrigin(url)).toBeUndefined();
    }
    expect(taskOwner(null)).toBeUndefined();
  });

  it('creates one independent session, revalidates, then issues one keyed run', async () => {
    vi.mocked(read).mockResolvedValueOnce(skillCatalog).mockResolvedValueOnce(newSession).mockResolvedValueOnce(run);
    const result = await submitTask(owner, target, '检查法线', () => true);
    expect(result).toMatchObject(job);
    expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toEqual([
      'cuemesh_discover', 'desktop_task_validate', 'desktop_task_validate',
    ]);
    expect(vi.mocked(read).mock.calls.map(([, op]) => op.kind)).toEqual(['agent_skills', 'create_session', 'create_run']);
    const body = vi.mocked(read).mock.calls[2][1];
    expect(body).toMatchObject({ session_id: 's1', key: expect.any(String), options: { skill_ids: ['dcc-cua-computer-use:cua-cli'] }, context: { attrs: {
      route: 'ui-control', provider: 'dcc-cua', target_process_id: target.pid, target_window_handle: target.hwnd,
    } } });
    expect(JSON.stringify(body)).not.toContain(target.title);
  });

  it('does not submit after an HWND replacement or agent switch', async () => {
    vi.mocked(read).mockResolvedValueOnce(skillCatalog).mockResolvedValueOnce(newSession);
    vi.mocked(invoke).mockResolvedValueOnce({ base_url: owner.origin }).mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ ...target, hwnd: 1000 });
    await expect(submitTask(owner, target, 'test', () => true)).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(2);
    await expect(submitTask(owner, target, 'test', () => false)).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('retains a session but never replays an ambiguous submission', async () => {
    vi.mocked(read).mockResolvedValueOnce(skillCatalog).mockResolvedValueOnce(newSession).mockRejectedValueOnce(new Error('transport lost'));
    const result = await submitTask(owner, target, 'test', () => true);
    expect(result).toMatchObject({ sessionId: 's1', runId: '', state: 'unknown' });
    await checkTask(result, true);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('checks ownership before cancel and waits for a terminal reply', async () => {
    vi.mocked(read).mockResolvedValueOnce(run).mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(run).mockResolvedValueOnce({ ...run, status: 'cancelled' });
    const pending = await checkTask(job, true);
    expect(pending.state).toBe('stopping');
    expect(vi.mocked(read).mock.calls[1][1]).toEqual({ kind: 'cancel_run', id: 'run-1' });
    expect((await checkTask(pending, true)).state).toBe('stopping');
    expect((await checkTask(pending)).state).toBe('cancelled');
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('refuses mismatched sessions and avoids cancelling an already completed job', async () => {
    vi.mocked(read).mockResolvedValueOnce({ ...run, session_id: 'other' })
      .mockResolvedValueOnce({ ...run, status: 'completed', output: 'ok' });
    await expect(checkTask(job, true)).rejects.toThrow();
    expect(await checkTask(job, true)).toMatchObject({ state: 'completed', summary: 'ok' });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('fails closed on a switched local gateway', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ base_url: 'http://localhost:8274' });
    await expect(checkTask(job, true)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
});
