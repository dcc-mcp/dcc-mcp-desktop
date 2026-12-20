import { describe, expect, it } from 'vitest';
import { resolveLaunchGuidance } from './useGuidanceStore';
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
