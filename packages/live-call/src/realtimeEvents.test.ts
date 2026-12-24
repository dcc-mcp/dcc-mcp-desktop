import { describe, expect, it } from 'vitest';
import {
  REALTIME_EVENT_NAMES,
  appendCaption,
  closeCallEvent,
  contextAppendEvent,
  mapRealtimeEvent,
  openAiConversationItemEvent,
  openAiResponseCreateEvent,
} from './realtimeEvents';

describe('event names', () => {
  it('matches the codex realtime channel, not the raw OpenAI names', () => {
    // These exact strings are what Codex v3 sends on `oai-events`. Using the
    // OpenAI `conversation.item.*` names compiles but shows nothing at runtime.
    expect(REALTIME_EVENT_NAMES.userTranscript).toBe('session.input_transcript.delta');
    expect(REALTIME_EVENT_NAMES.agentTranscript).toBe('session.output_transcript.delta');
    expect(REALTIME_EVENT_NAMES.closed).toBe('session.closed');
  });
});

describe('mapRealtimeEvent', () => {
  it('streams what the user said', () => {
    expect(
      mapRealtimeEvent({ type: 'session.input_transcript.delta', delta: '打开场景' }),
    ).toEqual({ kind: 'userCaption', delta: '打开场景' });
    expect(
      mapRealtimeEvent({ type: 'session.input_transcript.done', text: '把摄像机改成广角' }),
    ).toEqual({ kind: 'userFinal', text: '把摄像机改成广角' });
    expect(
      mapRealtimeEvent({
        type: 'conversation.item.input_audio_transcription.completed',
        transcript: 'Switch camera to 24mm',
      }),
    ).toEqual({ kind: 'userFinal', text: 'Switch camera to 24mm' });
  });

  it('streams what the agent says', () => {
    expect(
      mapRealtimeEvent({ type: 'session.output_transcript.delta', delta: '好的，已打开。' }),
    ).toEqual({ kind: 'agentCaption', delta: '好的，已打开。' });
  });

  it('treats raw transcription deltas as captions and keeps their item identity', () => {
    const base = { item_id: 'sample', content_index: 1 };
    expect(mapRealtimeEvent({
      ...base, type: 'conversation.item.input_audio_transcription.delta', delta: 'stop',
    })).toEqual({ kind: 'userCaption', delta: 'stop', itemKey: 'sample:1' });
    expect(mapRealtimeEvent({
      ...base, type: 'conversation.item.input_audio_transcription.completed',
      text: 'stop', transcript: '  do not stop  ',
    })).toEqual({ kind: 'userFinal', text: 'do not stop', itemKey: 'sample:1' });
  });

  it.each([false, 'false', 0, null])('does not commit a conflicting completion flag %p', final => {
    expect(mapRealtimeEvent({ type: 'session.input_transcript.done', text: 'stop', final })).toBeNull();
  });

  it('reports the call closing and keeps the reason', () => {
    expect(mapRealtimeEvent({ type: 'session.closed' })).toEqual({
      kind: 'closed',
      reason: null,
    });
    expect(mapRealtimeEvent({ type: 'session.closed', reason: 'remote_hangup' })).toEqual({
      kind: 'closed',
      reason: 'remote_hangup',
    });
  });

  it('surfaces errors in both shapes', () => {
    expect(mapRealtimeEvent({ type: 'error', error: 'boom' })).toEqual({
      kind: 'error',
      message: 'boom',
    });
    expect(mapRealtimeEvent({ type: 'error', error: { message: 'plan expired' } })).toEqual({
      kind: 'error',
      message: 'plan expired',
    });
  });

  it('ignores frames it does not render instead of throwing', () => {
    expect(mapRealtimeEvent({ type: 'session.updated' })).toBeNull();
    expect(mapRealtimeEvent({ type: 'conversation.item.input_audio_transcription.delta' })).toBeNull();
    expect(mapRealtimeEvent({ type: 'session.input_transcript.delta' })).toBeNull();
    expect(mapRealtimeEvent(null)).toBeNull();
    expect(mapRealtimeEvent('nope')).toBeNull();
    expect(mapRealtimeEvent([])).toBeNull();
  });
});

describe('appendCaption', () => {
  it('accumulates deltas', () => {
    expect(appendCaption('打开', '场景')).toBe('打开场景');
  });

  it('keeps only the tail so a long call cannot grow without bound', () => {
    const caption = appendCaption('a'.repeat(200), 'b'.repeat(100), 240);
    expect(caption).toHaveLength(240);
    expect(caption.endsWith('b')).toBe(true);
  });
});

describe('client → server payloads', () => {
  it('pushes commentary text in the shape Codex expects', () => {
    expect(contextAppendEvent('你好')).toEqual({
      type: 'session.context.append',
      channel: 'commentary',
      content: [{ type: 'input_text', text: '你好' }],
    });
  });

  it('hangs up through the channel', () => {
    expect(closeCallEvent()).toEqual({ type: 'session.close' });
  });

  it('builds OpenAI Realtime item and response events for direct OpenAI fallback calls', () => {
    expect(openAiConversationItemEvent('Disk C has 120 GB free')).toEqual({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'system',
        content: [{ type: 'input_text', text: 'Disk C has 120 GB free' }],
      },
    });
    expect(openAiResponseCreateEvent('Speak concisely')).toEqual({
      type: 'response.create',
      response: { instructions: 'Speak concisely' },
    });
  });
});
