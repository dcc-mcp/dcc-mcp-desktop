import { listen } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { BuddyClient, type BuddyTransportKind } from '../api/buddyClient';
import { getBuddyStatus, queryBuddySnapshot } from '../api/tauriCommands';
import type {
  BuddySidecarStatus,
  DaemonSnapshot,
  SessionSnapshot,
  TargetRef,
  TimestampedBuddyEvent,
} from '../types/buddy';

const MAX_RECENT_EVENTS = 128;

let nextStatusSeq = 0;

const emptyBuddySidecar: BuddySidecarStatus = {
  state: 'stopped',
  mode: 'stopped',
  adopted: false,
  pid: null,
  version: null,
  protocol_version: null,
  endpoint: '',
  http_addr: null,
  ws_url: null,
  sse_url: null,
  snapshot_url: null,
  started_at: null,
  last_error: null,
  binary: 'agent-buddy-daemon',
};

const isTauriRuntime = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export interface BuddyStoreState {
  sidecar: BuddySidecarStatus;
  snapshot: DaemonSnapshot | null;
  sessions: SessionSnapshot[];
  recentEvents: TimestampedBuddyEvent[];
  activeFocus: TargetRef | null;
  yielded: boolean;
  transport: BuddyTransportKind;
  connectionError: string | null;
  statusSeq: number;
  setSidecarStatus: (status: BuddySidecarStatus) => void;
  applySnapshot: (snapshot: DaemonSnapshot) => void;
  applyStreamEvent: (event: TimestampedBuddyEvent, snapshot?: DaemonSnapshot) => void;
  refreshBuddy: () => Promise<void>;
  connectBuddy: () => () => void;
}

export const useBuddyStore = create<BuddyStoreState>((set, get) => ({
  sidecar: emptyBuddySidecar,
  snapshot: null,
  sessions: [],
  recentEvents: [],
  activeFocus: null,
  yielded: false,
  transport: 'disconnected',
  connectionError: null,
  statusSeq: 0,

  setSidecarStatus: (sidecar) => set((state) => ({ sidecar, statusSeq: state.statusSeq + 1 })),

  applySnapshot: (snapshot) =>
    set((state) => {
      if (state.snapshot && snapshot.seq < state.snapshot.seq) {
        return {};
      }
      return {
        snapshot,
        sessions: snapshot.sessions,
        recentEvents: [...snapshot.recent_events].reverse().slice(0, MAX_RECENT_EVENTS),
        activeFocus: snapshot.active_focus ?? null,
        yielded: snapshot.yielded,
        connectionError: null,
      };
    }),

  applyStreamEvent: (event, snapshot) =>
    set((state) => {
      if (snapshot) {
        const mergedEvents = snapshot.recent_events.length > 0
          ? [...snapshot.recent_events].reverse()
          : [event, ...state.recentEvents.filter((item) => item.seq !== event.seq)];
        return {
          snapshot,
          sessions: snapshot.sessions,
          recentEvents: mergedEvents.slice(0, MAX_RECENT_EVENTS),
          activeFocus: snapshot.active_focus ?? null,
          yielded: snapshot.yielded,
          connectionError: null,
        };
      }
      return {
        recentEvents: [event, ...state.recentEvents.filter((item) => item.seq !== event.seq)].slice(
          0,
          MAX_RECENT_EVENTS,
        ),
        connectionError: null,
      };
    }),

  refreshBuddy: async () => {
    const statusSeq = get().statusSeq;
    try {
      let sidecar = get().sidecar;
      if (isTauriRuntime()) {
        sidecar = await getBuddyStatus();
        // A fresher `buddy://status` event arrived while the query was in flight;
        // discard this stale response so it cannot revive a stopped daemon.
        if (get().statusSeq !== statusSeq) return;
        set({ sidecar });
      }
      if (sidecar.mode === 'disabled') {
        if (get().statusSeq === statusSeq) {
          set({ transport: 'disconnected', connectionError: null });
        }
        return;
      }
      if (isTauriRuntime()) {
        try {
          const snapshot = await queryBuddySnapshot();
          if (get().statusSeq !== statusSeq) return;
          get().applySnapshot(snapshot);
          if (get().transport === 'disconnected') {
            set({ transport: 'ipc' });
          }
          return;
        } catch {
          // Fall through to HTTP snapshot if IPC query failed while http_addr is available.
        }
      }
      if (sidecar.http_addr && get().statusSeq === statusSeq) {
        const snapshot = await new BuddyClient(sidecar.http_addr).getSnapshot();
        if (get().statusSeq === statusSeq) {
          get().applySnapshot(snapshot);
        }
      }
    } catch (error) {
      if (get().statusSeq === statusSeq) {
        set({ connectionError: messageOf(error) });
      }
    }
  },

  connectBuddy: () => {
    let disposed = false;
    let activeAddr: string | null = null;
    let stopStream: (() => void) | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let unlistenStatus: (() => void) | null = null;

    const ensureStream = (httpAddr: string | null) => {
      if (disposed) return;
      if (!httpAddr) {
        stopStream?.();
        stopStream = null;
        activeAddr = null;
        return;
      }
      if (activeAddr === httpAddr && stopStream) return;
      stopStream?.();
      activeAddr = httpAddr;
      const client = new BuddyClient(httpAddr);
      void client
        .getSnapshot()
        .then((snapshot) => {
          if (!disposed) get().applySnapshot(snapshot);
        })
        .catch(() => undefined);
      stopStream = client.subscribe({
        onSnapshot: (snapshot) => {
          if (!disposed) get().applySnapshot(snapshot);
        },
        onEvent: (event, snapshot) => {
          if (!disposed) get().applyStreamEvent(event, snapshot);
        },
        onTransport: (transport) => {
          if (!disposed) set({ transport });
        },
        onError: (error) => {
          if (!disposed) set({ connectionError: error });
        },
      });
    };

    const syncFromStatus = (status: BuddySidecarStatus) => {
      if (disposed) return;
      const statusSeq = ++nextStatusSeq;
      set({ sidecar: status, statusSeq });
      // Never open a live stream unless the daemon is confirmed running. A failed
      // control probe keeps the last HTTP address for native snapshot fallback and
      // recovery polling, but must not reopen the stream on stopped/starting/failed.
      if (status.mode === 'disabled' || status.state !== 'running' || !status.http_addr) {
        ensureStream(null);
      } else {
        ensureStream(status.http_addr);
      }
    };

    const refreshAndMaybeStream = async () => {
      const statusSeq = get().statusSeq;
      await get().refreshBuddy();
      if (
        !disposed &&
        get().statusSeq === statusSeq &&
        get().sidecar.state === 'running' &&
        get().sidecar.mode !== 'disabled'
      ) {
        ensureStream(get().sidecar.http_addr);
      }
    };

    void refreshAndMaybeStream();

    if (isTauriRuntime()) {
      void listen<BuddySidecarStatus>('buddy://status', ({ payload }) => {
        syncFromStatus(payload);
      }).then((stop) => {
        if (disposed) stop();
        else unlistenStatus = stop;
      });
      pollTimer = setInterval(() => {
        const current = get().sidecar;
        if (current.mode === 'disabled') return;
        // Poll while the daemon is not confirmed Running, even if a retained HTTP
        // fallback address exists, so a transient control-probe failure can recover.
        if (current.state !== 'running' || !current.http_addr) {
          void refreshAndMaybeStream();
        }
      }, 4000);
    }

    return () => {
      disposed = true;
      if (pollTimer !== null) clearInterval(pollTimer);
      unlistenStatus?.();
      stopStream?.();
      stopStream = null;
    };
  },
}));
