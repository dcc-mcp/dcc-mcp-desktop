import { describe, expect, it } from 'vitest';
import type { CueMeshPromptEvent } from '../api/cuemeshClient';
import { advanceReply } from './chatTranscript';

function event(seq: number): CueMeshPromptEvent {
  return {
    id: `event-${seq}`, session_id: 'session-a', seq, event_type: 'prompt.progress',
    data: { run_id: 'run-a', attempt: 1, visibility: 'public', summary: 'Working on the scene' },
  } as CueMeshPromptEvent;
}

describe('public progress transcript boundaries', () => {
  it('does not restore withdrawn reply text during progress replay or reconnect', () => {
    const withdrawn = {
      text: '',
      source: { promoted: true, event: { id: 'event-1', session_id: 'session-a', seq: 1 } },
    };
    const replayed = advanceReply(withdrawn, [event(2)]);
    const reconnected = advanceReply(replayed, [event(2), event(3)]);
    expect(replayed.text).toBe('');
    expect(reconnected.text).toBe('');
    expect(reconnected.source?.event?.seq).toBe(3);
    expect(reconnected.source?.promoted).toBe(true);
  });
});
