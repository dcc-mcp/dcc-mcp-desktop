import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bot,
  CalendarClock,
  Clock,
  Crosshair,
  FileCode2,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { CodeReviewPrView } from './CodeReviewPrView';
import { PluginsMarketplaceView } from './PluginsMarketplaceView';
import { CodexSettingsWorkspace } from './settings/CodexSettingsWorkspace';
import { PlatformPill } from './SpecialistAgentModals';

const SCHEDULE_PRESETS = [
  { expr: '*/30 * * * *', label: '每 30 分钟巡检 (*/30 * * * *)' },
  { expr: '0 * * * *', label: '每小时整点 (0 * * * *)' },
  { expr: '0 9 * * 1-5', label: '工作日 09:00 晨间报告 (0 9 * * 1-5)' },
  { expr: '0 22 * * *', label: '每日 22:00 夜间资产烘焙 (0 22 * * *)' },
];

export function RailSecondaryView() {
  const { t } = useTranslation();
  const {
    railView,
    setRailView,
    cuemeshAgents,
    instances,
    botBindings,
    workspaceFiles,
    sceneOutlinerDcc,
    sceneOutlinerObjects,
    automations,
    runtimeConfig,
    selectThread,
    setBotDrawerAgentId,
    testBotChannelMessage,
    openFileInRightPane,
    attachWorkspaceFile,
    refreshSceneOutliner,
    triggerDccDeepLink,
    saveAutomationJob,
    toggleAutomationJob,
    runAutomationJobNow,
    deleteAutomationJob,
  } = useWorkbenchStore();

  const [autoFormOpen, setAutoFormOpen] = useState(false);
  const [autoName, setAutoName] = useState('跨 DCC 场景资产健康度定时巡检');
  const [autoTargetDcc, setAutoTargetDcc] = useState('');
  const [autoScheduleExpr, setAutoScheduleExpr] = useState('0 9 * * 1-5');
  const [autoPrompt, setAutoPrompt] = useState(
    '请调用 inspect_live_scenes 巡检当前网关内所有在线 DCC 场景的网格顶点数、灯光状态与主要节点，以 Markdown 表格整理并附上 dcc:// 模型定位链接。',
  );

  // 1. Live DCC Scene Objects (`dcc://` Deep-Link Jump) & Workspace Files View
  if (railView === 'files') {
    return (
      <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden bg-[var(--dcc-canvas)] p-4 sm:p-6">
        <div className="mx-auto max-w-[900px] space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="text-[19px] font-semibold text-[var(--dcc-text)]">
                实时场景模型跳转（dcc://）与工作区资产
              </h1>
              <p className="mt-1 text-[12.5px] text-[var(--dcc-muted)]">
                点击任一实时场景模型即可通过 `dcc://&lt;app&gt;/select/&lt;object&gt;` 协议进入对应 DCC 软件并高亮选中聚焦。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refreshSceneOutliner(sceneOutlinerDcc)}
              className="inline-flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[12px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={13} className="shrink-0" />
              <span>刷新场景物体</span>
            </button>
          </div>

          <section className="space-y-3 overflow-hidden rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-[var(--dcc-text)]">
                <Layers size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
                <span className="truncate">在线软件场景大纲（点击即跳转高亮选中）</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {instances.map((inst) => (
                  <button
                    key={inst.id}
                    type="button"
                    onClick={() => void refreshSceneOutliner(inst.dccApp)}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11.5px] ${
                      sceneOutlinerDcc === inst.dccApp
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    <DccBrandLogo dccApp={inst.dccApp} size={13} />
                    <span>{inst.name}</span>
                  </button>
                ))}
              </div>
            </div>

            {sceneOutlinerObjects.length === 0 ? (
              <div className="rounded-[12px] border border-dashed border-[var(--dcc-divider)] p-5 text-center text-[12px] text-[var(--dcc-muted)]">
                当前 {sceneOutlinerDcc.toUpperCase()} 场景中暂无可枚举对象
              </div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2">
                {sceneOutlinerObjects.slice(0, 24).map((obj) => (
                  <button
                    key={obj.uri}
                    type="button"
                    onClick={() => void triggerDccDeepLink(obj.uri)}
                    className="group flex min-w-0 items-center justify-between gap-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                  >
                    <div className="min-w-0">
                      <div
                        title={obj.name}
                        className="truncate font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)] group-hover:text-[var(--dcc-link)]"
                      >
                        {obj.name}
                      </div>
                      <div
                        title={obj.uri}
                        className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]"
                      >
                        {obj.uri}
                      </div>
                    </div>
                    <Crosshair size={13} className="shrink-0 text-[var(--dcc-muted)] group-hover:text-[var(--dcc-text)]" />
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-2.5">
            <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
              {t('views.filesTitle')}
            </h2>
            <div className="grid gap-2">
              {workspaceFiles.slice(0, 32).map((f) => (
                <div
                  key={f.path}
                  className="flex min-w-0 items-center justify-between gap-3 overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <FileCode2 size={16} className="shrink-0 text-[var(--dcc-link)]" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono-tabular text-[12.5px] font-medium text-[var(--dcc-text)]">
                        {f.relativePath}
                      </div>
                      <div className="truncate font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                        {(f.sizeBytes / 1024).toFixed(1)} KB · {f.language}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void openFileInRightPane(f.path, f.name);
                        setRailView('home');
                      }}
                      className="shrink-0 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                    >
                      {t('views.viewCode')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void attachWorkspaceFile(f);
                        setRailView('home');
                      }}
                      className="shrink-0 whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                    >
                      {t('views.attachFile')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    );
  }

  // 2. Persistent Cron Scheduled Automations + Personal Agent Bot Channels View (100% Theme-Clean Contrast!)
  if (railView === 'automations') {
    const handleCreateAutomation = async (ev: React.FormEvent) => {
      ev.preventDefault();
      if (!autoName.trim() || !autoPrompt.trim()) return;
      await saveAutomationJob({
        name: autoName.trim(),
        agentId: 'voxy-lead',
        targetDcc: autoTargetDcc || null,
        scheduleExpr: autoScheduleExpr.trim(),
        scheduleLabel: autoScheduleExpr.trim(),
        prompt: autoPrompt.trim(),
        enabled: true,
      });
      setAutoFormOpen(false);
    };

    return (
      <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden bg-[var(--dcc-canvas)] px-4 py-5 sm:px-8 sm:py-7">
        <div className="mx-auto max-w-[880px] space-y-6 pb-10">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
                <CalendarClock size={20} className="text-[var(--dcc-secondary)]" />
                <span>定时触发与自动化编排</span>
              </h1>
              <p className="mt-1 text-[13px] text-[var(--dcc-muted)]">
                按标准 5 段 Cron 周期自动触发 {runtimeConfig?.agentName || BUDDY_NAME} 执行跨 DCC 场景巡检、夜间资产烘焙或飞书/钉钉群同步。
              </p>
            </div>

            <button
              type="button"
              onClick={() => setAutoFormOpen((v) => !v)}
              className="inline-flex h-[34px] items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-4 text-[12.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
            >
              <Plus size={14} />
              <span>新建定时任务</span>
            </button>
          </div>

          {autoFormOpen && (
            <form
              onSubmit={(e) => void handleCreateAutomation(e)}
              className="space-y-4 rounded-[15px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-5 text-[12.5px]"
            >
              <div className="text-[14px] font-semibold text-[var(--dcc-text)]">
                创建持久化定时任务
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
                    任务名称
                  </span>
                  <input
                    value={autoName}
                    onChange={(e) => setAutoName(e.target.value)}
                    className="h-[36px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[var(--dcc-text)]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
                    目标软件约束（可选）
                  </span>
                  <select
                    value={autoTargetDcc}
                    onChange={(e) => setAutoTargetDcc(e.target.value)}
                    className="h-[36px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[var(--dcc-text)]"
                  >
                    <option value="">软件无关（通过 DCC-MCP 网关动态发现）</option>
                    {instances.map((inst) => (
                      <option key={inst.id} value={inst.name}>
                        {inst.name} ({inst.protocol})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
                  Cron 表达式（分 时 日 月 周）
                </span>
                <input
                  value={autoScheduleExpr}
                  onChange={(e) => setAutoScheduleExpr(e.target.value)}
                  placeholder="0 9 * * 1-5"
                  className="h-[36px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[var(--dcc-text)]"
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {SCHEDULE_PRESETS.map((pr) => (
                    <button
                      key={pr.expr}
                      type="button"
                      onClick={() => setAutoScheduleExpr(pr.expr)}
                      className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 text-[11px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                    >
                      {pr.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
                  定时执行的真实指令
                </span>
                <textarea
                  rows={3}
                  value={autoPrompt}
                  onChange={(e) => setAutoPrompt(e.target.value)}
                  className="w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3 text-[var(--dcc-text)]"
                />
              </label>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAutoFormOpen(false)}
                  className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-1.5 text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="rounded-[9px] bg-[var(--dcc-ink-btn)] px-4 py-1.5 font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                >
                  保存并启用定时任务
                </button>
              </div>
            </form>
          )}

          {/* Scheduled Jobs List */}
          <section className="space-y-2.5">
            <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
              已配置的 Cron 自动化任务 ({automations.length})
            </h2>

            {automations.length === 0 ? (
              <div className="rounded-[14px] border border-dashed border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-6 text-center text-[12.5px] text-[var(--dcc-muted)]">
                当前暂无定时任务，点击右上角「新建定时任务」即可创建真实的周期性 DCC 巡检或资产烘焙任务。
              </div>
            ) : (
              <div className="space-y-2.5">
                {automations.map((job) => {
                  const ag = cuemeshAgents.find((a) => a.id === job.agentId);
                  return (
                    <div
                      key={job.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="text-[14px] text-[var(--dcc-text)]">{job.name}</strong>
                          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                            <Clock size={11} />
                            <span>{job.scheduleExpr}</span>
                          </span>
                          <span className="text-[11.5px] text-[var(--dcc-muted)]">
                            → {ag?.name || runtimeConfig?.agentName || BUDDY_NAME}
                          </span>
                          {job.targetDcc && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-0.5 text-[11px] text-[var(--dcc-secondary)]">
                              <DccBrandLogo dccApp={job.targetDcc} size={12} />
                              <span>{job.targetDcc}</span>
                            </span>
                          )}
                        </div>

                        <p className="line-clamp-2 text-[12.5px] text-[var(--dcc-secondary)]">
                          {job.prompt}
                        </p>

                        <div className="flex flex-wrap items-center gap-3 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                          <span>已执行 {job.runCount} 次</span>
                          {job.nextRunAt && (
                            <span>下次触发: {new Date(job.nextRunAt).toLocaleString()}</span>
                          )}
                          {job.lastSessionId && (
                            <button
                              type="button"
                              onClick={() => {
                                void selectThread(job.lastSessionId!);
                                setRailView('home');
                              }}
                              className="text-[var(--dcc-link)] hover:underline"
                            >
                              查看上次运行记录 →
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void toggleAutomationJob(job.id, !job.enabled)}
                          className={`rounded-full border px-3 py-1.5 text-[12px] font-medium ${
                            job.enabled
                              ? 'border-[#22c55e]/40 bg-[#22c55e]/10 text-[#16a34a] dark:text-[#4ade80]'
                              : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
                          }`}
                        >
                          {job.enabled ? '已启用' : '已暂停'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void runAutomationJobNow(job.id)}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                        >
                          <Play size={12} />
                          <span>立即运行</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteAutomationJob(job.id)}
                          className="grid h-8 w-8 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:border-[#ef4444]/40 hover:text-[#ef4444]"
                        >
                          <Trash2 size={13.5} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Personal Agent IM Bot Webhook Channels */}
          <section className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                外部消息通道触发器 ({botBindings.length})
              </h2>
              <button
                type="button"
                onClick={() => setBotDrawerAgentId('voxy-lead')}
                className="text-[12px] text-[var(--dcc-link)] hover:underline"
              >
                + 新增飞书 / 钉钉通道
              </button>
            </div>
            <div className="space-y-2">
              {botBindings.map((b) => (
                <div
                  key={b.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <PlatformPill platform={b.platform} />
                      <strong className="text-[13.5px] text-[var(--dcc-text)]">{b.botName}</strong>
                      <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                        → {runtimeConfig?.agentName || BUDDY_NAME}
                      </span>
                    </div>
                    <div className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                      {b.callbackUrl}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setBotDrawerAgentId('voxy-lead')}
                      className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-1.5 text-[12px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                    >
                      <Bot size={13} className="mr-1 inline" />
                      {t('agents.manageBotBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void testBotChannelMessage(b.id, t('bots.testDefaultPrompt'), 'Studio TD')
                      }
                      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                    >
                      <Send size={12} />
                      <span>{t('bots.testSendBtn')}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    );
  }

  // 3. Codex-style Code Review & Hookable PR Status Workspace (`assay` / `review`)
  if (railView === 'assay') {
    return <CodeReviewPrView />;
  }

  // 4. Codex-style Customize (`plugins` / `skills` / `mcp`)
  if (railView === 'plugins') {
    return <PluginsMarketplaceView />;
  }

  // 4. Codex-aligned Two-Column Settings Workspace (`settings`)
  return <CodexSettingsWorkspace />;
}