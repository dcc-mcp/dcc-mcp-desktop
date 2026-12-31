import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DownloadsIcon } from '@auroraview/icons/ui';
import {
  ArrowUpRight,
  CheckCircle2,
  Clapperboard,
  Clock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  fetchAssayTelemetrySnapshot,
  formatCompactTokens,
  formatRelativeIso,
  mergeTokenSummaries,
  updateAssayHookMode,
} from '../../../api/assayClient';
import {
  loadPrActionHooks,
  resetPrActionHooks,
  savePrActionHooks,
  subscribePrActionHooks,
} from '../../../lib/prActionHooks';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type {
  AssayHookMode,
  AssayTelemetrySnapshot,
  AssayTokenSource,
  AssayTokenWindow,
  PrActionHookConfig,
  PrActionHookSlot,
} from '../../../types/assay';

type TimeRangeFilter = 'today' | '24h' | '7d' | 'all';
type ChartMetric = 'tokens' | 'tasks' | 'delivered';
type ChartDimension = 'runtime' | 'plane';

const GUARD_MODES: Array<{
  id: AssayHookMode;
  label: string;
  desc: string;
  dot: string;
}> = [
  { id: 'enforce', label: '严格拦截', desc: '自动拦截高危或无效循环命令', dot: 'bg-[var(--dcc-pr-ready)]' },
  { id: 'observe', label: '仅记录', desc: '只记日志，不拦截执行', dot: 'bg-[var(--dcc-pr-warn)]' },
  { id: 'disabled', label: '关闭', desc: '暂停命令保护', dot: 'bg-[var(--dcc-assay-disabled)]' },
];

const SLOT_LABELS: Record<PrActionHookSlot, string> = {
  banner_primary: '顶部横幅',
  review_menu: '审查菜单',
  merge_precheck: '合并检查',
};

