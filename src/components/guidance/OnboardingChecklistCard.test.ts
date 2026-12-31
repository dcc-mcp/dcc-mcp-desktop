import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../locales/en-US.json';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { SidebarOnboardingChecklistCard } from './OnboardingChecklistCard';

const language = createInstance();
const initial = useGuidanceStore.getState();
let view: ReturnType<typeof create> | undefined;

function mount() {
  act(() => {
    view = create(h(I18nextProvider, { i18n: language }, h(SidebarOnboardingChecklistCard)));
  });
  return view!;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    localStorage: { getItem: () => null, setItem: vi.fn() },
  });
  await language.init({
    lng: 'en-US',
    resources: { 'en-US': { translation: en } },
    interpolation: { escapeValue: false },
  });
  useGuidanceStore.setState({
    ...initial,
    onboardingStatus: 'skipped',
    checklistHiddenInSidebar: false,
    checklistPinnedInSidebar: false,
    checklistExpandedInSidebar: false,
    microTourCompleted: false,
  });
});

afterEach(() => {
  act(() => {
    view?.unmount();
  });
  view = undefined;
  useGuidanceStore.setState(initial, true);
  vi.unstubAllGlobals();
});

describe('SidebarOnboardingChecklistCard', () => {
  it('stays hidden after skipping onboarding unless explicitly restored', () => {
    const rendered = mount();
    expect(rendered.toJSON()).toBeNull();
  });

  it('shows when explicitly pinned in sidebar after skipping onboarding and hides again on click', () => {
    useGuidanceStore.setState({ checklistPinnedInSidebar: true });
    const rendered = mount();
    const card = rendered.root.findByProps({ 'data-testid': 'sidebar-onboarding-checklist' });
    expect(card).toBeTruthy();

    act(() => {
      rendered.root.findByProps({ 'data-testid': 'sidebar-checklist-hide' }).props.onClick();
    });

    expect(useGuidanceStore.getState().checklistHiddenInSidebar).toBe(true);
    expect(useGuidanceStore.getState().checklistPinnedInSidebar).toBe(false);
    expect(rendered.toJSON()).toBeNull();
  });

  it('stays hidden when explicitly hidden even if pinned flag is stale', () => {
    useGuidanceStore.setState({ checklistHiddenInSidebar: true, checklistPinnedInSidebar: true });
    const rendered = mount();
    expect(rendered.toJSON()).toBeNull();
  });
});
