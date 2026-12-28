import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import i18n from '../i18n';
import { useWorkbenchStore as store } from './useWorkbenchStore';
import { policyFixtureResponse } from './sessionPolicy.fixture';
import type { WorkbenchThread } from '../types/workbench';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []),
  emitBuddyEvent: vi.fn(async () => true),
}));

const initial = store.getState();
const get = store.getState;
const thread = (id: string): WorkbenchThread => (
  { id, cuemeshSessionId: id, agentId: 'voxy-lead', turns: [],
    title: 'test', running: false, updatedAt: '', eventCursor: -1 }
);

function pendingResponse() {
  let resolve!: (response: Response) => void;
  let started!: () => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const received = new Promise<void>(done => { started = done; });
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const policy = policyFixtureResponse(url, init);
    if (policy) return policy;
    if (!String(url).endsWith('/runs') || init.method !== 'POST') {
      throw new Error('Unexpected fixture request');
    }
    bodies.push(JSON.parse(String(init.body)));
    started();
    return pending;
  }));
  return { received, bodies, resolve };
}

beforeEach(() => {
  store.setState({
    ...initial,
    threads: [thread('personal_voxy-lead'), thread('work')],
    activeThreadId: 'work',
    activeAgentId: 'voxy-lead',
    leadAgentId: 'voxy-lead',
    modelCatalog: {
      ...initial.modelCatalog,
      currentModel: 'sonnet',
      source: 'run_options',
      models: [{ value: 'sonnet', label: 'Sonnet' }],
    },
    composerText: 'do the task',
    autoFollowDccViewport: false,
    instances: [],
    showToast: vi.fn(),
    refreshActiveLanes: vi.fn(),
  });
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
});
afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('persistent execution policy', () => {
  it.each(['personal_voxy-lead', 'work'])(
    'dispatches persistent on %s only when the server declares support',
    async owner => {
      store.setState({
        activeThreadId: owner,
        persistentMode: true,
        runCapabilities: { persistent: true },
      });
      const transport = pendingResponse();
      const sending = get().sendPrompt();
      await transport.received;
      transport.resolve(Response.json({ id: 'run-1', status: 'running' }, { status: 202 }));
      await sending;
      expect(transport.bodies).toHaveLength(1);
      expect(transport.bodies[0].options).toMatchObject({ persistent: true });
      expect(transport.bodies[0].options).toHaveProperty('permission_mode', 'approval');
    },
  );

  it('omits persistent when off or unsupported and explains the effective policy', async () => {
    store.setState({ persistentMode: true, runCapabilities: { persistent: false } });
    const transport = pendingResponse();
    const sending = get().sendPrompt();
    await transport.received;
    expect(get().showToast).toHaveBeenCalledWith(i18n.t('chat.persistentUnsupportedHint'));
    transport.resolve(Response.json({ id: 'run-1', status: 'running' }, { status: 202 }));
    await sending;
    expect(transport.bodies[0].options).not.toHaveProperty('persistent');
    expect(transport.bodies[0].options).toHaveProperty('permission_mode', 'approval');

    store.setState({
      composerText: 'second task',
      persistentMode: false,
      runCapabilities: { persistent: true },
    });
    const second = pendingResponse();
    const next = get().sendPrompt();
    await second.received;
    second.resolve(Response.json({ id: 'run-2', status: 'running' }, { status: 202 }));
    await next;
    expect(second.bodies[0].options).not.toHaveProperty('persistent');
  });

  it('keeps switching conversations independent and preserves cancellation', async () => {
    store.setState({
      persistentMode: true,
      runCapabilities: { persistent: true },
    });
    const transport = pendingResponse();
    const sending = get().sendPrompt();
    await transport.received;
    store.setState({ activeThreadId: 'personal_voxy-lead', composerText: 'other' });
    transport.resolve(Response.json({ id: 'run-1', status: 'running' }, { status: 202 }));
    await sending;
    expect(transport.bodies[0].options).toHaveProperty('persistent', true);
    expect(get().composerText).toBe('other');
    expect(get().activeThreadId).toBe('personal_voxy-lead');

    const cancel = vi.spyOn(cuemeshClient, 'cancelRun').mockResolvedValue(undefined);
    await get().cancelLaneRun('run-1');
    expect(cancel).toHaveBeenCalledWith('run-1');
  });
});
