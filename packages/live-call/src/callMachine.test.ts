import { describe, expect, it } from 'vitest';
import { appendTranscript, initialCallState, isActive, reduceCall, roleToLineRole } from './callMachine';
import type { CallState } from './types';

const at = (phase: CallState['phase']): CallState => ({ phase, message: null });

describe('call state machine', () => {
  it('dials from idle', () => {
    expect(reduceCall(initialCallState, { type: 'dial' })).toEqual(at('dialing'));
  });

  it('ignores a second dial while dialing', () => {
    const dialing = at('dialing');
    expect(reduceCall(dialing, { type: 'dial' })).toBe(dialing);
  });

  it('walks dialing -> connecting -> listening', () => {
    const connecting = reduceCall(at('dialing'), { type: 'offer-ready' });
    expect(connecting.phase).toBe('connecting');
    expect(reduceCall(connecting, { type: 'connected' }).phase).toBe('listening');
  });

  it('does not treat an offer as connected before the answer', () => {
    expect(reduceCall(at('dialing'), { type: 'connected' }).phase).toBe('dialing');
  });

  it('only starts speaking while listening', () => {
    expect(reduceCall(at('listening'), { type: 'agent-speaking' }).phase).toBe('speaking');
    expect(reduceCall(at('connecting'), { type: 'agent-speaking' }).phase).toBe('connecting');
  });

  it('returns to listening when speech ends', () => {
    expect(reduceCall(at('speaking'), { type: 'speech-ended' }).phase).toBe('listening');
    expect(reduceCall(at('listening'), { type: 'speech-ended' }).phase).toBe('listening');
  });

  it('treats a barge-in as listening again', () => {
    expect(reduceCall(at('speaking'), { type: 'interrupted' }).phase).toBe('listening');
    expect(reduceCall(at('listening'), { type: 'interrupted' }).phase).toBe('listening');
    expect(reduceCall(at('dialing'), { type: 'interrupted' }).phase).toBe('dialing');
  });

  it('hangs up from every live phase', () => {
    for (const phase of ['dialing', 'connecting', 'listening', 'speaking'] as const) {
      expect(reduceCall(at(phase), { type: 'hangup' }).phase).toBe('ended');
    }
  });

  it('ignores hangup when already idle', () => {
    expect(reduceCall(at('idle'), { type: 'hangup' }).phase).toBe('idle');
  });

  it('keeps the error message and allows redialing', () => {
    const failed = reduceCall(at('connecting'), { type: 'error', message: 'no plan' });
    expect(failed).toEqual({ phase: 'error', message: 'no plan' });
    expect(reduceCall(failed, { type: 'dial' })).toEqual(at('dialing'));
  });

  it('clears the message on a new dial', () => {
    const failed: CallState = { phase: 'error', message: 'boom' };
    expect(reduceCall(failed, { type: 'dial' }).message).toBeNull();
  });

  it('reports active phases', () => {
    expect(isActive('listening')).toBe(true);
    expect(isActive('speaking')).toBe(true);
    expect(isActive('ended')).toBe(false);
    expect(isActive('idle')).toBe(false);
  });
});

describe('transcript helpers', () => {
  const line = (id: string) => ({ id, role: 'user' as const, text: id });

  it('appends and keeps order', () => {
    const lines = appendTranscript([line('a')], line('b'));
    expect(lines.map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('caps the log to the newest entries', () => {
    let lines: ReturnType<typeof appendTranscript> = [];
    for (let index = 0; index < 15; index += 1) {
      lines = appendTranscript(lines, line(String(index)), 12);
    }
    expect(lines).toHaveLength(12);
    expect(lines[0].id).toBe('3');
    expect(lines[11].id).toBe('14');
  });

  it('maps roles', () => {
    expect(roleToLineRole('user')).toBe('user');
    expect(roleToLineRole('assistant')).toBe('agent');
    expect(roleToLineRole(undefined)).toBe('agent');
  });
});
