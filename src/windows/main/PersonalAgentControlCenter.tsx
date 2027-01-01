import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bell,
  Bot,
  Check,
  Cloud,
  Clock3,
  ExternalLink,
  Link2,
  Mic2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { buildPersonalConnectorCatalog } from '../../lib/personalAgentConnectors';
import type { PersonalConnectorStatus } from '../../lib/personalAgentConnectors';
import type { AutonomousTaskItem } from '../../types/workbench';

function formatDate(value?: string | null): string {
  if (!value) return '暂无';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}
function statusText(status: AutonomousTaskItem['status']): string {
  if (status === 'running') return '执行中';
  if (status === 'completed') return '已完成';
  if (status === 'snoozed') return '已稍后处理';
  return '等待中';
}

function connectorStatusText(status: PersonalConnectorStatus): string {
  if (status === 'connected') return '已连接';
  if (status === 'available') return '可通过 MCP / CLI 配置';
  return '待配置';
}

function connectorStatusClass(status: PersonalConnectorStatus): string {
  if (status === 'connected') {
    return 'border-[var(--dcc-success)]/35 bg-[var(--dcc-success)]/10 text-[var(--dcc-success)]';
  }
  if (status === 'available') {
    return 'border-[var(--dcc-action)]/35 bg-[var(--dcc-action)]/10 text-[var(--dcc-action)]';
  }
  return 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]';
}

