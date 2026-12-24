import { loopbackAwareFetch } from './tauriLoopbackFetch';
import { resolveCueMeshOrigin } from '../platform/platformAdapter';

export interface TokenUsageSnapshot {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  contextUsed?: number;
  contextWindow?: number;
  costMicros?: number;
}

export interface SessionUsageState {
  model?: string;
  provider?: string;
  lastTurn?: TokenUsageSnapshot;
  total?: TokenUsageSnapshot;
  contextUsed?: number;
  contextWindow?: number;
  usedPercent?: number;
  cacheHitPercent?: number;
  turnCount?: number;
  updatedAt?: string;
}

export interface CompactionCheckpoint {
  count: number;
  mode: string;
  compactedThroughSeq: number;
  compactedThroughId: string;
  messagesCompacted: number;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  savedTokens: number;
  summary: string;
  compactedAt: string;
}

export interface CompactionConfig {
  autoCompactEnabled: boolean;
  autoCompactThreshold: number;
  keepRecent: number;
}

export interface RateLimitWindow {
  label: string;
  usedPercent: number;
  resetsAt?: number;
  detail?: string;
}

export interface ResolvedAgentRateLimits {
  agentId: string;
  limits: RateLimitWindow[];
  updatedAt?: number;
  source?: string;
  external: boolean;
}

export interface SessionUsageResponse {
  sessionId: string;
  agentId: string;
  usage: SessionUsageState;
  compaction: CompactionCheckpoint | null;
  config: CompactionConfig;
  rateLimits?: ResolvedAgentRateLimits;
}

export interface CompactSessionResponse {
  ok: boolean;
  sessionId: string;
  compaction: CompactionCheckpoint;
  usage: SessionUsageState;
}

export async function fetchSessionUsage(
  sessionId: string,
): Promise<SessionUsageResponse | null> {
  if (!sessionId.trim()) return null;
  try {
    const origin = resolveCueMeshOrigin();
    const res = await loopbackAwareFetch(
      `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}/usage`,
    );
    if (!res.ok) return null;
    return (await res.json()) as SessionUsageResponse;
  } catch {
    return null;
  }
}

export async function compactSessionNow(
  sessionId: string,
  options: { mode?: 'auto' | 'native' | 'managed'; keepRecent?: number; instructions?: string } = {},
): Promise<CompactSessionResponse> {
  const origin = resolveCueMeshOrigin();
  const res = await loopbackAwareFetch(
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}/compact`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    },
  );
  const body = (await res.json().catch(() => ({}))) as CompactSessionResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(body.error || `Compaction failed (${res.status})`);
  }
  return body;
}

export async function updateCompactionConfig(
  sessionId: string,
  patch: Partial<CompactionConfig>,
): Promise<CompactionConfig | null> {
  try {
    const origin = resolveCueMeshOrigin();
    const res = await loopbackAwareFetch(
      `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}/usage`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as CompactionConfig;
  } catch {
    return null;
  }
}

export function formatCompactTokens(count?: number | null): string {
  if (!count || count <= 0) return '0';
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(count));
}
