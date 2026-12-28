import { describe, expect, it } from 'vitest';
import type { ChatTurn } from '../types/workbench';
import {
  appendReply, hasPersistedReply, mergeTimelinePages, recordPrompt, retainTimelinePrefix,
  sameTimelineOwner, timelineInputs, updateLiveHistory,
} from './personalTimeline';

function turn(overrides: Partial<ChatTurn> = {}): ChatTurn {
  return {
    id: 'question', timestamp: '10:30', seq: 1, agentId: 'lead', runId: 'run',
    userText: 'Review the shot', fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [],
    replyMarkdown: '', thoughtText: '', thoughtDurationSec: '', steps: [], steeredNotes: [],
    streaming: false, inputOwner: { sessionId: 'one', agentId: 'lead', connection: 1 },
    ...overrides,
  };
}

describe('replayed personal replies', () => {
  it('accepts a later unsequenced item only when its order is established by the same history', () => {
    const live = turn({
      streaming: true, replyMarkdown: 'AB',
      replySource: { assistantMessageId: 'first', revisedInStream: true, event: { seq: 34 } },
    });
    const uncertain = turn();
    appendReply(uncertain, { id: 'other', content: 'unverified' });
    expect(updateLiveHistory(live, uncertain).replyMarkdown).toBe('AB');
    const ordered = turn();
    appendReply(ordered, { id: 'first', content: 'A' });
    appendReply(ordered, { id: 'last', content: 'published' });
    const updated = updateLiveHistory(live, ordered);
    expect(updated.replyMarkdown).toBe('A\n\npublished');
    expect(updated.replySource).toMatchObject({ assistantMessageId: 'last', event: { seq: 34 } });
    expect(updated.replySource.revisedInStream).toBeUndefined();
  });

  it('keeps the event-backed revision when older messages overlap a stale fragment', () => {
    const older = turn();
    recordPrompt(older);
    const polled = turn({ id: 'plan', userText: '' });
    appendReply(polled, { id: 'plan', seq: 2, content: 'A', pictures: [{ id: 'old', src: 'old', alt: 'old' }] });
    const revised = {
      ...polled, replyMarkdown: '', replyPictures: [],
      replySource: { ...polled.replySource, revisedInStream: true, event: { seq: 34 } },
    };
    for (const streaming of [true, false]) {
      const [joined] = mergeTimelinePages([older], [{ ...revised, streaming }]);
      expect(joined).toMatchObject({
        id: older.id, replyMarkdown: '', replyPictures: [], streaming, replySource: revised.replySource,
      });
    }
  });

  it('updates a repeated fragment in place and removes superseded gallery entries', () => {
    const live = turn();
    const picture = (id: string) => ({ id, src: id, alt: id });
    recordPrompt(live);
    appendReply(live, { id: 'a', seq: 2, content: 'early', pictures: [picture('old')] });
    appendReply(live, { id: 'b', seq: 3, content: 'later', pictures: [picture('retained')] });
    appendReply(live, { id: 'a', seq: 2, content: 'revised', pictures: [picture('new')] });
    expect(live.replyMarkdown).toBe('revised\n\nlater');
    expect(live.replyPictures?.map(item => item.id)).toEqual(['new', 'retained']);
    expect(live.seq).toBe(3);
    expect(live.replySource?.assistantMessageId).toBe('b');
    appendReply(live, { id: 'c', content: 'tail', pictures: Array.from({ length: 19 }, (_, i) => picture(String(i))) });
    expect(live.replyPictures).toHaveLength(12);
    expect(live.seq).toBe(3);
    expect(hasPersistedReply(live)).toBe(true);
    expect(JSON.stringify(live)).not.toContain('old');
  });

  it('retains local bytes only with unchanged upload identity and a matching document receipt', () => {
    const image = { id: 'image', kind: 'upload' as const, name: 'render.png', mimeType: 'image/png',
      base64Data: '', dataUrl: '', uploadedImageId: 'stored', uploadedSessionId: 'one', uploadedConnection: 1 };
    const file = { id: 'file', name: 'note.txt', sizeBytes: 3, ext: '.txt', language: 'text',
      path: 'note.txt', relativePath: 'note.txt', localFile: new File(['abc'], 'note.txt') };
    const previous = turn({ fileRefs: [file], imageRefs: [image], quotedText: 'Quote' });
    const remote = { ...file, localFile: undefined, metadataOnly: true };
    const restored = turn({ fileRefs: [remote], referenceImageIds: ['stored'] });
    recordPrompt(previous);
    recordPrompt(restored);
    expect(timelineInputs(previous, restored).fileRefs[0]).toBe(file);
    expect(timelineInputs(previous, restored).imageRefs[0]).toBe(image);
    for (const patch of [{ uploadedImageId: 'different' }, { uploadedConnection: 2 }, { uploadedSessionId: 'two' }]) {
      expect(timelineInputs({ ...previous, imageRefs: [{ ...image, ...patch }] }, restored).imageRefs).toEqual([]);
    }
    for (const delta of [{ id: 'new' }, { name: 'other.txt' }, { sizeBytes: 1 }, { mimeType: 'image/png' }]) {
      const next = { ...restored, fileRefs: [{ ...remote, ...delta }] };
      expect(timelineInputs(previous, next).fileRefs[0].localFile).toBeUndefined();
    }
    const replacement = turn({ id: 'replacement', fileRefs: [remote], referenceImageIds: ['stored'] });
    recordPrompt(replacement);
    expect(timelineInputs(previous, replacement)).toMatchObject({ imageRefs: [], quotedText: undefined });
    expect(timelineInputs(previous, { ...restored, runId: 'other' }).fileRefs[0]).toBe(remote);
  });

  it('keeps the live input with assistant-only pages and never carries it to another actor', () => {
    const prompt = turn({ quotedText: 'Reference', source: 'desktop', replyMarkdown: 'partial' });
    recordPrompt(prompt);
    const reply = turn({ id: 'answer', userText: '', source: undefined });
    appendReply(reply, { id: 'response', seq: 2, content: 'complete' });
    expect(updateLiveHistory(prompt, reply)).toMatchObject({
      userText: prompt.userText, quotedText: 'Reference', source: 'desktop', replyMarkdown: 'complete', seq: 2,
    });
    expect(updateLiveHistory(prompt, prompt)).toBe(prompt);
    const withdrawn = { ...prompt, replySource: { supersededMessageId: 'response' } };
    expect(updateLiveHistory(withdrawn, reply)).toBe(withdrawn);
    for (const delta of [{ agentId: 'other' }, { sessionId: 'two' }, { connection: 3 }]) {
      const foreign = { ...reply, inputOwner: { ...reply.inputOwner!, ...delta } };
      expect(sameTimelineOwner(prompt, foreign)).toBe(false);
      expect(mergeTimelinePages([prompt], [foreign])[0]).toBe(foreign);
      expect(updateLiveHistory(prompt, foreign)).toBe(foreign);
    }
  });

  it('preserves legacy partial text and only the older portion of a rolling page', () => {
    const previous = turn({ runId: undefined, replyMarkdown: 'partial' });
    const next = turn({ runId: undefined, seq: undefined });
    expect(mergeTimelinePages([previous], [next])[0].replyMarkdown).toBe('partial');
    expect(updateLiveHistory(previous, next)).toMatchObject({ replyMarkdown: 'partial', seq: 1 });
    const full = turn();
    recordPrompt(full);
    appendReply(full, { id: 'a', seq: 2, content: 'before' });
    appendReply(full, { id: 'b', seq: 3, content: 'old' });
    const updated = turn({ id: 'b', seq: 3, userText: '' });
    appendReply(updated, { id: 'b', seq: 3, content: 'revised' });
    expect(retainTimelinePrefix([next, full], [updated], 3)[0].replyMarkdown).toBe('before\n\nrevised');
    expect(retainTimelinePrefix([full], [], null)).toEqual([]);
    const only = [updated];
    expect(retainTimelinePrefix([next], only, 1)).toBe(only);
    const live = { ...updated, streaming: true, replyMarkdown: 'streaming' };
    expect(mergeTimelinePages([full], [live])[0].replyMarkdown).toBe('streaming');
  });
});
