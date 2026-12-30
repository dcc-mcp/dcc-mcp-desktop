import { describe, expect, it } from 'vitest';
import {
  createNavHistory,
  extractTurnEditedFiles,
  pushNavHistory,
  resolveProjectContextBarMode,
  resolveThreadStatusGlyph,
  stepNavHistory,
} from './workbenchNavigation';

describe('workbenchNavigation', () => {
  it('deduplicates consecutive entries, branches forward history, and steps cleanly', () => {
    let h = createNavHistory({ railView: 'home', threadId: 't1' });
    h = pushNavHistory(h, { railView: 'home', threadId: 't1' });
    expect(h.entries).toHaveLength(1);

    h = pushNavHistory(h, { railView: 'files', threadId: 't1' });
    h = pushNavHistory(h, { railView: 'feed', threadId: 't1' });
    expect(h.index).toBe(2);

    const back1 = stepNavHistory(h, -1);
    expect(back1?.entry).toEqual({ railView: 'files', threadId: 't1' });
    expect(back1?.state.index).toBe(1);

    // Branching after going back truncates forward entries.
    const branched = pushNavHistory(back1!.state, { railView: 'plugins', threadId: 't1' });
    expect(branched.entries).toEqual([
      { railView: 'home', threadId: 't1' },
      { railView: 'files', threadId: 't1' },
      { railView: 'plugins', threadId: 't1' },
    ]);
    expect(stepNavHistory(branched, 1)).toBeNull();

    const backToStart = stepNavHistory(stepNavHistory(branched, -1)!.state, -1);
    expect(backToStart?.entry).toEqual({ railView: 'home', threadId: 't1' });
    expect(stepNavHistory(backToStart!.state, -1)).toBeNull();
  });

  it('caps history length at maxEntries', () => {
    let h = createNavHistory({ railView: 'home', threadId: 't0' });
    for (let i = 1; i <= 10; i += 1) {
      h = pushNavHistory(h, { railView: 'home', threadId: `t${i}` }, 4);
    }
    expect(h.entries).toHaveLength(4);
    expect(h.entries[0]?.threadId).toBe('t7');
    expect(h.entries[3]?.threadId).toBe('t10');
    expect(h.index).toBe(3);
  });

  it('resolves thread status glyphs in deterministic priority order', () => {
    const base = {
      turns: [],
      running: false,
    };
    expect(resolveThreadStatusGlyph(base, { isBusy: true, isLiveCall: false })).toBe('running');
    expect(resolveThreadStatusGlyph(base, { isBusy: false, isLiveCall: true })).toBe('live-call');
    expect(
      resolveThreadStatusGlyph(
        {
          ...base,
          forkedFrom: 'parent',
          turns: [{ id: '1', agentId: 'a', userText: 'hi', timestamp: '', steps: [], thoughtText: '', thoughtDurationSec: '0', replyMarkdown: 'ok', skillChips: [], fileRefs: [], dccRefs: [], imageRefs: [], steeredNotes: [], streaming: false }],
        },
        { isBusy: false, isLiveCall: false },
      ),
    ).toBe('branch-done');
    expect(
      resolveThreadStatusGlyph(
        {
          ...base,
          worktreePath: '/wt/a',
          turns: [{ id: '1', agentId: 'a', userText: 'hi', timestamp: '', steps: [], thoughtText: '', thoughtDurationSec: '0', replyMarkdown: '', errorText: 'timeout', skillChips: [], fileRefs: [], dccRefs: [], imageRefs: [], steeredNotes: [], streaming: false }],
        },
        { isBusy: false, isLiveCall: false },
      ),
    ).toBe('branch-error');
    expect(
      resolveThreadStatusGlyph(
        {
          ...base,
          turns: [{ id: '1', agentId: 'a', userText: 'hi', timestamp: '', steps: [], thoughtText: '', thoughtDurationSec: '0', replyMarkdown: '', errorText: 'failed', skillChips: [], fileRefs: [], dccRefs: [], imageRefs: [], steeredNotes: [], streaming: false }],
        },
        { isBusy: false, isLiveCall: false },
      ),
    ).toBe('error');
    expect(
      resolveThreadStatusGlyph(
        {
          ...base,
          turns: [{ id: '1', agentId: 'a', userText: 'hi', timestamp: '', steps: [], thoughtText: '', thoughtDurationSec: '0', replyMarkdown: 'done', skillChips: [], fileRefs: [], dccRefs: [], imageRefs: [], steeredNotes: [], streaming: false }],
        },
        { isBusy: false, isLiveCall: false },
      ),
    ).toBe('done');
  });

  it('excludes cancelled steps from error glyphs while preserving real failures for normal and branch threads', () => {
    const idle = { isBusy: false, isLiveCall: false };
    const makeTurn = (steps: Array<{ id: string; text: string; status: 'done' | 'failed' | 'running'; cancelled?: boolean }>, replyMarkdown = '') => ({
      id: '1',
      agentId: 'a',
      userText: 'run',
      timestamp: '',
      steps,
      thoughtText: '',
      thoughtDurationSec: '0',
      replyMarkdown,
      skillChips: [],
      fileRefs: [],
      dccRefs: [],
      imageRefs: [],
      steeredNotes: [],
      streaming: false,
    });
    const cancelledSteps = [{ id: 's1', text: 'Declined command', status: 'failed' as const, cancelled: true }];
    const failedSteps = [{ id: 's1', text: 'Command crashed', status: 'failed' as const, cancelled: false }];
    const mixedSteps = [...cancelledSteps, { id: 's2', text: 'Real failure', status: 'failed' as const }];

    // Normal thread: cancelled (declined/stopped), real failure, mixed, and completed.
    expect(resolveThreadStatusGlyph({ turns: [makeTurn(cancelledSteps)], running: false }, idle)).toBe('none');
    expect(resolveThreadStatusGlyph({ turns: [makeTurn(cancelledSteps, 'stopped')], running: false }, idle)).toBe('done');
    expect(resolveThreadStatusGlyph({ turns: [makeTurn(failedSteps)], running: false }, idle)).toBe('error');
    expect(resolveThreadStatusGlyph({ turns: [makeTurn(mixedSteps)], running: false }, idle)).toBe('error');
    expect(resolveThreadStatusGlyph({ turns: [makeTurn([{ id: 's1', text: 'ok', status: 'done' }], 'done')], running: false }, idle)).toBe('done');

    // Branch thread: cancelled (declined/stopped), real failure, mixed, and completed.
    const branch = { worktreePath: '/wt/feature', running: false };
    expect(resolveThreadStatusGlyph({ ...branch, turns: [makeTurn(cancelledSteps)] }, idle)).toBe('branch');
    expect(resolveThreadStatusGlyph({ ...branch, turns: [makeTurn(cancelledSteps, 'stopped')] }, idle)).toBe('branch-done');
    expect(resolveThreadStatusGlyph({ ...branch, turns: [makeTurn(failedSteps)] }, idle)).toBe('branch-error');
    expect(resolveThreadStatusGlyph({ ...branch, turns: [makeTurn(mixedSteps)] }, idle)).toBe('branch-error');
    expect(resolveThreadStatusGlyph({ ...branch, turns: [makeTurn([{ id: 's1', text: 'ok', status: 'done' }], 'done')] }, idle)).toBe('branch-done');
  });

  it('hides project workspace bar in Personal Agent mode unless bound or explicitly expanded', () => {
    expect(
      resolveProjectContextBarMode({
        workspaceMode: 'muse',
        hasBoundProject: false,
        explicitlyExpanded: false,
      }),
    ).toBe('hidden');
    expect(
      resolveProjectContextBarMode({
        workspaceMode: 'grok-bots',
        hasBoundProject: false,
        explicitlyExpanded: false,
      }),
    ).toBe('hidden');
    expect(
      resolveProjectContextBarMode({
        workspaceMode: 'muse',
        hasBoundProject: true,
        explicitlyExpanded: false,
      }),
    ).toBe('bound-pill');
    expect(
      resolveProjectContextBarMode({
        workspaceMode: 'muse',
        hasBoundProject: false,
        explicitlyExpanded: true,
      }),
    ).toBe('full');
    expect(
      resolveProjectContextBarMode({
        workspaceMode: 'studio',
        hasBoundProject: false,
        explicitlyExpanded: false,
      }),
    ).toBe('full');
    expect(
      resolveProjectContextBarMode({
        workspaceMode: 'studio',
        hasBoundProject: false,
        explicitlyExpanded: false,
        isPersonalThread: true,
      }),
    ).toBe('hidden');
    expect(
      resolveProjectContextBarMode({
        workspaceMode: 'studio',
        hasBoundProject: true,
        explicitlyExpanded: false,
        isPersonalThread: true,
      }),
    ).toBe('bound-pill');
  });

  it('aggregates and deduplicates edited file summaries from execution steps', () => {
    const files = extractTurnEditedFiles([
      {
        id: 's1',
        status: 'done',
        text: 'edit a',
        file: { id: 'f1', name: 'a.ts', path: 'src/a.ts', tag: '</>', added: 12, removed: 2 },
      },
      {
        id: 's2',
        status: 'done',
        text: 'edit a again',
        file: { id: 'f1b', name: 'a.ts', path: 'src/a.ts', tag: '</>', added: 4, removed: 1 },
      },
      {
        id: 's3',
        status: 'done',
        text: 'edit b',
        file: { id: 'f2', name: 'b.tsx', path: 'src/b.tsx', tag: 'M+', added: 30, removed: 0 },
      },
    ]);
    expect(files).toEqual([
      { id: 'f1', name: 'a.ts', path: 'src/a.ts', added: 16, removed: 3 },
      { id: 'f2', name: 'b.tsx', path: 'src/b.tsx', added: 30, removed: 0 },
    ]);
  });

  it('excludes unconfirmed (running/failed) writes from the edited file summary', () => {
    const files = extractTurnEditedFiles([
      {
        id: 's1',
        status: 'running',
        text: 'write pending',
        file: { id: 'f1', name: 'pending.ts', path: 'src/pending.ts', tag: '</>', added: 9, removed: 0 },
      },
      {
        id: 's2',
        status: 'failed',
        text: 'write failed',
        file: { id: 'f2', name: 'failed.ts', path: 'src/failed.ts', tag: '</>', added: 5, removed: 0 },
      },
      {
        id: 's3',
        status: 'done',
        text: 'write done',
        file: { id: 'f3', name: 'done.ts', path: 'src/done.ts', tag: '</>', added: 3, removed: 1 },
      },
    ]);
    expect(files).toEqual([
      { id: 'f3', name: 'done.ts', path: 'src/done.ts', added: 3, removed: 1 },
    ]);
  });
});
