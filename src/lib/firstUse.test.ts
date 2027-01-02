import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { useFirstUseLessons } from './useFirstUseLessons';
import { executeGuidanceAction } from './guidanceActions';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { completedReply, FIRST_TASK_PROMPT_MARKER, firstTaskAdmission, wizardProgress } from './firstUse';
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

it('does not verify DCC work from an ordinary marked reply or old history', () => {
  const previous = useWorkbenchStore.getState();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const marked = {
    id: 'onboarding-reply', agentId: 'lead', userText: `${FIRST_TASK_PROMPT_MARKER} Inspect the scene`,
    replyMarkdown: 'No DCC connected. I can help you set it up.', streaming: false,
    fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], steps: [], steeredNotes: [],
    thoughtText: '', thoughtDurationSec: '', timestamp: '',
  };
  const thread = { id: 'historical', cuemeshSessionId: 'old-session', agentId: 'lead', title: 'Old',
    updatedAt: '2020-01-01T00:00:00Z', eventCursor: 0, running: false, turns: [marked] };
  useGuidanceStore.setState({ checklistFlags: { ...original.checklistFlags, verifiedFirstTask: false, completedReply: false } });
  useWorkbenchStore.setState({ threads: [thread], instances: [] });
  let view: ReturnType<typeof create> | undefined;
  function Observer() { useFirstUseLessons(); return null; }
  try {
    act(() => { view = create(createElement(Observer)); });
    expect(useGuidanceStore.getState().checklistFlags.completedReply).toBe(true);
    expect(useGuidanceStore.getState().checklistFlags.verifiedFirstTask).toBe(false);
    act(() => useWorkbenchStore.setState({ threads: [{ ...thread, title: 'Unrelated rename' }] }));
    expect(useGuidanceStore.getState().checklistFlags.verifiedFirstTask).toBe(false);
  } finally {
    act(() => view?.unmount());
    useWorkbenchStore.setState(previous, true);
  }
});

it('does not auto-send an introductory scene task using another ready provider', () => {
  const previous = useWorkbenchStore.getState();
  const send = vi.fn(async () => {});
  const rails = vi.fn();
  useWorkbenchStore.setState({
    preferredAssistantId: 'missing', activeAgentId: 'ready', threads: [], activeThreadId: null,
    instances: [], cuemeshOnline: true, sendPrompt: send, setRailView: rails,
    cuemeshAgents: [{ id: 'ready', name: 'Ready', available: true, can_chat: true }],
    cuemeshRuntimes: [{ agent_id: 'ready', entrypoints: { model: { available: true, configured: true, transport: 'model-api' } } }],
  } as unknown as Partial<typeof previous>);
  try {
    const prompt = `${FIRST_TASK_PROMPT_MARKER} Inspect a scene`;
    executeGuidanceAction({ type: 'prefill_prompt', send: true, prompt: { 'en-US': prompt, 'zh-CN': prompt, 'ja-JP': prompt } });
    expect(send).not.toHaveBeenCalled();
    executeGuidanceAction({ type: 'prefill_prompt', send: true, prompt: { 'en-US': 'Hello', 'zh-CN': 'Hello', 'ja-JP': 'Hello' } });
    expect(send).toHaveBeenCalledTimes(1);
  } finally { useWorkbenchStore.setState(previous, true); }
});
it('dispatches the first task only to the exact connected selection while retaining draft inputs', () => {
  const previous = useWorkbenchStore.getState();
  const send = vi.fn(async () => {});
  const prompt = FIRST_TASK_PROMPT_MARKER + ' Inspect a scene';
  const action = { type: 'prefill_prompt', send: true, prompt: { 'en-US': prompt, 'zh-CN': prompt, 'ja-JP': prompt } } as const;
  const target = { id: 'fixture-one', dccApp: 'maya', name: 'Scene fixture', hostPid: 42, online: true };
  useWorkbenchStore.setState({
    preferredAssistantId: 'ready', activeAgentId: 'ready', threads: [], activeThreadId: null,
    cuemeshOnline: true, sendPrompt: send, setRailView: vi.fn(),
    cuemeshAgents: [{ id: 'ready', name: 'Ready', available: true, can_chat: true }],
    cuemeshRuntimes: [{ agent_id: 'ready', entrypoints: { model: { available: true, configured: true, transport: 'model-api' } } }],
    activeBoundDccId: null, instances: [],
  } as unknown as Partial<typeof previous>);
  try {
    executeGuidanceAction(action);
    expect(send).not.toHaveBeenCalled();
    useWorkbenchStore.setState({ instances: [target, { ...target, id: 'fixture-two', hostPid: 43 }] } as unknown as Partial<typeof previous>);
    executeGuidanceAction(action);
    expect(send).not.toHaveBeenCalled();
    useWorkbenchStore.setState({ activeBoundDccId: target.id, activeDccBinding: { id: target.id, app: 'maya', pid: 99 } });
    executeGuidanceAction(action);
    expect(send).not.toHaveBeenCalled();
    useWorkbenchStore.setState({ activeDccBinding: undefined });
    expect(firstTaskAdmission(useWorkbenchStore.getState())).toMatchObject({ ready: true, intent: { target: { kind: 'instance', binding: { id: target.id, app: 'maya', pid: 42 } } } });
    executeGuidanceAction(action);
    expect(send).toHaveBeenCalledExactlyOnceWith(prompt, undefined, {
      preservePendingInputs: true, queuedDccRun: { refs: [], target: { kind: 'instance', binding: { id: target.id, app: 'maya', pid: 42, launchId: undefined } } },
    });
    expect(useGuidanceStore.getState().checklistFlags.verifiedFirstTask).not.toBe(true);
  } finally { useWorkbenchStore.setState(previous, true); }
});