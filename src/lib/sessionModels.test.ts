import { describe, expect, it } from 'vitest';
import { sessionModelCatalog, unavailableSessionModels, usesSessionModels } from './sessionModels';
import { buildRunOptions, resolveDispatchCatalog } from './runOptions';

const model = {
  id: 'model', category: 'model', currentValue: 'a',
  options: [{ name: 'Group', options: [{ value: 'a', name: 'First' }, { value: 'b', label: 'Second' }] }],
};
const level = {
  id: 'reasoning', category: 'thought_level', type: 'select', currentValue: 'slow',
  options: [{ value: 'quick' }, { value: 'slow' }, { value: 'unsupported', disabled: true }],
};
const runtime = { agent_id: 'agent', entrypoints: { acp: { protocol: 'acp', configured: true,
  controls: { model: 'session_options', effort: 'session_options' } } } };
const read = (configOptions: unknown[], identity = {}) =>
  sessionModelCatalog({ configOptions, ...identity }, 'chat', 'agent', runtime);

describe('session-owned model capabilities', () => {
  it('uses the provider protocol while keeping command line run options separate', () => {
    expect(usesSessionModels('agent', runtime)).toBe(true);
    for (const id of ['workbuddy', 'workbuddy-code', 'workbuddy-acp', 'codex', 'codebuddy']) {
      expect(usesSessionModels(id)).toBe(true);
    }
    for (const protocol of ['codex-app-server', 'acp', 'workbuddy-http-acp', 'claude-cli', 'pi-rpc']) {
      expect(usesSessionModels('custom', { agent_id: 'custom', entrypoints: { acp: { protocol } } }))
        .toBe(!['claude-cli', 'pi-rpc'].includes(protocol));
    }
    expect(usesSessionModels('codex', { agent_id: 'codex',
      entrypoints: { acp: { controls: { model: 'run_options' } } } })).toBe(false);
    expect(usesSessionModels('other')).toBe(false);
  });

  it('reads grouped options and drops old levels when the new model has none', () => {
    const first = read([model, level], { session_id: 'chat', agentId: 'agent' })!;
    expect(first).toMatchObject({
      models: [{ value: 'a', label: 'First' }, { value: 'b', label: 'Second' }],
      currentModel: 'a', currentEffort: 'slow', effortConfigId: 'reasoning',
      efforts: [{ value: 'quick', label: 'quick' }, { value: 'slow', label: 'slow' }],
    });
    const next = read([{ ...model, currentValue: 'b' }])!;
    expect(next).toMatchObject({ currentModel: 'b', currentEffort: '', efforts: [] });
    expect(next.effortConfigId).toBeUndefined();
    expect(resolveDispatchCatalog(first)).toBe(first);
    expect(buildRunOptions({ modelCatalog: first, permissionMode: 'approval' })).toEqual({ permission_mode: 'approval' });
    expect(resolveDispatchCatalog(unavailableSessionModels(), 'a')).toBeNull();
  });

  it('preserves read-only controls and excludes unusable choices', () => {
    const locked = read([{ ...model, readOnly: true }, { ...level, available: false }])!;
    expect(locked.modelReadOnly).toBe(true);
    expect(locked.effortReadOnly).toBe(true);
    const disabled = read([{ ...model, options: [{ value: 'a', disabled: true }] }])!;
    expect(disabled.models[0].disabled).toBe(true);
    expect(resolveDispatchCatalog(disabled, 'a')).toBeNull();
    const unsupported = { agent_id: 'agent', entrypoints: { acp: { controls: { model: 'session_options' } } } };
    expect(sessionModelCatalog({ configOptions: [model, level] }, 'chat', 'agent', unsupported)?.efforts).toEqual([]);
    expect(read([model, level, level])?.efforts).toEqual([]);
  });

  it('does not admit foreign, disabled, malformed or ambiguous receipts', () => {
    for (const claim of [{ sessionId: 'other' }, { session_id: 'other' }, { agentId: 'other' }, { agent_id: 'other' }]) {
      expect(read([model], claim)).toBeNull();
    }
    for (const service of [{ ...runtime, agent_id: 'other' }, { ...runtime, access_mode: 'disabled' },
      { ...runtime, entrypoints: { acp: { configured: false } } }]) {
      expect(sessionModelCatalog({ configOptions: [model] }, 'chat', 'agent', service)).toBeNull();
    }
    for (const row of [null, {}, { ...model, id: ' ' }, { ...model, currentValue: 'absent' },
      { ...model, type: 'boolean' }, { ...model, options: null },
      { ...model, options: [null, { value: 'a ' }, { value: '' }] },
      { ...model, options: [{ value: 'a' }, { value: 'a' }] }]) {
      expect(read([row])).toBeNull();
    }
    expect(read([model, { ...level, id: model.id }])).toBeNull();
    expect(read([model, model])).toBeNull();
    expect(sessionModelCatalog(null, 'chat', 'agent')).toBeNull();
  });
});
