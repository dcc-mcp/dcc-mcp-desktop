import { useTranslation } from 'react-i18next';
import { Check, LayoutTemplate, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  resolveEffectiveLayoutConfig,
  WORKSPACE_MODE_LIST,
  type WorkspaceLayoutConfig,
  type WorkspaceModeId,
} from '../../../config/workspaceModes';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

type BooleanLayoutKey = {
  [K in keyof WorkspaceLayoutConfig]: WorkspaceLayoutConfig[K] extends boolean ? K : never;
}[keyof WorkspaceLayoutConfig];

const LAYOUT_TOGGLE_ITEMS: ReadonlyArray<{
  key: BooleanLayoutKey;
  label: string;
  desc: string;
}> = [
  {
    key: 'showIconRail',
    label: '左侧极细图标轨 (Icon Rail)',
    desc: '在最左侧固定 48px 单色快捷导航轨（研发工作台 默认开启）',
  },
  {
    key: 'defaultSidebarOpen',
    label: '默认展开主侧边栏',
    desc: '进入桌面端或切换工作台模式时默认保持左侧边栏展开',
  },
  {
    key: 'defaultRightPaneOpen',
    label: '默认展开右侧分栏容器',
    desc: '默认分屏展示 Diff、Spaces、Artifacts、代码与内置浏览器',
  },
  {
    key: 'minimalPersonalHeader',
    label: '极简个人助理顶栏',
    desc: '居中沉静头像与微状态，隐藏冗余统计胶囊，专注主线对话',
  },
  {
    key: 'showSpacesShelf',
    label: 'Spaces 空间货架',
    desc: '在侧栏展示 CueMesh Magpie Artifacts 与在线 DCC 空间入口',
  },
  {
    key: 'showExternalSessions',
    label: '在主侧栏固定跨端对话流',
    desc: '跨端会话默认收纳在「设置 → 跨端会话」并支持在主对话打 @ 引用；开启后也会在主侧栏展示',
  },
  {
    key: 'showCodeReview',
    label: '侧栏「代码审查」入口',
    desc: '在左侧栏展示三栏 Pull Request 审查与 stagecut 演示录制快捷入口',
  },
  {
    key: 'showSideChats',
    label: '支线对话列表 (Side Chats)',
    desc: '允许从长期主线分叉独立主题讨论并在侧栏分组管理',
  },
  {
    key: 'showOngoingGoalBar',
    label: '研发工作台输入框上方「进行中的目标」条',
    desc: '将 CueMesh 自主推进目标无缝吸附在输入框正上方，随时推进或停止',
  },
  {
    key: 'showComposerContextGauge',
    label: '输入框底栏环形上下文用量表',
    desc: '在输入框右下角以微缩环形进度显示共享记忆行数占用比例',
  },
  {
    key: 'showDccGatewayStrip',
    label: '侧栏 DCC-MCP 网关状态条',
    desc: '在侧栏底部显示在线 DCC 实例数与实时场景大纲快捷入口',
  },
  {
    key: 'showBotGeometricAvatars',
    label: '几何 Bot 身份徽标',
    desc: '使用哑光几何图形徽标与运行动态点区分多智能体名册成员',
  },
];

const SIDEBAR_WIDTH_OPTIONS = [240, 248, 264, 288] as const;

