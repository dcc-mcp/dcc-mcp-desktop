import { invoke } from '@tauri-apps/api/core';
import type {
  AssayHookMode,
  AssayTelemetrySnapshot,
  AssayTokensSummary,
  LivePrStatusResponse,
} from '../types/assay';
import { fetchCueMeshGitHubPrs } from './ecosystemClient';
import { isTauriRuntime } from './workbenchCommands';

export async function fetchAssayTelemetrySnapshot(options?: {
  includeLocalScan?: boolean;
  forceRefresh?: boolean;
}): Promise<AssayTelemetrySnapshot> {
  const includeLocal = options?.includeLocalScan ?? true;
  const force = options?.forceRefresh ?? false;

  if (isTauriRuntime()) {
    return invoke<AssayTelemetrySnapshot>('get_assay_telemetry_snapshot', {
      includeLocalScan: includeLocal,
      forceRefresh: force,
    });
  }

  const params = new URLSearchParams();
  if (!includeLocal) params.set('local', '0');
  if (force) params.set('force', '1');
  const resp = await fetch(`/__assay/snapshot?${params.toString()}`, {
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(`Assay snapshot unavailable (HTTP ${resp.status})`);
  }
  return (await resp.json()) as AssayTelemetrySnapshot;
}

export async function updateAssayHookMode(
  mode: AssayHookMode,
): Promise<{ ok: boolean; hook_mode: AssayHookMode; path?: string }> {
  if (isTauriRuntime()) {
    return invoke<{ ok: boolean; hook_mode: AssayHookMode; path?: string }>('set_assay_hook_mode', {
      mode,
    });
  }

  const resp = await fetch('/__assay/hook-mode', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ mode }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Failed to update hook mode: ${errText || resp.status}`);
  }
  return (await resp.json()) as { ok: boolean; hook_mode: AssayHookMode; path?: string };
}

export async function fetchLivePrStatuses(options?: {
  orgs?: string[];
  forceRefresh?: boolean;
  agentId?: string;
}): Promise<LivePrStatusResponse> {
  const force = options?.forceRefresh ?? false;

  // Prefer CueMesh's native GitHub GraphQL sync (Vault OAuth/PAT -> env -> gh CLI, default `involves:@me`).
  try {
    const cm = await fetchCueMeshGitHubPrs(options?.agentId || 'voxy-lead', {
      force,
      orgs: options?.orgs,
    });
    if (cm && Array.isArray(cm.items)) {
      return cm;
    }
  } catch {
    // Fall back to legacy Tauri / Vite bridge when running against older CueMesh binaries
  }

  if (isTauriRuntime()) {
    return invoke<LivePrStatusResponse>('get_live_pr_statuses', {
      orgs: options?.orgs,
      forceRefresh: force,
    });
  }

  const params = new URLSearchParams();
  if (force) params.set('force', '1');
  const resp = await fetch(`/__assay/prs?${params.toString()}`, {
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(`Live PR status unavailable (HTTP ${resp.status})`);
  }
  return (await resp.json()) as LivePrStatusResponse;
}

export function formatCompactTokens(tokens: number | null | undefined): string {
  const n = Number(tokens ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function formatRelativeIso(iso?: string | null): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s 前`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m 前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h 前`;
  return `${Math.floor(diffSec / 86400)}d 前`;
}

export function mergeTokenSummaries(
  platform: AssayTokensSummary | null,
  local: AssayTokensSummary | null,
): AssayTokensSummary | null {
  if (!platform) return local;
  if (!local) return platform;

  const platformTotal = platform.totals?.total_tokens ?? 0;
  const localTotal = local.totals?.total_tokens ?? 0;
  const controlTokens =
    (platform.by_plane?.control?.total_tokens ?? 0) +
    (local.by_plane?.control?.total_tokens ?? 0);
  const executionTokens =
    (platform.by_plane?.execution?.total_tokens ?? 0) +
    (local.by_plane?.execution?.total_tokens ?? 0);
  const combinedTotal = platformTotal + localTotal;
  const combinedDelivered = (platform.delivered_units ?? 0) + (local.delivered_units ?? 0);

  const byRuntime: AssayTokensSummary['by_runtime'] = {};
  const addRuntime = (map?: AssayTokensSummary['by_runtime']) => {
    if (!map) return;
    for (const [k, v] of Object.entries(map)) {
      const cur = byRuntime[k] ?? {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_tokens: 0,
      };
      cur.input_tokens += v.input_tokens ?? 0;
      cur.output_tokens += v.output_tokens ?? 0;
      cur.cache_read_tokens += v.cache_read_tokens ?? 0;
      cur.cache_write_tokens += v.cache_write_tokens ?? 0;
      cur.total_tokens += v.total_tokens ?? 0;
      byRuntime[k] = cur;
    }
  };
  addRuntime(platform.by_runtime);
  addRuntime(local.by_runtime);

  return {
    ...platform,
    record_count: (platform.record_count ?? 0) + (local.record_count ?? 0),
    tasks_total: (platform.tasks_total ?? 0) + (local.tasks_total ?? 0),
    delivered_units: combinedDelivered,
    tokens_per_delivered:
      combinedDelivered > 0 ? Math.round(combinedTotal / combinedDelivered) : null,
    control_share_pct:
      combinedTotal > 0 ? Math.round((controlTokens / combinedTotal) * 1000) / 10 : 0,
    totals: {
      input_tokens: (platform.totals?.input_tokens ?? 0) + (local.totals?.input_tokens ?? 0),
      output_tokens: (platform.totals?.output_tokens ?? 0) + (local.totals?.output_tokens ?? 0),
      cache_read_tokens:
        (platform.totals?.cache_read_tokens ?? 0) + (local.totals?.cache_read_tokens ?? 0),
      cache_write_tokens:
        (platform.totals?.cache_write_tokens ?? 0) + (local.totals?.cache_write_tokens ?? 0),
      total_tokens: combinedTotal,
    },
    by_plane: {
      control: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_tokens: controlTokens,
      },
      execution: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_tokens: executionTokens,
      },
    },
    by_runtime: byRuntime,
    // Keep platform rolling windows when present so the T-12..T+14 chart remains crisp & linear
    windows: platform.windows?.length ? platform.windows : local.windows ?? [],
  };
}
