import { firstUseTopics, wizardProgress, type FirstUseTopic } from '../lib/firstUse';
import type { CreativeGoalId } from '../lib/goalFirstOnboarding';
import { create } from 'zustand';
import { getBundledAppVersion, getShowcaseEntry, isSemverGreater } from '../services/showcaseRegistry';
import type {
  ChecklistFlags,
  EngineOpenMode,
  GuidanceSettingsTab,
  LaunchGuidanceDecision,
  OnboardingStatus,
  PersistedGuidanceState,
  ShowcaseAutoPolicy,
} from '../types/guidance';

const GUIDANCE_STORAGE_KEY = 'dcc_buddy_guidance_state_v1';

const DEFAULT_CHECKLIST_FLAGS: ChecklistFlags = {
  openedRightSplit: false,
  createdSpecialist: false,
  visitedComputerControl: false,
  viewedWhatsNew: false,
  startedMicroTour: false,
  installedOrchestration: false,
};

function defaultPersistedState(): PersistedGuidanceState {
  return {
    schemaVersion: 1,
    lastLaunchedVersion: null,
    tutorialsEnabled: true,
    seenTips: [],
    resumeStep: 1,
    onboardingStatus: 'pending',
    preferredOpenMode: 'chat',
    preferredDccStack: [],
    microTourCompleted: false,
    checklistHiddenInSidebar: false,
    checklistPinnedInSidebar: false,
    checklistFlags: { ...DEFAULT_CHECKLIST_FLAGS },
    botPromoDismissed: false,
    lastSeenShowcaseVersion: null,
    autoShowShowcasePolicy: 'major_minor',
    seenNewBadges: [],
    dismissedSkillBars: [],
    visitedSpaceIds: [],
  };
}

export function loadPersistedGuidanceState(): PersistedGuidanceState {
  if (typeof window === 'undefined') return defaultPersistedState();
  try {
    const raw = window.localStorage.getItem(GUIDANCE_STORAGE_KEY);
    if (!raw) return defaultPersistedState();
    const parsed = JSON.parse(raw) as Partial<PersistedGuidanceState>;
    return {
      ...defaultPersistedState(),
      ...parsed,
      tutorialsEnabled: parsed.tutorialsEnabled !== false,
      seenTips: firstUseTopics.filter(topic => Array.isArray(parsed.seenTips) && parsed.seenTips.includes(topic)),
      resumeStep: wizardProgress(parsed.resumeStep),
      schemaVersion: 1,
      checklistFlags: {
        ...DEFAULT_CHECKLIST_FLAGS,
        ...(parsed.checklistFlags ?? {}),
      },
      preferredDccStack: Array.isArray(parsed.preferredDccStack) ? parsed.preferredDccStack : [],
      seenNewBadges: Array.isArray(parsed.seenNewBadges) ? parsed.seenNewBadges : [],
      dismissedSkillBars: Array.isArray(parsed.dismissedSkillBars) ? parsed.dismissedSkillBars : [],
      visitedSpaceIds: Array.isArray(parsed.visitedSpaceIds) ? parsed.visitedSpaceIds : [],
    };
  } catch {
    return defaultPersistedState();
  }
}

function savePersistedGuidanceState(state: PersistedGuidanceState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUIDANCE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors.
  }
}

/**
 * Pure launch arbitrator deciding which single guidance surface (if any) should appear
 * on desktop boot. Guarantees zero double-modals and skips embedded/mobile/headless surfaces.
 */
