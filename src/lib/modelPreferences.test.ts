import { beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import {
  loadModelPreference,
  resolvePreferenceValues,
  saveModelPreference,
} from './modelPreferences';
import type { SessionModelCatalog } from '../types/workbench';

const scope = {
  agentId: 'claude-lead',
  backend: 'claude-code',
  sessionId: 'ses_1',
  userId: 'local',
  endpoint: 'http://127.0.0.1:7474',
};

const catalog: SessionModelCatalog = {
  source: 'acp_options',
  models: [
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'hy-eval/hy4-flash', label: 'HY4 Flash' },
  ],
  currentModel: 'sonnet',
  efforts: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
  currentEffort: 'medium',
  tiers: ['standard', 'fast'],
  currentTier: 'standard',
};

const store = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
  removeItem: (key: string) => { store.delete(key); },
};

beforeEach(() => {
  store.clear();
  vi.stubGlobal('window', { localStorage: localStorageStub });
});

describe('model preferences', () => {
  it('round-trips model, effort, and tier for one scoped session', () => {
    saveModelPreference(scope, {
      model: 'hy-eval/hy4-flash',
      effort: 'high',
      tier: 'fast',
    });
    expect(loadModelPreference(scope)).toMatchObject({
      model: 'hy-eval/hy4-flash',
      effort: 'high',
      tier: 'fast',
    });
    expect(resolvePreferenceValues(loadModelPreference(scope), catalog)).toEqual({
      model: 'hy-eval/hy4-flash',
      effort: 'high',
      tier: 'fast',
    });
  });

  it('keeps different agents, backends, and sessions isolated', () => {
    saveModelPreference(scope, { model: 'sonnet', effort: 'medium' });
    saveModelPreference({ ...scope, agentId: 'codex-lead' }, { model: 'gpt-5' });
    saveModelPreference({ ...scope, backend: 'codex' }, { model: 'gpt-6' });
    saveModelPreference({ ...scope, sessionId: 'ses_2' }, { model: 'haiku' });
    saveModelPreference({ ...scope, userId: 'isolated' }, { model: 'private' });
    expect(loadModelPreference(scope)?.model).toBe('sonnet');
    expect(loadModelPreference({ ...scope, agentId: 'codex-lead' })?.model).toBe('gpt-5');
    expect(loadModelPreference({ ...scope, backend: 'codex' })?.model).toBe('gpt-6');
    expect(loadModelPreference({ ...scope, sessionId: 'ses_2' })?.model).toBe('haiku');
    expect(loadModelPreference({ ...scope, userId: 'isolated' })?.model).toBe('private');
  });

  it('keeps an ACP override local to the named session without replacing the ordinary default', () => {
    const agent = { ...scope, sessionId: undefined };
    saveModelPreference(agent, { model: 'sonnet', effort: 'medium' });
    saveModelPreference(scope, { model: 'hy-eval/hy4-flash', effort: 'high' }, 'session');
    saveModelPreference(agent, { model: 'unnamed' }, 'session');
    expect(loadModelPreference(scope)).toMatchObject({ model: 'hy-eval/hy4-flash', effort: 'high' });
    expect(loadModelPreference({ ...scope, sessionId: 'new' })).toMatchObject({ model: 'sonnet', effort: 'medium' });
    expect(store.size).toBe(2);
  });

  it('keeps keys unambiguous across scope boundaries and literal dashes', () => {
    const base = { ...scope, sessionId: undefined };
    saveModelPreference({ ...base, backend: 'codex:', agentId: 'agent' }, { model: 'trailing-colon' });
    saveModelPreference({ ...base, backend: 'codex', agentId: ':agent' }, { model: 'leading-colon' });
    saveModelPreference({ ...base, agentId: '-', backend: undefined }, { model: 'literal-dash' });
    saveModelPreference({ ...base, agentId: undefined, backend: undefined }, { model: 'missing-agent' });
    expect(store.size).toBe(4);
    expect(loadModelPreference({ ...base, backend: 'codex:', agentId: 'agent' })?.model).toBe('trailing-colon');
    expect(loadModelPreference({ ...base, backend: 'codex', agentId: ':agent' })?.model).toBe('leading-colon');
    expect(loadModelPreference({ ...base, agentId: '-', backend: undefined })?.model).toBe('literal-dash');
    expect(loadModelPreference({ ...base, agentId: undefined, backend: undefined })?.model).toBe('missing-agent');
  });

  it('migrates old backend and session keys as read-only fallback', () => {
    store.set('dcc_selected_model_claude-code', 'hy-eval/hy4-flash');
    const migrated = loadModelPreference(scope);
    expect(migrated?.model).toBe('hy-eval/hy4-flash');
    saveModelPreference(scope, { model: 'sonnet', effort: 'low', tier: 'standard' });
    expect(store.get('dcc_selected_model_claude-code')).toBe('hy-eval/hy4-flash');
    expect(loadModelPreference(scope)?.model).toBe('sonnet');
  });

  it('falls back when a saved value is stale, malformed, or no longer valid', () => {
    saveModelPreference(scope, { model: 'retired-model', effort: 'extreme', tier: 'turbo' });
    expect(resolvePreferenceValues(loadModelPreference(scope), catalog)).toEqual({
      model: 'sonnet',
      effort: 'medium',
      tier: 'standard',
    });
    store.set('dcc_buddy_model_pref_v1::local::http://127.0.0.1:7474::claude-code::claude-lead::ses_1', '{');
    expect(loadModelPreference(scope)).toBeNull();
  });

});
