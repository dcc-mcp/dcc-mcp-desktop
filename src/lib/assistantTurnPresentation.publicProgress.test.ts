import { describe, expect, it } from 'vitest';
import { resolveAssistantTurnPresentation } from './assistantTurnPresentation';
import { publicProgressStep } from './publicProgress';

const progress = publicProgressStep({
  event_type: 'prompt.progress', session_id: 'session-a', seq: 4,
  data: { run_id: 'run-a', attempt: 1, visibility: 'public', summary: 'Preparing the scene' },
} as never, { sessionId: 'session-a', runId: 'run-a', attempt: 1 })!;

const turn = {
  id: 'turn-a', runId: 'run-a', agentId: 'agent-a', userText: 'Inspect the scene',
  fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], thoughtText: '', thoughtDurationSec: '0',
  steps: [progress], steeredNotes: [], replyMarkdown: '', streaming: true, timestamp: '10:00',
};

describe('public progress presentation', () => {
  it('shows verified progress in visible modes while hidden mode remains private', () => {
    expect(resolveAssistantTurnPresentation({
      turn, appearanceState: 'thinking', reasoningDisplayMode: 'minimal',
    })).toMatchObject({ hasVisibleTrace: true, showTrace: true });
    expect(resolveAssistantTurnPresentation({
      turn, appearanceState: 'thinking', reasoningDisplayMode: 'hidden',
    })).toMatchObject({ hasVisibleTrace: false, showTrace: false, showTypingIndicator: true });
  });
});