export function resolveLaunchGuidance(params: {
  persisted: PersistedGuidanceState;
  currentVersion: string;
  isEmbeddedDcc: boolean;
  isMobileWeb: boolean;
  isTauriDesktop: boolean;
  updateModalOpen?: boolean;
}): LaunchGuidanceDecision {
  const {
    persisted,
    currentVersion,
    isEmbeddedDcc,
    isMobileWeb,
    isTauriDesktop,
    updateModalOpen = false,
  } = params;

  if (isEmbeddedDcc || isMobileWeb || updateModalOpen) {
    return { action: 'none' };
  }

  // Only auto-open the first-run setup wizard in the native Tauri desktop shell so
  // automated headless web previews and CDP UI audits stay unobstructed by default.
  if (
    isTauriDesktop && persisted.tutorialsEnabled !== false &&
    persisted.lastLaunchedVersion === null &&
    persisted.onboardingStatus === 'pending'
  ) {
    return { action: 'open_wizard', version: currentVersion };
  }

  // Returning upgrade check (no legacy state migration; direct semver comparison).
  if (
    persisted.lastLaunchedVersion !== null &&
    isSemverGreater(currentVersion, persisted.lastLaunchedVersion) &&
    persisted.lastSeenShowcaseVersion !== currentVersion
  ) {
    const entry = getShowcaseEntry(currentVersion);
    const manifest = entry?.showcase;
    const allowsAuto =
      persisted.autoShowShowcasePolicy === 'major_minor'
        ? manifest?.importance === 'major' || manifest?.importance === 'minor'
        : persisted.autoShowShowcasePolicy === 'major_only'
          ? manifest?.importance === 'major'
          : false;

    if (manifest?.autoShowModalOnUpgrade && allowsAuto) {
      return { action: 'open_whats_new', version: currentVersion };
    }
    return { action: 'show_whats_new_pill', version: currentVersion };
  }

  return { action: 'none' };
}

export interface GuidanceStoreState extends PersistedGuidanceState {
  wizardOpen: boolean;
  wizardStep: number;
  creativeGoal: CreativeGoalId;
  setCreativeGoal: (goal: CreativeGoalId) => void;
  microTourOpen: boolean;
  microTourStep: number;
  checklistExpandedInSidebar: boolean;
  whatsNewOpen: boolean;
  whatsNewVersion: string;
  requestedSettingsTab: GuidanceSettingsTab | null;
  launchEvaluated: boolean;

  evaluateLaunchGuidance: (ctx: {
    isEmbeddedDcc: boolean;
    isMobileWeb: boolean;
    isTauriDesktop: boolean;
    updateModalOpen?: boolean;
  }) => LaunchGuidanceDecision;

  setTutorialsEnabled: (enabled: boolean) => void;
  takeTip: (topic: FirstUseTopic) => boolean;
  replayTips: () => void;
  openWizard: (step?: number) => void;
  closeWizard: (outcome?: OnboardingStatus) => void;
  setWizardStep: (step: number) => void;
  setPreferredOpenMode: (mode: EngineOpenMode) => void;
  togglePreferredDcc: (dccId: string) => void;

  startMicroTour: (step?: number) => void;
  setMicroTourStep: (step: number) => void;
  closeMicroTour: (completed?: boolean) => void;

  setChecklistHiddenInSidebar: (hidden: boolean) => void;
  setChecklistExpandedInSidebar: (expanded: boolean) => void;
  markChecklistFlag: (flag: keyof ChecklistFlags) => void;
  dismissBotPromo: () => void;

  openWhatsNew: (version?: string) => void;
  closeWhatsNew: () => void;
  setWhatsNewVersion: (version: string) => void;
  setAutoShowShowcasePolicy: (policy: ShowcaseAutoPolicy) => void;
  markBadgeSeen: (badgeId: string) => void;
  dismissSkillBar: (barId: string) => void;
  enterSpace: (spaceId: string) => boolean;

  requestSettingsTab: (tab: GuidanceSettingsTab | null) => void;
  resetGuidanceForReplay: () => void;
}

const initialPersisted = loadPersistedGuidanceState();

