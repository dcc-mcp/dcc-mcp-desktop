import { beforeEach, expect, it } from 'vitest';
import type { EngineOptions } from '../api/engineOptions';
import { beginEngineDraftHandoff, confirmedChoice, engineOwner, nativeEngineMatch, nextEngineRequest, planFor, useEngineSelections } from './engineSelection';

const owner = engineOwner({ id: 'thread', agentId: 'artist', cuemeshSessionId: 'session' }, 'lead', 3);
const engine = { engine_id: 'codex' as const, fingerprint: 'adapter-v1', revision: 'session-v1',
  models: [{ value: 'code-1', label: 'Code 1' }], available: true };
const catalog: EngineOptions = { agent_id: 'artist', session_id: 'session', current_engine: 'claude-code',
  execution_required: false, engines: [engine] };

beforeEach(() => useEngineSelections.setState({ plans: new Map() }));

it('pins the chosen identity and excludes consent from other agents, drafts, sessions and connections', () => {
  const plan = confirmedChoice(owner, catalog, 'codex', 'code-1', 'recent')!;
  useEngineSelections.getState().select(plan);
  expect(planFor(owner)).toBe(plan);
  const request = nextEngineRequest(plan, owner, catalog);
  expect(request).toEqual({ engine_id: 'codex', agent_id: 'artist', session_id: 'session',
    revision: engine.revision, context: 'recent', confirmed: true });
  for (const patch of [{ agentId: 'lead' }, { threadId: 'new' }, { connection: 4 }, { sessionId: 's2' }]) {
    const next = { ...owner, ...patch };
    expect(planFor(next)).toBeUndefined();
    expect(nextEngineRequest(plan, next, catalog)).toBeNull();
  }
  const replaced = { ...plan, context: 'none' as const };
  useEngineSelections.getState().select(replaced);
  expect(useEngineSelections.getState().replace(plan)).toBe(false);
  expect(planFor(owner)).toBe(replaced);
  expect(useEngineSelections.getState().replace(replaced)).toBe(true);
  expect(planFor(owner)).toBeUndefined();
});

it('previews a draft without history and revalidates the exact adapter after materialization', () => {
  const draft = engineOwner({ id: 'draft-A', isDraft: true, agentId: 'artist', cuemeshSessionId: 'draft-A' }, 'lead', 3);
  const preview = { ...catalog, session_id: null, engines: [{ ...engine, revision: 'draft-preview' }] };
  expect(confirmedChoice(draft, preview, 'codex', 'code-1', 'recent')).toBeNull();
  const plan = confirmedChoice(draft, preview, 'codex', 'code-1', 'none')!;
  useEngineSelections.getState().select(plan);
  const bound = { ...owner, threadId: 'session' };
  expect(nextEngineRequest(plan, bound, catalog)).toBeNull();
  const complete = beginEngineDraftHandoff(draft)!;
  expect(complete({ id: 'session', agent_id: owner.agentId, status: 'open' }, owner.connection)).toBe(true);
  expect(complete({ id: 'second', agent_id: owner.agentId, status: 'open' }, owner.connection)).toBe(false);
  expect(nextEngineRequest(plan, bound, catalog)?.revision).toBe('session-v1');
  expect(nextEngineRequest(plan, owner, catalog)).toBeNull();
  expect(nextEngineRequest(plan, draft, preview)).toBeNull();
  for (const variant of [{ models: [] }, { available: false }, { revision: '' }, { fingerprint: 'new' }]) {
    expect(nextEngineRequest(plan, bound, { ...catalog, engines: [{ ...engine, ...variant }] })).toBeNull();
  }
  expect(nextEngineRequest(plan, bound, null)).toBeNull();
  expect(nextEngineRequest(plan, bound, { ...catalog, execution_required: true })).toBeNull();
  expect(nextEngineRequest(plan, bound, { ...catalog, engines: preview.engines })).toBeNull();
  expect(nextEngineRequest(plan, { ...bound, threadId: 'second', sessionId: 'second' },
    { ...catalog, session_id: 'second' })).toBeNull();
  expect(confirmedChoice(owner, { ...catalog, engines: [engine, engine] }, 'codex', 'code-1', 'none')).toBeNull();
  expect(confirmedChoice(owner, catalog, 'claude-code', 'code-1', 'none')).toBeNull();
});

