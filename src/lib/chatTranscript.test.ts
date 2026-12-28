import { describe, expect, it, vi } from 'vitest';
import { belongsToRun, isPersonaState, LiveRunActivity, preferActivity } from './assistantExecution';
import { readEventPage } from './cueMeshCursor';
import { advanceReply, finalReply } from './chatTranscript';
import { prepareSessionReplayPage, type ReplayState } from '../windows/main/cuemesh/sessionReplay';
import { watchRun } from '../windows/main/cuemesh/watchRun';
import type { MessageHistory, PromptEvent, Run } from '../windows/main/cuemesh/client';

const run = { id: 'run', session_id: 'synthetic', status: 'running' } as Run;
const event = (seq: number, event_type: string, data: PromptEvent['data']): PromptEvent => ({
  id: 'event-' + seq, session_id: run.session_id, seq, event_type, data: { run_id: run.id, attempt: 1, ...data },
});
const first = event(31, 'prompt.delta', { delta: 'A\n' });
const second = event(32, 'prompt.delta', { delta: 'A\n' });
const snapshot = event(33, 'message.created', { role: 'assistant', message_id: 'plan-1' });
const history: MessageHistory = {
  event_cursor: 33, messages: [{
    id: 'plan-1', seq: 4, run_id: run.id, session_id: run.session_id, role: 'assistant', content: 'A\nB\n',
    images: [{ id: 'attachment-1', name: 'result.png', data: 'iVBORw0KGgo=', mimeType: 'image/png' }],
  }],
};
const page = (...events: PromptEvent[]) => ({ events, next_after: events.at(-1)!.seq });

