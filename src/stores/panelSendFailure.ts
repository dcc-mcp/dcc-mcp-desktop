import type { LinkedDcc } from '../platform/linkedDcc';
import type { ChatTurn } from '../types/workbench';

// Local-only state. Neither a server message nor its text can create a resend or
// acknowledgement action. Immutable turn updates keep symbols, JSON omits them.
const failure = Symbol('panel send failure');

interface PanelFailure {
  readonly threadId: string;
  readonly panel: LinkedDcc;
  readonly unconfirmed: boolean;
  /** A local, translated preflight notice. Never populated from the service response. */
  readonly notice?: string;
  readonly draftRevision?: number;
}

type LocalTurn = ChatTurn & { [failure]?: PanelFailure };

export function panelSendFailure(turn: LocalTurn): PanelFailure | undefined {
  return !turn.runId && !turn.streaming && turn.errorText ? turn[failure] : undefined;
}

export function failedPanelTurn(turn: ChatTurn, info: PanelFailure): LocalTurn {
  return { ...turn, [failure]: info };
}
