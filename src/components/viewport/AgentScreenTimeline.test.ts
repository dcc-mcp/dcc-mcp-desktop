import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenReplayEntry } from '@dcc-mcp/agent-screen/types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { current?: number; total?: number; defaultValue?: string }) => {
      if (options?.current !== undefined && options?.total !== undefined) {
        return `${options.current} / ${options.total}`;
      }
      return options?.defaultValue ?? key;
    },
  }),
}));

import { AgentScreenTimeline } from './AgentScreenTimeline';

const ENTRIES: ScreenReplayEntry[] = [
  { seq: 1, epoch: 1, owner: 'agent', stage: 'planning', progress: 20, sentMs: 1000, jpeg: '/9j/1' },
  { seq: 2, epoch: 1, owner: 'agent', stage: 'building', progress: 50, sentMs: 2000, jpeg: '/9j/2' },
  { seq: 3, epoch: 1, owner: 'human', stage: 'verified', progress: 100, sentMs: 3000, jpeg: '/9j/3' },
];

let ui: ReactTestRenderer | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(async () => {
  if (ui) {
    await act(async () => {
      ui?.unmount();
    });
    ui = undefined;
  }
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('AgentScreenTimeline', () => {
  it('hides itself when fewer than two frames exist', async () => {
    await act(async () => {
      ui = create(
        h(AgentScreenTimeline, {
          entries: [ENTRIES[0]],
          replayIndex: null,
          isReplaying: false,
          onScrub: vi.fn(),
          onJumpToLive: vi.fn(),
          stageLabel: (s) => s,
        }),
      );
    });
    expect(ui!.toJSON()).toBeNull();
  });

  it('supports onInput, onChange, and pointer drag stepping without rendering buttons at live edge', async () => {
    const onScrub = vi.fn();
    const onJumpToLive = vi.fn();
    const trackNode = {
      getBoundingClientRect: () => ({ left: 100, width: 200 }),
      setPointerCapture: vi.fn(),
    };

    await act(async () => {
      ui = create(
        h(AgentScreenTimeline, {
          entries: ENTRIES,
          replayIndex: null,
          isReplaying: false,
          onScrub,
          onJumpToLive,
          stageLabel: (s) => `stage:${s}`,
        }),
        {
          createNodeMock: (el) => {
            if (el.props['data-testid'] === 'agent-screen-timeline-track') return trackNode;
            return {};
          },
        },
      );
    });

    // Live edge must render zero buttons so parent button contracts remain unambiguous.
    expect(ui!.root.findAllByType('button')).toHaveLength(0);

    const fill = ui!.root.findByProps({ 'data-testid': 'agent-screen-timeline-fill' });
    expect(fill.props.style.width).toBe('100%');

    const slider = ui!.root.findByType('input');
    await act(async () => {
      slider.props.onInput({ currentTarget: { value: '0' } });
      slider.props.onChange({ currentTarget: { value: '1' } });
      slider.props.onInput({ currentTarget: { value: 'not-a-number' } });
      slider.props.onChange({ currentTarget: { value: '99' } });
    });
    expect(onScrub).toHaveBeenNthCalledWith(1, 0);
    expect(onScrub).toHaveBeenNthCalledWith(2, 1);
    expect(onScrub).toHaveBeenNthCalledWith(3, 2);

    const track = ui!.root.findByProps({ 'data-testid': 'agent-screen-timeline-track' });
    await act(async () => {
      track.props.onPointerDown({ button: 2, pointerId: 1, clientX: 200, currentTarget: trackNode });
      track.props.onPointerMove({ buttons: 0, clientX: 150, currentTarget: trackNode });
      track.props.onPointerDown({ button: 0, pointerId: 1, clientX: 200, currentTarget: trackNode });
      track.props.onPointerMove({ buttons: 1, clientX: 100, currentTarget: trackNode });
      track.props.onPointerUp();
      track.props.onPointerCancel();
    });
    expect(onScrub).toHaveBeenNthCalledWith(4, 1);
    expect(onScrub).toHaveBeenNthCalledWith(5, 0);
  });

  it('clamps out-of-range replay index and handles zero-width track bounds', async () => {
    const onScrub = vi.fn();
    const zeroTrack = { getBoundingClientRect: () => ({ left: 0, width: 0 }), setPointerCapture: vi.fn() };
    await act(async () => {
      ui = create(
        h(AgentScreenTimeline, {
          entries: ENTRIES,
          replayIndex: 99,
          isReplaying: true,
          onScrub,
          onJumpToLive: vi.fn(),
          stageLabel: (s) => s,
        }),
        {
          createNodeMock: (el) => {
            if (el.props['data-testid'] === 'agent-screen-timeline-track') return zeroTrack;
            return {};
          },
        },
      );
    });
    const fill = ui!.root.findByProps({ 'data-testid': 'agent-screen-timeline-fill' });
    expect(fill.props.style.width).toBe('100%');
    const track = ui!.root.findByProps({ 'data-testid': 'agent-screen-timeline-track' });
    await act(async () => {
      track.props.onPointerDown({ button: 0, pointerId: 1, clientX: 50, currentTarget: zeroTrack });
      track.props.onPointerUp();
    });
    expect(onScrub).toHaveBeenCalledWith(0);
  });

  it('shows the jump-to-live button only while replaying', async () => {
    const onJumpToLive = vi.fn();
    await act(async () => {
      ui = create(
        h(AgentScreenTimeline, {
          entries: ENTRIES,
          replayIndex: 0,
          isReplaying: true,
          onScrub: vi.fn(),
          onJumpToLive,
          stageLabel: (s) => s,
        }),
      );
    });

    const fill = ui!.root.findByProps({ 'data-testid': 'agent-screen-timeline-fill' });
    expect(fill.props.style.width).toBe('0%');

    const jumpBtn = ui!.root.findByProps({ 'data-testid': 'agent-screen-jump-live' });
    await act(async () => {
      jumpBtn.props.onClick();
    });
    expect(onJumpToLive).toHaveBeenCalledTimes(1);
  });

  it('exposes visible keyboard focus styling linked to the transparent range input', async () => {
    await act(async () => {
      ui = create(
        h(AgentScreenTimeline, {
          entries: ENTRIES,
          replayIndex: 1,
          isReplaying: true,
          onScrub: vi.fn(),
          onJumpToLive: vi.fn(),
          stageLabel: (s) => s,
        }),
      );
    });

    const slider = ui!.root.findByType('input');
    expect(String(slider.props.className)).toContain('peer');
    expect(String(slider.props.className)).toContain('opacity-0');

    const thumb = ui!.root.find(
      (node) => node.type === 'span' && String(node.props.className ?? '').includes('peer-focus-visible:ring-'),
    );
    expect(thumb).toBeDefined();
  });
});
