/**
 * @dcc-mcp/agent-screen
 *
 * Reusable live agent screen controller, protocol guards, replay buffer, and
 * control handoff state machine kept free of React and Tauri dependencies.
 */

export * from './protocol.js';
export * from './replay.js';
export * from './machine.js';
export type {
  AgentScreenSnapshot,
  ScreenChannelInfo,
  ScreenCommand,
  ScreenConnectionStatus,
  ScreenFrame,
  ScreenHandoffState,
  ScreenHandoffStatus,
  ScreenOwner,
  ScreenReplayEntry,
  ScreenScope,
  ScreenTransport,
  ScreenWindowSummary,
} from './types.js';
