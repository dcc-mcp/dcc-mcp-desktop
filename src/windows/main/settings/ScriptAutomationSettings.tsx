import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bot,
  Bell,
  ChevronDown,
  LoaderCircle,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ScrollText,
  Trash2,
  Webhook,
  Zap,
} from 'lucide-react';
import {
  actionLabel,
  getAutomationLogs,
  isScriptAutomationAvailable,
  listAutomations,
  listDeliverableChannels,
  makeId,
  runAutomationNow,
  scheduleLabel,
  setAutomationEnabled,
  deleteAutomation,
  upsertAutomation,
  ZERO_TOKEN_COST,
  type AutomationSnapshot,
  type DeliverableChannel,
  type OnEventAction,
  type RunLog,
  type ScriptSchedule,
  type ScriptTaskConfig,
  type StoredTask,
} from '../../../api/scriptAutomationClient';

const CARD = 'rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]';
const MUTED = 'text-[var(--dcc-muted)]';
const BTN =
  'inline-flex items-center gap-1.5 rounded-[9px] border border-[var(--dcc-border-strong)] px-2.5 py-1.5 text-[12px] text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-hover)] disabled:opacity-40';
const PRIMARY =
  'inline-flex items-center gap-1.5 rounded-[9px] bg-[var(--dcc-text)] px-2.5 py-1.5 text-[12px] text-[var(--dcc-canvas)] disabled:opacity-40';
const INPUT =
  'w-full rounded-[9px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-link)]';

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-[20px] w-[34px] shrink-0 rounded-full transition-colors ${
        checked ? 'bg-[var(--dcc-text)]' : 'bg-[var(--dcc-border-strong)]'
      }`}
    >
      <span
        className={`absolute top-[2px] h-[16px] w-[16px] rounded-full bg-[var(--dcc-canvas)] transition-all ${
          checked ? 'left-[16px]' : 'left-[2px]'
        }`}
      />
    </button>
  );
}

function StateBadge({ state }: { state: StoredTask['runtime']['state'] }) {
  const map: Record<string, { label: string; cls: string }> = {
    idle: { label: 'Idle', cls: 'bg-[var(--dcc-subtle)] text-[var(--dcc-text)]' },
    running: { label: 'Running', cls: 'bg-[var(--dcc-link)] text-[var(--dcc-canvas)]' },
    error: { label: 'Error', cls: 'bg-[var(--dcc-failed)] text-[var(--dcc-canvas)]' },
    paused: { label: 'Paused', cls: 'bg-[var(--dcc-subtle)] text-[var(--dcc-muted)]' },
  };
  const info = map[state] ?? map.idle;
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] ${info.cls}`}>{info.label}</span>
  );
}

function actionIcon(action: OnEventAction) {
  switch (action.kind) {
    case 'notify':
      return <Bell size={13} />;
    case 'webhook':
      return <Webhook size={13} />;
    case 'agent':
      return <Bot size={13} />;
    default:
      return <ScrollText size={13} />;
  }
}

const DEFAULT_DRAFT: ScriptTaskConfig = {
  id: '',
  name: '',
  command: '',
  schedule: { kind: 'interval', intervalSecs: 60 },
  timeoutSecs: 120,
  singleFlight: true,
  onEvent: { kind: 'log' },
  enabled: true,
  workingDir: '',
  env: {},
};

interface DraftState extends ScriptTaskConfig {
  envText: string;
}

function toDraft(task?: StoredTask): DraftState {
  if (!task) return { ...DEFAULT_DRAFT, envText: '' };
  const { runtime: _runtime, ...config } = task;
  return {
    ...config,
    env: { ...config.env },
    envText: Object.entries(config.env)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n'),
  };
}

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx > 0) env[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return env;
}

/** Time formatter kept local so no locale catalog changes are required. */
function formatTime(value: string | null): string {
  if (!value) return 'never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString();
}

