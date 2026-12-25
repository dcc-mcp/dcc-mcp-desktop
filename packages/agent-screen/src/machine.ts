import {
  DISPLAY_TTL_MS,
  advanceScreenFrame,
  availableScreenActions,
  isCurrentScreen,
  needsHumanHandoff,
  sameScreenBinding,
  sameScreenScope,
} from './protocol.js';
import {
  DEFAULT_MAX_REPLAY_FRAMES,
  appendReplayFrame,
  clampReplayIndex,
  resolveDisplayedFrame,
} from './replay.js';
import type {
  AgentScreenSnapshot,
  ScreenChannelInfo,
  ScreenCommand,
  ScreenConnectionStatus,
  ScreenFrame,
  ScreenHandoffState,
  ScreenReplayEntry,
  ScreenScope,
  ScreenTransport,
  ScreenWindowSummary,
} from './types.js';

export const DEFAULT_ACTIVE_POLL_MS = 50;
export const DEFAULT_IDLE_POLL_MS = 380;
export const DEFAULT_LIST_POLL_MS = 950;

export interface AgentScreenControllerOptions {
  transport: ScreenTransport;
  scope?: ScreenScope | null;
  now?: () => number;
  isVisible?: () => boolean;
  subscribeVisibility?: (cb: () => void) => () => void;
  maxReplayFrames?: number;
  activePollMs?: number;
  idlePollMs?: number;
  listPollMs?: number;
  maxPollFailures?: number;
}

export interface AgentScreenController {
  getSnapshot(): AgentScreenSnapshot;
  subscribe(listener: () => void): () => void;
  start(): void;
  dispose(): void;
  setScope(scope: ScreenScope | null): void;
  selectChannel(instance: string | undefined): void;
  sendControl(action: ScreenCommand): Promise<string | null>;
  scrubTo(index: number): void;
  jumpToLive(): void;
  takeBackWindow(windowId: string): Promise<boolean>;
}

const IDLE_HANDOFF: ScreenHandoffState = { status: 'idle' };

function defaultIsVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return !document.hidden;
}

function defaultSubscribeVisibility(cb: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  document.addEventListener('visibilitychange', cb);
  return () => document.removeEventListener('visibilitychange', cb);
}

function computeConnectionStatus(
  scope: ScreenScope | null,
  listFailed: boolean,
  channels: ScreenChannelInfo[],
  pinnedInstance: string | undefined,
  selectedChannel: ScreenChannelInfo | null,
  liveFrame: ScreenFrame | null,
): ScreenConnectionStatus {
  if (!scope) return 'no_scope';
  if (listFailed) return 'unavailable';
  if (!selectedChannel) {
    if (pinnedInstance) return 'disconnected';
    return channels.length > 0 ? 'select' : 'empty';
  }
  return liveFrame?.jpeg ? 'live' : 'waiting';
}

