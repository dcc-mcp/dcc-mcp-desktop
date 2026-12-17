import { describe, expect, it } from 'vitest';
import { buildRunOptions, hasRunOptions } from './runOptions';

const catalog = {
  currentModel: 'sonnet',
  currentEffort: 'high',
  currentTier: 'standard',
};

describe('buildRunOptions', () => {
  it('forwards the selected model, effort and tier', () => {
    expect(buildRunOptions({ modelCatalog: catalog })).toEqual({
      model: 'sonnet',
      effort: 'high',
      tier: 'standard',
    });
  });

  it('adds the permission mode even when the catalog is empty', () => {
    const options = buildRunOptions({
      modelCatalog: { currentModel: '', currentEffort: '', currentTier: '' },
      permissionMode: 'approval',
    });
    expect(options).toEqual({ permission_mode: 'approval' });
  });

  it('does not depend on how the catalog was discovered', () => {
    // Previously only `source === 'run_options'` sent anything, so a catalog
    // discovered through ACP options silently dropped the user's model choice.
    const acp = buildRunOptions({
      modelCatalog: { currentModel: 'gpt-5-codex', currentEffort: 'medium', currentTier: 'fast' },
      permissionMode: 'auto',
    });
    expect(acp.model).toBe('gpt-5-codex');
    expect(acp.permission_mode).toBe('auto');
  });

  it('trims whitespace and drops empty values', () => {
    expect(
      buildRunOptions({
        modelCatalog: { currentModel: '  sonnet  ', currentEffort: '   ', currentTier: '' },
      }),
    ).toEqual({ model: 'sonnet' });
  });

  it('forwards persistent mode only when enabled', () => {
    expect(
      buildRunOptions({
        modelCatalog: catalog,
        persistentMode: true,
      }),
    ).toEqual({
      model: 'sonnet',
      effort: 'high',
      tier: 'standard',
      persistent: true,
    });

    expect(
      buildRunOptions({
        modelCatalog: catalog,
        persistentMode: false,
      }),
    ).toEqual({
      model: 'sonnet',
      effort: 'high',
      tier: 'standard',
    });
  });

  it('reports whether there is anything to send', () => {
    expect(hasRunOptions({})).toBe(false);
    expect(hasRunOptions({ model: 'sonnet' })).toBe(true);
    expect(hasRunOptions({ persistent: true })).toBe(true);
  });
});