function durationLabel(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Script Automations: mount deterministic, zero-token polling tasks and route
 * their structured events to a log, notification, webhook or Personal Agent.
 */
export function ScriptAutomationSettings() {
  const available = isScriptAutomationAvailable();
  // Only channels the native dispatcher can resolve are offered. The workbench
  // store includes synthetic CueMesh channels with no local binding record, which
  // can never receive a delivery and would silently fail if selected.
  const [channels, setChannels] = useState<DeliverableChannel[]>([]);
  const [snapshot, setSnapshot] = useState<AutomationSnapshot>({
    tasks: [],
    events: [],
    schedulerRunning: false,
    tokenCostPerPoll: ZERO_TOKEN_COST,
  });
  const [draft, setDraft] = useState<DraftState>(toDraft());
  const [editing, setEditing] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [logs, setLogs] = useState<RunLog[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!available) return;
    try {
      const [snapshotData, channelData] = await Promise.all([
        listAutomations(),
        listDeliverableChannels(),
      ]);
      setSnapshot(snapshotData);
      setChannels(channelData);
      setError(null);
    } catch (cause) {
      setError(errorText(cause));
    }
  }, [available]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadLogs = useCallback(
    async (id: string) => {
      setDetail(id);
      try {
        const result = await getAutomationLogs(id, 20);
        setLogs(result.logs);
      } catch (cause) {
        setError(errorText(cause));
      }
    },
    [],
  );

  const save = useCallback(async () => {
    const env = parseEnv(draft.envText);
    const task: ScriptTaskConfig = {
      id: editing ? draft.id : makeId(draft.name || 'automation'),
      name: draft.name,
      command: draft.command,
      schedule: draft.schedule,
      timeoutSecs: draft.timeoutSecs,
      singleFlight: draft.singleFlight,
      onEvent: draft.onEvent,
      enabled: draft.enabled,
      workingDir: draft.workingDir,
      env,
    };
    setBusy('save');
    try {
      setSnapshot(await upsertAutomation(task));
      setShowForm(false);
      setEditing(false);
      setDraft(toDraft());
      setError(null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }, [draft, editing]);

  const toggleEnabled = useCallback(
    async (task: StoredTask) => {
      try {
        setSnapshot(await setAutomationEnabled(task.id, !task.enabled));
      } catch (cause) {
        setError(errorText(cause));
      }
    },
    [],
  );

  const runNow = useCallback(
    async (task: StoredTask) => {
      setBusy(task.id);
      try {
        await runAutomationNow(task.id);
        await Promise.all([refresh(), loadLogs(task.id)]);
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setBusy(null);
      }
    },
    [loadLogs, refresh],
  );

  const remove = useCallback(
    async (task: StoredTask) => {
      setBusy(task.id);
      try {
        setSnapshot(await deleteAutomation(task.id));
        if (detail === task.id) {
          setDetail(null);
          setLogs([]);
        }
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setBusy(null);
      }
    },
    [detail],
  );

  const totals = useMemo(
    () =>
      snapshot.tasks.reduce(
        (acc, task) => {
          acc.events += task.runtime.totalEvents;
          acc.runs += task.runtime.totalRuns;
          return acc;
        },
        { events: 0, runs: 0 },
      ),
    [snapshot.tasks],
  );

  if (!available) {
    return (
      <div className={`${CARD} p-4 text-[12px] ${MUTED}`}>
        Script automations require the desktop shell.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className={`${CARD} p-4`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--dcc-text)]">
              <Zap size={16} /> Script Automations
            </div>
            <p className={`mt-1 text-[12px] ${MUTED}`}>
              Deterministic scripts poll on a schedule and emit structured events. No model is
              called unless you route an event to an Agent.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-[var(--dcc-subtle)] px-2.5 py-1 text-[11px] text-[var(--dcc-text)]">
              0 Token / poll
            </span>
            <button className={PRIMARY} onClick={() => { setDraft(toDraft()); setEditing(false); setShowForm((v) => !v); }}>
              <Plus size={14} /> New task
            </button>
          </div>
        </div>
        <div className={`mt-3 flex flex-wrap gap-4 text-[11px] ${MUTED}`}>
          <span className="inline-flex items-center gap-1">
            <Activity size={12} /> Scheduler {snapshot.schedulerRunning ? 'running' : 'stopped'}
          </span>
          <span>Tasks: {snapshot.tasks.length}</span>
          <span>Runs: {totals.runs}</span>
          <span>Events: {totals.events}</span>
          <span>Token cost/poll: {snapshot.tokenCostPerPoll}</span>
        </div>
        {error && <p className="mt-2 text-[12px] text-[var(--dcc-failed)]">{error}</p>}
      </div>

      {showForm && (
        <div className={`${CARD} p-4`}>
          <div className="mb-3 text-[13px] font-medium text-[var(--dcc-text)]">
            {editing ? 'Edit automation' : 'New automation'}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-[11px]">
              Name
              <input
                className={INPUT}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="DCC-MCP PR/CI watcher"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px]">
              Command (tokenized, no shell)
              <input
                className={INPUT}
                value={draft.command}
                onChange={(e) => setDraft({ ...draft, command: e.target.value })}
                placeholder='node scripts/dcc-mcp-watch.mjs --org dcc-mcp'
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px]">
              Schedule
              <select
                className={INPUT}
                value={draft.schedule.kind}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    schedule:
                      e.target.value === 'cron'
                        ? { kind: 'cron', expr: '0 9 * * 1-5' }
                        : { kind: 'interval', intervalSecs: 60 },
                  })
                }
              >
                <option value="interval">Interval</option>
                <option value="cron">Cron</option>
              </select>
            </label>
            {draft.schedule.kind === 'interval' ? (
              <label className="flex flex-col gap-1 text-[11px]">
                Interval (seconds, min 10)
                <input
                  className={INPUT}
                  type="number"
                  value={draft.schedule.intervalSecs}
                  onChange={(e) =>
                    setDraft({ ...draft, schedule: { kind: 'interval', intervalSecs: Number(e.target.value) } })
                  }
                />
              </label>
            ) : (
              <label className="flex flex-col gap-1 text-[11px]">
                Cron expression (m h dom mon dow)
                <input
                  className={INPUT}
                  value={draft.schedule.expr}
                  onChange={(e) => setDraft({ ...draft, schedule: { kind: 'cron', expr: e.target.value } })}
                />
              </label>
            )}
            <label className="flex flex-col gap-1 text-[11px]">
              Timeout (seconds)
              <input
                className={INPUT}
                type="number"
                value={draft.timeoutSecs}
                onChange={(e) => setDraft({ ...draft, timeoutSecs: Number(e.target.value) })}
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px]">
              Working directory (optional)
              <input
                className={INPUT}
                value={draft.workingDir ?? ''}
                onChange={(e) => setDraft({ ...draft, workingDir: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px]">
              On event
              <select
                className={INPUT}
                value={draft.onEvent.kind}
                onChange={(e) => {
                  const kind = e.target.value as OnEventAction['kind'];
                  const next: OnEventAction =
                    kind === 'notify' || kind === 'log'
                      ? { kind }
                      : kind === 'webhook'
                        ? { kind, url: '' }
                        : { kind, promptPrefix: '' };
                  setDraft({ ...draft, onEvent: next });
                }}
              >
                <option value="log">Log only (still 0 Token)</option>
                <option value="notify">Desktop notification (local by default)</option>
                <option value="webhook">Webhook</option>
                <option value="agent">Wake Personal Agent</option>
              </select>
            </label>
            {draft.onEvent.kind === 'notify' && (
              <div className="col-span-2 flex flex-col gap-1 text-[11px]">
                <span className={MUTED}>
                  默认仅本机通知。仅在下方显式选择通道后才向外部发送（不会广播给全部机器人）。
                </span>
                {channels.length === 0 ? (
                  <span className={MUTED}>未配置可投递的外部通道，将只在本机通知。</span>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {channels.map((channel) => {
                      const channelIds = draft.onEvent.kind === 'notify' ? draft.onEvent.channelIds ?? [] : [];
                      const selected = channelIds.includes(channel.id);
                      return (
                        <button
                          key={channel.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            if (draft.onEvent.kind !== 'notify') return;
                            const next = selected
                              ? channelIds.filter((id) => id !== channel.id)
                              : [...channelIds, channel.id];
                            setDraft({ ...draft, onEvent: { kind: 'notify', channelIds: next } });
                          }}
                          className={`rounded-full border px-2.5 py-1 text-[11px] ${
                            selected
                              ? 'border-[var(--dcc-link)] bg-[var(--dcc-link)] text-[var(--dcc-canvas)]'
                              : 'border-[var(--dcc-border-strong)] text-[var(--dcc-text)]'
                          }`}
                        >
                          {channel.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {draft.onEvent.kind === 'webhook' && (
              <label className="flex flex-col gap-1 text-[11px]">
                Webhook URL
                <input
                  className={INPUT}
                  value={draft.onEvent.url}
                  onChange={(e) => setDraft({ ...draft, onEvent: { kind: 'webhook', url: e.target.value } })}
                />
              </label>
            )}
            {draft.onEvent.kind === 'agent' && (
              <label className="flex flex-col gap-1 text-[11px]">
                Agent prompt prefix
                <input
                  className={INPUT}
                  value={draft.onEvent.promptPrefix}
                  onChange={(e) =>
                    setDraft({ ...draft, onEvent: { kind: 'agent', promptPrefix: e.target.value } })
                  }
                />
              </label>
            )}
            <label className="col-span-2 flex flex-col gap-1 text-[11px]">
              Environment variables (KEY=VALUE, one per line)
              <textarea
                className={`${INPUT} min-h-[64px] font-mono`}
                value={draft.envText}
                onChange={(e) => setDraft({ ...draft, envText: e.target.value })}
              />
            </label>
          </div>
          <div className="mt-3 flex items-center gap-4">
            <label className="flex items-center gap-2 text-[11px]">
              <Switch
                checked={draft.singleFlight}
                onChange={(v) => setDraft({ ...draft, singleFlight: v })}
                label="Single flight"
              />
              Single flight (no overlap)
            </label>
            <label className="flex items-center gap-2 text-[11px]">
              <Switch
                checked={draft.enabled}
                onChange={(v) => setDraft({ ...draft, enabled: v })}
                label="Enabled"
              />
              Enabled
            </label>
            <div className="ml-auto flex gap-2">
              <button className={BTN} onClick={() => setShowForm(false)}>
                Cancel
              </button>
              <button className={PRIMARY} disabled={busy === 'save'} onClick={() => void save()}>
                {busy === 'save' ? <LoaderCircle size={14} className="animate-spin" /> : null}
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      <div className={`${CARD} divide-y divide-[var(--dcc-divider)]`}>
        {snapshot.tasks.length === 0 && (
          <div className={`p-6 text-center text-[12px] ${MUTED}`}>
            No script automations yet. Add a task to start zero-token polling.
          </div>
        )}
        {snapshot.tasks.map((task) => (
          <div key={task.id} className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13px] font-medium text-[var(--dcc-text)]">
                    {task.name}
                  </span>
                  <StateBadge state={task.runtime.state} />
                </div>
                <div className={`mt-1 truncate font-mono text-[11px] ${MUTED}`}>{task.command}</div>
                <div className={`mt-1 flex flex-wrap gap-3 text-[11px] ${MUTED}`}>
                  <span>{scheduleLabel(task.schedule)}</span>
                  <span className="inline-flex items-center gap-1">
                    {actionIcon(task.onEvent)} {actionLabel(task.onEvent)}
                  </span>
                  <span>Last run {formatTime(task.runtime.lastRunAt)}</span>
                  <span>{durationLabel(task.runtime.lastDurationMs)}</span>
                  <span className="inline-flex items-center gap-1">
                    <Activity size={12} /> {task.runtime.totalEvents} events
                  </span>
                  <span className="rounded bg-[var(--dcc-subtle)] px-1.5">0 Token</span>
                </div>
                {task.runtime.lastOutputSummary && (
                  <div className={`mt-1 truncate font-mono text-[11px] ${MUTED}`}>
                    {task.runtime.lastOutputSummary}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Switch
                  checked={task.enabled}
                  onChange={() => void toggleEnabled(task)}
                  label={`Enable ${task.name}`}
                />
                <button
                  className={BTN}
                  disabled={busy === task.id}
                  onClick={() => void runNow(task)}
                  title="Run now"
                >
                  {busy === task.id ? <LoaderCircle size={13} className="animate-spin" /> : <Play size={13} />}
                  Run
                </button>
                <button className={BTN} onClick={() => void loadLogs(task.id)} title="Logs">
                  <ScrollText size={13} />
                </button>
                <button
                  className={BTN}
                  onClick={() => {
                    setDraft(toDraft(task));
                    setEditing(true);
                    setShowForm(true);
                  }}
                  title="Edit"
                >
                  <ChevronDown size={13} className="-rotate-90" />
                </button>
                <button
                  className={BTN}
                  disabled={busy === task.id}
                  onClick={() => void remove(task)}
                  title="Delete"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
            {detail === task.id && (
              <div className="mt-3 rounded-[10px] bg-[var(--dcc-canvas)] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className={`text-[11px] ${MUTED}`}>Recent runs (most recent first)</span>
                  <button className={BTN} onClick={() => void loadLogs(task.id)}>
                    <RefreshCw size={12} /> Refresh
                  </button>
                </div>
                {logs.length === 0 && <div className={`text-[11px] ${MUTED}`}>No runs recorded.</div>}
                <div className="flex flex-col gap-2">
                  {logs.map((log, idx) => (
                    <div key={`${log.startedAt}-${idx}`} className="text-[11px]">
                      <div className="flex items-center gap-2">
                        <span className={log.status === 'ok' ? 'text-[var(--dcc-text)]' : 'text-[var(--dcc-failed)]'}>
                          {log.status === 'ok' ? <Play size={11} /> : <Pause size={11} />}
                        </span>
                        <span>{formatTime(log.startedAt)}</span>
                        <span className={MUTED}>{durationLabel(log.durationMs)}</span>
                        <span className={MUTED}>{log.events.length} events</span>
                      </div>
                      {log.summary && (
                        <pre className={`mt-1 whitespace-pre-wrap break-all font-mono ${MUTED}`}>
                          {log.summary}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
