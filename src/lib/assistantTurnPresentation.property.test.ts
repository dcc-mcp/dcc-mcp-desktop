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
});
