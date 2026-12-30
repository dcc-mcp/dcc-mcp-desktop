import { describe, expect, it } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { nextChoiceOwner, nextChoiceScope, nextChoices, watchChoiceBoundary } from './nextSessionChoice';
import { SessionChoice } from './sessionChoice';
import { useWorkbenchStore, type WorkbenchState } from './useWorkbenchStore';

function fixture() {
  const choice = new SessionChoice(7, 'local', 'remote', 'assistant');
  const before: WorkbenchState = {
    ...useWorkbenchStore.getInitialState(),
    activeAgentId: 'assistant', activeThreadId: 'local', cuemeshOnline: true,
    pendingModelWrite: 'assistant', modelCatalogRequestId: 7, composerText: 'unsent',
    threads: [{ id: 'local', cuemeshSessionId: 'remote', agentId: 'assistant', title: 'Chat',
      turns: [], running: false, updatedAt: '', eventCursor: 0 }],
  };
  const receipt = { ...before.modelCatalog, currentModel: 'confirmed' };
  const after = { ...before, pendingModelWrite: null, modelCatalog: receipt };
  return { choice, before, after, receipt };
}

describe('a direct submit during a native model write', () => {
  it('releases only the first intent after the exact receipt arrives', async () => {
    const { choice, before, after, receipt } = fixture();
    const send = () => choice.wait(before, () => after, () => true);
    const pending = send();
    expect(await send()).toBe(false);
    choice.finish(receipt);
    expect(await pending).toBe(true);
  });

  it.each([
    ['edit', { composerText: 'new' }], ['edit and revert', { composerRevision: { local: 3 } }],
    ['attachment change', { pendingImages: [] }], ['changed scope', { permissionMode: 'auto' }],
    ['new owner', { activeAgentId: 'other' }], ['new request', { modelCatalogRequestId: 9 }],
    ['disconnected', { cuemeshOnline: false }], ['new call', { composerVoiceMeta: {} }],
    ['approval', { pendingApprovalsBySession: { remote: [{}] } }], ['navigation', { activeThreadId: null }],
    ['unrelated receipt', { modelCatalog: {} }], ['different view', { railView: 'settings' }],
  ] as const)('never submits after %s', async (_, changes) => {
    const { choice, before, after, receipt } = fixture();
    const pending = choice.wait(before, () => ({ ...after, ...changes }) as WorkbenchState, () => true);
    choice.finish(receipt);
    expect(await pending).toBe(false);
  });

  it.each(['denial', 'unconfirmed', 'stale'])('keeps a draft after %s', async reason => {
    const { choice, before, after, receipt } = fixture();
    let current = true;
    const pending = choice.wait(before, () => after, () => current);
    if (reason === 'stale') current = false;
    if (reason === 'unconfirmed') receipt.unconfirmed = true;
    choice.finish(reason === 'denial' ? undefined : receipt);
    expect(await pending).toBe(false);
    expect(before.composerText).toBe('unsent');
  });
});

describe('next-turn choice owner during approval', () => {
  it('keeps the staged choice owner readable and cancellable when an approval or review arrives', () => {
    const scope = { agentId: 'assistant', sessionId: 'remote', connectionRevision: cuemeshClient.getConnectionRevision() };
    const release = watchChoiceBoundary(scope, 'run-1');
    const state: WorkbenchState = {
      ...useWorkbenchStore.getInitialState(),
      activeAgentId: 'assistant', activeThreadId: 'local', cuemeshOnline: true,
      threads: [{ id: 'local', cuemeshSessionId: 'remote', agentId: 'assistant', title: 'Chat',
        turns: [], running: true, activeRunId: 'run-1', updatedAt: '', eventCursor: 0 }],
      pendingApprovalsBySession: { remote: [{ id: 'approval-1' } as never] },
    };
    try {
      const staged = nextChoices.stage(scope, 'run-1', 'model', 'opus', 'sonnet', null);
      expect(nextChoiceScope(state)).toBeUndefined();
      const owner = nextChoiceOwner(state);
      expect(owner).toMatchObject({ ...scope, runId: 'run-1' });
      expect(nextChoices.cancel(owner!, staged.id)).toBe(true);
      expect(nextChoices.get(scope)).toBeUndefined();
    } finally {
      release();
    }
  });
});
