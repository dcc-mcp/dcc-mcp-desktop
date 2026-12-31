import { PlayStreamIcon } from '@auroraview/icons/ui';
import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  CircleDot,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

/**
 * Goals & Ongoing Autonomous Tasks Drawer
 * Shared by Companion Focus mode (Goals) and Studio Workbench mode (Active Goals),
 * backed directly by CueMesh `/api/v1/personal/{id}/autonomy/tasks` and Cron automations.
 */
export function MuseGoalsDrawer() {
  const {
    goalsPanelOpen,
    personalMemory,
    automations,
    runtimeConfig,
    setGoalsPanelOpen,
    setAgentProfileOpen,
    createAutonomyTask,
    runAutonomyTask,
    deleteAutonomyTask,
    runAutomationJobNow,
    setRailView,
  } = useWorkbenchStore();

  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [triggerKind, setTriggerKind] = useState<'idle' | 'dcc_change' | 'interval'>('idle');

  if (!goalsPanelOpen) return null;

  const tasks = personalMemory?.autonomy_tasks ?? [];
  const activeTasks = tasks.filter((t) => t.status !== 'completed');
  const completedTasks = tasks.filter((t) => t.status === 'completed');
  const agentName = runtimeConfig?.agentName || BUDDY_NAME;

  const handleCreate = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!title.trim() || !goal.trim()) return;
    await createAutonomyTask({
      title: title.trim(),
      goal: goal.trim(),
      trigger_kind: triggerKind,
    });
    setTitle('');
    setGoal('');
    setAdding(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1.5px]"
      onClick={() => setGoalsPanelOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[440px] flex-col border-l border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-text)]"
        style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
      >
        <header className="flex items-center justify-between border-b border-[var(--dcc-divider)] px-5 py-3.5 select-none">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--dcc-text)]">
              <CircleDot size={15} className="text-[var(--dcc-secondary)]" />
              <span>目标与自主推进 (Goals)</span>
            </div>
            <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
              由 CueMesh 持久追踪，{agentName} 可在空闲或 DCC 场景变更时自动推进。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAdding((v) => !v)}
              className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
            >
              <Plus size={12.5} className="shrink-0" />
              <span>新建目标</span>
            </button>
            <button
              type="button"
              onClick={() => setGoalsPanelOpen(false)}
              className="grid h-7 w-7 place-items-center rounded-lg text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              aria-label="关闭目标面板"
            >
              <X size={15} />
            </button>
          </div>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {adding && (
            <form
              onSubmit={(e) => void handleCreate(e)}
              className="space-y-3 rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-3.5 text-[12px]"
            >
              <div className="font-semibold text-[var(--dcc-text)]">添加自主目标</div>
              <input
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="目标标题（例如：每日检查场景材质与导出路径）"
                className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[var(--dcc-text)]"
              />
              <textarea
                rows={3}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="描述完成标准与期望输出…"
                className="w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-2.5 text-[var(--dcc-text)]"
              />
              <div className="flex items-center justify-between gap-2">
                <select
                  value={triggerKind}
                  onChange={(e) =>
                    setTriggerKind(e.target.value as 'idle' | 'dcc_change' | 'interval')
                  }
                  className="h-[30px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[11.5px] text-[var(--dcc-secondary)]"
                >
                  <option value="idle">空闲时自动推进</option>
                  <option value="dcc_change">DCC 场景变化时触发</option>
                  <option value="interval">周期巡检推进</option>
                </select>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAdding(false)}
                    className="rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 text-[11.5px] text-[var(--dcc-secondary)]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="rounded-[7px] bg-[var(--dcc-ink-btn)] px-3 py-1 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]"
                  >
                    保存
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Active Goals */}
          <section className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--dcc-muted)]">
              <span>进行中的目标 ({activeTasks.length})</span>
              <button
                type="button"
                onClick={() => {
                  setGoalsPanelOpen(false);
                  setAgentProfileOpen(true, 'logs');
                }}
                className="text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)] hover:underline"
              >
                后台运行日志 →
              </button>
            </div>
            {activeTasks.length === 0 ? (
              <div className="rounded-[12px] border border-dashed border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-4 py-5 text-center text-[12px] text-[var(--dcc-muted)]">
                暂无进行中的长期目标，点击右上角「新建目标」交给 {agentName} 持续跟进。
              </div>
            ) : (
              <div className="space-y-2">
                {activeTasks.map((task) => (
                  <div
                    key={task.id}
                    className="space-y-2 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
                          {task.title}
                        </div>
                        <p className="mt-0.5 text-[11.5px] leading-[1.5] text-[var(--dcc-secondary)]">
                          {task.goal}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                        {task.trigger_kind}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-[var(--dcc-divider)] pt-2">
                      <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                        状态：{task.status}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void runAutonomyTask(task.id)}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--dcc-ink-btn)] px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                        >
                          <PlayStreamIcon decorative size={10.5} />
                          <span>立即推进</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteAutonomyTask(task.id)}
                          className="grid h-6 w-6 place-items-center rounded-full text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[#ef4444]"
                          title="删除目标"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Scheduled Automations Quick Access */}
          <section className="space-y-2 border-t border-[var(--dcc-divider)] pt-4">
            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--dcc-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock size={12} />
                <span>定时计划 ({automations.length})</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setGoalsPanelOpen(false);
                  setRailView('automations');
                }}
                className="text-[11px] text-[var(--dcc-link)] hover:underline"
              >
                管理全部 →
              </button>
            </div>
            {automations.length > 0 && (
              <div className="space-y-1.5">
                {automations.slice(0, 4).map((job) => (
                  <div
                    key={job.id}
                    className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2 text-[12px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--dcc-text)]">{job.name}</div>
                      <div className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                        {job.scheduleExpr} · {job.enabled ? '已启用' : '已暂停'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void runAutomationJobNow(job.id)}
                      className="rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-1 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                    >
                      运行
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {completedTasks.length > 0 && (
            <section className="space-y-1.5 border-t border-[var(--dcc-divider)] pt-4">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--dcc-muted)]">
                <CheckCircle2 size={12} />
                <span>已完成 ({completedTasks.length})</span>
              </div>
              {completedTasks.slice(0, 5).map((task) => (
                <div
                  key={task.id}
                  className="flex items-center justify-between gap-2 rounded-[9px] bg-[var(--dcc-card)] px-3 py-2 text-[11.5px] text-[var(--dcc-muted)]"
                >
                  <span className="truncate line-through">{task.title}</span>
                  <Sparkles size={11} className="shrink-0 opacity-60" />
                </div>
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
