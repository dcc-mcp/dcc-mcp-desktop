import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { ChecklistProgressRing, SettingsChecklistPage, SidebarOnboardingChecklistCard } from './OnboardingChecklistCard';

vi.mock('../../lib/guidanceActions', () => ({ executeGuidanceAction: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const initial = useGuidanceStore.getState();
let view: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useGuidanceStore.setState({
    checklistHiddenInSidebar: false, checklistExpandedInSidebar: true, resumeStep: 2,
    checklistFlags: { ...initial.checklistFlags, choseAssistant: true },
  });
});
afterEach(() => {
  act(() => view?.unmount());
  useGuidanceStore.setState(initial, true);
  vi.unstubAllGlobals();
});

it('uses the shared ring for onboarding progress and handles an empty checklist', () => {
  act(() => { view = create(h(ChecklistProgressRing, { completed: 3, total: 4, size: 26 })); });
  const arcs = () => view!.root.findByProps({ 'data-ring-id': 'checklist' }).findAllByProps({ className: 'av-agent-usage-arc' });
  expect(view!.root.findByType('svg').props.width).toBe(26);
  expect(arcs()).toHaveLength(1);
  act(() => view!.update(h(ChecklistProgressRing, { completed: 0, total: 0 })));
  expect(arcs()).toHaveLength(0);
});

it('keeps the same progress when a hidden sidebar checklist is restored in settings', () => {
  act(() => { view = create(h('div', null, h(SidebarOnboardingChecklistCard), h(SettingsChecklistPage))); });
  const rings = () => view!.root.findAllByProps({ 'data-ring-id': 'checklist' });
  const milestones = () => view!.root.findAllByType(ChecklistProgressRing).map(item => item.props.completed);
  expect(rings()).toHaveLength(2);
  const [completed] = milestones();
  expect(completed).toBeGreaterThan(0);
  expect(milestones()).toEqual([completed, completed]);
  const sidebar = () => view!.root.findByProps({ 'data-testid': 'sidebar-onboarding-checklist' });
  act(() => sidebar().findByProps({ 'aria-expanded': true }).props.onClick());
  expect(sidebar().findByProps({ 'aria-expanded': false })).toBeTruthy();
  expect(milestones()).toEqual([completed, completed]);
  act(() => view!.root.findByProps({ 'data-testid': 'sidebar-checklist-hide' }).props.onClick());
  expect(rings()).toHaveLength(1);
  const restore = view!.root.findAllByType('button').find(button =>
    button.children.includes('guidance.checklist.restoreSidebar'));
  act(() => restore!.props.onClick());
  expect(milestones()).toEqual([completed, completed]);
  expect(rings()).toHaveLength(2);
});
