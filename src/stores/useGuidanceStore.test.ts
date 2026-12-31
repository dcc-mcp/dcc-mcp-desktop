import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveLaunchGuidance, useGuidanceStore } from './useGuidanceStore';
import type { PersistedGuidanceState } from '../types/guidance';

function baseState(overrides: Partial<PersistedGuidanceState> = {}): PersistedGuidanceState {
  return {
    schemaVersion: 1,
    lastLaunchedVersion: null,
    onboardingStatus: 'pending',
    preferredOpenMode: 'chat',
    preferredDccStack: [],
    microTourCompleted: false,
    checklistHiddenInSidebar: false,
    checklistFlags: {
      openedRightSplit: false,
      createdSpecialist: false,
      visitedComputerControl: false,
      viewedWhatsNew: false,
      startedMicroTour: false,
      installedOrchestration: false,
    },
    botPromoDismissed: false,
    lastSeenShowcaseVersion: null,
    autoShowShowcasePolicy: 'major_minor',
    seenNewBadges: [],
    dismissedSkillBars: [],
    visitedSpaceIds: [],
    ...overrides,
  };
}

describe('resolveLaunchGuidance', () => {
  it('opens first-run wizard on fresh Tauri desktop boot', () => {
    const decision = resolveLaunchGuidance({
      persisted: baseState(),
      currentVersion: '0.1.9',
      isEmbeddedDcc: false,
      isMobileWeb: false,
      isTauriDesktop: true,
    });
    expect(decision).toEqual({ action: 'open_wizard', version: '0.1.9' });
  });

  it('never pops wide onboarding modal inside AuroraView embedded DCC docks or mobile web', () => {
    expect(
      resolveLaunchGuidance({
        persisted: baseState(),
        currentVersion: '0.1.9',
        isEmbeddedDcc: true,
        isMobileWeb: false,
        isTauriDesktop: true,
      }),
    ).toEqual({ action: 'none' });

    expect(
      resolveLaunchGuidance({
        persisted: baseState(),
        currentVersion: '0.1.9',
        isEmbeddedDcc: false,
        isMobileWeb: true,
        isTauriDesktop: false,
      }),
    ).toEqual({ action: 'none' });
  });

  it('avoids double-modal collision when UpdateReleaseModal is already open', () => {
    const decision = resolveLaunchGuidance({
      persisted: baseState({
        lastLaunchedVersion: '0.1.4',
        onboardingStatus: 'completed',
      }),
      currentVersion: '0.1.9',
      isEmbeddedDcc: false,
      isMobileWeb: false,
      isTauriDesktop: true,
      updateModalOpen: true,
    });
    expect(decision).toEqual({ action: 'none' });
  });

  it('opens What’s New showcase on returning minor upgrade when unseen', () => {
    const decision = resolveLaunchGuidance({
      persisted: baseState({
        lastLaunchedVersion: '0.1.4',
        onboardingStatus: 'completed',
        lastSeenShowcaseVersion: '0.1.4',
      }),
      currentVersion: '0.1.9',
      isEmbeddedDcc: false,
      isMobileWeb: false,
      isTauriDesktop: true,
    });
    expect(decision).toEqual({ action: 'open_whats_new', version: '0.1.9' });
  });

  it('respects never auto-show showcase policy by falling back to quiet pill', () => {
    const decision = resolveLaunchGuidance({
      persisted: baseState({
        lastLaunchedVersion: '0.1.4',
        onboardingStatus: 'completed',
        autoShowShowcasePolicy: 'never',
      }),
      currentVersion: '0.1.9',
      isEmbeddedDcc: false,
      isMobileWeb: false,
      isTauriDesktop: true,
    });
    expect(decision).toEqual({ action: 'show_whats_new_pill', version: '0.1.9' });
  });

  it('returns none when current version showcase has already been seen', () => {
    const decision = resolveLaunchGuidance({
      persisted: baseState({
        lastLaunchedVersion: '0.1.9',
        onboardingStatus: 'completed',
        lastSeenShowcaseVersion: '0.1.9',
      }),
      currentVersion: '0.1.9',
      isEmbeddedDcc: false,
      isMobileWeb: false,
      isTauriDesktop: true,
    });
    expect(decision).toEqual({ action: 'none' });
  });
});