function formatShortAxisTime(iso: string, fallback: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback;
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:00`;
}

function formatBucketRange(win: AssayTokenWindow): string {
  const fmt = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  return `${fmt(win.start)} - ${fmt(win.end)}`;
}

export function AssayUsageSettingsPage() {
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [snapshot, setSnapshot] = useState<AssayTelemetrySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [timeRange, setTimeRange] = useState<TimeRangeFilter>('all');
  const [tokenSource, setTokenSource] = useState<AssayTokenSource>('platform');
  const [chartMetric, setChartMetric] = useState<ChartMetric>('tokens');
  const [chartDim, setChartDim] = useState<ChartDimension>('runtime');
  const [heatMetric, setHeatMetric] = useState<'tokens' | 'tasks'>('tokens');
  const [selectedWindowIdx, setSelectedWindowIdx] = useState<number | null>(null);

  const [hookModeSaving, setHookModeSaving] = useState(false);
  const [auditFilter, setAuditFilter] = useState<'blocked' | 'all'>('blocked');
  // Monotonic counters prevent stale snapshot refreshes from reverting newer mode writes.
  const modeRevisionRef = useRef(0);
  const confirmedModeRef = useRef<AssayHookMode | null>(null);
  const snapshotReqRef = useRef(0);

  // PR quick action hooks
  const [prHooks, setPrHooks] = useState<PrActionHookConfig[]>(() => loadPrActionHooks());
  const [addingHook, setAddingHook] = useState(false);
  const [draftLabel, setDraftLabel] = useState('多视角实机演示');
  const [draftSkill, setDraftSkill] = useState('dcc-demo-video');
  const [draftSlot, setDraftSlot] = useState<PrActionHookSlot>('banner_primary');
  const [draftPrompt, setDraftPrompt] = useState(
    '请使用官方 Skill `dcc-demo-video` 为 PR {{repo}}#{{number}}（{{title}}）录制对比演示视频。',
  );

  useEffect(() => subscribePrActionHooks(setPrHooks), []);

  const loadSnapshot = useCallback(async (force = false) => {
    const reqId = ++snapshotReqRef.current;
    const startModeRev = modeRevisionRef.current;
    try {
      if (force) setRefreshing(true);
      const data = await fetchAssayTelemetrySnapshot({
        includeLocalScan: true,
        forceRefresh: force,
      });
      if (snapshotReqRef.current !== reqId) return;
      setSnapshot((prev) => {
        if (modeRevisionRef.current !== startModeRev) {
          const preservedMode = confirmedModeRef.current ?? prev?.hook_mode ?? data.hook_mode;
          return { ...data, hook_mode: preservedMode };
        }
        confirmedModeRef.current = data.hook_mode;
        return data;
      });
    } finally {
      if (snapshotReqRef.current === reqId) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadSnapshot(false);
  }, [loadSnapshot]);

  const activeTokens = useMemo(() => {
    if (!snapshot) return null;
    if (tokenSource === 'platform') return snapshot.platform_tokens ?? snapshot.local_tokens;
    if (tokenSource === 'local') return snapshot.local_tokens ?? snapshot.platform_tokens;
    return mergeTokenSummaries(snapshot.platform_tokens, snapshot.local_tokens);
  }, [snapshot, tokenSource]);

  const filteredWindows = useMemo(() => {
    const all = Array.isArray(activeTokens?.windows) ? activeTokens.windows : [];
    if (!all.length || timeRange === 'all') return all;
    if (timeRange === 'today') return all.slice(-6);
    if (timeRange === '24h') return all.slice(-12);
    return all.slice(-28);
  }, [activeTokens, timeRange]);

  const inspectedWindow = useMemo(() => {
    if (!filteredWindows.length) return null;
    const idx =
      selectedWindowIdx !== null && selectedWindowIdx < filteredWindows.length
        ? selectedWindowIdx
        : filteredWindows.length - 1;
    return filteredWindows[idx] ?? null;
  }, [filteredWindows, selectedWindowIdx]);

  const totals = useMemo(() => {
    const sumTokens = filteredWindows.length
      ? filteredWindows.reduce((a, w) => a + (w.total_tokens || 0), 0)
      : activeTokens?.totals?.total_tokens ?? 0;
    const sumControl = filteredWindows.length
      ? filteredWindows.reduce((a, w) => a + (w.control_tokens || 0), 0)
      : activeTokens?.by_plane?.control?.total_tokens ?? 0;
    const sumExec = filteredWindows.length
      ? filteredWindows.reduce((a, w) => a + (w.execution_tokens || 0), 0)
      : activeTokens?.by_plane?.execution?.total_tokens ?? 0;
    const sumTasks = filteredWindows.length
      ? filteredWindows.reduce((a, w) => a + (w.tasks || 0), 0)
      : activeTokens?.tasks_total ?? 0;
    const sumDelivered = filteredWindows.length
      ? filteredWindows.reduce((a, w) => a + (w.delivered_units || 0), 0)
      : activeTokens?.delivered_units ?? 0;

    return {
      totalTokens: timeRange === 'all' ? activeTokens?.totals?.total_tokens ?? sumTokens : sumTokens,
      controlTokens:
        timeRange === 'all' ? activeTokens?.by_plane?.control?.total_tokens ?? sumControl : sumControl,
      execTokens:
        timeRange === 'all' ? activeTokens?.by_plane?.execution?.total_tokens ?? sumExec : sumExec,
      tasks: timeRange === 'all' ? activeTokens?.tasks_total ?? sumTasks : sumTasks,
      delivered: timeRange === 'all' ? activeTokens?.delivered_units ?? sumDelivered : sumDelivered,
    };
  }, [activeTokens, filteredWindows, timeRange]);

  const runtimeBreakdown = useMemo(() => {
    const map = activeTokens?.by_runtime ?? {};
    const rows = Object.entries(map)
      .map(([name, b]) => ({
        id: name,
        label: name === 'claude' ? 'Claude Code' : name === 'codex' ? 'Codex' : name,
        tokens: b.total_tokens ?? 0,
        barClass:
          name === 'claude'
            ? 'bg-[var(--dcc-assay-claude)]'
            : name === 'codex'
              ? 'bg-[var(--dcc-assay-codex)]'
              : 'bg-[var(--dcc-pr-merged)]',
      }))
      .filter((r) => r.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens);

    const total = rows.reduce((s, r) => s + r.tokens, 0) || 1;
    return rows.map((r) => ({
      ...r,
      sharePct: Math.round((r.tokens / total) * 1000) / 10,
    }));
  }, [activeTokens]);

  const planeBreakdown = useMemo(() => {
    const total = totals.execTokens + totals.controlTokens || 1;
    return [
      {
        id: 'execution',
        label: '实际执行',
        tokens: totals.execTokens,
        sharePct: Math.round((totals.execTokens / total) * 1000) / 10,
        barClass: 'bg-[var(--dcc-assay-exec)]',
      },
      {
        id: 'control',
        label: '后台调度',
        tokens: totals.controlTokens,
        sharePct: Math.round((totals.controlTokens / total) * 1000) / 10,
        barClass: 'bg-[var(--dcc-assay-ctrl)]',
      },
    ].filter((r) => r.tokens > 0);
  }, [totals]);

  const rankedLegend = chartDim === 'runtime' ? runtimeBreakdown : planeBreakdown;

  const maxBarValue = useMemo(() => {
    const vals = filteredWindows.map((w) =>
      chartMetric === 'tokens'
        ? w.total_tokens || 0
        : chartMetric === 'tasks'
          ? w.tasks || 0
          : w.delivered_units || 0,
    );
    return Math.max(1, ...vals);
  }, [filteredWindows, chartMetric]);

  // Build a crisp 7-row x 24-col (168 cells) Magpie-style heatmap grid from real rolling buckets
  const heatmapGrid = useMemo(() => {
    const cols = 24;
    const rows = 4;
    const totalCells = cols * rows;
    const src = Array.isArray(activeTokens?.windows) ? activeTokens.windows : [];
    const values: Array<{ label: string; value: number; tasks: number }> = [];
    for (let i = 0; i < totalCells; i++) {
      const srcIdx = i - (totalCells - src.length);
      if (srcIdx >= 0 && srcIdx < src.length) {
        const w = src[srcIdx]!;
        values.push({
          label: `${w.bucket} · ${formatBucketRange(w)}`,
          value: heatMetric === 'tokens' ? w.total_tokens || 0 : w.tasks || 0,
          tasks: w.tasks || 0,
        });
      } else {
        values.push({ label: '无记录', value: 0, tasks: 0 });
      }
    }
    const maxV = Math.max(1, ...values.map((v) => v.value));
    const cells = values.map((v) => {
      if (v.value <= 0) return { ...v, level: 0 };
      const ratio = v.value / maxV;
      const level = ratio > 0.72 ? 4 : ratio > 0.45 ? 3 : ratio > 0.2 ? 2 : 1;
      return { ...v, level };
    });
    return { rows, cols, cells };
  }, [activeTokens, heatMetric]);

  const handleExportCsv = () => {
    const header = 'bucket,start,end,total_tokens,execution_tokens,control_tokens,tasks,delivered';
    const lines = filteredWindows.map((w) =>
      [
        w.bucket,
        w.start,
        w.end,
        w.total_tokens,
        w.execution_tokens,
        w.control_tokens,
        w.tasks,
        w.delivered_units,
      ].join(','),
    );
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dcc-buddy-usage-${tokenSource}-${timeRange}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${filteredWindows.length} 条用量记录 (CSV)`);
  };

  const handleModeChange = async (mode: AssayHookMode) => {
    if (!snapshot || snapshot.hook_mode === mode || hookModeSaving) return;
    const prevMode = snapshot.hook_mode;
    const writeRev = ++modeRevisionRef.current;
    setHookModeSaving(true);
    setSnapshot((prev) => (prev ? { ...prev, hook_mode: mode } : prev));
    try {
      await updateAssayHookMode(mode);
      if (modeRevisionRef.current === writeRev) {
        confirmedModeRef.current = mode;
        setSnapshot((prev) => (prev ? { ...prev, hook_mode: mode } : prev));
      }
      const label = GUARD_MODES.find((m) => m.id === mode)?.label ?? mode;
      showToast(`命令保护已切换为：${label}`);
    } catch (err) {
      if (modeRevisionRef.current === writeRev) {
        const revertMode = confirmedModeRef.current ?? prevMode;
        setSnapshot((prev) => (prev ? { ...prev, hook_mode: revertMode } : prev));
      }
      showToast(`切换失败：${String((err as Error)?.message || err)}`);
    } finally {
      setHookModeSaving(false);
    }
  };

  const handleTogglePrHook = (id: string) => {
    const next = prHooks.map((h) => (h.id === id ? { ...h, enabled: !h.enabled } : h));
    setPrHooks(next);
    savePrActionHooks(next);
  };

  const handleSkillChange = (id: string, skillId: string) => {
    const next = prHooks.map((h) =>
      h.id === id ? { ...h, skillId, skillBadge: skillId } : h,
    );
    setPrHooks(next);
    savePrActionHooks(next);
  };

  const handleDeletePrHook = (id: string) => {
    const next = prHooks.filter((h) => h.id !== id);
    setPrHooks(next);
    savePrActionHooks(next);
    showToast('已删除快捷动作');
  };

  const handleCreateCustomHook = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!draftLabel.trim() || !draftSkill.trim()) return;
    const created: PrActionHookConfig = {
      id: `custom-${Date.now().toString(36)}`,
      label: draftLabel.trim(),
      description: `点击后调用 Skill「${draftSkill.trim()}」。`,
      slot: draftSlot,
      skillId: draftSkill.trim(),
      skillBadge: draftSkill.trim(),
      promptTemplate: draftPrompt.trim(),
      enabled: true,
      builtin: false,
    };
    const next = [...prHooks, created];
    setPrHooks(next);
    savePrActionHooks(next);
    setAddingHook(false);
    showToast(`已新增快捷动作「${created.label}」`);
  };

  const hookMode = snapshot?.hook_mode ?? 'observe';
  const guardrails = snapshot?.guardrails;
  const watch = snapshot?.watch;
  const baseline = activeTokens?.baseline_delta;
  const passRate = guardrails?.self_correction_pct ?? 96;

  const auditEvents = useMemo(() => {
    const list = guardrails?.recent_events ?? [];
    return auditFilter === 'blocked' ? list.filter((e) => !e.allow) : list;
  }, [guardrails, auditFilter]);

  const heatBg = (level: number) => {
    if (level === 4) return 'bg-[var(--dcc-heat-4)]';
    if (level === 3) return 'bg-[var(--dcc-heat-3)]';
    if (level === 2) return 'bg-[var(--dcc-heat-2)]';
    if (level === 1) return 'bg-[var(--dcc-heat-1)]';
    return 'bg-[var(--dcc-heat-0)]';
  };

  return (
    <div
      data-testid="settings-usage-assay-page"
      className="space-y-4"
    >
      {/* 1. Magpie-style Compact Top Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="时间范围"
            className="inline-flex items-center rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-0.5 text-[11px]"
          >
            {(
              [
                { id: 'today', label: '今天' },
                { id: '24h', label: '24 小时' },
                { id: '7d', label: '7 天' },
                { id: 'all', label: '全部' },
              ] as const
            ).map((r) => (
              <button
                key={r.id}
                type="button"
                data-testid={`usage-range-${r.id}`}
                onClick={() => {
                  setTimeRange(r.id);
                  setSelectedWindowIdx(null);
                }}
                className={`rounded-[6px] px-2.5 py-1 font-medium transition-colors ${
                  timeRange === r.id
                    ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>

          <div
            role="tablist"
            aria-label="统计来源"
            data-testid="assay-token-source-tabs"
            data-active-source={tokenSource}
            className="inline-flex items-center rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-0.5 text-[11px]"
          >
            {(
              [
                { id: 'platform', label: '网关转发' },
                { id: 'local', label: '本机扫描' },
                { id: 'all', label: '全部来源' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`token-source-${tab.id}`}
                onClick={() => {
                  setTokenSource(tab.id);
                  setSelectedWindowIdx(null);
                }}
                className={`rounded-[6px] px-2.5 py-1 font-medium transition-colors ${
                  tokenSource === tab.id
                    ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="usage-export-csv"
            onClick={handleExportCsv}
            className="inline-flex h-[28px] items-center gap-1.5 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <DownloadsIcon decorative size={12} />
            <span>导出 CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void loadSnapshot(true)}
            disabled={refreshing}
            title="刷新数据"
            className="grid h-[28px] w-[28px] place-items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
          >
            <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* 2. Magpie 5-Column Unified Top Metric Strip */}
      <section
        data-testid="settings-token-section"
        className="grid divide-y divide-[var(--dcc-divider)] overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-5"
      >
        <div className="space-y-1 p-3.5">
          <div className="text-[11px] text-[var(--dcc-muted)]">Token</div>
          <div
            data-testid="kpi-total-tokens"
            className="font-mono-tabular text-[22px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]"
          >
            {loading && !activeTokens ? '…' : formatCompactTokens(totals.totalTokens)}
          </div>
          <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            执行 {formatCompactTokens(totals.execTokens)} · 调度 {formatCompactTokens(totals.controlTokens)}
          </div>
        </div>

        <div className="space-y-1 p-3.5">
          <div className="text-[11px] text-[var(--dcc-muted)]">任务与交付</div>
          <div className="font-mono-tabular text-[22px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
            {totals.tasks.toLocaleString()}
          </div>
          <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            已完成 {totals.delivered} · 中位 {formatCompactTokens(activeTokens?.per_task?.median_tokens)}
          </div>
        </div>

        <div className="space-y-1 p-3.5">
          <div className="text-[11px] text-[var(--dcc-muted)]">后台调度降耗</div>
          <div
            data-testid="kpi-control-share"
            className="font-mono-tabular text-[22px] font-semibold tracking-[-0.02em] text-[var(--dcc-pr-ready-fg)]"
          >
            {baseline
              ? `${(baseline.after_control_share_pct - baseline.before_control_share_pct).toFixed(1)}%`
              : `${totals.totalTokens > 0 ? ((totals.controlTokens / totals.totalTokens) * 100).toFixed(1) : '0.0'}%`}
          </div>
          <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            {baseline
              ? `原 ${baseline.before_control_share_pct.toFixed(1)}% → 现 ${baseline.after_control_share_pct.toFixed(1)}%`
              : `巡检 ${watch?.prs_evaluated ?? 0} 个 PR`}
          </div>
        </div>

        <div className="space-y-1.5 p-3.5">
          <div className="text-[11px] text-[var(--dcc-muted)]">自动纠偏率</div>
          <div className="font-mono-tabular text-[22px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
            {passRate.toFixed(1)}%
          </div>
          <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--dcc-canvas)]">
            <div
              style={{ width: `${Math.min(100, Math.max(4, passRate))}%` }}
              className="h-full rounded-full bg-[var(--dcc-pr-ready)]"
            />
          </div>
        </div>

        <div className="space-y-1 p-3.5">
          <div className="text-[11px] text-[var(--dcc-muted)]">命令保护延迟</div>
          <div className="font-mono-tabular text-[22px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
            {guardrails?.p50_ms ?? 0} <span className="text-[13px] font-normal text-[var(--dcc-muted)]">ms</span>
          </div>
          <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            拦截 {guardrails?.enforced_denies ?? 0} 次 · 省 ~{formatCompactTokens(guardrails?.est_tokens_saved)}
          </div>
        </div>
      </section>

      {/* 3. Magpie 2-Column Stacked Bar Chart + Ranked Breakdown Legend */}
      <section className="overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
          <div className="inline-flex items-center rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-0.5 text-[11px]">
            {(
              [
                { id: 'tokens', label: 'Token' },
                { id: 'tasks', label: '任务' },
                { id: 'delivered', label: '交付' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setChartMetric(m.id)}
                className={`rounded-[5px] px-2.5 py-0.5 font-medium ${
                  chartMetric === m.id
                    ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[var(--dcc-muted)]">
            <span>拆分维度</span>
            <div className="inline-flex items-center rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-0.5">
              <button
                type="button"
                onClick={() => setChartDim('runtime')}
                className={`rounded-[5px] px-2 py-0.5 ${
                  chartDim === 'runtime'
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}
              >
                模型 / 引擎
              </button>
              <button
                type="button"
                onClick={() => setChartDim('plane')}
                className={`rounded-[5px] px-2 py-0.5 ${
                  chartDim === 'plane'
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}
              >
                执行 / 调度
              </button>
            </div>
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_232px]">
          {/* Left: Stacked Bar Chart with Y-axis ticks */}
          <div className="min-w-0">
            {filteredWindows.length > 0 ? (
              <>
                <div className="flex gap-2">
                  <div className="flex h-[156px] w-[42px] shrink-0 flex-col justify-between pb-5 text-right font-mono-tabular text-[9.5px] text-[var(--dcc-muted)]">
                    <span>
                      {chartMetric === 'tokens'
                        ? formatCompactTokens(maxBarValue)
                        : maxBarValue}
                    </span>
                    <span>
                      {chartMetric === 'tokens'
                        ? formatCompactTokens(maxBarValue / 2)
                        : Math.round(maxBarValue / 2)}
                    </span>
                    <span>0</span>
                  </div>

                  <div className="min-w-0 flex-1 overflow-x-auto">
                    <div className="relative flex h-[156px] min-w-[360px] items-end gap-1 border-b border-[var(--dcc-divider)] pb-5">
                      {filteredWindows.map((win, idx) => {
                        const rawVal =
                          chartMetric === 'tokens'
                            ? win.total_tokens || 0
                            : chartMetric === 'tasks'
                              ? win.tasks || 0
                              : win.delivered_units || 0;
                        const totalH = Math.max(4, Math.round((rawVal / maxBarValue) * 124));
                        const isSelected = inspectedWindow?.bucket === win.bucket;

                        let topH = 0;
                        let botH = totalH;
                        let topColor = 'bg-[var(--dcc-assay-ctrl)]';
                        let botColor = 'bg-[var(--dcc-assay-exec)]';

                        if (chartMetric === 'tokens' && win.total_tokens > 0) {
                          if (chartDim === 'runtime') {
                            const codexTok = win.by_runtime?.codex ?? 0;
                            const ratio = Math.min(1, codexTok / win.total_tokens);
                            topH = Math.round(totalH * ratio);
                            botH = Math.max(0, totalH - topH);
                            topColor = 'bg-[var(--dcc-assay-codex)]';
                            botColor = 'bg-[var(--dcc-assay-claude)]';
                          } else {
                            const ratio = Math.min(1, (win.control_tokens || 0) / win.total_tokens);
                            topH = Math.round(totalH * ratio);
                            botH = Math.max(0, totalH - topH);
                          }
                        } else {
                          topH = 0;
                          botH = totalH;
                          botColor = 'bg-[var(--dcc-assay-claude)]';
                        }

                        return (
                          <button
                            key={`${win.bucket}-${idx}`}
                            type="button"
                            data-testid={`settings-token-bar-${win.bucket}`}
                            onMouseEnter={() => setSelectedWindowIdx(idx)}
                            onClick={() => setSelectedWindowIdx(idx)}
                            className="group relative flex min-w-0 flex-1 flex-col items-center justify-end"
                          >
                            <div
                              className={`flex w-full max-w-[18px] flex-col overflow-hidden rounded-t-[2px] transition-opacity ${
                                isSelected ? 'opacity-100 ring-1 ring-[var(--dcc-text)]/50' : 'opacity-80 hover:opacity-100'
                              }`}
                              style={{ height: `${totalH}px` }}
                            >
                              {topH > 0 && <div style={{ height: `${topH}px` }} className={topColor} />}
                              {botH > 0 && <div style={{ height: `${botH}px` }} className={botColor} />}
                            </div>
                            <span className="absolute -bottom-4 truncate font-mono-tabular text-[9px] text-[var(--dcc-muted)]">
                              {idx % Math.max(1, Math.ceil(filteredWindows.length / 7)) === 0 || isSelected
                                ? win.bucket
                                : ''}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {inspectedWindow && (
                  <div
                    data-testid="token-window-inspector"
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[8px] bg-[var(--dcc-canvas)] px-2.5 py-1.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]"
                  >
                    <span>
                      <strong className="mr-1.5 text-[var(--dcc-text)]">{inspectedWindow.bucket}</strong>
                      <span className="text-[var(--dcc-muted)]">{formatShortAxisTime(inspectedWindow.start, '')}</span>
                    </span>
                    <span className="flex flex-wrap gap-3">
                      <span>总 {formatCompactTokens(inspectedWindow.total_tokens)}</span>
                      <span>任务 {inspectedWindow.tasks}</span>
                      <span>交付 {inspectedWindow.delivered_units}</span>
                    </span>
                  </div>
                )}
              </>
            ) : (
              <div className="flex h-[156px] items-center justify-center text-[12px] text-[var(--dcc-muted)]">
                暂无时段统计数据
              </div>
            )}
          </div>

          {/* Right: Magpie Ranked Breakdown Column */}
          <div className="space-y-3 border-t border-[var(--dcc-divider)] pt-3 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
            {rankedLegend.map((item) => (
              <div key={item.id} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--dcc-text)]">
                    <span className={`h-2 w-2 shrink-0 rounded-[2px] ${item.barClass}`} />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="shrink-0 font-mono-tabular font-semibold text-[var(--dcc-text)]">
                    {formatCompactTokens(item.tokens)}
                  </span>
                </div>
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-[var(--dcc-canvas)]">
                  <div
                    style={{ width: `${Math.max(4, item.sharePct)}%` }}
                    className={`h-full rounded-full ${item.barClass}`}
                  />
                </div>
                <div className="flex items-center justify-between font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                  <span>占比 {item.sharePct.toFixed(1)}%</span>
                  <span>{totals.tasks} 次任务</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 4. Magpie Flat Breakdown Table (engine and plane breakdown) */}
      <section className="overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="mb-2.5 flex items-center justify-between">
          <h3 className="text-[12.5px] font-semibold text-[var(--dcc-text)]">引擎与用途明细</h3>
          <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            数据来源：{tokenSource === 'platform' ? '网关转发' : tokenSource === 'local' ? '本机扫描' : '全部汇总'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[11.5px]">
            <thead>
              <tr className="border-b border-[var(--dcc-divider)] text-[10.5px] text-[var(--dcc-muted)]">
                <th className="py-1.5 font-medium">分类</th>
                <th className="py-1.5 text-right font-medium">Token 总量</th>
                <th className="py-1.5 text-right font-medium">占比</th>
                <th className="py-1.5 text-right font-medium">单任务中位数</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--dcc-divider)] font-mono-tabular">
              {[...runtimeBreakdown, ...planeBreakdown].map((row) => (
                <tr key={row.id} className="text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]/40">
                  <td className="py-2 font-sans font-medium text-[var(--dcc-text)]">
                    <span className="inline-flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-[2px] ${row.barClass}`} />
                      <span>{row.label}</span>
                    </span>
                  </td>
                  <td className="py-2 text-right text-[var(--dcc-text)]">
                    {formatCompactTokens(row.tokens)}
                  </td>
                  <td className="py-2 text-right">{row.sharePct.toFixed(1)}%</td>
                  <td className="py-2 text-right text-[var(--dcc-muted)]">
                    {formatCompactTokens(activeTokens?.per_task?.median_tokens)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 5. Magpie Activity Heatmap */}
      <section className="overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[12.5px] font-semibold text-[var(--dcc-text)]">用量热力图</h3>
            <p className="text-[10.5px] text-[var(--dcc-muted)]">按 2 小时窗口统计活跃度</p>
          </div>
          <div className="inline-flex items-center rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-0.5 text-[10.5px]">
            <button
              type="button"
              onClick={() => setHeatMetric('tokens')}
              className={`rounded-[5px] px-2 py-0.5 ${
                heatMetric === 'tokens'
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)]'
              }`}
            >
              Token
            </button>
            <button
              type="button"
              onClick={() => setHeatMetric('tasks')}
              className={`rounded-[5px] px-2 py-0.5 ${
                heatMetric === 'tasks'
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)]'
              }`}
            >
              任务
            </button>
          </div>
        </div>

        <div
          data-testid="usage-heatmap-grid"
          className="grid gap-1"
          style={{ gridTemplateColumns: `repeat(${heatmapGrid.cols}, minmax(0, 1fr))` }}
        >
          {heatmapGrid.cells.map((cell, i) => (
            <div
              key={i}
              title={
                cell.value > 0
                  ? `${cell.label}\n${heatMetric === 'tokens' ? formatCompactTokens(cell.value) + ' tokens' : cell.value + ' 次任务'}`
                  : cell.label
              }
              className={`aspect-square rounded-[3px] transition-opacity hover:opacity-80 ${heatBg(cell.level)}`}
            />
          ))}
        </div>

        <div className="mt-2.5 flex items-center justify-between text-[10px] text-[var(--dcc-muted)]">
          <span>较早</span>
          <div className="flex items-center gap-1">
            <span>少</span>
            {[0, 1, 2, 3, 4].map((lv) => (
              <span key={lv} className={`inline-block h-2.5 w-2.5 rounded-[2px] ${heatBg(lv)}`} />
            ))}
            <span>多</span>
          </div>
        </div>
      </section>

      {/* 6. PR Quick Action Hooks (Plain Copy!) */}
      <section
        data-testid="settings-pr-hooks-section"
        className="space-y-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[12.5px] font-semibold text-[var(--dcc-text)]">PR 快捷动作</h3>
            <p className="text-[11px] text-[var(--dcc-muted)]">
              设置「代码审查」里按钮默认调用的 Skill，支持按需新增。
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const defaults = resetPrActionHooks();
                setPrHooks(defaults);
                showToast('已恢复默认快捷动作');
              }}
              className="inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
            >
              <RotateCcw size={11} />
              <span>恢复默认</span>
            </button>
            <button
              type="button"
              data-testid="settings-add-pr-hook-btn"
              onClick={() => setAddingHook((v) => !v)}
              className="inline-flex h-[26px] items-center gap-1 rounded-[7px] bg-[var(--dcc-ink-btn)] px-2.5 text-[11px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
            >
              <Plus size={11.5} />
              <span>新增动作</span>
            </button>
          </div>
        </div>

        {addingHook && (
          <form
            onSubmit={handleCreateCustomHook}
            className="space-y-2 rounded-[10px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] p-3 text-[11.5px]"
          >
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                value={draftLabel}
                onChange={(e) => setDraftLabel(e.target.value)}
                placeholder="按钮名称"
                className="h-[30px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[var(--dcc-text)]"
              />
              <input
                value={draftSkill}
                onChange={(e) => setDraftSkill(e.target.value)}
                placeholder="Skill 名称（如 stagecut）"
                className="h-[30px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[var(--dcc-text)]"
              />
              <select
                value={draftSlot}
                onChange={(e) => setDraftSlot(e.target.value as PrActionHookSlot)}
                className="h-[30px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[var(--dcc-text)]"
              >
                <option value="banner_primary">顶部横幅</option>
                <option value="review_menu">审查菜单</option>
                <option value="merge_precheck">合并检查</option>
              </select>
            </div>
            <input
              value={draftPrompt}
              onChange={(e) => setDraftPrompt(e.target.value)}
              placeholder="点击后发送的指令模板"
              className="h-[30px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setAddingHook(false)}
                className="rounded-[7px] border border-[var(--dcc-divider)] px-2.5 py-1 text-[11px] text-[var(--dcc-muted)]"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-[7px] bg-[var(--dcc-ink-btn)] px-3 py-1 text-[11px] font-medium text-[var(--dcc-ink-btn-fg)]"
              >
                保存
              </button>
            </div>
          </form>
        )}

        <div className="divide-y divide-[var(--dcc-divider)] rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)]">
          {prHooks.map((hk) => (
            <div
              key={hk.id}
              data-testid={`settings-hook-row-${hk.id}`}
              className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2.5"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Clapperboard size={12.5} className="shrink-0 text-[var(--dcc-muted)]" />
                  <span className="text-[12px] font-medium text-[var(--dcc-text)]">{hk.label}</span>
                  <span className="rounded bg-[var(--dcc-card)] px-1.5 py-[0.5px] text-[10px] text-[var(--dcc-muted)]">
                    {SLOT_LABELS[hk.slot]}
                  </span>
                  <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] px-2 py-[0.5px] font-mono-tabular text-[10px] text-[var(--dcc-pr-ready-fg)]">
                    <Sparkles size={9} />
                    <span>{hk.skillId}</span>
                  </span>
                </div>
                <p className="text-[11px] text-[var(--dcc-muted)]">{hk.description}</p>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {hk.id === 'pr-record-demo' && (
                  <select
                    aria-label="录制演示视频默认 Skill"
                    value={hk.skillId}
                    onChange={(e) => handleSkillChange(hk.id, e.target.value)}
                    className="h-[26px] rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[10.5px] text-[var(--dcc-text)]"
                  >
                    <option value="stagecut">stagecut (默认)</option>
                    <option value="pr-demo-video">pr-demo-video</option>
                    <option value="dcc-demo-video">dcc-demo-video</option>
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => handleTogglePrHook(hk.id)}
                  className={`h-[24px] rounded-full border px-2 text-[10.5px] font-medium ${
                    hk.enabled
                      ? 'border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]'
                      : 'border-[var(--dcc-divider)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
                  }`}
                >
                  {hk.enabled ? '已开启' : '已关闭'}
                </button>
                {!hk.builtin && (
                  <button
                    type="button"
                    onClick={() => handleDeletePrHook(hk.id)}
                    className="grid h-[24px] w-[24px] place-items-center rounded text-[var(--dcc-muted)] hover:text-[var(--dcc-pr-error-fg)]"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 7. Command Protection (Plain Copy!) */}
      <section
        data-testid="settings-guardrails-section"
        className="space-y-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--dcc-text)]">
              {hookMode === 'enforce' ? (
                <ShieldCheck size={14} className="text-[var(--dcc-pr-ready)]" />
              ) : hookMode === 'observe' ? (
                <ShieldAlert size={14} className="text-[var(--dcc-pr-warn)]" />
              ) : (
                <ShieldOff size={14} className="text-[var(--dcc-assay-disabled)]" />
              )}
              <span>命令保护</span>
            </div>
            <p className="text-[11px] text-[var(--dcc-muted)]">
              执行前自动拦截高危命令与死循环轮询，节省无效 Token 消耗。
            </p>
          </div>

          <div
            role="group"
            data-testid="assay-mode-switcher"
            data-hook-mode={hookMode}
            className="inline-flex items-center rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-0.5"
          >
            {GUARD_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                data-testid={`assay-mode-${m.id}`}
                disabled={hookModeSaving}
                onClick={() => void handleModeChange(m.id)}
                title={m.desc}
                className={`inline-flex h-[24px] items-center gap-1.5 rounded-[6px] px-2.5 text-[11px] font-medium ${
                  hookMode === m.id
                    ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                <span>{m.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] text-[var(--dcc-muted)]">
          <span>
            累计检查 {guardrails?.total_calls.toLocaleString() ?? 0} 次 · 已拦截 {guardrails?.denied ?? 0} 次
          </span>
          <div className="inline-flex rounded-[6px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setAuditFilter('blocked')}
              className={`rounded-[4px] px-2 py-0.5 ${
                auditFilter === 'blocked' ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]' : ''
              }`}
            >
              仅看拦截
            </button>
            <button
              type="button"
              onClick={() => setAuditFilter('all')}
              className={`rounded-[4px] px-2 py-0.5 ${
                auditFilter === 'all' ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]' : ''
              }`}
            >
              全部
            </button>
          </div>
        </div>

        <div className="divide-y divide-[var(--dcc-divider)] rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)]">
          {auditEvents.slice(0, 4).map((ev, idx) => (
            <div
              key={`${ev.ts}-${idx}`}
              className="flex items-center justify-between gap-2 px-3 py-1.5 font-mono-tabular text-[11px]"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span
                  className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-[0.5px] text-[9.5px] font-semibold ${
                    ev.allow
                      ? 'bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]'
                      : 'bg-[var(--dcc-pr-error-bg)] text-[var(--dcc-pr-error-fg)]'
                  }`}
                >
                  {ev.allow ? <CheckCircle2 size={9.5} /> : <ArrowUpRight size={9.5} />}
                  {ev.allow ? '通过' : '拦截'}
                </span>
                <span className="min-w-0 truncate text-[var(--dcc-secondary)]">
                  {ev.command_preview || ev.command_head}
                </span>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-[var(--dcc-muted)]">
                <Clock size={9.5} />
                {formatRelativeIso(ev.ts)}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
