import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ReasoningDisplayMode } from '../types/ecosystem';
import type { ChatTurn } from '../types/workbench';
import type { PersonaState } from '../vendor/conversation/Persona';
import { resolveAssistantTurnPresentation } from './assistantTurnPresentation';

const appearanceStates = [
  'idle', 'thinking', 'searching', 'executing', 'waiting',
  'success', 'failed', 'speaking', 'mcp', 'cua',
] as const;
const reasoningModes = ['hidden', 'minimal', 'steps_only', 'expanded'] as const;

const stepArb = fc.record({
  id: fc.constantFrom('tool-read', 'step_cuemesh_internal', 'step_mem_layers', 'tool-write'),
  status: fc.constantFrom<'running' | 'done' | 'failed'>('running', 'done', 'failed'),
  text: fc.constantFrom(
    'Read mesh attributes',
    'CueMesh Run started',
    '5-Layer Personal Context snapshot',
    'Verified export',
  ),
});

const inputArb = fc.record({
  streaming: fc.boolean(),
  appearanceState: fc.constantFrom(...appearanceStates),
  outcome: fc.constantFrom<'success' | 'failed' | undefined>(undefined, 'success', 'failed'),
  reasoningDisplayMode: fc.constantFrom(...reasoningModes),
  replyMarkdown: fc.constantFrom('', ' ', 'Done.'),
  replyPictures: fc.constantFrom<ChatTurn['replyPictures']>(
    undefined,
    [],
    [{ src: 'fixture://preview.png', alt: 'Fixture preview' }],
  ),
  errorText: fc.constantFrom(undefined, '', 'Disconnected'),
  runStatus: fc.constantFrom<'completed' | 'failed' | undefined>(undefined, 'completed', 'failed'),
  thoughtText: fc.constantFrom('', '   ', 'Runtime confirmed: internal', 'Analyzing mesh data.'),
  steps: fc.array(stepArb, { maxLength: 4 }),
});

interface TurnPropertyInput {
  streaming: boolean;
  appearanceState: PersonaState;
  outcome: 'success' | 'failed' | undefined;
  reasoningDisplayMode: ReasoningDisplayMode;
  replyMarkdown: string;
  replyPictures: ChatTurn['replyPictures'];
  errorText: string | undefined;
  runStatus?: 'completed' | 'failed';
  thoughtText: string;
  steps: ChatTurn['steps'];
}

function turnFrom(input: TurnPropertyInput): ChatTurn {
  return {
    id: 'turn-property',
    runId: 'run-property',
    agentId: 'voxy-lead',
    userText: 'Inspect scene',
    fileRefs: [],
    imageRefs: [],
    dccRefs: [],
    skillChips: [],
    thoughtText: input.thoughtText,
    thoughtDurationSec: '0',
    steps: input.steps,
    steeredNotes: [],
    replyMarkdown: input.replyMarkdown,
    replyPictures: input.replyPictures,
    streaming: input.streaming,
    errorText: input.errorText,
    runStatus: input.runStatus,
    timestamp: '',
  };
}

