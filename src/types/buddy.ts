import type { SidecarState } from './gateway';

export type BuddyRole =
  | 'lead'
  | 'model'
  | 'rig'
  | 'skin'
  | 'anim'
  | 'param'
  | 'lookdev'
  | 'code';

export type BuddyStatus =
  | 'idle'
  | 'capture'
  | 'search'
  | 'busy'
  | 'connecting'
  | 'done'
  | 'failed';

export type OravPhase = 'observe' | 'reflect' | 'act' | 'verify';

export type InteractionPhase = 'begin' | 'update' | 'end' | 'cancel';

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TargetRef {
  pid?: number;
  hwnd?: number;
  app?: string;
  rect?: ScreenRect;
  element_ref?: string;
  label?: string;
}

export type InteractionKind =
  | { kind: 'type'; text_len: number }
  | { kind: 'click'; button: string }
  | { kind: 'long_press'; hold_ms: number }
  | { kind: 'drag'; from: ScreenPoint; to: ScreenPoint }
  | { kind: 'scrub'; value: number };

export type BuddyEvent =
  | {
      type: 'session_start';
      session: string;
      role: BuddyRole;
      parent?: string;
      label: string;
      dcc_type?: string;
      target?: TargetRef;
    }
  | {
      type: 'session_end';
      session: string;
    }
  | {
      type: 'status';
      session: string;
      status: BuddyStatus;
      detail?: string;
      progress?: number;
      target?: TargetRef;
    }
  | {
      type: 'interaction';
      session: string;
      kind: InteractionKind;
      target: TargetRef;
      phase: InteractionPhase;
    }
  | {
      type: 'orav';
      session: string;
      phase: OravPhase;
      ok?: boolean;
      detail?: string;
      target?: TargetRef;
    }
  | {
      type: 'focus';
      session: string;
      target: TargetRef;
    }
  | {
      type: 'spotlight';
      active: boolean;
      focus_hwnd?: number;
      blur_hwnds?: number[];
    };

export interface InteractionState {
  kind: InteractionKind;
  target: TargetRef;
  phase: InteractionPhase;
  started_at_ms: number;
  updated_at_ms: number;
}

export interface TimestampedBuddyEvent {
  seq: number;
  timestamp_ms: number;
  event: BuddyEvent;
}

export interface SessionSnapshot {
  session: string;
  role: BuddyRole;
  parent?: string;
  label: string;
  dcc_type?: string;
  status: BuddyStatus;
  detail?: string;
  progress?: number;
  orav_phase?: OravPhase;
  orav_ok?: boolean;
  active_interaction?: InteractionState;
  target?: TargetRef;
  spawned_at_ms: number;
  updated_at_ms: number;
}

export interface DaemonSnapshot {
  protocol_version: number;
  seq: number;
  timestamp_ms: number;
  yielded: boolean;
  active_focus?: TargetRef;
  sessions: SessionSnapshot[];
  recent_events: TimestampedBuddyEvent[];
}

export interface BuddySidecarStatus {
  state: SidecarState;
  mode: 'stopped' | 'adopted' | 'bundled' | 'disabled' | 'failed';
  adopted: boolean;
  pid: number | null;
  version: string | null;
  protocol_version: number | null;
  endpoint: string;
  http_addr: string | null;
  ws_url: string | null;
  sse_url: string | null;
  snapshot_url: string | null;
  started_at: string | null;
  last_error: string | null;
  binary: string;
}

export const BUDDY_ROLE_LABELS: Record<BuddyRole, string> = {
  lead: 'Voxy Lead',
  model: 'Model',
  rig: 'Rig',
  skin: 'Skin',
  anim: 'Anim',
  param: 'Param',
  lookdev: 'Lookdev',
  code: 'Code',
};

export const BUDDY_ROLE_COLORS: Record<BuddyRole, string> = {
  lead: '#16B9E6',
  model: '#3B82F6',
  rig: '#8B5CF6',
  skin: '#10B981',
  anim: '#F43F5E',
  param: '#F59E0B',
  lookdev: '#F97316',
  code: '#EC4899',
};

export const BUDDY_STATUS_PRIORITY: Record<BuddyStatus, number> = {
  failed: 6,
  connecting: 5,
  capture: 4,
  busy: 3,
  search: 2,
  done: 1,
  idle: 0,
};