describe('CueMesh public transcript replay', () => {
  it('keeps restoration pending on a replay and accepts a genuinely empty current page', async () => {
    const state: ReplayState = {
      cursor: 33, initialized: true, restoring: true, recovered: { runId: run.id, text: 'partial' },
    };
    const read = vi.fn(async () => history);
    const readRun = vi.fn(async () => run);
    const empty = { events: [], next_after: 33 };
    expect(readEventPage(33, empty, run.session_id)).toMatchObject({ replay: false });
    for (const next_after of [32, 33]) {
      const old = { events: [second], next_after };
      expect(readEventPage(33, old, run.session_id)).toMatchObject({ events: [], next_after: 33, replay: true });
      const stale = await prepareSessionReplayPage(state, run.session_id, old, readRun, read);
      expect(stale.restoreComplete).toBe(false);
      expect(stale.state.restoring).toBe(true);
      expect(stale.state.recovered).toBe(state.recovered);
      const drained = await prepareSessionReplayPage(stale.state, run.session_id, empty, readRun, read);
      expect(drained.restoreComplete).toBe(true);
      expect(drained.state.restoring).toBe(false);
    }
    expect(readRun).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('waits past a stale terminal tail for the authoritative replacement on the same message', async () => {
    const rewrite = event(34, 'message.created', snapshot.data);
    const pages = [page(snapshot), page(second), page(rewrite)];
    const wait = vi.fn(async (_delay: number) => {});
    const cursors: number[] = [];
    const published: string[] = [];
    let reply: ReturnType<typeof advanceReply> = { text: '' };
    const final = await watchRun({
      runId: run.id, sessionId: run.session_id, cursor: 32, signal: new AbortController().signal,
      load: async cursor => {
        cursors.push(cursor);
        return [{ ...run, status: 'completed' }, pages.shift()!];
      },
      readHistory: async () => pages.length
        ? { ...history, messages: [{ ...history.messages[0], content: 'draft' }] } : history,
      onEvents: (events, messages) => {
        reply = advanceReply(reply, events, messages);
        published.push(reply.text);
      },
      wait, onDisconnect: vi.fn(), onReconnect: vi.fn(),
    });
    expect(final.status).toBe('completed');
    expect(cursors).toEqual([32, 33, 33]);
    expect(wait).toHaveBeenCalledOnce();
    expect(wait.mock.calls[0][0]).toBeGreaterThan(0);
    expect(published).toEqual(['draft', 'A\nB\n']);
  });

  it('fails closed after repeated replay pages in both polling and restoration', async () => {
    const wait = vi.fn(async () => {});
    const publish = vi.fn();
    const old = page(second);
    const terminal = { ...run, status: 'completed' };
    await expect(watchRun({
      runId: run.id, sessionId: run.session_id, cursor: 33, signal: new AbortController().signal,
      load: async () => [terminal, old], onEvents: publish, wait, onDisconnect: vi.fn(), onReconnect: vi.fn(),
    })).rejects.toThrow(/cursor did not advance/);
    expect(wait).toHaveBeenCalledTimes(5);
    expect(publish).not.toHaveBeenCalled();
    let state: ReplayState = { cursor: 33, initialized: true, restoring: true };
    const restore = () => prepareSessionReplayPage(state, run.session_id, old, async () => run, async () => history);
    for (let retry = 0; retry < 5; retry++) state = (await restore()).state;
    await expect(restore()).rejects.toThrow(/cursor did not advance/);
    expect(state).toMatchObject({ cursor: 33, restoring: true });
  });

  it('rehydrates the same plan message from real history at 33 and ignores the late event after reconnect', async () => {
    let state: ReplayState = {
      cursor: 30, initialized: true, restoring: false,
      recovered: { runId: run.id, userMessageId: 'prompt', text: '' },
    };
    const read = vi.fn(async () => history);
    const consume = async (...events: PromptEvent[]) => {
      const next = await prepareSessionReplayPage(state, 'synthetic', page(...events), async () => run, read);
      state = next.state;
    };
    await consume(first, second);
    expect(state.recovered.text).toBe('A\nA\n');
    await consume(second);
    expect(state.recovered.text).toBe('A\nA\n');
    await consume(snapshot);
    const authoritative = state.recovered;
    await consume(second);
    expect(state.cursor).toBe(33);
    expect(state.recovered).toBe(authoritative);
    expect(state.recovered).toMatchObject({
      text: 'A\nB\n', userMessageId: 'prompt', images: [{ id: 'attachment-1' }],
      replySource: { event: { id: 'event-33', seq: 33, session_id: 'synthetic' }, assistantMessageId: 'plan-1' },
    });
    expect(read).toHaveBeenCalledOnce();
  });

  it('publishes a complete page only once if rehydration fails, while another item remains active', async () => {
    const pending = [
      page(event(30, 'prompt.tool.started', { tool_id: 'other', status: 'running' }), first, second),
      page(second, snapshot), page(second, snapshot), page(second),
      page(event(34, 'prompt.tool.completed', { tool_id: 'other', status: 'done' })),
      { events: [], next_after: 34 },
    ];
    const cursors: number[] = [];
    const seen: number[] = [];
    const phases: string[] = [];
    const read = vi.fn().mockRejectedValueOnce(new Error('CueMesh returned HTTP 503')).mockResolvedValue(history);
    let reply: ReturnType<typeof advanceReply> = { text: '' };
    const final = await watchRun({
      runId: run.id, sessionId: run.session_id, cursor: 29, signal: new AbortController().signal,
      load: async cursor => {
        cursors.push(cursor);
        const page = pending.shift();
        if (!page) throw Error('Unexpected extra read');
        return [{ ...run, status: pending.length < 2 ? 'completed' : 'running' }, page];
      },
      readHistory: read, onDisconnect: vi.fn(), onReconnect: vi.fn(), wait: async () => {},
      onActivity: phase => phases.push(phase),
      onEvents: (events, history) => {
        seen.push(...events.map(e => e.seq));
        reply = advanceReply(reply, events, history);
        if (events.includes(second)) expect(reply.text).toBe('A\nA\n');
        if (events.includes(snapshot)) expect(reply.text).toBe('A\nB\n');
      },
    });
    expect(cursors).toEqual([29, 32, 32, 33, 33, 34]);
    expect(seen).toEqual([30, 31, 32, 33, 34]);
    expect(phases).toContain('executing');
    expect(final.status).toBe('completed');
    expect(reply.text).toBe('A\nB\n');
    expect(reply.images).toEqual(history.messages[0].images);
  });

  it('uses the last same-ID snapshot, including a replacement without images', async () => {
    const replacement = { ...history.messages[0], content: 'Corrected', images: undefined };
    const messages = [...history.messages, replacement];
    const reply = advanceReply({ text: 'partial' }, [snapshot], messages);
    expect(reply.text).toBe('Corrected');
    expect(reply.images).toBeUndefined();
    const result = await prepareSessionReplayPage({
      cursor: 32, initialized: true, restoring: false, recovered: { runId: run.id, text: '' },
    }, run.session_id, page(snapshot), async () => run, async () => ({ ...history, messages }));
    expect(result.history.messages).toEqual([replacement]);
    expect(result.state.recovered.text).toBe('Corrected');
  });

  it('enforces both EventRecord and nested session membership on the activity path', () => {
    expect(isPersonaState('searching')).toBe(true);
    expect(isPersonaState('fake')).toBe(false);
    expect(preferActivity('waiting', 'speaking')).toBe('waiting');
    expect(belongsToRun(first, run.id, run.session_id)).toBe(true);
    expect(belongsToRun(first, run.id, 'other')).toBe(false);
    expect(belongsToRun({ ...first, data: { ...first.data, session_id: 'other' } }, run.id, run.session_id)).toBe(false);
    expect(belongsToRun({ ...first, session_id: undefined }, run.id)).toBe(true);
    const live = new LiveRunActivity(run.id, run.session_id);
    expect(live.update([{ ...first, session_id: 'other' }], 'running')).toBe('thinking');
    expect(live.update([first, second], 'running')).toBe('speaking');
  });

  it('does not republish a promoted draft from a lagging run summary', () => {
    const shown = advanceReply({ text: '' }, [snapshot], history.messages);
    const hidden = advanceReply(shown, [event(34, 'prompt.reply.promote_to_thought', {})]);
    expect(finalReply({ status: 'completed', output: shown.text }, hidden.text, hidden.source)).toBe('');
    const partial = advanceReply({ text: '' }, [first, event(32, 'prompt.reply.promote_to_thought', {})]);
    expect(finalReply({ status: 'completed', output: 'A\n' }, partial.text, partial.source)).toBe('');
    const corrected = { ...history.messages[0], content: 'Public', images: [] };
    const next = advanceReply(hidden, [{ ...snapshot, seq: 35, id: 'new' }], [corrected]);
    expect(next.text).toBe('Public');
    expect(next.source.supersededMessageId).toBeUndefined();
    expect(next.images).toEqual([]);
  });

  it('preserves cursor validation, attempt isolation, replacement whitespace and cancellation', () => {
    expect(readEventPage(30, page(first, second, second), 'synthetic').events).toEqual([first, second]);
    expect(readEventPage(30, page(first, second, second), 'synthetic').replay).toBe(false);
    expect(readEventPage(32, page(first, second), 'synthetic')).toEqual({ events: [], next_after: 32, replay: true });
    expect(readEventPage(32, { events: [], next_after: 32 }, 'synthetic')).toEqual({ events: [], next_after: 32, replay: false });
    expect(() => readEventPage(30, page(first, { ...first, id: 'other' }), 'synthetic')).toThrow(/cursor/);
    expect(() => readEventPage(31, page(first), 'other')).toThrow(/session/);
    expect(() => readEventPage(32, page(...Array(128).fill(second)), 'synthetic')).toThrow(/advance/);
    expect(() => readEventPage(33, { events: [], next_after: 32 }, 'synthetic')).toThrow(/cursor/);
    const completed = advanceReply({ text: 'partial' }, [first, second, snapshot], history.messages);
    expect(advanceReply(completed, [second])).toEqual(completed);
    expect(finalReply({ status: 'completed', output: 'A\nA\n' }, completed.text, completed.source)).toBe('A\nB\n');
    expect(finalReply({ status: 'completed', output: 'stale' }, '', completed.source)).toBe('');
    expect(advanceReply(completed, [event(34, 'prompt.thought.delta', { delta: 'secret' })]).text).toBe('A\nB\n');
    expect(advanceReply(completed, [event(34, 'prompt.reply.promote_to_thought', {})]).text).toBe('');
    const next = advanceReply(completed, [
      event(34, 'prompt.started', { attempt: 2 }), event(35, 'prompt.delta', { delta: 'stale' }),
      event(36, 'prompt.delta', { attempt: 2, delta: 'ok' }),
    ]);
    expect(next).toMatchObject({ text: 'ok', images: undefined, source: { attempt: 2 } });
    for (const change of [{ session_id: 'other' }, { run_id: 'foreign' }, { id: 'another' }, { role: 'user' }]) {
      expect(advanceReply({ text: 'local' }, [snapshot], [{ ...history.messages[0], ...change }]).text).toBe('local');
    }
    expect(finalReply({ status: 'completed', output: '  indented\n' }, 'old')).toBe('  indented\n');
    expect(finalReply({ status: 'completed', output: '' }, 'old')).toBe('');
    expect(finalReply({ status: 'cancelled', output: '' }, 'keep')).toBe('keep');
    expect(finalReply({ status: 'failed', output: null }, 'keep')).toBe('keep');
  });
});
