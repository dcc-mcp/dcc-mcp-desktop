import { createElement as h } from 'react';
import { renderToStaticMarkup as ssr } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveCallSummaryCard } from '../windows/main/LiveCallBar';
import { resolveHangupOutcome, useLiveCallStore, type LiveCallHangupSummary } from './useLiveCallStore';

vi.mock('react-i18next', async (load) => ({
  ...(await load<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const initialState = useLiveCallStore.getState();

function makeSummary(outcome: LiveCallHangupSummary['outcome']): LiveCallHangupSummary {
  return {
    id: 'sum-1',
    callId: 'call-1',
    sessionId: 'ses-1',
    elapsedSec: 75,
    userTurns: 2,
    assistantTurns: 2,
    outcome,
    lastUserText: 'Check the scene',
    lastAssistantText: '已修复 error 并完成检查',
    createdAt: 1,
  };
}

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    localStorage: { getItem: () => null, setItem: vi.fn() },
  }));
});

afterEach(() => {
  useLiveCallStore.setState(initialState, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('live call hangup summary', () => {
  it('derives outcome from call phase without false positives on assistant prose', () => {
    expect(resolveHangupOutcome('error')).toBe('failed');
    expect(resolveHangupOutcome('connecting')).toBe('cancelled');
    expect(resolveHangupOutcome('live')).toBe('completed');
    expect(resolveHangupOutcome('thinking')).toBe('completed');
    expect(resolveHangupOutcome('ended')).toBe('completed');
  });

  it('keeps completed outcome when assistant text mentions fixing an error', async () => {
    useLiveCallStore.setState({
      phase: 'live',
      elapsedSec: 12,
      transcriptTurns: [
        { id: 'u1', role: 'user', text: '修复报错', timestamp: 1 },
        { id: 'a1', role: 'assistant', text: '已修复 error，现在构建正常。', timestamp: 2 },
      ],
    });
    await useLiveCallStore.getState().hangUp();
    expect(useLiveCallStore.getState().lastHangupSummary?.outcome).toBe('completed');
  });

  it('clears previous hangup summary when starting a new call', async () => {
    useLiveCallStore.setState({ lastHangupSummary: makeSummary('completed'), phase: 'idle' });
    const togglePromise = useLiveCallStore.getState().toggleCall();
    expect(useLiveCallStore.getState().lastHangupSummary).toBeNull();
    await useLiveCallStore.getState().hangUp();
    await togglePromise;
  });

  it('renders distinct headings and data-outcome for completed, cancelled, and failed cards', () => {
    const completed = ssr(h(LiveCallSummaryCard, { summary: makeSummary('completed'), onDismiss: () => undefined }));
    const cancelled = ssr(h(LiveCallSummaryCard, { summary: makeSummary('cancelled'), onDismiss: () => undefined }));
    const failed = ssr(h(LiveCallSummaryCard, { summary: makeSummary('failed'), onDismiss: () => undefined }));
    expect(completed).toContain('data-outcome="completed"');
    expect(completed).toContain('语音通话已结束');
    expect(cancelled).toContain('data-outcome="cancelled"');
    expect(cancelled).toContain('语音通话已取消');
    expect(failed).toContain('data-outcome="failed"');
    expect(failed).toContain('语音通话已结束，执行出现问题');
  });
});
