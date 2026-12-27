export interface ScreenScope {
  account: string;
  workspace: string;
  session: string;
}

export type ScreenOwner = 'agent' | 'paused' | 'human';
export type ScreenCommand = 'pause' | 'take' | 'resume' | 'front' | 'side' | 'perspective';

export interface ScreenWindowSummary {
  id: string;
  title: string;
  application: string;
  focused?: boolean;
  lent?: boolean;
}

export interface ScreenChannelInfo {
  version: 1;
  provider: 'dcc-cua';
  application: string;
  runtime: string;
  instance: string;
  pid: number;
  hwnd: number;
  display: string;
  owner: ScreenOwner;
  recording: boolean;
  seq: number;
  epoch: number;
  sentMs: number;
  width: number;
  height: number;
  stage: string;
  progress: number;
  ack: string | null;
  controls: boolean;
  windows?: ScreenWindowSummary[];
}

export interface ScreenFrame extends ScreenChannelInfo {
  jpeg: string | null;
}

export interface ScreenReplayEntry {
  seq: number;
  epoch: number;
  owner: ScreenOwner;
  stage: string;
  progress: number;
  sentMs: number;
  jpeg: string;
}

export type ScreenHandoffStatus = 'idle' | 'sending' | 'pending' | 'unconfirmed' | 'rejected';

export interface ScreenHandoffState {
  status: ScreenHandoffStatus;
  requestId?: string;
  action?: ScreenCommand;
  requestedAtMs?: number;
}

export type ScreenConnectionStatus =
  | 'no_scope'
  | 'empty'
  | 'select'
  | 'waiting'
  | 'live'
  | 'disconnected'
  | 'unavailable';

export interface ScreenTransport {
  list(scope: ScreenScope): Promise<ScreenChannelInfo[]>;
  frame(scope: ScreenScope, instance: string, after: number): Promise<ScreenFrame>;
  control(scope: ScreenScope, instance: string, epoch: number, action: ScreenCommand): Promise<string>;
  listWindows?(scope: ScreenScope, instance: string): Promise<ScreenWindowSummary[]>;
  takeBackWindow?(scope: ScreenScope, instance: string, windowId: string): Promise<void>;
}

export interface AgentScreenSnapshot {
  scope: ScreenScope | null;
  channels: ScreenChannelInfo[];
  pinnedInstance: string | undefined;
  selectedChannel: ScreenChannelInfo | null;
  liveFrame: ScreenFrame | null;
  displayedFrame: ScreenFrame | null;
  replayFrames: ScreenReplayEntry[];
  replayIndex: number | null;
  isReplaying: boolean;
  availableActions: ScreenCommand[];
  handoff: ScreenHandoffState;
  windows: ScreenWindowSummary[];
  connectionStatus: ScreenConnectionStatus;
  needsHumanAttention: boolean;
  listFailed: boolean;
}
