import type { PublishedImage } from './images.js';

export type AgentActivityStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

/** Only a trusted host may publish these human-readable projections. Never pass a raw model event. */
interface DetailScope {
  sessionId?: string;
  runKey?: string;
  attempt?: number;
}

export type PublicDetail = DetailScope & (
  | { kind: 'summary'; text: string }
  | { kind: 'tool'; name: string; status: AgentActivityStatus;
      protocol?: 'mcp' | 'cua' | 'native'; category?: 'search' | 'cua' | 'command' | 'file';
      callId?: string;
      tool_transport?: 'mcp' | 'native'; tool_id?: string }
  | { kind: 'command'; command: string; status: AgentActivityStatus; exitCode?: number; callId?: string }
  | { kind: 'diff'; path: string; patch: string; status: AgentActivityStatus });
export type ConversationMode = 'simple' | 'coding';
/** Ordered, host-published snapshot. Text blocks are Markdown documents, not token deltas.
 * A viewed image is evidence of an explicit host event, never an inferred attachment. */
export type TranscriptBlock =
  | { kind: 'text'; text: string }
  | { kind: 'activity'; detail: PublicDetail }
  | { kind: 'viewed'; images: readonly PublishedImage[] }
  | { kind: 'images'; images: readonly PublishedImage[] };