describe('enterSpace guards', () => {
  const initial = useGuidanceStore.getState();

  beforeEach(() => {
    vi.stubGlobal('window', {
      localStorage: { getItem: () => null, setItem: vi.fn() },
    });
    useGuidanceStore.setState({
      ...initial,
      tutorialsEnabled: true,
      microTourCompleted: false,
      wizardOpen: false,
      whatsNewOpen: false,
      microTourOpen: false,
      visitedSpaceIds: [],
    });
  });

  afterEach(() => {
    useGuidanceStore.setState(initial, true);
    vi.unstubAllGlobals();
  });

  it('opens micro-tour once for a newly visited space', () => {
    expect(useGuidanceStore.getState().enterSpace('muse:files')).toBe(true);
    expect(useGuidanceStore.getState().microTourOpen).toBe(true);
    expect(useGuidanceStore.getState().visitedSpaceIds).toEqual(['muse:files']);
    useGuidanceStore.setState({ microTourOpen: false });
    expect(useGuidanceStore.getState().enterSpace('muse:files')).toBe(false);
    expect(useGuidanceStore.getState().microTourOpen).toBe(false);
  });

  it('suppresses micro-tour when tutorials are disabled or tour is already completed', () => {
    useGuidanceStore.setState({ tutorialsEnabled: false });
    expect(useGuidanceStore.getState().enterSpace('bots:files')).toBe(false);
    expect(useGuidanceStore.getState().microTourOpen).toBe(false);
    expect(useGuidanceStore.getState().visitedSpaceIds).toEqual(['bots:files']);

    useGuidanceStore.setState({ tutorialsEnabled: true, microTourCompleted: true });
    expect(useGuidanceStore.getState().enterSpace('bots:home')).toBe(false);
    expect(useGuidanceStore.getState().microTourOpen).toBe(false);
    expect(useGuidanceStore.getState().visitedSpaceIds).toEqual(['bots:files', 'bots:home']);
  });

  it('defers space micro-tour while wizard, whats-new, or another micro-tour is open', () => {
    useGuidanceStore.setState({ wizardOpen: true });
    expect(useGuidanceStore.getState().enterSpace('muse:settings')).toBe(false);
    expect(useGuidanceStore.getState().microTourOpen).toBe(false);
    expect(useGuidanceStore.getState().visitedSpaceIds).toEqual([]);

    useGuidanceStore.setState({ wizardOpen: false, whatsNewOpen: true });
    expect(useGuidanceStore.getState().enterSpace('muse:settings')).toBe(false);
    expect(useGuidanceStore.getState().microTourOpen).toBe(false);
    expect(useGuidanceStore.getState().visitedSpaceIds).toEqual([]);

    useGuidanceStore.setState({ whatsNewOpen: false, microTourOpen: true });
    expect(useGuidanceStore.getState().enterSpace('muse:files')).toBe(false);
    expect(useGuidanceStore.getState().visitedSpaceIds).toEqual([]);
  });
});

describe('skipped onboarding', () => {
  const initial = useGuidanceStore.getState();

  beforeEach(() => {
    vi.stubGlobal('window', {
      localStorage: { getItem: () => null, setItem: vi.fn() },
    });
    useGuidanceStore.setState({
      ...initial,
      onboardingStatus: 'skipped',
      checklistHiddenInSidebar: false,
      checklistPinnedInSidebar: false,
    });
  });

  afterEach(() => {
    useGuidanceStore.setState(initial, true);
    vi.unstubAllGlobals();
  });

  it('keeps launch quiet after a skip while allowing Settings to reopen it', () => {
    expect(resolveLaunchGuidance({
      persisted: baseState({ onboardingStatus: 'skipped', lastLaunchedVersion: null }),
      currentVersion: '0.1.20', isEmbeddedDcc: false, isMobileWeb: false, isTauriDesktop: true,
    })).toEqual({ action: 'none' });
  });

  it('pins and unpins the sidebar checklist when toggling visibility', () => {
    const setItem = window.localStorage.setItem as ReturnType<typeof vi.fn>;
    useGuidanceStore.getState().setChecklistHiddenInSidebar(false);
    expect(useGuidanceStore.getState().checklistHiddenInSidebar).toBe(false);
    expect(useGuidanceStore.getState().checklistPinnedInSidebar).toBe(true);
    expect(setItem).toHaveBeenCalled();

    const savedShow = JSON.parse(String(setItem.mock.calls.at(-1)?.[1])) as PersistedGuidanceState;
    expect(savedShow.checklistHiddenInSidebar).toBe(false);
    expect(savedShow.checklistPinnedInSidebar).toBe(true);

    useGuidanceStore.getState().setChecklistHiddenInSidebar(true);
    expect(useGuidanceStore.getState().checklistHiddenInSidebar).toBe(true);
    expect(useGuidanceStore.getState().checklistPinnedInSidebar).toBe(false);

    const savedHide = JSON.parse(String(setItem.mock.calls.at(-1)?.[1])) as PersistedGuidanceState;
    expect(savedHide.checklistHiddenInSidebar).toBe(true);
    expect(savedHide.checklistPinnedInSidebar).toBe(false);
  });
});