it('does not widen history consent when a new catalog or another client arrives', () => {
  const plan = confirmedChoice(owner, catalog, 'codex', 'code-1', 'recent')!;
  const refreshed = { ...catalog, engines: [{ ...engine, revision: 'newer-history' }] };
  expect(nextEngineRequest(plan, owner, refreshed)?.revision).toBe('session-v1');
  const confirmed = { ...plan, context: 'none' as const, status: 'confirmed' as const };
  expect(nextEngineRequest(confirmed, owner, refreshed)).toBeNull();
  expect(nextEngineRequest(confirmed, owner, { ...refreshed, current_engine: 'codex' })).toBeNull();
  expect(nextEngineRequest(confirmed, owner, { ...refreshed, current_engine: 'codex', execution_required: true })?.revision).toBe('newer-history');
  for (const status of ['admitted', 'unverified'] as const) {
    expect(nextEngineRequest({ ...plan, status }, owner, catalog)).toBeNull();
  }
});

it('distinguishes a native model receipt from another run and from an HTTP admission', () => {
  const plan = confirmedChoice(owner, catalog, 'codex', 'code-1', 'none')!;
  const receipt = { run_id: 'r', session_id: 'session', agent_id: owner.agentId, revision: plan.revision,
    engine_id: 'codex', provider: 'codex-app-server', attempt: 1, model: 'code-1' };
  const event_type = 'prompt.options.accepted';
  expect(nativeEngineMatch(plan, 'r', { event_type, data: receipt })).toBe(true);
  expect(nativeEngineMatch(plan, 'different', { event_type, data: receipt })).toBeNull();
  expect(nativeEngineMatch(plan, 'r', { event_type: 'prompt.options.rejected', data: receipt })).toBe(false);
  expect(nativeEngineMatch(plan, 'r', { event_type, session_id: 'crossed', data: receipt })).toBe(false);
  for (const patch of [{ session_id: 'native' }, { provider: 'claude-cli' }, { attempt: 2 }, { attempt: '1' },
    { attempt: undefined }, { engine_id: '' }, { model: 'other' }, { agent_id: undefined }, { agent_id: 'crossed' },
    { revision: 'different' }, { revision: undefined }]) {
    expect(nativeEngineMatch(plan, 'r', { event_type, data: { ...receipt, ...patch } })).toBe(false);
  }
});

it('binds only an open create response captured by this draft, once', () => {
  const draft = { ...owner, threadId: 'draft:one', sessionId: null };
  const created = { id: 'session', agent_id: owner.agentId, status: 'open' };
  const bound = { ...owner, threadId: 'session' };
  const preview = { ...catalog, session_id: null, engines: [{ ...engine, revision: 'preview' }] };
  expect(beginEngineDraftHandoff(draft)).toBeUndefined();
  for (const change of [{ agent_id: 'other' }, { status: 'closed' }, { status: undefined }, { id: 'draft:one' },
    { id: 'personal_artist' }, { id: '' }, { external_id: 'native-id' }, { id: '../invalid' }]) {
    const plan = confirmedChoice(draft, preview, 'codex', 'code-1', 'none')!;
    useEngineSelections.getState().select(plan);
    const complete = beginEngineDraftHandoff(draft)!;
    expect(complete({ ...created, ...change }, draft.connection)).toBe(false);
    expect(complete(created, draft.connection)).toBe(false);
    expect(nextEngineRequest(plan, bound, catalog)).toBeNull();
    expect(useEngineSelections.getState().replace(plan, { ...plan, owner: bound })).toBe(false);
  }
  const plan = confirmedChoice(draft, preview, 'codex', 'code-1', 'none')!;
  useEngineSelections.getState().select(plan);
  expect(beginEngineDraftHandoff(draft)!(created, draft.connection + 1)).toBe(false);
  const next = { ...plan };
  useEngineSelections.getState().select(next);
  const complete = beginEngineDraftHandoff(draft)!;
  useEngineSelections.getState().select({ ...next });
  expect(complete(created, draft.connection)).toBe(false);
  expect(nextEngineRequest(next, bound, catalog)).toBeNull();
});

it('does not let a generic store replacement relocate or widen a selection', () => {
  const plan = confirmedChoice(owner, catalog, 'codex', 'code-1', 'none')!;
  const store = useEngineSelections.getState();
  store.select(plan);
  expect(store.replace(plan, { ...plan, owner: { ...owner, sessionId: 'other' } })).toBe(false);
  expect(store.replace(plan, { ...plan, context: 'recent' })).toBe(false);
  expect(store.replace(plan, { ...plan, model: 'other' })).toBe(false);
  expect(planFor(owner)).toBe(plan);
});
