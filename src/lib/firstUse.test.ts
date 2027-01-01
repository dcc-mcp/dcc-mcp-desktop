import { afterEach, describe, expect, it, vi } from 'vitest';
import { completedReply, wizardProgress } from './firstUse';
import { loadPersistedGuidanceState, useGuidanceStore } from '../stores/useGuidanceStore';

const original = useGuidanceStore.getState();
afterEach(() => {
  useGuidanceStore.setState(original, true);
  vi.unstubAllGlobals();
});

describe('first-use checklist and tips', () => {
  it('does not count a draft, a failure, a pending response or an empty reply', () => {
    const done = { userText: 'hello', replyMarkdown: 'reply', streaming: false };
    expect(completedReply(done)).toBe(true);
    expect(completedReply({ ...done, errorText: 'offline' })).toBe(false);
    expect(completedReply({ ...done, streaming: true })).toBe(false);
    expect(completedReply({ ...done, replyMarkdown: ' ' })).toBe(false);
    expect(completedReply({ ...done, kind: 'fresh-start' })).toBe(false);
    expect(completedReply({ ...done, userText: '' })).toBe(false);
    expect(completedReply({ ...done, interrupted: true })).toBe(false);
  });

  it('resumes a skipped setup, retains true milestones and does not nag after a reload', () => {
    const data = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    } });
    const store = useGuidanceStore.getState();
    const desktop = { isTauriDesktop: true, isEmbeddedDcc: false, isMobileWeb: false };
    expect(store.evaluateLaunchGuidance(desktop).action).toBe('open_wizard');
    store.setWizardStep(3);
    expect(store.takeTip('dcc')).toBe(false);
    store.closeWizard('skipped');
    store.markChecklistFlag('openedMagpie');
    expect(store.takeTip('magpie')).toBe(true);
    expect(store.takeTip('magpie')).toBe(false);
    store.setTutorialsEnabled(false);
    useGuidanceStore.setState({ ...original, ...loadPersistedGuidanceState() }, true);
    expect(store.evaluateLaunchGuidance(desktop).action).toBe('none');
    expect(store.takeTip('browser')).toBe(false);
    store.setTutorialsEnabled(true);
    expect(store.takeTip('magpie')).toBe(false);
    expect(store.takeTip('browser')).toBe(true);
    store.replayTips();
    expect(store.takeTip('magpie')).toBe(true);
    expect(useGuidanceStore.getState().checklistFlags.openedMagpie).toBe(true);
    store.openWizard();
    expect(useGuidanceStore.getState().wizardStep).toBe(3);
    store.closeWizard('completed');
    store.openWizard(1);
    store.closeWizard('skipped');
    expect(loadPersistedGuidanceState().onboardingStatus).toBe('completed');
  });

  it('keeps invalid saved steps inside the real four-step wizard', () => {
    expect(wizardProgress(3)).toBe(3);
    for (const value of [0, 9, 2.1, '3', null, NaN]) expect(wizardProgress(value)).toBe(1);
  });
});
