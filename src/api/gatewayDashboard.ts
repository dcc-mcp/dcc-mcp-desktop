export type DashboardRange = '1h' | '24h' | '7d';

export interface DashboardStats {
  total_calls: number;
  failed_calls: number;
  total_input_tokens: number;
  total_output_tokens: number;
  payload_token_usage?: { token_estimator?: string };
}

export interface DashboardLog {
  timestamp: string;
  level: string;
  message: string;
  source?: string;
  request_id?: string | null;
}

export interface DashboardTrace {
  request_id: string;
  trace_id?: string;
  tool_slug?: string;
  total_ms?: number;
  ok?: boolean;
  input_tokens?: number;
  output_tokens?: number;
  spans?: Array<{ name: string; duration_ms?: number }>;
}

export const dashboardRangeMs: Record<DashboardRange, number> = {
  '1h': 3_600_000,
  '24h': 86_400_000,
  '7d': 604_800_000,
};

export function gatewayCallsSql(range: DashboardRange, now = Date.now()): string {
  const from = now - dashboardRangeMs[range];
  return `-- Gateway SQLite · bind :from_ms = ${from} (Unix milliseconds)
SELECT request_id, trace_id, agent_id, tool_name, dcc_type,
       transport, started_at_ms, duration_ms, success, error_kind
FROM tool_calls
WHERE started_at_ms >= :from_ms
ORDER BY started_at_ms DESC, request_id
LIMIT 200;`;
}

export function agentUsageSql(from: string): string {
  return `-- CueMesh SQLite · bind :from = ${new Date(from).toISOString()}
SELECT agent_id, COUNT(*) AS requests,
       SUM(input_tokens) AS input_tokens,
       SUM(output_tokens) AS output_tokens,
       SUM(cost_micros) AS cost_micros
FROM usage_records
WHERE created_at >= :from
GROUP BY agent_id
ORDER BY cost_micros DESC, requests DESC, agent_id;`;
}
