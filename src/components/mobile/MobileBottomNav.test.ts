import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { MobileBottomNav, type MobilePrimaryTab } from './MobileBottomNav';

describe('mobile tab and badge semantics', () => {
  it('announces the selected tab and the full count for each kind of badge', () => {
    const select = vi.fn();
    const nav = (activeTab: MobilePrimaryTab, onlineDccCount: number, artifactBadgeCount: number) =>
      createElement(MobileBottomNav, { activeTab, onlineDccCount, artifactBadgeCount, onSelect: select });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let view!: ReturnType<typeof create>;
    try {
      act(() => { view = create(nav('chat', 1, 123)); });
      const buttons = () => view.root.findAllByType('button');
      const selected = () => buttons().filter(button => button.props['aria-current'] === 'page');
      const labels = () => buttons().map(button => button.props['aria-label']);
      expect(selected()).toEqual([buttons()[0]]);
      expect(labels()[2]).toContain('123');
      expect(labels()[3]).toContain('1');
      expect(labels()[3]).not.toContain('123');
      expect(buttons()[2].findByProps({ 'data-dcc-slot': 'badge' }).children).toEqual(['99+']);
      act(() => { buttons()[3].props.onClick(); });
      expect(select).toHaveBeenCalledWith('workstation', undefined);
      act(() => { view.update(nav('workstation', 0, 0)); });
      expect(selected()).toEqual([buttons()[3]]);
      expect(view.root.findAllByProps({ 'data-dcc-slot': 'badge' })).toHaveLength(0);
      expect(labels()[3]).not.toContain('1');
    } finally {
      act(() => { view?.unmount(); });
      vi.unstubAllGlobals();
    }
  });
});
