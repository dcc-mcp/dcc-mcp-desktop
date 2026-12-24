import { projectActivityTraceContent } from '../components/chat/ActivityTraceDisclosure';
import type { ReasoningDisplayMode } from '../types/ecosystem';
import type { ChatTurn } from '../types/workbench';
import type { PersonaState } from '../vendor/conversation/Persona';
import { isBusyActivity } from './assistantExecution';

export interface AssistantTurnPresentationInput {
  turn: ChatTurn;
  appearanceState: PersonaState;
  outcome?: 'success' | 'failed';
  reasoningDisplayMode: ReasoningDisplayMode;
}

export interface AssistantTurnPresentation {
  phase: PersonaState;
  busy: boolean;
  hasVisibleTrace: boolean;
  hasAssistantBody: boolean;
  showStatusPill: boolean;
  showTypingIndicator: boolean;
  showFailureCard: boolean;
  showReply: boolean;
  showTrace: boolean;
}

/**
 * Single source of truth for whether an assistant turn renders any visible body.
 * Keeping the guard and the JSX conditions together prevents filtered trace
 * content or a stale idle streaming flag from leaving an empty author header.
 */
export function resolveAssistantTurnPresentation({
  turn,
  appearanceState,
  outcome,
  reasoningDisplayMode,
}: AssistantTurnPresentationInput): AssistantTurnPresentation {
  const phase: PersonaState = turn.errorText ? 'failed' : (outcome ?? appearanceState);
  const busy = turn.streaming && isBusyActivity(phase);
  const project = projectActivityTraceContent(
    turn.thoughtText ?? '',
    turn.steps,
    reasoningDisplayMode,
  );
  const hasVisibleTrace = reasoningDisplayMode !== 'hidden' && (busy || project.hasExpandableBody);
  // Restored failed runs may retain only an internal step as their failure
  // evidence. The hidden-mode failure card and its Retry control must stay
  // visible; non-hidden trace emptiness is governed by `hasVisibleTrace`.
  const hasFailedSteps = turn.steps.some((step) => step.status === 'failed');
  const hasGeneratedImages = turn.steps.some((step) => Boolean(step.generatedImage));
  const hasReplyPictures = Boolean(turn.replyPictures?.length);
  const hasReplyText = Boolean(turn.replyMarkdown);
  const showStatusPill = Boolean(turn.streaming || outcome) &&
    phase !== 'idle' &&
    (!busy || reasoningDisplayMode === 'hidden');
  const showTypingIndicator =
    reasoningDisplayMode === 'hidden' && busy && !hasReplyText && !hasReplyPictures;
  const showFailureCard =
    reasoningDisplayMode === 'hidden' &&
    !showTypingIndicator &&
    !busy &&
    !hasReplyText &&
    !hasReplyPictures &&
    !turn.errorText &&
    (phase === 'failed' || hasFailedSteps);
  const hasAssistantBody =
    (turn.streaming && (busy || phase !== 'idle')) ||
    Boolean(outcome) ||
    Boolean(turn.replyMarkdown?.trim()) ||
    hasReplyPictures ||
    Boolean(turn.errorText) ||
    hasVisibleTrace ||
    showFailureCard ||
    hasGeneratedImages;
  const showReply = hasReplyText || hasReplyPictures || Boolean(turn.errorText) || hasGeneratedImages;
  const showTrace = reasoningDisplayMode !== 'hidden' && hasVisibleTrace;
  return {
    phase,
    busy,
    hasVisibleTrace,
    hasAssistantBody,
    showStatusPill,
    showTypingIndicator,
    showFailureCard,
    showReply,
    showTrace,
  };
}
