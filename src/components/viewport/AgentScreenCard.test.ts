import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenChannelInfo, ScreenFrame, ScreenScope, ScreenTransport } from '@dcc-mcp/agent-screen/types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }),
}));

import { AgentScreenCard } from './AgentScreenCard';

const SCOPE: ScreenScope = { account: 'local', workspace: '/ws/demo', session: 's-1' };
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
  return { ...makeInfo(), jpeg: '/9j/4AAQSkZJRg==', ...overrides };
}

let ui: ReactTestRenderer | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const events = new EventTarget();
  vi.stubGlobal('document', {
    hidden: false,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  });
});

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
    await Promise.resolve();
  });
}

describe('AgentScreenCard', () => {
  it('streams from an injected transport, highlights attention states, and triggers open/control callbacks', async () => {
    const control = vi.fn(async () => 'req-1');
    const onOpenStage = vi.fn();
    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ owner: 'paused', sentMs: Date.now() })]),
      frame: vi.fn(async () => makeFrame({ owner: 'paused', stage: 'clarify', sentMs: Date.now() })),
      control,
    };

    await act(async () => {
      ui = create(h(AgentScreenCard, { scope: SCOPE, transport, onOpenStage }));
    });
    await flush();

    const card = ui!.root.findByProps({ 'data-testid': 'agent-screen-card' });
    expect(card.props['data-attention']).toBe('true');

    const openBtn = ui!.root.findByProps({ 'data-testid': 'agent-screen-card-open' });
    await act(async () => {
      openBtn.props.onClick();
    });
    expect(onOpenStage).toHaveBeenCalledTimes(1);

    const actionBtn = ui!.root.findByProps({ 'data-testid': 'agent-screen-card-action' });
    await act(async () => {
      actionBtn.props.onClick();
    });
    await flush();
    expect(control).toHaveBeenCalledWith(SCOPE, INSTANCE, 1, 'take');
  });

  it('keeps return-to-assistant reachable on verified human-owned Blender frames without onOpenStage', async () => {
    const control = vi.fn(async () => 'req-resume');
    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ owner: 'human', stage: 'verified', sentMs: Date.now() })]),
      frame: vi.fn(async () => makeFrame({ owner: 'human', stage: 'verified', sentMs: Date.now() })),
      control,
    };

    await act(async () => {
      ui = create(h(AgentScreenCard, { scope: SCOPE, transport }));
    });
    await flush();

    const actionBtn = ui!.root.findByProps({ 'data-testid': 'agent-screen-card-action' });
    await act(async () => {
      actionBtn.props.onClick();
    });
    await flush();
    expect(control).toHaveBeenCalledWith(SCOPE, INSTANCE, 1, 'resume');
  });

  it('preserves controller and pending ack lock when parent passes a fresh equivalent scope object', async () => {
    const control = vi.fn(async () => 'req-lock-1');
    const transport: ScreenTransport = {
      list: vi.fn(async () => [makeInfo({ sentMs: Date.now() })]),
      frame: vi.fn(async () => makeFrame({ sentMs: Date.now() })),
      control,
    };

    await act(async () => {
      ui = create(h(AgentScreenCard, { scope: { ...SCOPE }, transport }));
    });
    await flush();

    const actionBtn = () => ui!.root.findByProps({ 'data-testid': 'agent-screen-card-action' });
    await act(async () => {
      actionBtn().props.onClick();
    });
    await flush();
    expect(actionBtn().props.disabled).toBe(true);

    // Re-render with a new object carrying the exact same scope tuple.
    await act(async () => {
      ui!.update(h(AgentScreenCard, { scope: { ...SCOPE }, transport }));
    });
    await flush();
    expect(actionBtn().props.disabled).toBe(true);
    expect(control).toHaveBeenCalledTimes(1);
  });
});
