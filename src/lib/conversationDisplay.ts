import { conversationDisplayModes, type ReasoningDisplayMode } from '../types/ecosystem';

export function isConversationDisplay(value: unknown): value is ReasoningDisplayMode {
  return conversationDisplayModes.some(mode => mode === value);
}

export const conversationActions = ['inspect_conversation', 'set_conversation_display'] as const;

export function isConversationAction(value: string): value is (typeof conversationActions)[number] {
  return conversationActions.some(action => action === value);
}

export function conversationDisplayRequest(action: string, params: unknown) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
  const keys = Object.keys(params);
  if (action === 'inspect_conversation') return keys.length ? null : { kind: 'read' } as const;
  if (action !== 'set_conversation_display' || keys.length !== 2 ||
      !keys.includes('display') || !keys.includes('expected_display')) return null;
  const { display, expected_display } = params as Record<string, unknown>;
  return isConversationDisplay(display) && isConversationDisplay(expected_display)
    ? { kind: 'write', display, expected: expected_display } as const : null;
}

/** Inspect only the committed, mounted portion of the selected transcript.
 * Never include message text, titles, command arguments, or the settings preview. */
export function renderedConversation(sessionId: string | undefined, mode: ReasoningDisplayMode) {
  const panes = sessionId && typeof document !== 'undefined' && document.querySelectorAll
    ? [...document.querySelectorAll<HTMLElement>('main.dcc-chat-pane[data-conversation-display]')]
      .filter(pane => pane.dataset.sessionId === sessionId) : [];
  if (panes.length !== 1) {
    return { state: 'not_mounted' as const, turns: 0, traces: 0, groups: 0, expanded: 0, summaries: 0 };
  }
  const [pane] = panes;
  const rows = (selector: string) => [...pane.querySelectorAll<HTMLElement>(selector)]
    .filter(node => node.closest('main.dcc-chat-pane') === pane);
  const traces = rows('[data-turn-id] .dcc-activity-trace');
  const groups = rows('[data-turn-id] [data-activity-kind]');
  const summaries = rows('[data-turn-id] :is(.dcc-trace-progress,[data-testid="last-progress-summary"])').length;
  const matches = pane.dataset.conversationDisplay === mode && traces.every(node => node.dataset.displayMode === mode) &&
    (mode !== 'hidden' || !traces.length && !groups.length && !summaries) &&
    (mode !== 'steps_only' || !summaries);
  const history = pane.dataset.activityHistory;
  return {
    state: !matches ? 'mismatch' as const : history === 'pending' || history === 'unavailable' ? history : 'applied' as const,
    turns: rows('[data-turn-id]').length, traces: traces.length, summaries,
    groups: groups.length,
    expanded: groups.filter(node => node.querySelector('.av-agent-streaming-toggle[aria-expanded="true"]')).length,
  };
}
