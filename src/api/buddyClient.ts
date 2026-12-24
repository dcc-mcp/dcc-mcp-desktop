import type {
  BuddyEvent,
  BuddyRole,
  BuddyStatus,
  DaemonSnapshot,
  SessionSnapshot,
  TimestampedBuddyEvent,
} from '../types/buddy';

export type BuddyTransportKind = 'ws' | 'sse' | 'ipc' | 'disconnected';

export interface BuddyStreamCallbacks {
  onSnapshot: (snapshot: DaemonSnapshot) => void;
  onEvent: (event: TimestampedBuddyEvent, snapshot?: DaemonSnapshot) => void;
  onTransport?: (transport: BuddyTransportKind) => void;
  onError?: (error: string) => void;
}

const VALID_ROLES = new Set<BuddyRole>([
  'lead',
  'model',
  'rig',
  'skin',
  'anim',
  'param',
  'lookdev',
  'code',
]);

const VALID_STATUSES = new Set<BuddyStatus>([
  'idle',
  'capture',
  'search',
  'busy',
  'connecting',
  'done',
  'failed',
]);

export function normalizeBuddyHttpAddr(httpAddr: string): string {
  return httpAddr
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^wss?:\/\//i, '')
    .replace(/\/+$/, '');
}

export function parseSessionSnapshot(value: unknown): SessionSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.session !== 'string' || !row.session) return null;
  const role: BuddyRole =
    typeof row.role === 'string' && VALID_ROLES.has(row.role as BuddyRole)
      ? (row.role as BuddyRole)
      : 'lead';
  const status: BuddyStatus =
    typeof row.status === 'string' && VALID_STATUSES.has(row.status as BuddyStatus)
      ? (row.status as BuddyStatus)
      : 'idle';
  return {
    session: row.session,
    role,
    parent: typeof row.parent === 'string' ? row.parent : undefined,
    label: typeof row.label === 'string' && row.label ? row.label : row.session,
    dcc_type: typeof row.dcc_type === 'string' ? row.dcc_type : undefined,
    status,
    detail: typeof row.detail === 'string' ? row.detail : undefined,
    progress: typeof row.progress === 'number' ? row.progress : undefined,
    orav_phase:
      row.orav_phase === 'observe' ||
      row.orav_phase === 'reflect' ||
      row.orav_phase === 'act' ||
      row.orav_phase === 'verify'
        ? row.orav_phase
        : undefined,
    orav_ok: typeof row.orav_ok === 'boolean' ? row.orav_ok : undefined,
    active_interaction:
      row.active_interaction && typeof row.active_interaction === 'object'
        ? (row.active_interaction as SessionSnapshot['active_interaction'])
        : undefined,
    target:
      row.target && typeof row.target === 'object'
        ? (row.target as SessionSnapshot['target'])
        : undefined,
    spawned_at_ms: typeof row.spawned_at_ms === 'number' ? row.spawned_at_ms : 0,
    updated_at_ms: typeof row.updated_at_ms === 'number' ? row.updated_at_ms : 0,
  };
}

export function parseTimestampedBuddyEvent(value: unknown): TimestampedBuddyEvent | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (!row.event || typeof row.event !== 'object') return null;
  const event = row.event as BuddyEvent;
  if (typeof event.type !== 'string') return null;
  return {
    seq: typeof row.seq === 'number' ? row.seq : 0,
    timestamp_ms: typeof row.timestamp_ms === 'number' ? row.timestamp_ms : Date.now(),
    event,
  };
}

export function parseDaemonSnapshot(value: unknown): DaemonSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const sessions = Array.isArray(row.sessions)
    ? row.sessions.flatMap((entry) => {
        const parsed = parseSessionSnapshot(entry);
        return parsed ? [parsed] : [];
      })
    : [];
  const recentEvents = Array.isArray(row.recent_events)
    ? row.recent_events.flatMap((entry) => {
        const parsed = parseTimestampedBuddyEvent(entry);
        return parsed ? [parsed] : [];
      })
    : [];
  return {
    protocol_version: typeof row.protocol_version === 'number' ? row.protocol_version : 2,
    seq: typeof row.seq === 'number' ? row.seq : 0,
    timestamp_ms: typeof row.timestamp_ms === 'number' ? row.timestamp_ms : Date.now(),
    yielded: row.yielded === true,
    active_focus:
      row.active_focus && typeof row.active_focus === 'object'
        ? (row.active_focus as DaemonSnapshot['active_focus'])
        : undefined,
    sessions,
    recent_events: recentEvents,
  };
}

export function formatBuddyEventSummary(event: BuddyEvent): string {
  switch (event.type) {
    case 'session_start':
      return `${event.label} (${event.role}) joined`;
    case 'session_end':
      return `session ${event.session} ended`;
    case 'status':
      return event.detail ? `${event.status}: ${event.detail}` : `status → ${event.status}`;
    case 'interaction':
      return `${event.kind.kind} (${event.phase})${event.target.label ? ` on ${event.target.label}` : ''}`;
    case 'orav':
      return `ORAV ${event.phase}${event.ok === true ? ' ✓' : event.ok === false ? ' ✕' : ''}${event.detail ? ` · ${event.detail}` : ''}`;
    case 'focus':
      return `focus → ${event.target.app ?? event.target.label ?? 'window'}`;
    case 'spotlight':
      return event.active ? 'spotlight active' : 'spotlight cleared';
  }
}

