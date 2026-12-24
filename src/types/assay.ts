export type AssayHookMode = 'enforce' | 'observe' | 'disabled';

export type AssayTokenSource = 'all' | 'platform' | 'local';

export type AssayPrState =
  | 'draft'
  | 'ci_running'
  | 'ci_failed'
  | 'conflicting'
  | 'needs_thread_fix'
  | 'open_ready'
  | 'merged'
  | 'closed';

export interface AssayTokenBucketTotals {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  total_tokens: number;
}

export interface AssayTokenWindow {
  bucket: string;
  start: string;
  end: string;
  tasks: number;
  delivered_units: number;
  total_tokens: number;
  control_tokens: number;
  execution_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  by_runtime: Record<string, number>;
}

export interface AssayBaselineDelta {
  baseline_ts: string;
  window_hours: number;
  before_windows: number;
  after_windows: number;
  before_avg_tokens_per_window: number;
  after_avg_tokens_per_window: number;
  delta_pct: number;
  before_control_share_pct: number;
  after_control_share_pct: number;
  before_tokens_per_delivered: number;
  after_tokens_per_delivered: number;
}

export interface AssayTokensSummary {
  schema: string;
  generated_at: string;
  time_range_start?: string | null;
  time_range_end?: string | null;
  record_count: number;
  tasks_total: number;
  totals: AssayTokenBucketTotals;
  delivered_units: number;
  tokens_per_delivered?: number | null;
  control_share_pct: number;
  by_plane: Record<string, AssayTokenBucketTotals>;
  by_runtime: Record<string, AssayTokenBucketTotals>;
  by_model: Record<string, AssayTokenBucketTotals>;
  per_task: {
    count: number;
    median_tokens: number;
    p90_tokens: number;
    avg_tokens: number;
    max_tokens: number;
  };
  baseline_delta?: AssayBaselineDelta | null;
  windows: AssayTokenWindow[];
}

export interface AssayHookEvent {
  ts: string;
  runtime: string;
  mode: string;
  rule_id: string | null;
  rule_ids: string[];
  allow: boolean;
  enforced: boolean;
  latency_ms: number;
  tool_name: string;
  command_head: string;
  command_preview: string;
  findings_count: number;
  message: string | null;
}

export interface AssayGuardrailStats {
  total_calls: number;
  allowed: number;
  denied: number;
  enforced_denies: number;
  p50_ms: number;
  p95_ms: number;
  self_correction_pct: number;
  est_tokens_saved: number;
  top_rules: Array<{ rule_id: string; count: number }>;
  recent_events: AssayHookEvent[];
}

export interface AssayWatchSummary {
  ts: string;
  mode: string;
  tokens_used: number;
  elapsed_ms: number;
  active_tasks_count: number;
  zombies_count: number;
  prs_evaluated: number;
  actionable_count: number;
  pr_counts?: Record<string, number>;
  disk?: Record<string, { ok: boolean; free_gb: number; detail?: string }>;
}

export interface AssayTelemetrySnapshot {
  generated_at: string;
  assay_cli_available: boolean;
  assay_version: string | null;
  hook_mode: AssayHookMode;
  state_dir: string | null;
  platform_tokens: AssayTokensSummary | null;
  local_tokens: AssayTokensSummary | null;
  guardrails: AssayGuardrailStats;
  watch: AssayWatchSummary | null;
}

export interface LivePrCheckItem {
  name: string;
  bucket: 'passed' | 'failed' | 'pending';
  status: string;
  conclusion: string;
  details_url: string;
}

export interface LivePrReviewer {
  login: string;
  state: string;
}

export interface LivePrChangedFile {
  path: string;
  additions: number;
  deletions: number;
  change_type: string;
}

export interface LivePrItem {
  id: string;
  repo: string;
  org: string;
  number: number;
  title: string;
  body: string;
  url: string;
  author: string;
  head_ref: string;
  base_ref: string;
  state: AssayPrState;
  raw_state: 'OPEN' | 'MERGED' | 'CLOSED';
  is_draft: boolean;
  checks_passed: number;
  checks_total: number;
  checks_failed: number;
  checks_pending: number;
  checks: LivePrCheckItem[];
  reviewers: LivePrReviewer[];
  files: LivePrChangedFile[];
  changed_files: number;
  unresolved_threads: number;
  mergeable: string;
  updated_at: string;
  merged_at: string | null;
  additions: number;
  deletions: number;
  ci_summary: string;
}

export type PrActionHookSlot = 'banner_primary' | 'review_menu' | 'merge_precheck';

export interface PrActionHookConfig {
  id: string;
  label: string;
  description: string;
  slot: PrActionHookSlot;
  skillId: string;
  skillBadge: string;
  promptTemplate: string;
  enabled: boolean;
  builtin?: boolean;
}

export interface LivePrStatusResponse {
  generated_at: string;
  source: string;
  connected?: boolean;
  auth_source?: string;
  auth_error?: string | null;
  login?: string | null;
  pr_scope?: string;
  gh_cli_installed?: boolean;
  client_id_configured?: boolean;
  pat_create_url?: string;
  orgs: string[];
  items: LivePrItem[];
}
