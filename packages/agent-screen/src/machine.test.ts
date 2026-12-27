import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentScreenController } from './machine';
import { DISPLAY_TTL_MS } from './protocol';
import type { ScreenChannelInfo, ScreenFrame, ScreenScope, ScreenTransport } from './types';

const SCOPE_A: ScreenScope = { account: 'local', workspace: '/ws/a', session: 's-1' };
const SCOPE_B: ScreenScope = { account: 'local', workspace: '/ws/b', session: 's-2' };
const INSTANCE = '0123456789abcdef0123456789abcdef';

function makeInfo(overrides: Partial<ScreenChannelInfo> = {}): ScreenChannelInfo {
  return {
    version: 1,
    provider: 'dcc-cua',
    application: 'Blender',
    runtime: '1.33.0',
    instance: INSTANCE,
    pid: 123,
    hwnd: 456,
    display: ':0',
    owner: 'agent',
    recording: true,
    seq: 1,
    epoch: 1,
    sentMs: Date.now(),
    width: 640,
    height: 360,
    stage: 'building',
    progress: 50,
    ack: null,
    controls: true,
    ...overrides,
  };
}

function makeFrame(overrides: Partial<ScreenFrame> = {}): ScreenFrame {
  return {
    ...makeInfo(),
    jpeg: '/9j/4AAQSkZJRg==',
    ...overrides,
  };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createAgentScreenController', () => {
  it('auto-selects a single live channel, tracks replay history, scrubs, and snaps back to live', async () => {
    let seq = 1;
    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ sentMs: Date.now() })]),
      frame: vi.fn(async () =>
        makeFrame({
          seq,
          sentMs: Date.now(),
          stage: seq === 1 ? 'planning' : 'building',
          progress: seq * 25,
          jpeg: `/9j/step-${seq}`,
        }),
      ),
      control: vi.fn(async () => 'req-1'),
    };

    const controller = createAgentScreenController({ transport, scope: SCOPE_A });
    controller.start();
    await flush();

    expect(controller.getSnapshot().connectionStatus).toBe('live');
    expect(controller.getSnapshot().replayFrames).toHaveLength(1);

    seq = 2;
    vi.advanceTimersByTime(60);
    await flush();

    seq = 3;
    vi.advanceTimersByTime(60);
    await flush();

    expect(controller.getSnapshot().replayFrames).toHaveLength(3);
    expect(controller.getSnapshot().isReplaying).toBe(false);

    controller.scrubTo(0);
    expect(controller.getSnapshot().isReplaying).toBe(true);
    expect(controller.getSnapshot().displayedFrame?.seq).toBe(1);
    expect(controller.getSnapshot().displayedFrame?.stage).toBe('planning');

    // Scrubbing to the final entry snaps back to the live edge.
    controller.scrubTo(2);
    expect(controller.getSnapshot().isReplaying).toBe(false);
    expect(controller.getSnapshot().replayIndex).toBeNull();
    expect(controller.getSnapshot().displayedFrame?.seq).toBe(3);

    controller.scrubTo(1);
    expect(controller.getSnapshot().isReplaying).toBe(true);
    controller.jumpToLive();
    expect(controller.getSnapshot().isReplaying).toBe(false);

    controller.dispose();
  });

  it('keeps control locked after timeout until matching ack arrives, and unlocks on rejection', async () => {
    let currentFrame = makeFrame({ seq: 1, ack: null });
    const control = vi.fn(async () => 'req-1');
    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ sentMs: Date.now() })]),
      frame: vi.fn(async () => ({ ...currentFrame, sentMs: Date.now() })),
      control,
    };

    const controller = createAgentScreenController({ transport, scope: SCOPE_A });
    controller.start();
    await flush();

    const id = await controller.sendControl('pause');
    expect(id).toBe('req-1');
    expect(controller.getSnapshot().handoff.status).toBe('pending');

    // Duplicate send while pending is rejected locally.
    expect(await controller.sendControl('pause')).toBeNull();
    expect(control).toHaveBeenCalledTimes(1);

    // Timeout marks unconfirmed without unlocking.
    vi.advanceTimersByTime(DISPLAY_TTL_MS + 10);
    await flush();
    expect(controller.getSnapshot().handoff.status).toBe('unconfirmed');
    expect(await controller.sendControl('pause')).toBeNull();
    expect(control).toHaveBeenCalledTimes(1);

    // Matching ack converges back to idle and allows a new command.
    currentFrame = makeFrame({ seq: 2, owner: 'paused', ack: 'req-1' });
    vi.advanceTimersByTime(60);
    await flush();
    expect(controller.getSnapshot().handoff.status).toBe('idle');

    control.mockRejectedValueOnce(new Error('unavailable'));
    expect(await controller.sendControl('take')).toBeNull();
    expect(controller.getSnapshot().handoff.status).toBe('rejected');

    controller.dispose();
  });

  it('resets state on scope change, pauses while hidden, and discards expired frames', async () => {
    let visible = true;
    let visibilityCb: (() => void) | undefined;
    const list = vi.fn(async () => [makeInfo({ sentMs: Date.now() })]);
    const frame = vi.fn(async () => makeFrame({ seq: 1, sentMs: Date.now() }));
    const transport: ScreenTransport = {
      list,
      frame,
      control: vi.fn(async () => 'req-1'),
    };

    const controller = createAgentScreenController({
      transport,
      scope: SCOPE_A,
      isVisible: () => visible,
      subscribeVisibility: (cb) => {
        visibilityCb = cb;
        return () => {
          visibilityCb = undefined;
        };
      },
    });
    controller.start();
    await flush();
    expect(controller.getSnapshot().connectionStatus).toBe('live');

    // Hiding discards live frame immediately.
    visible = false;
    visibilityCb?.();
    expect(controller.getSnapshot().liveFrame).toBeNull();
    expect(controller.getSnapshot().connectionStatus).toBe('waiting');

    // Showing resumes polling.
    visible = true;
    visibilityCb?.();
    await flush();
    expect(controller.getSnapshot().connectionStatus).toBe('live');

    // Scope change immediately clears channels and frames.
    list.mockResolvedValueOnce([]);
    controller.setScope(SCOPE_B);
    expect(controller.getSnapshot().channels).toEqual([]);
    expect(controller.getSnapshot().liveFrame).toBeNull();
    await flush();
    expect(controller.getSnapshot().connectionStatus).toBe('empty');

    controller.dispose();
  });

  it('supports optional window listing and take-back without breaking base transports', async () => {
    let windows = [{ id: 'win-1', title: 'Chrome', application: 'Chrome', lent: true }];
    const takeBackWindow = vi.fn(async () => {
      windows = [];
    });
    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ sentMs: Date.now() })]),
      frame: vi.fn(async () => makeFrame({ seq: 1, sentMs: Date.now() })),
      control: vi.fn(async () => 'req-1'),
      listWindows: vi.fn(async () => windows),
      takeBackWindow,
    };

    const controller = createAgentScreenController({ transport, scope: SCOPE_A });
    controller.start();
    await flush();
    await flush();

    expect(controller.getSnapshot().windows).toEqual([
      { id: 'win-1', title: 'Chrome', application: 'Chrome', lent: true },
    ]);

    const ok = await controller.takeBackWindow('win-1');
    expect(ok).toBe(true);
    expect(takeBackWindow).toHaveBeenCalledWith(SCOPE_A, INSTANCE, 'win-1');
    expect(controller.getSnapshot().windows).toEqual([]);

    controller.dispose();
  });

  it('restarts frame and list polling immediately when an in-flight request becomes stale', async () => {
    const INSTANCE_B = 'fedcba9876543210fedcba9876543210';
    let resolveStaleFrameA: ((value: ScreenFrame) => void) | undefined;
    let resolveStaleListA: ((value: ScreenChannelInfo[]) => void) | undefined;
    let listCall = 0;

    const transport: ScreenTransport = {
      list: vi.fn(async (s: ScreenScope) => {
        listCall += 1;
        if (s.session === SCOPE_A.session) {
          if (listCall === 1) {
            return [
              makeInfo({ instance: INSTANCE, sentMs: Date.now() }),
              makeInfo({ instance: INSTANCE_B, sentMs: Date.now() }),
            ];
          }
          return new Promise<ScreenChannelInfo[]>((resolve) => {
            resolveStaleListA = resolve;
          });
        }
        return [makeInfo({ instance: INSTANCE_B, application: 'Maya', sentMs: Date.now() })];
      }),
      frame: vi.fn(async (_s: ScreenScope, inst: string) => {
        if (inst === INSTANCE) {
          return new Promise<ScreenFrame>((resolve) => {
            resolveStaleFrameA = resolve;
          });
        }
        return makeFrame({ instance: INSTANCE_B, application: 'Blender', seq: 10, sentMs: Date.now() });
      }),
      control: vi.fn(async () => 'req-1'),
    };

    const controller = createAgentScreenController({ transport, scope: SCOPE_A });
    controller.start();
    await flush();

    // Selecting channel A starts an unresolved frame request; switching to B must poll B immediately.
    controller.selectChannel(INSTANCE);
    await flush();
    expect(resolveStaleFrameA).toBeDefined();

    controller.selectChannel(INSTANCE_B);
    await flush();
    expect(controller.getSnapshot().liveFrame?.instance).toBe(INSTANCE_B);
    expect(controller.getSnapshot().connectionStatus).toBe('live');

    // Settling the stale frame from A must not overwrite B.
    resolveStaleFrameA?.(makeFrame({ instance: INSTANCE, seq: 99, sentMs: Date.now() }));
    await flush();
    expect(controller.getSnapshot().liveFrame?.instance).toBe(INSTANCE_B);

    // Wait for list poll on A to be in flight, then switch to scope B.
    vi.advanceTimersByTime(1000);
    await flush();
    expect(resolveStaleListA).toBeDefined();

    controller.setScope(SCOPE_B);
    await flush();
    expect(controller.getSnapshot().channels).toHaveLength(1);
    expect(controller.getSnapshot().channels[0].application).toBe('Maya');

    // Settling the stale list from A must not overwrite scope B.
    resolveStaleListA?.([makeInfo({ instance: INSTANCE, application: 'StaleApp', sentMs: Date.now() })]);
    await flush();
    expect(controller.getSnapshot().channels[0].application).toBe('Maya');

    controller.dispose();
  });

  it('restarts frame polling across visibility hide/restore while a frame request is unresolved', async () => {
    let visible = true;
    let visibilityCb: (() => void) | undefined;
    let resolveHungFrame: ((value: ScreenFrame) => void) | undefined;
    let frameCall = 0;

    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ sentMs: Date.now() })]),
      frame: vi.fn(async () => {
        frameCall += 1;
        if (frameCall === 1) {
          return new Promise<ScreenFrame>((resolve) => {
            resolveHungFrame = resolve;
          });
        }
        return makeFrame({ seq: frameCall, sentMs: Date.now() });
      }),
      control: vi.fn(async () => 'req-1'),
    };

    const controller = createAgentScreenController({
      transport,
      scope: SCOPE_A,
      isVisible: () => visible,
      subscribeVisibility: (cb) => {
        visibilityCb = cb;
        return () => {
          visibilityCb = undefined;
        };
      },
    });
    controller.start();
    await flush();
    expect(resolveHungFrame).toBeDefined();

    visible = false;
    visibilityCb?.();
    visible = true;
    visibilityCb?.();
    await flush();

    expect(controller.getSnapshot().liveFrame?.seq).toBe(2);
    expect(controller.getSnapshot().connectionStatus).toBe('live');

    resolveHungFrame?.(makeFrame({ seq: 1, sentMs: Date.now() }));
    await flush();
    expect(controller.getSnapshot().liveFrame?.seq).toBe(2);

    controller.dispose();
  });

  it('preserves in-flight control lifetime across hide/restore and unlocks on matching ack or rejection', async () => {
    let visible = true;
    let visibilityCb: (() => void) | undefined;
    let resolveControl: ((id: string) => void) | undefined;
    let rejectControl: ((err: Error) => void) | undefined;
    let currentFrame = makeFrame({ seq: 1, ack: null });

    const control = vi.fn(
      () =>
        new Promise<string>((resolve, reject) => {
          resolveControl = resolve;
          rejectControl = reject;
        }),
    );

    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ sentMs: Date.now() })]),
      frame: vi.fn(async () => ({ ...currentFrame, sentMs: Date.now() })),
      control,
    };

    const controller = createAgentScreenController({
      transport,
      scope: SCOPE_A,
      isVisible: () => visible,
      subscribeVisibility: (cb) => {
        visibilityCb = cb;
        return () => {
          visibilityCb = undefined;
        };
      },
    });
    controller.start();
    await flush();

    // Start control, then hide before transport.control resolves.
    const sendPromise = controller.sendControl('pause');
    expect(controller.getSnapshot().handoff.status).toBe('sending');

    visible = false;
    visibilityCb?.();

    // Control resolves while hidden — request ID must be retained.
    resolveControl?.('req-hidden-1');
    expect(await sendPromise).toBe('req-hidden-1');
    expect(controller.getSnapshot().handoff).toMatchObject({
      status: 'pending',
      requestId: 'req-hidden-1',
    });

    // Restore visibility: duplicate sends stay blocked until matching ack arrives.
    visible = true;
    visibilityCb?.();
    await flush();
    expect(await controller.sendControl('pause')).toBeNull();
    expect(control).toHaveBeenCalledTimes(1);

    currentFrame = makeFrame({ seq: 2, owner: 'paused', ack: 'req-hidden-1' });
    vi.advanceTimersByTime(60);
    await flush();
    expect(controller.getSnapshot().handoff.status).toBe('idle');

    // Rejection while hidden must release the lock instead of wedging in 'sending'.
    const failPromise = controller.sendControl('take');
    visible = false;
    visibilityCb?.();
    rejectControl?.(new Error('offline'));
    expect(await failPromise).toBeNull();
    expect(controller.getSnapshot().handoff.status).toBe('rejected');

    visible = true;
    visibilityCb?.();
    await flush();
    expect(controller.getSnapshot().handoff.status).toBe('rejected');
    const retryPromise = controller.sendControl('take');
    expect(controller.getSnapshot().handoff.status).toBe('sending');
    resolveControl?.('req-after-reject');
    expect(await retryPromise).toBe('req-after-reject');

    controller.dispose();
  });

  it('rejects obsolete window refresh after switching channels during take-back', async () => {
    const INSTANCE_Y = 'fedcba9876543210fedcba9876543210';
    let resolveTakeBackX: (() => void) | undefined;

    const listWindows = vi.fn(async (_s: ScreenScope, inst: string) =>
      inst === INSTANCE
        ? [{ id: 'wx', title: 'Stale X Window', application: 'Blender' }]
        : [{ id: 'wy', title: 'Active Y Window', application: 'Maya' }],
    );
    const takeBackWindow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveTakeBackX = resolve;
        }),
    );

    const transport: ScreenTransport = {
      list: vi.fn(async () => [
        makeInfo({ instance: INSTANCE, application: 'Blender', sentMs: Date.now() }),
        makeInfo({ instance: INSTANCE_Y, application: 'Maya', sentMs: Date.now() }),
      ]),
      frame: vi.fn(async (_s: ScreenScope, inst: string) =>
        makeFrame({
          instance: inst,
          application: inst === INSTANCE ? 'Blender' : 'Maya',
          sentMs: Date.now(),
        }),
      ),
      control: vi.fn(async () => 'req-1'),
      listWindows,
      takeBackWindow,
    };

    const controller = createAgentScreenController({ transport, scope: SCOPE_A });
    controller.start();
    await flush();

    controller.selectChannel(INSTANCE);
    await flush();
    await flush();
    expect(controller.getSnapshot().windows[0]?.id).toBe('wx');

    const takeBackPromise = controller.takeBackWindow('wx');
    controller.selectChannel(INSTANCE_Y);
    await flush();
    await flush();
    expect(controller.getSnapshot().windows[0]?.id).toBe('wy');

    const callsBefore = listWindows.mock.calls.length;
    resolveTakeBackX?.();
    await takeBackPromise;
    await flush();

    expect(listWindows.mock.calls.length).toBe(callsBefore);
    expect(controller.getSnapshot().windows[0]?.id).toBe('wy');

    controller.dispose();
  });

  it('preserves pending control lock across transient list outages and resets on binding change', async () => {
    let listMode: 'ok' | 'empty' | 'throw' | 'new-pid' = 'ok';
    let currentFrame = makeFrame({ seq: 1, ack: null });
    let resolveControl: ((id: string) => void) | undefined;
    const control = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveControl = resolve;
        }),
    );

    const transport: ScreenTransport = {
      list: vi.fn(async () => {
        if (listMode === 'throw') throw new Error('temporary outage');
        if (listMode === 'empty') return [];
        if (listMode === 'new-pid') return [makeInfo({ pid: 999, sentMs: Date.now() })];
        return [makeInfo({ sentMs: Date.now() })];
      }),
      frame: vi.fn(async () => ({
        ...currentFrame,
        pid: listMode === 'new-pid' ? 999 : 123,
        sentMs: Date.now(),
      })),
      control,
    };

    const controller = createAgentScreenController({ transport, scope: SCOPE_A });
    controller.start();
    await flush();

    // Start control, then hit a transient list failure before control resolves.
    const sendPromise = controller.sendControl('pause');
    expect(controller.getSnapshot().handoff.status).toBe('sending');

    listMode = 'throw';
    vi.advanceTimersByTime(1000);
    await flush();
    expect(controller.getSnapshot().connectionStatus).toBe('unavailable');
    expect(controller.getSnapshot().handoff.status).toBe('sending');

    // Control resolves during outage; pending lock must survive.
    resolveControl?.('req-outage-1');
    expect(await sendPromise).toBe('req-outage-1');
    expect(controller.getSnapshot().handoff).toMatchObject({
      status: 'pending',
      requestId: 'req-outage-1',
    });

    // Empty list response must also keep the lock intact.
    listMode = 'empty';
    vi.advanceTimersByTime(1000);
    await flush();
    expect(controller.getSnapshot().connectionStatus).toBe('disconnected');
    expect(controller.getSnapshot().handoff).toMatchObject({
      status: 'pending',
      requestId: 'req-outage-1',
    });

    // When the same binding returns, duplicate control must remain blocked until ack arrives.
    listMode = 'ok';
    vi.advanceTimersByTime(1000);
    await flush();
    expect(controller.getSnapshot().connectionStatus).toBe('live');
    expect(await controller.sendControl('pause')).toBeNull();
    expect(control).toHaveBeenCalledTimes(1);

    // A matching ack unlocks normally.
    currentFrame = makeFrame({ seq: 2, owner: 'paused', ack: 'req-outage-1' });
    vi.advanceTimersByTime(60);
    await flush();
    expect(controller.getSnapshot().handoff.status).toBe('idle');

    // A confirmed binding change (different PID) must reset any pending lock from the old PID.
    const secondSend = controller.sendControl('take');
    resolveControl?.('req-old-pid');
    await secondSend;
    expect(controller.getSnapshot().handoff.status).toBe('pending');

    listMode = 'new-pid';
    currentFrame = makeFrame({ seq: 1, owner: 'agent', ack: null });
    vi.advanceTimersByTime(1000);
    await flush();
    expect(controller.getSnapshot().handoff.status).toBe('idle');

    controller.dispose();
  });

  it('does not throw or invoke transport.control if a subscriber synchronously disposes or switches scope during sending emit', async () => {
    const control = vi.fn(async () => 'req-should-not-send');
    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ sentMs: Date.now() })]),
      frame: vi.fn(async () => makeFrame({ seq: 1, sentMs: Date.now() })),
      control,
    };

    // Case 1: subscriber calls setScope synchronously when handoff becomes 'sending'.
    const controllerScopeSwitch = createAgentScreenController({ transport, scope: SCOPE_A });
    controllerScopeSwitch.subscribe(() => {
      if (controllerScopeSwitch.getSnapshot().handoff.status === 'sending') {
        controllerScopeSwitch.setScope(SCOPE_B);
      }
    });
    controllerScopeSwitch.start();
    await flush();
    expect(await controllerScopeSwitch.sendControl('pause')).toBeNull();
    expect(control).not.toHaveBeenCalled();
    controllerScopeSwitch.dispose();

    // Case 2: subscriber calls dispose synchronously when handoff becomes 'sending'.
    const controllerDispose = createAgentScreenController({ transport, scope: SCOPE_A });
    controllerDispose.subscribe(() => {
      if (controllerDispose.getSnapshot().handoff.status === 'sending') {
        controllerDispose.dispose();
      }
    });
    controllerDispose.start();
    await flush();
    expect(await controllerDispose.sendControl('pause')).toBeNull();
    expect(control).not.toHaveBeenCalled();
  });

  it('ignores out-of-order listWindows responses and does not roll back windows from same-seq cached frames', async () => {
    let resolveStaleWindows: ((w: Array<{ id: string; title: string; application: string; lent?: boolean }>) => void) | undefined;
    let listWinCall = 0;
    let returnInlineWindows = true;

    const listWindows = vi.fn(async () => {
      listWinCall += 1;
      if (listWinCall === 1) {
        return new Promise<Array<{ id: string; title: string; application: string; lent?: boolean }>>((resolve) => {
          resolveStaleWindows = resolve;
        });
      }
      return [];
    });
    const takeBackWindow = vi.fn(async () => {
      returnInlineWindows = false;
    });

    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ sentMs: Date.now() })]),
      frame: vi.fn(async () =>
        makeFrame({
          seq: 1,
          sentMs: Date.now(),
          windows: returnInlineWindows
            ? [{ id: 'w-1', title: 'Chrome', application: 'Chrome', lent: true }]
            : undefined,
        }),
      ),
      control: vi.fn(async () => 'req-1'),
      listWindows,
      takeBackWindow,
    };

    const controller = createAgentScreenController({ transport, scope: SCOPE_A });
    controller.start();
    await flush();
    expect(controller.getSnapshot().windows).toHaveLength(1);

    // Next frame poll drops inline windows, kicking off an in-flight listWindows call (#1).
    returnInlineWindows = false;
    vi.advanceTimersByTime(60);
    await flush();
    expect(resolveStaleWindows).toBeDefined();

    // takeBackWindow completes and refreshes windows (#2 -> []).
    expect(await controller.takeBackWindow('w-1')).toBe(true);
    expect(controller.getSnapshot().windows).toEqual([]);

    // Stale listWindows (#1) resolving late must NOT overwrite [].
    resolveStaleWindows?.([{ id: 'w-1', title: 'Chrome', application: 'Chrome', lent: true }]);
    await flush();
    expect(controller.getSnapshot().windows).toEqual([]);

    // Same-seq frame without inline windows must NOT restore cached prior.windows from advanceScreenFrame.
    vi.advanceTimersByTime(60);
    await flush();
    expect(controller.getSnapshot().windows).toEqual([]);
    expect(listWinCall).toBeGreaterThanOrEqual(2);

    controller.dispose();
  });
});
