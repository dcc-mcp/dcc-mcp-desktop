import { describe, expect, it } from 'vitest';
import {
  applyVoiceEvent,
  initialPanelState,
  type PanelState,
} from './callMachine';
import type { VoiceEventPayload } from './types';

const connected = (): PanelState => ({
  call: { phase: 'listening', message: null },
  transcript: [],
  notice: null,
});

const event = (payload: Partial<VoiceEventPayload>): VoiceEventPayload => ({
  sessionId: 's1',
  kind: 'transcriptDone',
  ...payload,
});

describe('voice event folding', () => {
  it('logs a finished user utterance', () => {
    const next = applyVoiceEvent(connected(), event({ role: 'user', text: 'open the scene' }));
    expect(next.transcript).toEqual([
      { id: 's1-0-u', role: 'user', text: 'open the scene' },
    ]);
    expect(next.notice).toBeNull();
  });

  it('does not log the model reading text back, to avoid duplicates', () => {
    const next = applyVoiceEvent(
      connected(),
      event({ kind: 'transcriptDone', role: 'assistant', text: 'Sure.' }),
    );
    expect(next.transcript).toHaveLength(0);
  });

  it('ignores empty or whitespace utterances', () => {
    const next = applyVoiceEvent(connected(), event({ role: 'user', text: '   ' }));
    expect(next.transcript).toHaveLength(0);
  });

  it('appends streamed agent replies in order', () => {
    const first = applyVoiceEvent(connected(), event({ kind: 'agentReply', text: 'The scene is open.' }));
    const second = applyVoiceEvent(first, event({ kind: 'agentReply', text: 'Three objects are selected.' }));

    expect(second.transcript.map((line) => line.text)).toEqual([
      'The scene is open.',
      'Three objects are selected.',
    ]);
    expect(second.transcript.every((line) => line.role === 'agent')).toBe(true);
  });

  it('marks the call as speaking while the agent replies', () => {
    const next = applyVoiceEvent(connected(), event({ kind: 'agentReply', text: 'Done.' }));
    expect(next.call.phase).toBe('speaking');
  });

  it('shows a thinking notice without leaving the call', () => {
    const next = applyVoiceEvent(connected(), event({ kind: 'agentThinking' }));
    expect(next.notice).toContain('Agent');
    expect(next.call.phase).toBe('listening');
  });

  it('surfaces a delegation failure but keeps the call alive', () => {
    const next = applyVoiceEvent(
      connected(),
      event({ kind: 'delegationFailed', reason: 'worker thread is gone' }),
    );
    expect(next.notice).toBe('worker thread is gone');
    expect(next.call.phase).toBe('listening');
  });

  it('clears the notice once a reply lands', () => {
    const thinking = applyVoiceEvent(connected(), event({ kind: 'agentThinking' }));
    const replied = applyVoiceEvent(thinking, event({ kind: 'agentReply', text: 'Here you go.' }));
    expect(replied.notice).toBeNull();
  });

  it('ends the call when the backend closes it', () => {
    const next = applyVoiceEvent(connected(), event({ kind: 'closed', reason: 'remote_hangup' }));
    expect(next.call.phase).toBe('ended');
  });

  it('turns a backend error into a failed call with the reason', () => {
    const next = applyVoiceEvent(connected(), event({ kind: 'error', reason: 'plan expired' }));
    expect(next.call).toEqual({ phase: 'error', message: 'plan expired' });
  });

  it('leaves unknown event kinds untouched', () => {
    const state = connected();
    expect(applyVoiceEvent(state, event({ kind: 'telemetry' }))).toBe(state);
  });

  it('keeps the transcript capped', () => {
    let state = connected();
    for (let index = 0; index < 20; index += 1) {
      state = applyVoiceEvent(state, event({ kind: 'agentReply', text: `line ${index}` }));
    }
    expect(state.transcript).toHaveLength(12);
    expect(state.transcript[11].text).toBe('line 19');
  });

  it('starts from an empty idle panel', () => {
    expect(initialPanelState.call.phase).toBe('idle');
    expect(initialPanelState.transcript).toEqual([]);
  });
});
