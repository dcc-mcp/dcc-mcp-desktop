import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISPLAY_TTL_MS, type DisplayFrame, type DisplayInfo, type DisplayScope } from '../../api/privateDisplay';

const { listMock, frameMock, controlMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  frameMock: vi.fn(),
  controlMock: vi.fn(),
}));

vi.mock('../../api/privateDisplay', async () => {
  const actual = await vi.importActual<typeof import('../../api/privateDisplay')>('../../api/privateDisplay');
  return {
    ...actual,
    privateDisplay: {
      ...actual.privateDisplay,
      list: listMock,
      frame: frameMock,
      control: controlMock,
    },
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { PrivateDisplayMonitor } from './PrivateDisplayMonitor';

const SCOPE: DisplayScope = {
  account: JSON.stringify(['http://127.0.0.1:7474', 'local']),
  workspace: '/workspace/demo',
  session: 'session-1',
};

const INSTANCE = '0123456789abcdef0123456789abcdef';

function makeInfo(overrides: Partial<DisplayInfo> = {}): DisplayInfo {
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
    width: 8,
    height: 6,
    stage: 'building',
    progress: 50,
    ack: null,
    controls: true,
    ...overrides,
  };
}

function makeFrame(overrides: Partial<DisplayFrame> = {}): DisplayFrame {
  return {
    ...makeInfo(),
    jpeg: '/9j/4AAQSkZJRg==',
    ...overrides,
  };
}

let ui: ReactTestRenderer | undefined;
let docEvents: EventTarget;
let docStub: { hidden: boolean; addEventListener: EventTarget['addEventListener']; removeEventListener: EventTarget['removeEventListener'] };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  docEvents = new EventTarget();
  docStub = {
    hidden: false,
    addEventListener: docEvents.addEventListener.bind(docEvents),
    removeEventListener: docEvents.removeEventListener.bind(docEvents),
  };
  vi.stubGlobal('document', docStub);
});

async function setHidden(hidden: boolean) {
  docStub.hidden = hidden;
  await act(async () => {
    docEvents.dispatchEvent(new Event('visibilitychange'));
  });
}