export function createAgentScreenController(
  options: AgentScreenControllerOptions,
): AgentScreenController {
  const {
    transport,
    now = () => Date.now(),
    isVisible = defaultIsVisible,
    subscribeVisibility = defaultSubscribeVisibility,
    maxReplayFrames = DEFAULT_MAX_REPLAY_FRAMES,
    activePollMs = DEFAULT_ACTIVE_POLL_MS,
    idlePollMs = DEFAULT_IDLE_POLL_MS,
    listPollMs = DEFAULT_LIST_POLL_MS,
  } = options;
  const maxPollFailures = Math.max(1, Math.floor(options.maxPollFailures ?? 1));

  let scope: ScreenScope | null = options.scope ?? null;
  let channels: ScreenChannelInfo[] = [];
  let pinnedInstance: string | undefined;
  let liveFrame: ScreenFrame | null = null;
  let replayFrames: ScreenReplayEntry[] = [];
  let replayIndex: number | null = null;
  let handoff: ScreenHandoffState = IDLE_HANDOFF;
  let windows: ScreenWindowSummary[] = [];
  let listFailed = false;

  let started = false;
  let disposed = false;
  let busy = false;
  let listTimer: ReturnType<typeof setTimeout> | undefined;
  let frameTimer: ReturnType<typeof setTimeout> | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let ackTimer: ReturnType<typeof setTimeout> | undefined;
  let listInFlightGen: number | null = null;
  let frameInFlightGen: number | null = null;
  let listGeneration = 0;
  let frameGeneration = 0;
  let windowsGeneration = 0;
  // Tracks the (scope, channel binding) lifetime independently of page visibility
  // and transient list outages so in-flight control requests and pending acks survive.
  let sessionGeneration = 0;
  let activeBinding: ScreenChannelInfo | null = null;
  let nextFrameDueMs = 0;
  let consecutivePollFailures = 0;
  let lastWindowsPollMs = 0;
  let unsubscribeVisibility: (() => void) | undefined;

  const listeners = new Set<() => void>();
  let snapshot: AgentScreenSnapshot = buildSnapshot();

  function getSelectedChannel(): ScreenChannelInfo | null {
    if (!pinnedInstance) return null;
    return channels.find((item) => item.instance === pinnedInstance) ?? null;
  }

  function buildSnapshot(): AgentScreenSnapshot {
    const selectedChannel = getSelectedChannel();
    const displayedFrame = resolveDisplayedFrame(liveFrame, replayFrames, replayIndex);
    const connectionStatus = computeConnectionStatus(
      scope,
      listFailed,
      channels,
      pinnedInstance,
      selectedChannel,
      liveFrame,
    );
    return {
      scope,
      channels,
      pinnedInstance,
      selectedChannel,
      liveFrame,
      displayedFrame,
      replayFrames,
      replayIndex,
      isReplaying: replayIndex !== null,
      availableActions: liveFrame ? availableScreenActions(liveFrame, now()) : [],
      handoff,
      windows,
      connectionStatus,
      needsHumanAttention: needsHumanHandoff(liveFrame),
      listFailed,
    };
  }

  function emit(): void {
    snapshot = buildSnapshot();
    listeners.forEach((listener) => listener());
  }

  function clearTimer(timer: ReturnType<typeof setTimeout> | undefined): void {
    if (timer !== undefined) clearTimeout(timer);
  }

  function clearAckTimer(): void {
    clearTimer(ackTimer);
    ackTimer = undefined;
  }

  function clearExpiryTimer(): void {
    clearTimer(expiryTimer);
    expiryTimer = undefined;
  }

  function clearFrameTimer(): void {
    clearTimer(frameTimer);
    frameTimer = undefined;
  }

  function clearListTimer(): void {
    clearTimer(listTimer);
    listTimer = undefined;
  }

  function resetHandoff(): void {
    clearAckTimer();
    busy = false;
    handoff = IDLE_HANDOFF;
  }

  function discardLiveFrame(preserveReplay: boolean = false): void {
    clearExpiryTimer();
    liveFrame = null;
    consecutivePollFailures = 0;
    if (!preserveReplay) {
      replayFrames = [];
      replayIndex = null;
    }
  }

  function resetChannelSession(resetControl: boolean): void {
    if (resetControl) {
      sessionGeneration += 1;
      activeBinding = null;
      resetHandoff();
    }
    frameGeneration += 1;
    windowsGeneration += 1;
    nextFrameDueMs = 0;
    clearFrameTimer();
    discardLiveFrame(false);
    windows = [];
    lastWindowsPollMs = 0;
  }

  function checkPendingAck(frame: ScreenFrame): void {
    if (handoff.status !== 'pending' && handoff.status !== 'unconfirmed') return;
    if (!handoff.requestId || frame.ack !== handoff.requestId) return;
    clearAckTimer();
    busy = false;
    handoff = IDLE_HANDOFF;
  }

  async function refreshWindows(
    activeScope: ScreenScope,
    binding: ScreenChannelInfo,
    requestFrameGen: number,
  ): Promise<void> {
    if (!transport.listWindows) return;
    const ts = now();
    if (lastWindowsPollMs > 0 && ts - lastWindowsPollMs < listPollMs) return;
    lastWindowsPollMs = ts;
    const requestWindowsGen = ++windowsGeneration;
    try {
      const nextWindows = await transport.listWindows(activeScope, binding.instance);
      if (
        disposed ||
        requestFrameGen !== frameGeneration ||
        requestWindowsGen !== windowsGeneration
      ) {
        return;
      }
      windows = nextWindows;
      emit();
    } catch {
      // Optional window listing failures must not tear down the verified display frame.
    }
  }

  async function pollFrame(): Promise<void> {
    if (disposed || !started || !isVisible() || frameInFlightGen === frameGeneration) return;
    const activeScope = scope;
    const binding = getSelectedChannel();
    if (!activeScope || !binding) return;

    const requestGen = frameGeneration;
    frameInFlightGen = requestGen;
    try {
      const next = await transport.frame(activeScope, binding.instance, liveFrame?.seq ?? 0);
      if (disposed || !started || !isVisible() || requestGen !== frameGeneration) return;
      const previousLiveFrame = liveFrame;
      const handoffBefore = handoff;
      const failuresBefore = consecutivePollFailures;
      const accepted = advanceScreenFrame(binding, previousLiveFrame, next, now());
      const hasInlineWindows = next.windows !== undefined;
      consecutivePollFailures = 0;
      liveFrame = accepted;
      if (hasInlineWindows) {
        windowsGeneration += 1;
        windows = next.windows!;
      }
      const replay = appendReplayFrame(replayFrames, accepted, maxReplayFrames);
      replayFrames = replay.history;
      if (replayIndex !== null && replay.shiftedCount > 0) {
        replayIndex = clampReplayIndex(replayIndex - replay.shiftedCount, replayFrames.length);
      }
      checkPendingAck(accepted);
      clearExpiryTimer();
      expiryTimer = setTimeout(() => {
        if (disposed || requestGen !== frameGeneration) return;
        discardLiveFrame(false);
        emit();
      }, Math.max(0, accepted.sentMs + DISPLAY_TTL_MS - now()));
      const unchanged =
        accepted === previousLiveFrame &&
        !hasInlineWindows &&
        handoff === handoffBefore &&
        failuresBefore === 0;
      if (!unchanged) {
        emit();
      }
      if (transport.listWindows && !hasInlineWindows) {
        void refreshWindows(activeScope, binding, requestGen);
      }
    } catch {
      if (!disposed && requestGen === frameGeneration) {
        consecutivePollFailures += 1;
        if (consecutivePollFailures >= maxPollFailures) {
          discardLiveFrame(false);
          emit();
        }
      }
    } finally {
      if (frameInFlightGen === requestGen) {
        frameInFlightGen = null;
      }
      if (!disposed && started && isVisible() && requestGen === frameGeneration && getSelectedChannel()) {
        clearFrameTimer();
        // Maintain a fixed cadence so transport latency does not reduce the negotiated frame rate.
        const interval = liveFrame?.recording ? activePollMs : idlePollMs;
        const currentMs = now();
        nextFrameDueMs = nextFrameDueMs || currentMs;
        nextFrameDueMs += interval;
        if (nextFrameDueMs < currentMs - interval) nextFrameDueMs = currentMs + interval;
        frameTimer = setTimeout(() => void pollFrame(), Math.max(0, nextFrameDueMs - currentMs));
      }
    }
  }

  async function pollList(): Promise<void> {
    if (disposed || !started || !scope || listInFlightGen === listGeneration) return;
    if (!isVisible()) {
      clearListTimer();
      listTimer = setTimeout(() => void pollList(), listPollMs);
      return;
    }

    const activeScope = scope;
    const requestGen = listGeneration;
    listInFlightGen = requestGen;
    try {
      const raw = await transport.list(activeScope);
      if (disposed || !started || requestGen !== listGeneration) return;
      const valid = raw.filter((info) => isCurrentScreen(info, now()));
      const previousSelected = getSelectedChannel();
      const nextChannels = valid.map(
        (info) => channels.find((prior) => sameScreenBinding(prior, info)) ?? info,
      );
      listFailed = false;
      channels = nextChannels;
      if (!pinnedInstance && nextChannels.length === 1) {
        pinnedInstance = nextChannels[0].instance;
      }
      const nextSelected = getSelectedChannel();
      if (previousSelected && !nextSelected) {
        // Transient disappearance of the selected channel drops frames and windows
        // but keeps the pending control lock until binding change or explicit switch.
        resetChannelSession(false);
      } else if (nextSelected) {
        const bindingChanged =
          activeBinding !== null && !sameScreenBinding(activeBinding, nextSelected);
        if (bindingChanged) {
          resetChannelSession(true);
          activeBinding = nextSelected;
          emit();
          void pollFrame();
          return;
        }
        if (!previousSelected) {
          resetChannelSession(false);
          activeBinding = nextSelected;
          emit();
          void pollFrame();
          return;
        }
        activeBinding = nextSelected;
      }
      emit();
    } catch {
      if (!disposed && requestGen === listGeneration) {
        channels = [];
        listFailed = true;
        // Preserve pending control lock across transient list outages.
        resetChannelSession(false);
        emit();
      }
    } finally {
      if (listInFlightGen === requestGen) {
        listInFlightGen = null;
      }
      if (!disposed && started && scope && requestGen === listGeneration) {
        clearListTimer();
        listTimer = setTimeout(() => void pollList(), listPollMs);
      }
    }
  }

  function handleVisibilityChange(): void {
    if (disposed || !started) return;
    listGeneration += 1;
    frameGeneration += 1;
    nextFrameDueMs = 0;
    clearListTimer();
    clearFrameTimer();
    discardLiveFrame(false);
    emit();
    if (isVisible()) {
      void pollList();
      if (getSelectedChannel()) {
        void pollFrame();
      }
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(): void {
      if (started || disposed) return;
      started = true;
      unsubscribeVisibility = subscribeVisibility(handleVisibilityChange);
      if (scope && isVisible()) {
        void pollList();
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      started = false;
      listGeneration += 1;
      sessionGeneration += 1;
      frameGeneration += 1;
      windowsGeneration += 1;
      activeBinding = null;
      nextFrameDueMs = 0;
      clearListTimer();
      clearFrameTimer();
      clearExpiryTimer();
      clearAckTimer();
      unsubscribeVisibility?.();
      unsubscribeVisibility = undefined;
      listeners.clear();
    },
    setScope(nextScope: ScreenScope | null): void {
      if (sameScreenScope(scope, nextScope)) return;
      scope = nextScope;
      listGeneration += 1;
      clearListTimer();
      channels = [];
      pinnedInstance = undefined;
      listFailed = false;
      resetChannelSession(true);
      emit();
      if (started && !disposed && scope && isVisible()) {
        void pollList();
      }
    },
    selectChannel(instance: string | undefined): void {
      if (pinnedInstance === instance) return;
      pinnedInstance = instance;
      resetChannelSession(true);
      emit();
      if (started && !disposed && isVisible() && getSelectedChannel()) {
        void pollFrame();
      }
    },
    async sendControl(action: ScreenCommand): Promise<string | null> {
      if (disposed || busy || !isVisible() || !scope || !liveFrame) return null;
      if (!availableScreenActions(liveFrame, now()).includes(action)) return null;

      const activeScope = scope;
      const targetInstance = liveFrame.instance;
      const targetEpoch = liveFrame.epoch;
      const requestSessionGen = sessionGeneration;

      busy = true;
      handoff = { status: 'sending', action, requestedAtMs: now() };
      emit();

      if (disposed || requestSessionGen !== sessionGeneration) return null;
      try {
        const requestId = await transport.control(activeScope, targetInstance, targetEpoch, action);
        if (disposed || requestSessionGen !== sessionGeneration) return null;
        if (liveFrame?.ack === requestId) {
          clearAckTimer();
          busy = false;
          handoff = IDLE_HANDOFF;
          emit();
          return requestId;
        }
        handoff = { status: 'pending', requestId, action, requestedAtMs: now() };
        clearAckTimer();
        // Keep the control locked after timeout so a duplicate click cannot bypass receiver idempotency.
        ackTimer = setTimeout(() => {
          if (disposed || requestSessionGen !== sessionGeneration) return;
          if (handoff.status === 'pending' && handoff.requestId === requestId) {
            handoff = { ...handoff, status: 'unconfirmed' };
            emit();
          }
        }, DISPLAY_TTL_MS);
        emit();
        return requestId;
      } catch {
        if (!disposed && requestSessionGen === sessionGeneration) {
          clearAckTimer();
          busy = false;
          handoff = { status: 'rejected', action };
          emit();
        }
        return null;
      }
    },
    scrubTo(index: number): void {
      if (replayFrames.length === 0) {
        replayIndex = null;
        emit();
        return;
      }
      const clamped = clampReplayIndex(index, replayFrames.length);
      replayIndex = clamped === replayFrames.length - 1 ? null : clamped;
      emit();
    },
    jumpToLive(): void {
      if (replayIndex === null) return;
      replayIndex = null;
      emit();
    },
    async takeBackWindow(windowId: string): Promise<boolean> {
      if (disposed || !scope || !transport.takeBackWindow) return false;
      const binding = getSelectedChannel();
      if (!binding) return false;
      const activeScope = scope;
      const requestSessionGen = sessionGeneration;
      const requestFrameGen = frameGeneration;
      try {
        await transport.takeBackWindow(activeScope, binding.instance, windowId);
        if (disposed || requestSessionGen !== sessionGeneration || requestFrameGen !== frameGeneration) {
          return true;
        }
        windowsGeneration += 1;
        lastWindowsPollMs = 0;
        if (transport.listWindows) {
          await refreshWindows(activeScope, binding, requestFrameGen);
        }
        return true;
      } catch {
        return false;
      }
    },
  };
}
