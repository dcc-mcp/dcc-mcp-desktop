import { describe, expect, it, vi } from 'vitest';
import { deferToIdle, runStages } from './stagedRefresh';

describe('runStages', () => {
  it('runs stages in order, not all at once', async () => {
    const order: string[] = [];
    await runStages([
      { name: 'critical', run: async () => order.push('critical') },
      { name: 'secondary', run: async () => order.push('secondary') },
    ]);
    expect(order).toEqual(['critical', 'secondary']);
  });

  it('waits for a stage before starting the next', async () => {
    const order: string[] = [];
    await runStages([
      {
        name: 'slow',
        run: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          order.push('slow');
        },
      },
      { name: 'fast', run: async () => order.push('fast') },
    ]);
    expect(order).toEqual(['slow', 'fast']);
  });

  it('keeps going when a stage throws', async () => {
    const order: string[] = [];
    await runStages([
      {
        name: 'fails',
        run: async () => {
          order.push('fails');
          throw new Error('backend down');
        },
      },
      { name: 'next', run: async () => order.push('next') },
    ]);
    expect(order).toEqual(['fails', 'next']);
  });
});

describe('deferToIdle', () => {
  it('does not run synchronously', async () => {
    vi.useFakeTimers();
    const work = vi.fn();
    deferToIdle(work, { fallbackMs: 500 });
    expect(work).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(work).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('can be cancelled before it fires', () => {
    vi.useFakeTimers();
    const work = vi.fn();
    const handle = deferToIdle(work, { fallbackMs: 500 });
    handle.cancel();
    vi.advanceTimersByTime(1000);
    expect(work).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