afterEach(async () => {
  if (ui) {
    await act(async () => {
      ui?.unmount();
    });
    ui = undefined;
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advancePoll(ms = 25) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
  await flush();
}

describe('PrivateDisplayMonitor control acknowledgement safety', () => {
  it('keeps buttons disabled with rejected status after ack timeout until matching ack arrives', async () => {
    const info = makeInfo();
    let currentFrame = makeFrame({ seq: 1, ack: null });
    listMock.mockResolvedValue([info]);
    frameMock.mockImplementation(async () => ({ ...currentFrame, sentMs: Date.now() }));
    controlMock.mockResolvedValue('req-1');

    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE }));
    });
    await flush();

    const pauseBtn = () => ui!.root.findByType('button');
    expect(pauseBtn().props.disabled).toBe(false);

    await act(async () => {
      pauseBtn().props.onClick();
    });
    await flush();

    expect(controlMock).toHaveBeenCalledTimes(1);
    expect(pauseBtn().props.disabled).toBe(true);
    expect(ui!.root.findAllByProps({ role: 'status' }).some((n) => n.children.includes('displayMonitor.pending'))).toBe(true);

    // An unrelated ack arrives halfway through timeout — it must not reset or unlock.
    currentFrame = makeFrame({ seq: 2, ack: 'other-req' });
    await act(async () => {
      vi.advanceTimersByTime(DISPLAY_TTL_MS - 500);
    });
    await flush();
    expect(pauseBtn().props.disabled).toBe(true);

    // After the original timeout expires, buttons stay locked to avoid duplicate clicks.
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    await flush();
    expect(pauseBtn().props.disabled).toBe(true);
    expect(ui!.root.findAllByProps({ role: 'status' }).some((n) => n.children.includes('displayMonitor.rejected'))).toBe(true);

    // When the matching signed ack finally arrives, buttons converge and unlock.
    currentFrame = makeFrame({ seq: 3, ack: 'req-1' });
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    await flush();
    expect(pauseBtn().props.disabled).toBe(false);
  });

  it('unlocks buttons immediately when control publication itself is rejected', async () => {
    listMock.mockResolvedValue([makeInfo()]);
    frameMock.mockImplementation(async () => makeFrame({ sentMs: Date.now() }));
    controlMock.mockRejectedValue(new Error('unavailable'));

    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE }));
    });
    await flush();

    const pauseBtn = () => ui!.root.findByType('button');
    await act(async () => {
      pauseBtn().props.onClick();
    });
    await flush();

    expect(pauseBtn().props.disabled).toBe(false);
    expect(ui!.root.findAllByProps({ role: 'status' }).some((n) => n.children.includes('displayMonitor.rejected'))).toBe(true);
  });

  it('scrubs recorded replay frames and returns to live edge via jump button', async () => {
    const info = makeInfo();
    let seq = 1;
    listMock.mockResolvedValue([info]);
    frameMock.mockImplementation(async () =>
      makeFrame({
        seq,
        stage: seq === 1 ? 'planning' : 'building',
        progress: seq * 40,
        sentMs: Date.now(),
        jpeg: `/9j/step-${seq}`,
      }),
    );

    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE }));
    });
    await flush();

    seq = 2;
    await act(async () => {
      vi.advanceTimersByTime(60);
    });
    await flush();

    const slider = ui!.root.findByType('input');
    await act(async () => {
      slider.props.onInput({ currentTarget: { value: '0' } });
    });

    const stage = ui!.root.findByProps({ 'data-testid': 'dcc-live-viewport-stage' });
    expect(stage.props['data-replaying']).toBe('true');

    const jumpLive = ui!.root.findByProps({ 'data-testid': 'agent-screen-jump-live' });
    await act(async () => {
      jumpLive.props.onClick();
    });
    expect(ui!.root.findByProps({ 'data-testid': 'dcc-live-viewport-stage' }).props['data-replaying']).toBe('false');
  });

  it('renders opened windows and triggers take-back when an injected transport supports it', async () => {
    const takeBackWindow = vi.fn(async () => {});
    const transport = {
      list: vi.fn(async () => [makeInfo({ sentMs: Date.now() })]),
      frame: vi.fn(async () => makeFrame({ sentMs: Date.now() })),
      control: vi.fn(async () => 'req-1'),
      listWindows: vi.fn(async () => [{ id: 'w-1', title: 'Scene.blend', application: 'Blender', lent: true }]),
      takeBackWindow,
    };

    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE, transport }));
    });
    await flush();

    const takeBackBtn = ui!.root.findByProps({ 'data-testid': 'take-back-w-1' });
    await act(async () => {
      takeBackBtn.props.onClick();
    });
    await flush();

    expect(takeBackWindow).toHaveBeenCalledWith(SCOPE, INSTANCE, 'w-1');
  });

  it('preserves pending ack lock when parent passes a fresh equivalent scope object', async () => {
    const info = makeInfo();
    listMock.mockResolvedValue([info]);
    frameMock.mockImplementation(async () => makeFrame({ sentMs: Date.now() }));
    controlMock.mockResolvedValue('req-eq-1');

    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: { ...SCOPE } }));
    });
    await flush();

    const pauseBtn = () => ui!.root.findByType('button');
    await act(async () => {
      pauseBtn().props.onClick();
    });
    await flush();
    expect(pauseBtn().props.disabled).toBe(true);

    await act(async () => {
      ui!.update(h(PrivateDisplayMonitor, { scope: { ...SCOPE } }));
    });
    await flush();
    expect(pauseBtn().props.disabled).toBe(true);
    expect(controlMock).toHaveBeenCalledTimes(1);
  });
});

