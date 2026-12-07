import { ChevronRight, Sparkles, TerminalSquare } from 'lucide-react';
import type { ReasoningDisplayMode } from '../../../types/ecosystem';

const DISPLAY_OPTIONS: Array<{
  id: ReasoningDisplayMode;
  title: string;
  badge: string;
  desc: string;
}> = [
  {
    id: 'minimal',
    title: '极简默认折叠',
    badge: '默认 · Personal Agent 推荐',
    desc: '流式推理期间与完成后均默认折叠为单行无框摘要（如「已执行 3 项操作 ›」）；点击展开后以极简步骤列表呈现，不主动铺开内部思考草稿。',
  },
  {
    id: 'steps_only',
    title: '仅工具步骤（隐藏思考草稿）',
    badge: '清爽专注',
    desc: '默认单行折叠，点击展开时仅显示执行过的工具与命令清单，完全隐藏模型内部自言自语的推理段落。',
  },
  {
    id: 'expanded',
    title: '默认展开完整思考与调度',
    badge: '开发者调试',
    desc: '流式运行过程中自动展开工具调用步骤与完整推理轨迹，适合排查复杂管线脚本或 MCP 调试。',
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
            针对 Personal Agent 对话体验默认采用极简无框折叠，需要核查细节时点击单行摘要即可展开。
          </p>
        </div>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-3">
        {DISPLAY_OPTIONS.map((opt) => {
          const active = mode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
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
        <div className="mb-1 text-[10.5px] font-medium text-[var(--dcc-subtle)]">
          当前样式实时预览
        </div>
        <div className="inline-flex items-center gap-2 text-[var(--dcc-muted)]">
          <TerminalSquare size={13} className="opacity-80" />
          <span>已核验场景并执行 2 项操作</span>
          <ChevronRight
            size={12.5}
            className={mode === 'expanded' ? 'rotate-90' : ''}
          />
        </div>
        {mode === 'expanded' && (
          <div className="mt-1.5 ml-[6px] space-y-1 border-l border-[var(--dcc-divider)] pl-3 font-mono-tabular text-[11.5px] text-[var(--dcc-secondary)]">
            <div>inspect_live_scenes</div>
            <div>blender_execute_python</div>
          </div>
        )}
      </div>
    </section>
  );
}