export class BuddyClient {
  private readonly hostAddr: string;
  private socket: WebSocket | null = null;
  private eventSource: EventSource | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(httpAddr: string) {
    this.hostAddr = normalizeBuddyHttpAddr(httpAddr);
  }

  get httpBaseUrl(): string {
    return `http://${this.hostAddr}`;
  }

  get wsUrl(): string {
    return `ws://${this.hostAddr}/v1/ws`;
  }

  get sseUrl(): string {
    return `http://${this.hostAddr}/v1/events`;
  }

  async getSnapshot(session?: string): Promise<DaemonSnapshot> {
    const query = session ? `?session=${encodeURIComponent(session)}` : '';
    const response = await fetch(`${this.httpBaseUrl}/v1/snapshot${query}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new Error(`Buddy snapshot HTTP ${response.status}`);
    }
    const payload: unknown = await response.json();
    const parsed = parseDaemonSnapshot(payload);
    if (!parsed) {
      throw new Error('Invalid agent-buddy snapshot payload');
    }
    return parsed;
  }

  subscribe(callbacks: BuddyStreamCallbacks): () => void {
    this.stopped = false;
    let attempt = 0;

    const clearStreams = () => {
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.socket) {
        this.socket.onopen = null;
        this.socket.onmessage = null;
        this.socket.onerror = null;
        this.socket.onclose = null;
        this.socket.close();
        this.socket = null;
      }
      if (this.eventSource) {
        this.eventSource.close();
        this.eventSource = null;
      }
    };

    const scheduleReconnect = () => {
      if (this.stopped) return;
      const delay = Math.min(10_000, 500 * 2 ** Math.min(attempt, 4));
      attempt += 1;
      callbacks.onTransport?.('disconnected');
      this.reconnectTimer = setTimeout(() => {
        if (!this.stopped) connectWs();
      }, delay);
    };

    const handleFrame = (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const frame = raw as Record<string, unknown>;
      if (frame.type === 'snapshot') {
        const snapshot = parseDaemonSnapshot(frame.snapshot ?? frame);
        if (snapshot) callbacks.onSnapshot(snapshot);
        return;
      }
      if (frame.type === 'event' || frame.type === 'buddy_event') {
        const event =
          parseTimestampedBuddyEvent(frame.event) ?? parseTimestampedBuddyEvent(frame);
        const snapshot = frame.snapshot ? parseDaemonSnapshot(frame.snapshot) ?? undefined : undefined;
        if (event) {
          callbacks.onEvent(event, snapshot);
        } else if (snapshot) {
          callbacks.onSnapshot(snapshot);
        }
      }
    };

    const connectSse = () => {
      if (this.stopped || typeof EventSource === 'undefined') {
        scheduleReconnect();
        return;
      }
      clearStreams();
      try {
        const source = new EventSource(this.sseUrl);
        this.eventSource = source;
        source.onopen = () => {
          attempt = 0;
          callbacks.onTransport?.('sse');
        };
        source.addEventListener('snapshot', (message) => {
          try {
            const parsed = parseDaemonSnapshot(JSON.parse((message as MessageEvent<string>).data));
            if (parsed) callbacks.onSnapshot(parsed);
          } catch {
            // Ignore malformed SSE snapshot frame.
          }
        });
        source.addEventListener('buddy_event', (message) => {
          try {
            handleFrame({
              type: 'event',
              ...JSON.parse((message as MessageEvent<string>).data),
            });
          } catch {
            // Ignore malformed SSE event frame.
          }
        });
        source.onmessage = (message) => {
          try {
            handleFrame(JSON.parse(message.data));
          } catch {
            // Ignore malformed SSE frame.
          }
        };
        source.onerror = () => {
          source.close();
          if (this.eventSource === source) this.eventSource = null;
          scheduleReconnect();
        };
      } catch (error) {
        callbacks.onError?.(error instanceof Error ? error.message : String(error));
        scheduleReconnect();
      }
    };

    const connectWs = () => {
      if (this.stopped) return;
      if (typeof WebSocket === 'undefined') {
        connectSse();
        return;
      }
      clearStreams();
      let opened = false;
      try {
        const ws = new WebSocket(this.wsUrl);
        this.socket = ws;
        ws.onopen = () => {
          opened = true;
          attempt = 0;
          callbacks.onTransport?.('ws');
        };
        ws.onmessage = (message) => {
          try {
            handleFrame(JSON.parse(String(message.data)));
          } catch {
            // Ignore malformed WS frame.
          }
        };
        ws.onerror = () => {
          if (!opened && !this.stopped) {
            ws.close();
            if (this.socket === ws) this.socket = null;
            connectSse();
          }
        };
        ws.onclose = () => {
          if (this.socket === ws) this.socket = null;
          if (this.stopped) return;
          if (!opened) {
            connectSse();
          } else {
            scheduleReconnect();
          }
        };
      } catch (error) {
        callbacks.onError?.(error instanceof Error ? error.message : String(error));
        connectSse();
      }
    };

    connectWs();

    return () => {
      this.stopped = true;
      clearStreams();
      callbacks.onTransport?.('disconnected');
    };
  }
}