describe('PrivateDisplayMonitor fail-closed frame lifecycle', () => {
  it('waits for an explicit instance when multiple channels share a session', async () => {
    const second = makeInfo({ instance: 'abcdef0123456789abcdef0123456789', pid: 987, hwnd: 654 });
    listMock.mockResolvedValue([makeInfo(), second]);
    frameMock.mockResolvedValue(makeFrame({ ...second, owner: 'human', stage: 'clarify' }));

    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE }));
    });
    await flush();
    expect(frameMock).not.toHaveBeenCalled();
    expect(ui!.root.findByProps({ role: 'status' }).children).toContain('displayMonitor.select');
    await act(async () => {
      ui!.root.findByType('select').props.onChange({ currentTarget: { value: second.instance } });
    });
    await flush();
    expect(frameMock).toHaveBeenCalledExactlyOnceWith(SCOPE, second.instance, expect.any(Number));
    expect(ui!.root.findByType('select').props.value).toBe(second.instance);
    expect(ui!.root.findByProps({ 'data-testid': 'private-display-handoff-prompt' }).children)
      .toContain('displayMonitor.handoffPrompt');
  });

  it('counts live X11 frames without recording replay scrubs as incoming frames', async () => {
    const host = {
      location: { search: '?dcc_buddy_x11=1' },
      __DCC_BUDDY_X11_FRAME_METRICS__: undefined,
    };
    vi.stubGlobal('window', host);
    let seq = 0;
    listMock.mockResolvedValue([makeInfo()]);
    frameMock.mockImplementation(async () => makeFrame({ seq: ++seq, jpeg: `/9j/frame-${seq}` }));

    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE }));
    });
    await flush();
    await advancePoll();
    await act(async () => {
      ui!.root.findByType('input').props.onInput({ currentTarget: { value: '0' } });
    });
    expect(ui!.root.findByProps({ 'data-testid': 'dcc-live-viewport-stage' }).props['data-replaying']).toBe('true');
    expect(host.__DCC_BUDDY_X11_FRAME_METRICS__).toMatchObject({
      received: 2,
      changed: 2,
      lastSeq: 2,
      samples: [{ seq: 1 }, { seq: 2 }],
    });
  });

  it('shows the first frame immediately after a visibility restore within the 200ms throttle window', async () => {
    const info = makeInfo();
    let seq = 0;
    listMock.mockResolvedValue([info]);
    // A single frame per poll; each response carries a fresh sequence and timestamp.
    frameMock.mockImplementation(async () => makeFrame({ seq: ++seq, sentMs: Date.now() }));

    // Provide a real DOM-like node for the <img> so showImage can assign src.
    // Without this, imageRef.current stays null and the src assignment is never
    // exercised, letting a regression that removes it pass both image-count checks.
    const preview = { src: '', removeAttribute: () => { preview.src = ''; } } as unknown as HTMLImageElement;
    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE }), {
        createNodeMock: (element) => element.type === 'img' ? preview : null,
      });
    });
    await flush();
    expect(ui!.root.findAllByType('img').length).toBe(1);
    expect(preview.src).toMatch(/^data:image\/jpeg;base64,/);

    // Hide, then restore almost immediately. The discard() in onVisibility must
    // reset the throttle clock so the next frame is not swallowed.
    await setHidden(true);
    expect(ui!.root.findAllByType('img').length).toBe(0);
    preview.src = '';
    await setHidden(false);
    await flush();
    expect(ui!.root.findAllByType('img').length).toBe(1);
    expect(preview.src).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('paints the newest JPEG after a deferred frame without rolling back', async () => {
    const info = makeInfo();
    listMock.mockResolvedValue([info]);
    const jpegA = '/9j/AAAA';
    const jpegB = '/9j/BBBB';
    let seq = 0;
    frameMock.mockImplementation(async () => makeFrame({
      seq: ++seq,
      jpeg: seq === 1 ? jpegA : jpegB,
      sentMs: Date.now(),
    }));

    const preview = { src: '', removeAttribute() { this.src = ''; } } as unknown as HTMLImageElement;
    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE }), {
        createNodeMock: (element) => element.type === 'img' ? preview : null,
      });
    });
    await flush();
    // The first frame is deferred while <img> is unmounted, then applied by the
    // [frame] effect once it mounts.
    expect(preview.src).toBe('data:image/jpeg;base64,' + jpegA);

    // A newer frame with different JPEG data is painted directly. showImage()
    // clears any deferred frame on a direct write so the delayed effect cannot
    // roll the preview back to the older JPEG.
    await advancePoll();
    expect(preview.src).toBe('data:image/jpeg;base64,' + jpegB);
    await flush();
    expect(preview.src).toBe('data:image/jpeg;base64,' + jpegB);
  });

  it('fails closed and clears the rendered frame after consecutive poll failures', async () => {
    const info = makeInfo();
    listMock.mockResolvedValue([info]);
    let fail = false;
    frameMock.mockImplementation(async () => {
      if (fail) throw new Error('channel broken');
      return makeFrame({ seq: 1, sentMs: Date.now() });
    });

    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE }));
    });
    await flush();
    expect(ui!.root.findAllByType('img').length).toBe(1);

    // Two consecutive transient failures must be tolerated: the image stays.
    // A discard after the first or second failure would clear it early and
    // still leave the final count at 0, so assert after each step here.
    fail = true;
    await advancePoll();
    expect(ui!.root.findAllByType('img').length).toBe(1);
    await advancePoll();
    expect(ui!.root.findAllByType('img').length).toBe(1);

    // A successful poll here must reset the running failure count. It happens
    // before any discard, so the reset can only come from the success — placing
    // it after a discard would let discard()'s own reset hide a broken success
    // path. After this success, two more failures must once again be tolerated.
    fail = false;
    await advancePoll();
    expect(ui!.root.findAllByType('img').length).toBe(1);

    fail = true;
    await advancePoll();
    expect(ui!.root.findAllByType('img').length).toBe(1);
    await advancePoll();
    expect(ui!.root.findAllByType('img').length).toBe(1);
    // The third consecutive failure after the reset crosses the threshold and
    // fails closed.
    await advancePoll();
    expect(ui!.root.findAllByType('img').length).toBe(0);
  });

  it('paints frames immediately at 25ms cadence while throttling metadata-unchanged React commits to 200ms', async () => {
    const info = makeInfo();
    let seq = 0;
    listMock.mockResolvedValue([info]);
    frameMock.mockImplementation(async () => {
      seq += 1;
      return makeFrame({
        seq,
        stage: 'building',
        progress: 50,
        jpeg: `/9j/frame-${seq}`,
        sentMs: Date.now(),
      });
    });

    const preview = { src: '', removeAttribute() { this.src = ''; } } as unknown as HTMLImageElement;
    await act(async () => {
      ui = create(h(PrivateDisplayMonitor, { scope: SCOPE }), {
        createNodeMock: (element) => (element.type === 'img' ? preview : null),
      });
    });
    await flush();
    expect(preview.src).toBe('data:image/jpeg;base64,/9j/frame-1');

    // Frame 2 crosses the replay timeline visibility threshold (1 -> 2), so it commits immediately.
    await advancePoll(25);
    expect(preview.src).toBe('data:image/jpeg;base64,/9j/frame-2');
    const fillAfter2 = ui!.root.findByProps({ 'data-testid': 'agent-screen-timeline-fill' });
    expect(ui!.root.findByType('input').props.max).toBe(1);
    expect(fillAfter2.props.style.width).toBe('100%');

    // Frames 3..5 arrive within the 200ms window with identical metadata:
    // direct <img> src MUST update immediately, while React snapshot max stays throttled at 1.
    await advancePoll(25);
    await advancePoll(25);
    await advancePoll(25);
    expect(preview.src).toBe('data:image/jpeg;base64,/9j/frame-5');
    expect(ui!.root.findByType('input').props.max).toBe(1);

    // Once 200ms elapses from the last commit, the next frame commits the updated snapshot.
    await advancePoll(125);
    expect(ui!.root.findByType('input').props.max).toBeGreaterThanOrEqual(4);
  });
});
