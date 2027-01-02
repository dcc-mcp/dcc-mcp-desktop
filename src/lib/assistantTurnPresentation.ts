import { visibleActivitySteps } from './chatActivity';
import { actionableFailedStepTexts, effectiveFailedTurnError } from './runtimeTurnDiagnostics';
import type { ReasoningDisplayMode } from '../types/ecosystem';
import type { ChatTurn } from '../types/workbench';
import type { PersonaState } from '../vendor/conversation/Persona';
import { isBusyActivity } from './assistantExecution';
import { extractTurnEditedFiles, type TurnEditedFileSummary } from './workbenchNavigation';

export interface AssistantTurnPresentationInput {
  turn: ChatTurn;
  /** The pane reuses the confirmed edits for all streamed chunks with the same steps. */
  editedFiles?: readonly TurnEditedFileSummary[];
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
  editedFiles = extractTurnEditedFiles(turn.steps),
  appearanceState,
  outcome,
  reasoningDisplayMode,
}: AssistantTurnPresentationInput): AssistantTurnPresentation {
  const failedStepTexts = actionableFailedStepTexts(turn);
  const hasAssistantContent = Boolean(turn.replyMarkdown?.trim() || turn.replyPictures?.length ||
    turn.steps.some(step => Boolean(step.generatedImage)));
  const failedTurnError = effectiveFailedTurnError({
    errorText: turn.errorText,
    failedStepTexts,
    runStatus: outcome === 'failed' ? 'failed' : outcome ?? turn.runStatus,
    streaming: turn.streaming,
    hasAssistantContent,
  });
  const phase: PersonaState = failedTurnError ? 'failed' : turn.reconnecting ? 'idle' : (outcome ?? appearanceState);
  const busy = turn.streaming && isBusyActivity(phase);
  const hasVisibleTrace = reasoningDisplayMode !== 'hidden' &&
    (busy || Boolean(failedTurnError) || visibleActivitySteps(turn.steps, reasoningDisplayMode).length > 0);
  // Restored failed runs may retain only an internal step as their failure
  // evidence. The hidden-mode failure card and its Retry control must stay
  // visible; non-hidden trace emptiness is governed by `hasVisibleTrace`.
  const hasGeneratedImages = turn.steps.some(step => Boolean(step.generatedImage));
  const hasReplyPictures = Boolean(turn.replyPictures?.length);
  const hasReplyText = Boolean(turn.replyMarkdown);
  const showStatusPill = Boolean(turn.streaming && turn.reconnecting) ||
    Boolean(turn.interrupted && (hasReplyText || hasReplyPictures)) ||
    (Boolean(turn.streaming || outcome) && phase !== 'idle' && (!busy || reasoningDisplayMode === 'hidden'));
  const showTypingIndicator =
    reasoningDisplayMode === 'hidden' && busy && !hasReplyText && !hasReplyPictures;
  const showFailureCard =
    reasoningDisplayMode === 'hidden' &&
    !showTypingIndicator &&
    !busy &&
    !hasReplyText &&
    !hasReplyPictures &&
    !turn.errorText &&
    turn.runStatus !== 'completed' && turn.runStatus !== 'cancelled' &&
    outcome !== 'success' &&
    (phase === 'failed' || turn.steps.some(step => step.status === 'failed' && !step.cancelled));
  const hasAssistantBody =
    showStatusPill || (turn.streaming && (busy || phase !== 'idle')) ||
    Boolean(outcome) ||
    Boolean(turn.replyMarkdown?.trim()) ||
    hasReplyPictures ||
    Boolean(turn.errorText) ||
    Boolean(failedTurnError) ||
    hasVisibleTrace ||
    showFailureCard ||
    hasGeneratedImages ||
    editedFiles.length > 0;
  const showReply = hasReplyText || hasReplyPictures ||
    (Boolean(turn.errorText) && !showFailureCard) ||
    Boolean(failedTurnError && !showFailureCard) ||
    hasGeneratedImages;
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