describe('assistant turn presentation properties', () => {
  it('never exposes an empty author header for any generated turn state', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const turn = turnFrom(input);
        const presentation = resolveAssistantTurnPresentation({
          turn,
          appearanceState: input.appearanceState,
          outcome: input.outcome,
          reasoningDisplayMode: input.reasoningDisplayMode,
        });
        const visibleBody =
          presentation.showReply ||
          presentation.showTypingIndicator ||
          presentation.showFailureCard ||
          presentation.showTrace ||
          presentation.showStatusPill;
        expect(
          !presentation.hasAssistantBody || visibleBody,
          JSON.stringify({ input, presentation }),
        ).toBe(true);
      }),
      { numRuns: 500, seed: 0x5eed1234 },
    );
  });

  it('shows only explicit failure recovery for a settled, content-free turn', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...reasoningModes),
        fc.constantFrom(...appearanceStates),
        (reasoningDisplayMode, appearanceState) => {
          const turn = turnFrom({
            streaming: false,
            appearanceState: 'idle',
            outcome: undefined,
            reasoningDisplayMode,
            replyMarkdown: '',
            replyPictures: undefined,
            errorText: undefined,
            thoughtText: ' ',
            steps: [
              { id: 'step_cuemesh_internal', status: 'done', text: 'CueMesh Run started' },
            ],
          });
          const presentation = resolveAssistantTurnPresentation({
            turn,
            appearanceState,
            outcome: undefined,
            reasoningDisplayMode,
          });
          const showsFailureRecovery = reasoningDisplayMode === 'hidden' && appearanceState === 'failed';
          expect(presentation.showFailureCard).toBe(showsFailureRecovery);
          expect(presentation.hasAssistantBody).toBe(showsFailureRecovery);
        },
      ),
      { numRuns: 100, seed: 0x5eed1235 },
    );
  });

  it.each(['running', 'failed', 'done'] as const)('checks a standalone %s file edit without a live outcome', status => {
    const turn = turnFrom({
      streaming: false, appearanceState: 'idle', outcome: undefined, reasoningDisplayMode: 'hidden',
      replyMarkdown: '', replyPictures: undefined, errorText: undefined, thoughtText: '',
      steps: [{ id: 'write', text: 'Write mesh', status,
        file: { id: 'mesh', path: 'src/mesh.ts', name: 'mesh.ts', tag: '</>' } }],
    });
    const presentation = resolveAssistantTurnPresentation({
      turn, appearanceState: 'idle', reasoningDisplayMode: 'hidden',
    });
    expect(presentation.showReply).toBe(false);
    expect(presentation.showFailureCard).toBe(status === 'failed');
    expect(presentation.hasAssistantBody).toBe(status !== 'running');
  });

  it('keeps restored internal failure evidence visible with recovery in hidden mode', () => {
    const turn = turnFrom({
      streaming: false,
      appearanceState: 'idle',
      outcome: undefined,
      reasoningDisplayMode: 'hidden',
      replyMarkdown: '',
      replyPictures: undefined,
      errorText: undefined,
      thoughtText: '',
      steps: [
        { id: 'step_cuemesh_internal', status: 'failed', text: 'CueMesh run failed' },
      ],
    });
    const presentation = resolveAssistantTurnPresentation({
      turn,
      appearanceState: 'idle',
      outcome: undefined,
      reasoningDisplayMode: 'hidden',
    });

    expect(presentation.showFailureCard).toBe(true);
    expect(presentation.hasAssistantBody).toBe(true);
  });

  it.each(['completed', 'cancelled'] as const)('does not fabricate a hidden-mode failure for %s', runStatus => {
    const turn = turnFrom({
      streaming: false, appearanceState: 'idle', outcome: undefined, reasoningDisplayMode: 'hidden',
      replyMarkdown: '', replyPictures: undefined, errorText: undefined, thoughtText: '',
      steps: [{ id: 'step_cuemesh_internal', status: 'failed', text: 'CueMesh Run finished' }],
    });
    turn.runStatus = runStatus;
    expect(resolveAssistantTurnPresentation({ turn, appearanceState: 'idle', reasoningDisplayMode: 'hidden' }).showFailureCard).toBe(false);
  });

  it('keeps internal-only failure evidence from creating a ghost header in trace mode', () => {
    const turn = turnFrom({
      streaming: false,
      appearanceState: 'idle',
      outcome: undefined,
      reasoningDisplayMode: 'minimal',
      replyMarkdown: '',
      replyPictures: undefined,
      errorText: undefined,
      thoughtText: '',
      steps: [
        { id: 'step_cuemesh_internal', status: 'failed', text: 'CueMesh run failed' },
      ],
    });
    const presentation = resolveAssistantTurnPresentation({
      turn,
      appearanceState: 'idle',
      outcome: undefined,
      reasoningDisplayMode: 'minimal',
    });

    expect(presentation.showFailureCard).toBe(false);
    expect(presentation.showTrace).toBe(false);
    expect(presentation.hasAssistantBody).toBe(false);
  });

  it.each(['completed', undefined] as const)(
    'suppresses recovered tool failures in history with runStatus %s', runStatus => {
      const turn = turnFrom({
        streaming: false,
        appearanceState: 'idle',
        outcome: undefined,
        reasoningDisplayMode: 'expanded',
        replyMarkdown: 'Verified reply',
        replyPictures: undefined,
        errorText: undefined,
        thoughtText: '',
        steps: [
          { id: 'step_cuemesh_run_1', status: 'failed', text: 'CueMesh Run · codex (run_1)' },
          { id: 'tool-1', status: 'failed', text: 'HTTP 504 timeout' },
        ],
      });
      turn.runStatus = runStatus;
      const presentation = resolveAssistantTurnPresentation({
        turn, appearanceState: 'idle', outcome: undefined, reasoningDisplayMode: 'expanded',
      });
      expect(presentation.phase).not.toBe('failed');
      expect(presentation.showReply).toBe(true);
      expect(presentation.hasAssistantBody).toBe(true);
    },
  );

  it('does not treat a streaming recovery as a terminal failure', () => {
    const turn = turnFrom({
      streaming: true,
      appearanceState: 'thinking',
      outcome: undefined,
      reasoningDisplayMode: 'expanded',
      replyMarkdown: '',
      replyPictures: undefined,
      errorText: undefined,
      thoughtText: '',
      steps: [
        { id: 'step_cuemesh_run_1', status: 'running', text: 'CueMesh Run · codex (run_1)' },
        { id: 'tool-1', status: 'failed', text: 'HTTP 504 timeout' },
      ],
    });
    const presentation = resolveAssistantTurnPresentation({
      turn, appearanceState: 'thinking', outcome: undefined, reasoningDisplayMode: 'expanded',
    });
    expect(presentation.phase).not.toBe('failed');
    expect(presentation.busy).toBe(true);
  });
});
