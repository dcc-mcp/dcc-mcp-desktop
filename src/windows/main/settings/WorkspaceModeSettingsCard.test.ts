import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveEffectiveLayoutConfig, WORKSPACE_MODE_LIST, type WorkspaceLayoutConfig } from '../../../config/workspaceModes';
import i18n from '../../../i18n';
import { WorkspaceModeSettingsCard } from './WorkspaceModeSettingsCard';

const store = vi.hoisted(() => ({
  workspaceMode: 'muse' as const, layoutOverrides: { sidebarWidthPx: 264 },
  setWorkspaceMode: vi.fn(), updateLayoutOverride: vi.fn(), resetLayoutOverrides: vi.fn(),
}));
vi.mock('../../../stores/useWorkbenchStore', () => ({ useWorkbenchStore: () => store }));

let view: ReactTestRenderer;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  act(() => { view = create(createElement(WorkspaceModeSettingsCard)); });
});
afterEach(() => {
  act(() => view.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('workspace layout presets', () => {
  it('shows the two supported layouts without registry names, routes or competing products', () => {
    const grid = view.root.findByProps({ 'data-testid': 'workspace-mode-choices' });
    const cards = grid.findAllByType('button');
    expect(cards.map(card => card.props['data-mode-card'])).toEqual(['muse', 'studio']);
    expect(cards.map(card => card.props['aria-pressed'])).toEqual([true, false]);
    expect(cards.map(card => card.props['aria-label'])).toEqual([
      i18n.t('workspaceLayout.personal'), i18n.t('workspaceLayout.studio'),
    ]);
    expect(JSON.stringify(view.toJSON())).not.toMatch(/CueMesh|\/api\/|Grok|Orca|Magpie|Multi-Thread|\/persistent|md:grid-cols-3/i);
    expect(grid.findAllByType('code')).toHaveLength(0);
    for (const [index, card] of cards.entries()) {
      act(() => card.props.onClick());
      expect(store.setWorkspaceMode).toHaveBeenLastCalledWith(WORKSPACE_MODE_LIST[index].id, { applyDefaults: true });
    }
  });

  it('fits equal cards to the space inside settings and collapses unused tracks', () => {
    const css = parse(readFileSync('src/windows/main/settings/WorkspaceModeSettingsCard.css', 'utf8'));
    const columns: string[] = [];
    css.walkRules('.dcc-workspace-mode-choices', rule => {
      rule.walkDecls('grid-template-columns', decl => { columns.push(decl.value); });
    });
    expect(columns).toEqual(['repeat(auto-fit, minmax(min(100%, 14rem), 1fr))']);
    expect(css.toString()).not.toMatch(/#[0-9a-f]{3,8}\b|@media\s*\(min-width/i);
    expect(view.root.findByProps({ 'data-testid': 'workspace-mode-choices' }).props.className)
      .toContain('dcc-workspace-mode-choices');
  });

  it('retains all independent layout switches, width choices and reset', () => {
    const layout = resolveEffectiveLayoutConfig(store.workspaceMode, store.layoutOverrides);
    const switches = view.root.findAllByProps({ role: 'switch' });
    const keys = Object.keys(layout).filter(key => typeof layout[key as keyof WorkspaceLayoutConfig] === 'boolean');
    expect(switches.map(toggle => toggle.props['data-layout-key']).sort()).toEqual(keys.sort());
    for (const toggle of switches) {
      const key = toggle.props['data-layout-key'] as keyof WorkspaceLayoutConfig;
      expect(toggle.props['aria-checked']).toBe(layout[key]);
      act(() => toggle.props.onClick());
      expect(store.updateLayoutOverride).toHaveBeenLastCalledWith({ [key]: !layout[key] });
    }
    for (const width of [240, 248, 264, 288]) {
      const button = view.root.findByProps({ 'data-sidebar-width': width });
      expect(button.props['aria-pressed']).toBe(width === 264);
      act(() => button.props.onClick());
      expect(store.updateLayoutOverride).toHaveBeenLastCalledWith({ sidebarWidthPx: width });
    }
    act(() => view.root.findByProps({ 'data-testid': 'workspace-layout-reset' }).props.onClick());
    expect(store.resetLayoutOverrides).toHaveBeenCalledOnce();
    expect(store.setWorkspaceMode).not.toHaveBeenCalled();
  });
});