function extractPersisted(s: GuidanceStoreState): PersistedGuidanceState {
  return {
    schemaVersion: 1,
    lastLaunchedVersion: s.lastLaunchedVersion,
    tutorialsEnabled: s.tutorialsEnabled,
    resumeStep: s.resumeStep,
    seenTips: s.seenTips,
    onboardingStatus: s.onboardingStatus,
    preferredOpenMode: s.preferredOpenMode,
    preferredDccStack: s.preferredDccStack,
    microTourCompleted: s.microTourCompleted,
    checklistHiddenInSidebar: s.checklistHiddenInSidebar,
    checklistPinnedInSidebar: s.checklistPinnedInSidebar ?? false,
    checklistFlags: s.checklistFlags,
    botPromoDismissed: s.botPromoDismissed,
    lastSeenShowcaseVersion: s.lastSeenShowcaseVersion,
    autoShowShowcasePolicy: s.autoShowShowcasePolicy,
    seenNewBadges: s.seenNewBadges,
    dismissedSkillBars: s.dismissedSkillBars,
    visitedSpaceIds: s.visitedSpaceIds,
  };
}

export const useGuidanceStore = create<GuidanceStoreState>((set, get) => {
  const persistPatch = (patch: Partial<GuidanceStoreState>) => {
    set(patch);
    savePersistedGuidanceState(extractPersisted(get()));
  };

  return {
    ...initialPersisted,
    wizardOpen: false,
    wizardStep: 1,
    creativeGoal: 'inspect',
    setCreativeGoal: (creativeGoal) => set({ creativeGoal }),
    microTourOpen: false,
    microTourStep: 1,
    checklistExpandedInSidebar: false,
    whatsNewOpen: false,
    whatsNewVersion: getBundledAppVersion(),
    requestedSettingsTab: null,
    launchEvaluated: false,

    evaluateLaunchGuidance: (ctx) => {
      if (get().launchEvaluated) return { action: 'none' };
      const currentVersion = getBundledAppVersion();
      const decision = resolveLaunchGuidance({
        persisted: extractPersisted(get()),
        currentVersion,
        ...ctx,
      });

      const patch: Partial<GuidanceStoreState> = {
        launchEvaluated: true,
        lastLaunchedVersion: currentVersion,
      };
      if (decision.action === 'open_wizard') {
        patch.wizardOpen = true;
        patch.wizardStep = 1;
        // Fresh users completing first-run wizard should not immediately face a second What's New modal.
        patch.lastSeenShowcaseVersion = currentVersion;
      } else if (decision.action === 'open_whats_new') {
        patch.whatsNewOpen = true;
        patch.whatsNewVersion = decision.version ?? currentVersion;
      }
      persistPatch(patch);
      return decision;
    },

    setTutorialsEnabled: (enabled) => persistPatch({ tutorialsEnabled: enabled }),
    takeTip: (topic) => {
      const state = get();
      if (state.tutorialsEnabled === false || state.wizardOpen || state.microTourOpen ||
          state.whatsNewOpen || state.seenTips?.includes(topic)) return false;
      persistPatch({ seenTips: [...(state.seenTips ?? []), topic] });
      return true;
    },
    replayTips: () => persistPatch({ tutorialsEnabled: true, seenTips: [] }),
    openWizard: (step = get().resumeStep ?? 1) =>
      persistPatch({
        resumeStep: wizardProgress(step),
        wizardOpen: true,
        wizardStep: wizardProgress(step),
        whatsNewOpen: false,
        microTourOpen: false,
      }),

    closeWizard: (outcome) => {
      const currentVersion = getBundledAppVersion();
      const nextStatus = outcome ?? (get().onboardingStatus === 'pending' ? 'skipped' : get().onboardingStatus);
      persistPatch({
        wizardOpen: false,
        onboardingStatus: get().onboardingStatus === 'completed' ? 'completed' : nextStatus,
        resumeStep: nextStatus === 'completed' ? 1 : get().wizardStep,
        lastSeenShowcaseVersion: get().lastSeenShowcaseVersion ?? currentVersion,
      });
    },

    setWizardStep: (step) => persistPatch({ wizardStep: wizardProgress(step), resumeStep: wizardProgress(step) }),

    setPreferredOpenMode: (mode) => persistPatch({ preferredOpenMode: mode }),

    togglePreferredDcc: (dccId) => {
      const cur = get().preferredDccStack;
      const next = cur.includes(dccId) ? cur.filter((id) => id !== dccId) : [...cur, dccId];
      persistPatch({ preferredDccStack: next });
    },

    startMicroTour: (step = 1) =>
      persistPatch({
        wizardOpen: false,
        whatsNewOpen: false,
        microTourOpen: true,
        microTourStep: Math.max(1, Math.min(3, step)),
        checklistFlags: { ...get().checklistFlags, startedMicroTour: true },
      }),

    setMicroTourStep: (step) => set({ microTourStep: Math.max(1, Math.min(3, step)) }),

    closeMicroTour: (completed = true) =>
      persistPatch({
        microTourOpen: false,
        microTourCompleted: completed ? true : get().microTourCompleted,
      }),

    setChecklistHiddenInSidebar: (hidden) =>
      persistPatch({
        checklistHiddenInSidebar: hidden,
        checklistPinnedInSidebar: !hidden,
      }),

    setChecklistExpandedInSidebar: (expanded) => set({ checklistExpandedInSidebar: expanded }),

    markChecklistFlag: (flag) => {
      if (get().checklistFlags[flag]) return;
      persistPatch({
        checklistFlags: { ...get().checklistFlags, [flag]: true },
      });
    },

    dismissBotPromo: () => persistPatch({ botPromoDismissed: true }),

    openWhatsNew: (version) => {
      const target = version || getBundledAppVersion();
      persistPatch({
        whatsNewOpen: true,
        whatsNewVersion: target,
        wizardOpen: false,
        microTourOpen: false,
        lastSeenShowcaseVersion: target,
        checklistFlags: { ...get().checklistFlags, viewedWhatsNew: true },
      });
    },

    closeWhatsNew: () => {
      const target = get().whatsNewVersion || getBundledAppVersion();
      persistPatch({
        whatsNewOpen: false,
        lastSeenShowcaseVersion: target,
      });
    },

    setWhatsNewVersion: (version) => set({ whatsNewVersion: version }),

    setAutoShowShowcasePolicy: (policy) => persistPatch({ autoShowShowcasePolicy: policy }),

    markBadgeSeen: (badgeId) => {
      if (get().seenNewBadges.includes(badgeId)) return;
      persistPatch({ seenNewBadges: [...get().seenNewBadges, badgeId] });
    },

    dismissSkillBar: (barId) => {
      if (get().dismissedSkillBars.includes(barId)) return;
      persistPatch({ dismissedSkillBars: [...get().dismissedSkillBars, barId] });
    },

    enterSpace: (spaceId) => {
      const key = spaceId.trim();
      if (!key) return false;
      const state = get();
      if (state.visitedSpaceIds.includes(key)) return false;
      // Avoid double-modals: defer opening the space micro-tour while another modal is visible.
      if (state.wizardOpen || state.whatsNewOpen || state.microTourOpen) return false;
      const nextVisited = [...state.visitedSpaceIds, key].slice(-80);
      // Respect tutorial opt-out and completed micro-tour flags without re-opening.
      if (state.tutorialsEnabled === false || state.microTourCompleted) {
        persistPatch({ visitedSpaceIds: nextVisited });
        return false;
      }
      persistPatch({
        visitedSpaceIds: nextVisited,
        microTourOpen: true,
        microTourStep: 1,
        checklistFlags: { ...state.checklistFlags, startedMicroTour: true },
      });
      return true;
    },

    requestSettingsTab: (tab) => set({ requestedSettingsTab: tab }),

    resetGuidanceForReplay: () => {
      const fresh = defaultPersistedState();
      savePersistedGuidanceState(fresh);
      set({
        ...fresh,
        wizardOpen: true,
        wizardStep: 1,
        creativeGoal: 'inspect',
        microTourOpen: false,
        whatsNewOpen: false,
      });
    },
  };
});
