import { afterEach, expect, it, vi } from 'vitest';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry } from '../../../types/workbench';
import { checkingAgent, readRuntimeDirectory, runtimeAgentIds } from './runtimeDiscovery';

const ready: CueMeshAgentProfile = {
  id: 'workbuddy', name: 'Writer', avatar: null, description: '', instructions: '', provider: null,
  model: null, enabled: true, can_chat: true, available: true,
};
const checking = { ...ready, available_pending: true };
const runtime: CueMeshRuntimeEntry = { agent_id: ready.id };
const ids = runtimeAgentIds('workbuddy');

afterEach(() => { vi.useRealTimers(); });

it('waits only for the requested agent, even if the previous probe reported available', async () => {
  vi.useFakeTimers();
  const client = {
    listRuntimes: vi.fn(async (_refresh: boolean) => ({ runtimes: [runtime, { agent_id: 'other' }] })),
    listAgents: vi.fn().mockResolvedValueOnce([checking]).mockResolvedValue([ready, { ...checking, id: 'other' }]),
  };
  const read = readRuntimeDirectory(client, ids, () => true, true);
  await vi.advanceTimersByTimeAsync(300);
  expect((await read)?.agents[0]).toEqual(ready);
  expect(client.listRuntimes.mock.calls.map(([refresh]) => refresh)).toEqual([true, false, false]);
  expect(client.listAgents).toHaveBeenCalledTimes(2);
});

it.each(['missing', 'revoked', 'changed-owner', 'timeout', 'forbidden'])(
  'bounds discovery without overriding access or stale ownership (%s)', async reason => {
    vi.useFakeTimers();
    let current = true;
    const client = {
      listAgents: vi.fn(async () => {
        if (reason === 'forbidden') throw new Error('denied');
        if (reason === 'changed-owner') current = false;
        return reason === 'missing' ? [] : [checking];
      }),
      listRuntimes: vi.fn(async (_refresh: boolean) => ({ runtimes: [
        reason === 'revoked' ? { ...runtime, access_mode: 'disabled' } : runtime,
      ] })),
    };
    const read = readRuntimeDirectory(client, ids, () => current);
    if (reason === 'forbidden') await expect(read).rejects.toThrow('denied');
    else {
      await vi.advanceTimersByTimeAsync(15000);
      const directory = await read;
      if (reason === 'changed-owner' || reason === 'timeout') expect(directory).toBeUndefined();
      else expect(directory).toBeDefined();
    }
    expect(client.listAgents).toHaveBeenCalledTimes(reason === 'timeout' ? 8 : 1);
    expect(client.listRuntimes.mock.calls.every(args => !args.length || !args[0])).toBe(true);
  },
);

it.each([false, true])('ends discovery at the deadline despite a non-cancellable native read (force=%s)', async force => {
  vi.useFakeTimers();
  let complete!: () => void;
  const client = {
    listRuntimes: vi.fn(() => new Promise<{ runtimes: CueMeshRuntimeEntry[] }>(done => {
      complete = () => done({ runtimes: [runtime] });
    })),
    listAgents: vi.fn(async () => [ready]),
  };
  const settled = vi.fn();
  const read = readRuntimeDirectory(client, ids, () => true, force).then(settled);
  await vi.advanceTimersByTimeAsync(12_001);
  const timedOut = settled.mock.calls.length;
  complete();
  await vi.advanceTimersByTimeAsync(0);
  expect(timedOut).toBe(1);
  await read;
  expect(settled).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(client.listRuntimes).toHaveBeenCalledOnce();
  expect(client.listAgents).toHaveBeenCalledTimes(force ? 0 : 1);
});

it('rejects ambiguous or disabled inventory when checking for pending probes', () => {
  expect(checkingAgent(ids, [checking, checking], [runtime])).toBe(false);
  expect(checkingAgent(ids, [checking], [runtime, runtime])).toBe(false);
  expect(checkingAgent(ids, [{ ...checking, enabled: false }], [runtime])).toBe(false);
  expect(checkingAgent(ids, [ready], [{ ...runtime, availability: 'checking' }])).toBe(true);
  expect(runtimeAgentIds('unknown')).toEqual([]);
});

it.each(['refresh', 'poll'] as const)(
  'enforces the 12s deadline when %s requests stall indefinitely', async stage => {
    vi.useFakeTimers();
    const client = {
      listRuntimes: vi.fn((refresh: boolean) =>
        (stage === 'refresh' && refresh) || (stage === 'poll' && !refresh)
          ? new Promise<{ runtimes: CueMeshRuntimeEntry[] }>(() => {})
          : Promise.resolve({ runtimes: [runtime] }),
      ),
      listAgents: vi.fn(() =>
        stage === 'poll'
          ? new Promise<CueMeshAgentProfile[]>(() => {})
          : Promise.resolve([checking]),
      ),
    };
    let settled = false;
    const read = readRuntimeDirectory(client, ids, () => true, stage === 'refresh').then(value => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await expect(read).resolves.toBeUndefined();
    expect(settled).toBe(true);
  },
);
