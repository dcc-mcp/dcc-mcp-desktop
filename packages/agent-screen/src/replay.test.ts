import { describe, expect, it } from 'vitest';
import { appendReplayFrame, clampReplayIndex, resolveDisplayedFrame } from './replay';
import type { ScreenFrame } from './types';

function makeFrame(seq: number, overrides: Partial<ScreenFrame> = {}): ScreenFrame {
  return {
    version: 1,
    provider: 'dcc-cua',
    application: 'Blender',
    runtime: '1.33.0',
    instance: '0123456789abcdef0123456789abcdef',
    pid: 100,
    hwnd: 200,
    display: ':0',
    owner: 'agent',
    recording: true,
    seq,
    epoch: 1,
    sentMs: 1_760_000_000_000 + seq * 100,
    width: 640,
    height: 360,
    stage: 'building',
    progress: seq * 10,
    ack: null,
    controls: true,
    jpeg: `/9j/frame-${seq}`,
    ...overrides,
  };
}

describe('agent-screen replay buffer', () => {
  it('ignores frames without valid jpeg and deduplicates by sequence', () => {
    const empty = appendReplayFrame([], makeFrame(1, { jpeg: null }), 4);
    expect(empty.history).toEqual([]);
    expect(empty.shiftedCount).toBe(0);

    const first = appendReplayFrame([], makeFrame(1), 4);
    expect(first.history).toHaveLength(1);

    const dup = appendReplayFrame(first.history, makeFrame(1), 4);
    expect(dup.history).toBe(first.history);
    expect(dup.shiftedCount).toBe(0);
  });

  it('bounds ring size and reports shiftedCount when dropping older frames', () => {
    let history = appendReplayFrame([], makeFrame(1), 3).history;
    history = appendReplayFrame(history, makeFrame(2), 3).history;
    history = appendReplayFrame(history, makeFrame(3), 3).history;
    const fourth = appendReplayFrame(history, makeFrame(4), 3);
    expect(fourth.shiftedCount).toBe(1);
    expect(fourth.history.map((e) => e.seq)).toEqual([2, 3, 4]);
  });

  it('clamps replay indices and resolves live vs historical frame cleanly', () => {
    expect(clampReplayIndex(-5, 4)).toBe(0);
    expect(clampReplayIndex(99, 4)).toBe(3);
    expect(clampReplayIndex(Number.NaN, 4)).toBe(3);
    expect(clampReplayIndex(2, 0)).toBe(0);

    const f1 = makeFrame(1, { stage: 'planning', progress: 20 });
    const f2 = makeFrame(2, { stage: 'building', progress: 60 });
    let history = appendReplayFrame([], f1, 4).history;
    history = appendReplayFrame(history, f2, 4).history;

    expect(resolveDisplayedFrame(f2, history, null)).toBe(f2);
    const replayed = resolveDisplayedFrame(f2, history, 0);
    expect(replayed?.seq).toBe(1);
    expect(replayed?.stage).toBe('planning');
    expect(replayed?.jpeg).toBe('/9j/frame-1');
  });
});
