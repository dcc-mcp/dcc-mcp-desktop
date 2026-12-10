import { ChevronRight, Globe, Sparkles, TerminalSquare } from 'lucide-react';
import type { ReasoningDisplayMode } from '../../../types/ecosystem';

const DISPLAY_OPTIONS: Array<{
  id: ReasoningDisplayMode;
  title: string;
  badge: string;
  desc: string;
}> = [
  {
    id: 'hidden',
    title: '极简聊天态（仅已读与输入中…）',
    badge: 'Muse / Grok 默认 · 无打扰',
    desc: '完全隐藏搜索查询、命令与工具执行轨迹；发送后显示「已读」，处理期间显示类似聊天软件的「···」动态输入气泡，回复就绪后直接呈现正文。',
  },
  {
    id: 'minimal',
    title: '极简折叠摘要（Codex 风格）',
    badge: 'Codex + Dots 默认',
    desc: '流式推理期间与完成后均默认折叠为单行无框摘要（如「已执行 3 项操作 ›」）；点击展开后展示搜索来源卡片与命令轨迹。',
  },
  {
    id: 'steps_only',
    title: '仅工具与搜索步骤（隐藏思考草稿）',
    badge: '清爽专注',
    desc: '默认单行折叠，点击展开时仅显示执行过的工具、网页搜索来源与命令清单，完全隐藏模型内部推理段落。',
  },
  {
    id: 'expanded',
    title: '默认展开完整思考与调度',
    badge: '开发者调试',
    desc: '流式运行过程中自动展开网页搜索来源网格、工具调用步骤与完整推理轨迹，适合排查复杂管线脚本或 MCP 调试。',
  },
];

export function ConversationDisplayCard({
  mode,
  onChange,
}: {
  mode: ReasoningDisplayMode;
  onChange: (next: ReasoningDisplayMode) => void;
}) {
  return (
    <section className="space-y-3.5 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--dcc-text)]">
            <Sparkles size={14} className="text-[var(--dcc-secondary)]" />
            <span>思考过程与工具调度展示方式</span>
          </h2>
          <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
            Muse / Grok Bots 默认采用聊天软件风格（隐藏执行过程、仅展示已读与输入中气泡）；Codex + Dots 默认展示可折叠搜索来源与命令轨迹。
          </p>
        </div>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2">
        {DISPLAY_OPTIONS.map((opt) => {
          const active = mode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              data-testid={`reasoning-mode-${opt.id}`}
              onClick={() => onChange(opt.id)}
              className={`flex flex-col justify-between gap-2 rounded-[12px] border p-3 text-left transition-colors ${
                active
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:bg-[var(--dcc-hover)]'
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
                    {opt.title}
                  </span>
                </div>
                <span className="inline-block rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                  {opt.badge}
                </span>
              </div>
              <p className="text-[11px] leading-[1.52] text-[var(--dcc-muted)]">{opt.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Live Style Preview */}
      <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5 text-[12px]">
        <div className="mb-1.5 text-[10.5px] font-medium text-[var(--dcc-subtle)]">
          当前样式实时预览
        </div>
        {mode === 'hidden' ? (
          <div className="space-y-2">
            <div className="flex flex-col items-end gap-0.5">
              <span className="rounded-full bg-[var(--dcc-user)] px-3 py-1 text-[11.5px] text-[var(--dcc-text)]">
                继续推进
              </span>
              <span className="pr-1 text-[10px] text-[var(--dcc-muted)]">已读</span>
            </div>
            <div className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--dcc-muted)]" />
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--dcc-muted)]"
                style={{ animationDelay: '180ms' }}
              />
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--dcc-muted)]"
                style={{ animationDelay: '360ms' }}
              />
            </div>
          </div>
        ) : (
          <>
            <div className="inline-flex items-center gap-2 text-[var(--dcc-muted)]">
              <TerminalSquare size={13} className="opacity-80" />
              <span>已核验场景并执行 2 项操作</span>
              <ChevronRight size={12.5} className={mode === 'expanded' ? 'rotate-90' : ''} />
            </div>
            {mode === 'expanded' && (
              <div className="mt-1.5 ml-[6px] space-y-1.5 border-l border-[var(--dcc-divider)] pl-3 font-mono-tabular text-[11.5px] text-[var(--dcc-secondary)]">
                <div className="flex flex-wrap gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[10.5px]">
                    <Globe size={10.5} className="opacity-70" />
                    <span>github.com · PR Media Guide</span>
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[10.5px]">
                    <Globe size={10.5} className="opacity-70" />
                    <span>docs.github.com · Attaching files</span>
                  </span>
                </div>
                <div>inspect_live_scenes</div>
                <div>blender_execute_python</div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