function TaskRow({ task, onRun, onDelete }: {
  task: AutonomousTaskItem;
  onRun: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-3">
      <div className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-[var(--dcc-active)] text-[var(--dcc-secondary)]">
        {task.status === 'running' ? <Activity size={15} /> : <Bot size={15} />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <strong className="min-w-0 truncate text-[13px] text-[var(--dcc-text)]">{task.title}</strong>
          <span className="rounded-full border border-[var(--dcc-card-border)] px-2 py-0.5 text-[10px] text-[var(--dcc-secondary)]">
            {statusText(task.status)}
          </span>
          {task.priority === 'high' && (
            <span className="rounded-full border border-[var(--dcc-warning)]/30 px-2 py-0.5 text-[10px] text-[var(--dcc-warning)]">高优先级</span>
          )}
        </div>
        <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">{task.goal}</p>
        <div className="mt-1 flex flex-wrap gap-3 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
          <span>触发 {task.trigger_kind}</span>
          {task.due_at && <span>截止 {formatDate(task.due_at)}</span>}
          {task.last_result && <span className="min-w-0 truncate">最近结果 {task.last_result}</span>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {task.status !== 'running' && task.status !== 'completed' && (
          <button
            type="button"
            onClick={onRun}
            className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]"
          >
            <Play size={12} />
            <span>开始跟进</span>
          </button>
        )}
        <button
          type="button"
          onClick={onDelete}
          aria-label={`删除任务 ${task.title}`}
          className="grid h-8 w-8 place-items-center rounded-full border border-[var(--dcc-card-border)] text-[var(--dcc-muted)] hover:border-[var(--dcc-danger)]/40 hover:text-[var(--dcc-danger)]"
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}

export function PersonalAgentControlCenter() {
  const {
    personalMemory,
    activeLanes,
    plugins,
    botBindings,
    runtimeConfig,
    refreshPersonalMemory,
    refreshActiveLanes,
    triggerProactiveCheckIn,
    updateProactiveSettings,
    createAutonomyTask,
    runAutonomyTask,
    deleteAutonomyTask,
    syncWithCloudNow,
    setRailView,
    setCustomizeSection,
    selectThread,
  } = useWorkbenchStore();
  const voicePhase = useLiveCallStore((state) => state.phase);
  const voice = useLiveCallStore((state) => state.voice);
  const voiceModel = useLiveCallStore((state) => state.voiceModel);
  const voiceModelVerified = useLiveCallStore((state) => state.voiceModelVerified);
  const [taskFormOpen, setTaskFormOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskGoal, setTaskGoal] = useState('');
  const [taskTrigger, setTaskTrigger] = useState('follow_up');
  const [savingTask, setSavingTask] = useState(false);

  useEffect(() => {
    void Promise.all([refreshPersonalMemory(), refreshActiveLanes()]);
    const timer = window.setInterval(() => {
      void Promise.all([refreshPersonalMemory(), refreshActiveLanes()]);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [refreshActiveLanes, refreshPersonalMemory]);

  const tasks = personalMemory?.autonomy_tasks ?? [];
  const proactive = personalMemory?.proactive;
  const federation = personalMemory?.federation;
  const sensor = personalMemory?.sensor_state;
  const connectors = useMemo(
    () => buildPersonalConnectorCatalog({
      plugins,
      channels: botBindings,
      mcpServers: runtimeConfig?.independentMcpServers,
    }),
    [botBindings, plugins, runtimeConfig?.independentMcpServers],
  );

  const handleCreateTask = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = taskTitle.trim();
    const goal = taskGoal.trim();
    if (!title || !goal || savingTask) return;
    setSavingTask(true);
    try {
      await createAutonomyTask({ title, goal, trigger_kind: taskTrigger });
      setTaskTitle('');
      setTaskGoal('');
      setTaskFormOpen(false);
    } finally {
      setSavingTask(false);
    }
  };

  const openPersonalTimeline = () => {
    setRailView('home');
    void selectThread('personal_voxy-lead');
  };

  return (
    <div className="dcc-scroll-thin min-w-0 bg-[var(--dcc-canvas)] px-4 py-5 text-[var(--dcc-text)] sm:px-8 sm:py-7">
      <div className="mx-auto max-w-[1040px] space-y-4 pb-12">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.12em] text-[var(--dcc-secondary)]">
              <ShieldCheck size={14} />
              <span>Personal Agent control center</span>
            </div>
            <h1 className="mt-1 text-[22px] font-semibold tracking-[-0.02em]">主动跟进与 Live Workspace</h1>
            <p className="mt-1 max-w-[720px] text-[13px] leading-relaxed text-[var(--dcc-secondary)]">
              {runtimeConfig?.agentName || 'DCC Buddy'} 会把运行中的任务、定时计划、长期记忆、语音通话和外部连接器放在同一个可追溯工作区。
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void Promise.all([refreshPersonalMemory(), refreshActiveLanes()])}
              className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[11.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={12.5} />
              <span>刷新状态</span>
            </button>
            <button
              type="button"
              onClick={openPersonalTimeline}
              className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]"
            >
              <ExternalLink size={12.5} />
              <span>打开主时间线</span>
            </button>
          </div>
        </header>

        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5">
            <div className="flex items-center gap-2 text-[11px] text-[var(--dcc-secondary)]"><Activity size={13} />正在跟进</div>
            <div className="mt-2 text-[22px] font-semibold">{activeLanes.length}</div>
            <div className="mt-1 text-[11px] text-[var(--dcc-muted)]">跨会话 lane 会回到同一条主时间线</div>
          </div>
          <div className="rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5">
            <div className="flex items-center gap-2 text-[11px] text-[var(--dcc-secondary)]"><Bell size={13} />自主目标</div>
            <div className="mt-2 text-[22px] font-semibold">{tasks.filter((task) => task.status !== 'completed').length}</div>
            <div className="mt-1 text-[11px] text-[var(--dcc-muted)]">{sensor?.pending_autonomy_tasks ?? 0} 个目标由服务端保管</div>
          </div>
          <div className="rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5">
            <div className="flex items-center gap-2 text-[11px] text-[var(--dcc-secondary)]"><Wifi size={13} />记忆健康</div>
            <div className="mt-2 text-[22px] font-semibold">{personalMemory?.gauge ? `${Math.round(personalMemory.gauge.pct)}%` : '—'}</div>
            <div className="mt-1 truncate text-[11px] text-[var(--dcc-muted)]">{personalMemory?.workspace_path || '等待个人记忆工作区'}</div>
          </div>
          <div className="rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5">
            <div className="flex items-center gap-2 text-[11px] text-[var(--dcc-secondary)]"><Mic2 size={13} />语音内核</div>
            <div className="mt-2 flex items-center gap-2 text-[16px] font-semibold">
              <span>{voicePhase === 'idle' ? '待命' : voicePhase}</span>
              {voiceModelVerified && <Check size={15} className="text-[var(--dcc-success)]" />}
            </div>
            <div className="mt-1 truncate text-[11px] text-[var(--dcc-muted)]">{voiceModel || voice || '等待 Personal Agent voice kernel'}</div>
          </div>
        </section>

        <section className="rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold"><Activity size={15} />实时跟进</h2>
              <p className="mt-1 text-[11.5px] text-[var(--dcc-secondary)]">运行中的渲染巡检、日报准备和跨应用任务统一显示。停止或切换会话时保留真实回执。</p>
            </div>
            <button type="button" onClick={() => void refreshActiveLanes()} className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] px-3 text-[11px] text-[var(--dcc-secondary)]">
              <RefreshCw size={12} />重新读取
            </button>
          </div>
          {activeLanes.length === 0 ? (
            <div className="mt-3 rounded-[11px] border border-dashed border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-4 py-5 text-center text-[12px] text-[var(--dcc-muted)]">当前没有运行中的后台任务。创建一个自主目标后，Agent 会把后续进展回写到主时间线。</div>
          ) : (
            <div className="mt-3 space-y-2">
              {activeLanes.map((lane) => (
                <button key={lane.run_id} type="button" onClick={openPersonalTimeline} className="flex w-full min-w-0 items-center gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5 text-left hover:border-[var(--dcc-border-strong)]">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--dcc-success)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-medium text-[var(--dcc-text)]">{lane.prompt_preview || 'Personal Agent 运行中'}</span>
                    <span className="mt-0.5 block truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">{lane.source} · {lane.status} · {lane.lane_id}</span>
                  </span>
                  <span className="shrink-0 text-[11px] text-[var(--dcc-link)]">查看 →</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <div className="grid gap-4 xl:grid-cols-[1.15fr_.85fr]">
          <section className="rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-[14px] font-semibold"><Bot size={15} />自主目标与主动跟进</h2>
                <p className="mt-1 text-[11.5px] text-[var(--dcc-secondary)]">用目标描述结果，触发方式只决定何时唤醒 Agent，执行记录仍归属于同一个 Personal Agent。</p>
              </div>
              <button type="button" onClick={() => setTaskFormOpen((value) => !value)} className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]">
                {taskFormOpen ? <X size={12.5} /> : <Plus size={12.5} />}
                <span>{taskFormOpen ? '收起' : '添加跟进目标'}</span>
              </button>
            </div>
            {taskFormOpen && (
              <form onSubmit={(event) => void handleCreateTask(event)} className="mt-3 space-y-2.5 rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] p-3">
                <div className="grid gap-2.5 sm:grid-cols-[1fr_160px]">
                  <input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} placeholder="目标名称，例如：盯住今晚 Maya 渲染" className="h-9 min-w-0 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[12px] text-[var(--dcc-text)]" />
                  <select value={taskTrigger} onChange={(event) => setTaskTrigger(event.target.value)} className="h-9 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px] text-[var(--dcc-text)]">
                    <option value="follow_up">跟进</option>
                    <option value="idle">空闲时</option>
                    <option value="dcc_change">DCC 变化</option>
                    <option value="interval">周期检查</option>
                  </select>
                </div>
                <textarea value={taskGoal} onChange={(event) => setTaskGoal(event.target.value)} rows={3} placeholder="描述完成标准，例如：发现失败帧时提醒我，成功后生成摘要并保留渲染日志链接。" className="w-full resize-y rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 text-[12px] leading-relaxed text-[var(--dcc-text)]" />
                <div className="flex justify-end">
                  <button type="submit" disabled={savingTask || !taskTitle.trim() || !taskGoal.trim()} className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] disabled:opacity-45"><Plus size={12} />{savingTask ? '保存中…' : '保存目标'}</button>
                </div>
              </form>
            )}
            <div className="mt-3 space-y-2">
              {tasks.length === 0 ? (
                <div className="rounded-[11px] border border-dashed border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-4 py-5 text-center text-[12px] text-[var(--dcc-muted)]">还没有自主目标。先添加一个结果导向的跟进任务。</div>
              ) : tasks.map((task) => <TaskRow key={task.id} task={task} onRun={() => void runAutonomyTask(task.id)} onDelete={() => void deleteAutonomyTask(task.id)} />)}
            </div>
          </section>

          <section className="space-y-4">
            <div className="rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-[14px] font-semibold"><Clock3 size={15} />主动巡检策略</h2>
                  <p className="mt-1 text-[11.5px] text-[var(--dcc-secondary)]">安静时只记录变化，有变化时才唤醒你。</p>
                </div>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] ${proactive?.enabled ? connectorStatusClass('connected') : connectorStatusClass('not_configured')}`}>{proactive?.enabled ? '已启用' : '已暂停'}</span>
              </div>
              <div className="mt-3 space-y-2.5 text-[12px]">
                <label className="flex items-center justify-between gap-3 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5">
                  <span className="min-w-0"><span className="block font-medium">允许后台主动检查</span><span className="mt-0.5 block text-[10.5px] text-[var(--dcc-muted)]">检查 DCC 变化、待办和记忆增量</span></span>
                  <input type="checkbox" checked={proactive?.enabled ?? false} onChange={(event) => void updateProactiveSettings({ enabled: event.target.checked })} className="h-4 w-4 accent-[var(--dcc-action)]" />
                </label>
                <label className="flex items-center justify-between gap-3 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5">
                  <span className="min-w-0"><span className="block font-medium">检查间隔</span><span className="mt-0.5 block text-[10.5px] text-[var(--dcc-muted)]">越短越及时，也会增加后台唤醒次数</span></span>
                  <select value={String(proactive?.interval_minutes ?? 60)} onChange={(event) => void updateProactiveSettings({ interval_minutes: Number(event.target.value) })} className="h-8 shrink-0 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11.5px]">
                    {[15, 30, 60, 120].map((minutes) => <option key={minutes} value={minutes}>{minutes} 分钟</option>)}
                  </select>
                </label>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button type="button" onClick={() => void triggerProactiveCheckIn('用户从 Personal Agent 控制中心发起检查')} className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]"><Play size={12} />立即检查</button>
                  <span className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] px-3 text-[10.5px] text-[var(--dcc-muted)]"><Pause size={11} />{proactive?.silent_when_ok === false ? '会报告正常状态' : '正常时保持安静'}</span>
                </div>
              </div>
            </div>

            <div className="rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-[14px] font-semibold"><Cloud size={15} />跨设备记忆</h2>
                  <p className="mt-1 text-[11.5px] text-[var(--dcc-secondary)]">记忆与任务使用独立身份和同步游标，避免工作与生活上下文串线。</p>
                </div>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] ${federation?.auto_sync_enabled ? connectorStatusClass('connected') : connectorStatusClass('not_configured')}`}>{federation?.auto_sync_enabled ? '自动同步' : '未启用'}</span>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--dcc-muted)]">
                <span>{federation?.node_label || '本机节点'} · 最近同步 {formatDate(federation?.last_sync_at)}</span>
                <button type="button" onClick={() => void syncWithCloudNow()} className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] px-3 text-[11px] text-[var(--dcc-secondary)]"><RefreshCw size={12} />立即同步</button>
              </div>
            </div>
          </section>
        </div>

        <section className="rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold"><Link2 size={15} />连接器与能力入口</h2>
              <p className="mt-1 text-[11.5px] text-[var(--dcc-secondary)]">只显示已经从插件、MCP server 或消息通道读到的证据。Outlook 和 Gmail 目前保留为显式 MCP / CLI 接入位。</p>
            </div>
            <button type="button" onClick={() => { setRailView('plugins'); setCustomizeSection('mcp'); }} className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] px-3 text-[11.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"><ExternalLink size={12} />打开 MCP / Skills</button>
            </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {connectors.map((connector) => (
              <button
                key={connector.id}
                type="button"
                onClick={() => { setRailView('plugins'); setCustomizeSection('mcp'); }}
                className="min-w-0 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3 text-left hover:border-[var(--dcc-border-strong)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-medium">{connector.label}</span>
                  <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${connectorStatusClass(connector.status)}`}>
                    {connectorStatusText(connector.status)}
                  </span>
                </div>
                <p className="mt-1.5 line-clamp-2 text-[10.5px] leading-relaxed text-[var(--dcc-muted)]">{connector.detail}</p>
                <div className="mt-2 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">{connector.transport.toUpperCase()} · {connector.source}</div>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
