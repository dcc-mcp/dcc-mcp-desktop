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

  setSidecarStatus: (sidecar) => set({ sidecar }),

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
    try {
      let sidecar = get().sidecar;
      if (isTauriRuntime()) {
        sidecar = await getBuddyStatus();
        set({ sidecar });
      }
      if (sidecar.mode === 'disabled') {
        set({ transport: 'disconnected', connectionError: null });
        return;
      }
      if (isTauriRuntime()) {
        try {
          const snapshot = await queryBuddySnapshot();
          get().applySnapshot(snapshot);
          if (get().transport === 'disconnected') {
            set({ transport: 'ipc' });
          }
          return;
        } catch {
          // Fall through to HTTP snapshot if IPC query failed while http_addr is available.
        }
      }
      if (sidecar.http_addr) {
        const snapshot = await new BuddyClient(sidecar.http_addr).getSnapshot();
        get().applySnapshot(snapshot);
      }
    } catch (error) {
      set({ connectionError: messageOf(error) });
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
      set({ sidecar: status });
      if (status.mode === 'disabled' || status.state === 'stopped') {
        ensureStream(null);
      } else if (status.http_addr) {
        ensureStream(status.http_addr);
      }
    };

    void get().refreshBuddy().then(() => {
      if (!disposed) ensureStream(get().sidecar.http_addr);
    });

    if (isTauriRuntime()) {
      void listen<BuddySidecarStatus>('buddy://status', ({ payload }) => {
        syncFromStatus(payload);
      }).then((stop) => {
        if (disposed) stop();
        else unlistenStatus = stop;
      });
      pollTimer = setInterval(() => {
        if (!get().sidecar.http_addr) {
          void get().refreshBuddy().then(() => {
            if (!disposed) ensureStream(get().sidecar.http_addr);
          });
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