function ModeLayoutPreview({ mode, active }: { mode: WorkspaceModeId; active: boolean }) {
  const frameBorder = active ? 'border-[var(--dcc-border-strong)]' : 'border-[var(--dcc-divider)]';
  const accentLine = active ? 'bg-[var(--dcc-text)]/50' : 'bg-[var(--dcc-muted)]/35';
  const softLine = 'bg-[var(--dcc-muted)]/20';

  if (mode === 'muse') {
    return (
      <div
        aria-hidden="true"
        className={`flex h-[74px] w-full overflow-hidden rounded-[9px] border ${frameBorder} bg-[var(--dcc-canvas)]`}
      >
        {/* Calm Muse Sidebar */}
        <div className="flex w-[32%] flex-col justify-between border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-1.5">
          <div className="space-y-1">
            <div className="flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--dcc-text)]/55" />
              <span className={`h-1.5 w-10 rounded-full ${accentLine}`} />
            </div>
            <div className={`h-1.5 w-full rounded ${softLine}`} />
            <div className={`h-1.5 w-4/5 rounded ${softLine}`} />
          </div>
          <div className="space-y-0.5">
            <div className={`h-1 w-8 rounded ${softLine}`} />
            <div className={`h-1.5 w-full rounded ${softLine}`} />
          </div>
        </div>
        {/* Centered Calm Personal Stage */}
        <div className="flex flex-1 flex-col items-center justify-between px-3 py-2">
          <div className="flex items-center gap-1">
            <span className="h-3 w-3 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)]" />
            <span className={`h-1.5 w-8 rounded-full ${accentLine}`} />
          </div>
          <div className="w-full space-y-1">
            <div className={`ml-auto h-2 w-1/2 rounded-full ${softLine}`} />
            <div className={`h-1.5 w-4/5 rounded ${accentLine}`} />
            <div className={`h-1.5 w-3/5 rounded ${softLine}`} />
          </div>
          <div className="h-3.5 w-full rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]" />
        </div>
      </div>
    );
  }

  if (mode === 'grok-bots') {
    return (
      <div
        aria-hidden="true"
        className={`flex h-[74px] w-full overflow-hidden rounded-[9px] border ${frameBorder} bg-[var(--dcc-canvas)]`}
      >
        {/* Multi-Bot Roster Sidebar */}
        <div className="flex w-[36%] flex-col justify-between border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-1.5">
          <div className="space-y-1">
            {[
              '#38bdf8',
              '#34d399',
              '#fbbf24',
            ].map((color, i) => (
              <div key={color} className="flex items-center gap-1">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                  style={{ backgroundColor: color, opacity: 0.75 }}
                />
                <span
                  className={`h-1.5 rounded ${i === 0 ? accentLine : softLine}`}
                  style={{ width: i === 0 ? '70%' : i === 1 ? '55%' : '62%' }}
                />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-1 border-t border-[var(--dcc-divider)] pt-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
            <span className={`h-1 w-9 rounded ${softLine}`} />
          </div>
        </div>
        {/* Chat + Details Drawer Cue */}
        <div className="flex flex-1 flex-col justify-between p-2">
          <div className="flex items-center justify-between">
            <span className={`h-1.5 w-12 rounded ${accentLine}`} />
            <span className={`h-2 w-5 rounded-full ${softLine}`} />
          </div>
          <div className="space-y-1">
            <div className={`ml-auto h-2 w-1/2 rounded ${softLine}`} />
            <div className={`h-2 w-3/4 rounded ${accentLine}`} />
          </div>
          <div className="h-3.5 w-full rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]" />
        </div>
      </div>
    );
  }

  // `studio`: Slim Icon Rail + Personal Sidebar + Stream w/ Ongoing Goal Bar + Open Right Split
  return (
    <div
      aria-hidden="true"
      className={`flex h-[74px] w-full overflow-hidden rounded-[9px] border ${frameBorder} bg-[var(--dcc-canvas)]`}
    >
      {/* Slim Monochrome Icon Rail */}
      <div className="flex w-[10%] flex-col items-center justify-between border-r border-[var(--dcc-divider)] bg-[var(--dcc-rail)] py-1.5">
        <div className="space-y-1">
          <span className={`block h-1.5 w-1.5 rounded-sm ${accentLine}`} />
          <span className={`block h-1.5 w-1.5 rounded-sm ${softLine}`} />
          <span className={`block h-1.5 w-1.5 rounded-sm ${softLine}`} />
        </div>
        <span className={`block h-1.5 w-1.5 rounded-full ${softLine}`} />
      </div>
      {/* Engineering thread tree */}
      <div className="flex w-[28%] flex-col gap-1 border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-1.5">
        <div className={`h-1.5 w-3/4 rounded ${accentLine}`} />
        <div className="flex items-center gap-1 rounded bg-[var(--dcc-active)] px-1 py-0.5">
          <span className="h-2 w-2 rounded-full bg-[#3b82f6]/80" />
          <span className={`h-1 w-8 rounded ${accentLine}`} />
        </div>
        <div className={`h-1 w-4/5 rounded ${softLine}`} />
        <div className={`h-1 w-3/5 rounded ${softLine}`} />
      </div>
      {/* Center Stream + Docked Ongoing Goal Bar */}
      <div className="flex flex-1 flex-col justify-between p-1.5">
        <div className="space-y-1">
          <div className={`h-1.5 w-3/4 rounded ${accentLine}`} />
          <div className={`h-1.5 w-1/2 rounded ${softLine}`} />
        </div>
        <div>
          <div className="h-2 w-full rounded-t-[4px] border border-b-0 border-[var(--dcc-card-border)] bg-[var(--dcc-pane)]" />
          <div className="h-3 w-full rounded-b-[5px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]" />
        </div>
      </div>
      {/* Right Split Diff/Preview Pane */}
      <div className="w-[24%] border-l border-[var(--dcc-divider)] bg-[var(--dcc-pane)] p-1.5">
        <div className={`mb-1 h-1.5 w-full rounded ${softLine}`} />
        <div className="space-y-0.5">
          <div className="h-1 w-4/5 rounded bg-[#22c55e]/35" />
          <div className="h-1 w-3/5 rounded bg-[#ef4444]/35" />
          <div className={`h-1 w-full rounded ${softLine}`} />
        </div>
      </div>
    </div>
  );
}

export function WorkspaceModeSettingsCard() {
  const { t } = useTranslation();
  const {
    workspaceMode,
    layoutOverrides,
    setWorkspaceMode,
    updateLayoutOverride,
    resetLayoutOverrides,
  } = useWorkbenchStore();

  const effectiveLayout = resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides);
  const hasOverrides = Object.keys(layoutOverrides).length > 0;

  return (
    <section
      data-testid="workspace-mode-settings-card"
      className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--dcc-text)]">
            <LayoutTemplate size={15.5} className="text-[var(--dcc-secondary)]" />
            <span>工作台交互模式与侧边栏布局 (Workspace Modes)</span>
          </h2>
          <p className="mt-1 text-[12px] leading-[1.55] text-[var(--dcc-muted)]">
            在 Muse（默认极简个人助理）、Grok Bots（多智能体名册）与 研发工作台（三栏布局）之间一键切换。桌面客户端与本地/远程 Web 端共享同一套 CueMesh 底层能力与布局偏好。
          </p>
        </div>

        {hasOverrides && (
          <button
            type="button"
            onClick={resetLayoutOverrides}
            className="inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <RotateCcw size={12} />
            <span>恢复当前模式默认</span>
          </button>
        )}
      </div>

      {/* 3 Visual Workspace Mode Preset Cards */}
      <div className="grid gap-3 md:grid-cols-3">
        {WORKSPACE_MODE_LIST.map((preset) => {
          const active = workspaceMode === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => setWorkspaceMode(preset.id, { applyDefaults: true })}
              data-mode-card={preset.id}
              aria-pressed={active}
              className={`flex flex-col justify-between gap-3 rounded-[13px] border p-3.5 text-left transition-colors ${
                active
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]'
              }`}
            >
              <div className="space-y-2.5">
                <ModeLayoutPreview mode={preset.id} active={active} />

                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-semibold text-[var(--dcc-text)]">
                        {preset.name}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                      {preset.id === 'muse' ? t('cards.personalAgent') : preset.badge}
                    </div>
                  </div>

                  <span
                    className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border ${
                      active
                        ? 'border-[var(--dcc-ink-btn)] bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]'
                        : 'border-[var(--dcc-card-border)] bg-transparent text-transparent'
                    }`}
                  >
                    <Check size={11.5} strokeWidth={2.6} />
                  </span>
                </div>

                <p className="text-[11.5px] leading-[1.52] text-[var(--dcc-secondary)]">
                  {preset.tagline}
                </p>

                <ul className="space-y-1 text-[11px] leading-[1.45] text-[var(--dcc-muted)]">
                  {preset.highlights.slice(0, 3).map((item) => (
                    <li key={item} className="flex items-start gap-1.5">
                      <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-[var(--dcc-muted)]" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex flex-wrap gap-1 border-t border-[var(--dcc-divider)] pt-2">
                {preset.cuemeshCapabilities.slice(0, 2).map((cap) => (
                  <span
                    key={cap}
                    className="rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] text-[var(--dcc-muted)]"
                  >
                    {cap}
                  </span>
                ))}
              </div>
            </button>
          );
        })}
      </div>

      {/* Granular Sidebar & Interaction Fine-Tuning Overrides */}
      <div className="space-y-3 border-t border-[var(--dcc-divider)] pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--dcc-text)]">
            <SlidersHorizontal size={13.5} className="text-[var(--dcc-secondary)]" />
            <span>侧边栏与交互细节微调（支持跨模式自由组合）</span>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-[var(--dcc-muted)]">侧栏宽度</span>
            <div className="inline-flex rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5">
              {SIDEBAR_WIDTH_OPTIONS.map((w) => {
                const selected = effectiveLayout.sidebarWidthPx === w;
                return (
                  <button
                    key={w}
                    type="button"
                    onClick={() => updateLayoutOverride({ sidebarWidthPx: w })}
                    className={`rounded-[6px] px-2 py-0.5 font-mono-tabular text-[10.5px] transition-colors ${
                      selected
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    {w}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {LAYOUT_TOGGLE_ITEMS.map((item) => {
            const enabled = effectiveLayout[item.key];
            return (
              <button
                key={item.key}
                type="button"
                role="switch"
                aria-checked={enabled}
                onClick={() => updateLayoutOverride({ [item.key]: !enabled })}
                className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5 text-left transition-colors hover:border-[var(--dcc-border-strong)]"
              >
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                    {item.label}
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-[10.5px] leading-[1.42] text-[var(--dcc-muted)]">
                    {item.desc}
                  </div>
                </div>

                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors ${
                    enabled ? 'bg-[var(--dcc-ink-btn)]' : 'bg-[var(--dcc-hover)]'
                  }`}
                >
                  <span
                    className={`inline-block h-[14px] w-[14px] rounded-full transition-transform ${
                      enabled
                        ? 'translate-x-[16px] bg-[var(--dcc-ink-btn-fg)]'
                        : 'translate-x-[2px] bg-[var(--dcc-muted)]'
                    }`}
                  />
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
