import { isBusyActivity } from '../../lib/assistantExecution';
import type { PersonaState } from '../../vendor/conversation/Persona';
import { ActivityDots } from '../../vendor/conversation/ActivityDots';
import { useActivityClock } from '../../vendor/conversation/useActivityClock';
import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Globe,
  Loader2,
  Search,
  Sparkles,
  TerminalSquare,
} from 'lucide-react';
import type { ReasoningDisplayMode } from '../../types/ecosystem';
import type { ExecutionStep } from '../../types/workbench';

interface SearchSourcePill {
  url: string;
  host: string;
  label: string;
}

function trimTrailingUrlPunctuation(raw: string): string {
  let s = raw.replace(/[.,;:!?]+$/, '');
  while (s.endsWith(')') || s.endsWith(']')) {
    const openCh = s.endsWith(')') ? '(' : '[';
    const closeCh = s[s.length - 1];
    let opens = 0;
    let closes = 0;
    for (const ch of s) {
      if (ch === openCh) opens += 1;
      else if (ch === closeCh) closes += 1;
    }
    if (closes > opens) {
      s = s.slice(0, -1).replace(/[.,;:!?]+$/, '');
    } else {
      break;
    }
  }
  return s;
}

function extractWebSourcesFromStep(text: string): SearchSourcePill[] {
  const matches = text.match(/https?:\/\/[^\s<>"'`]+/gi);
  if (!matches || matches.length === 0) return [];
  const seen = new Set<string>();
  const out: SearchSourcePill[] = [];
  for (const raw of matches) {
    const clean = trimTrailingUrlPunctuation(raw);
    if (seen.has(clean)) continue;
    seen.add(clean);
    try {
      const parsed = new URL(clean);
      const host = parsed.hostname.replace(/^www\./i, '');
      const slug = parsed.pathname
        .split('/')
        .filter(Boolean)
        .slice(-2)
        .join(' / ');
      out.push({
        url: clean,
        host,
        label: slug ? `${host} · ${slug}` : host,
      });
    } catch {
      // Ignore malformed URLs.
    }
    if (out.length >= 12) break;
  }
  return out;
}

function classifyStepKind(text: string): 'search' | 'command' | 'context' {
  const low = text.toLowerCase();
  if (
    /search|inspect|discover|list_live|recall|query|检索|搜索|查询|巡检/.test(low)
  ) {
    return 'search';
  }
  if (/5-layer|context assembled|cuemesh run/.test(low)) {
    return 'context';
  }
  return 'command';
}

function cleanStepLine(raw: string): string {
  return raw
    .replace(/^dcc-studio-bridge\s*·\s*/i, '')
    .replace(/^mcp__[^_]+__/i, '')
    .trim();
}

function buildCollapsedHeadline({
  streaming,
  hasReplyText,
  visibleSteps,
  thoughtSegmentsCount,
}: {
  streaming: boolean;
  hasReplyText: boolean;
  visibleSteps: ExecutionStep[];
  thoughtSegmentsCount: number;
}): { icon: 'search' | 'command' | 'activity' | 'sparkles'; text: string } {
  const runningStep = [...visibleSteps].reverse().find((s) => s.status === 'running');
  if (streaming) {
    if (runningStep) {
      const cleaned = cleanStepLine(runningStep.text);
      const kind = classifyStepKind(cleaned);
      return {
        icon: kind === 'search' ? 'search' : 'command',
        text: kind === 'search' ? `正在核验 ${cleaned}` : `正在运行 ${cleaned}`,
      };
    }
    if (hasReplyText && visibleSteps.length > 0) {
      const lastCleaned = cleanStepLine(visibleSteps[visibleSteps.length - 1]!.text);
      return {
        icon: classifyStepKind(lastCleaned) === 'search' ? 'search' : 'command',
        text:
          visibleSteps.length === 1
            ? `已执行 ${lastCleaned}`
            : `已执行 ${visibleSteps.length} 项操作`,
      };
    }
    return {
      icon: 'activity',
      text: hasReplyText ? '正在整理回复' : '思考中',
    };
  }

  if (visibleSteps.length === 1) {
    const only = cleanStepLine(visibleSteps[0]!.text);
    const kind = classifyStepKind(only);
    return {
      icon: kind === 'search' ? 'search' : 'command',
      text: kind === 'search' ? `已核验 ${only}` : `已执行 ${only}`,
    };
  }

  if (visibleSteps.length > 1) {
    const first = cleanStepLine(visibleSteps[0]!.text);
    const allSearch = visibleSteps.every((s) => classifyStepKind(s.text) === 'search');
    return {
      icon: allSearch ? 'search' : 'command',
      text: allSearch
        ? `已核验环境与场景（${visibleSteps.length} 项检查）`
        : `已执行 ${visibleSteps.length} 项操作（${first} 等）`,
    };
  }

  if (thoughtSegmentsCount > 0) {
    return {
      icon: 'sparkles',
      text: '已思考',
    };
  }

  return { icon: 'command', text: '已完成操作' };
}

/**
 * Project the trace content that can actually render. The assistant-turn guard
 * uses this too, so filtered internal activity cannot leave an empty author header.
 */
export function projectActivityTraceContent(
  thoughtText: string,
  steps: ExecutionStep[],
  displayMode: ReasoningDisplayMode,
) {
  const thoughtSegments = thoughtText.trim()
    ? thoughtText
      .split(/\n{2,}|(?=\nRuntime confirmed:)|(?=\n5-Layer Personal)/g)
      .map((seg) => seg.trim())
      .filter(
        (seg) =>
          Boolean(seg) &&
          !seg.startsWith('Runtime confirmed:') &&
          !seg.startsWith('5-Layer Personal'),
      )
    : [];
  const visibleSteps = steps.filter(
    (s) =>
      !s.id.startsWith('step_cuemesh_') &&
      s.id !== 'step_mem_layers' &&
      !/^5-Layer Personal Context/i.test(s.text) &&
      !/^CueMesh Run/i.test(s.text),
  );
  const allowNotes = displayMode !== 'steps_only';
  return {
    thoughtSegments,
    visibleSteps,
    allowNotes,
    hasExpandableBody: visibleSteps.length > 0 || (allowNotes && thoughtSegments.length > 0),
  };
}

/**
 * Minimalist Codex / Multica-style Collapsible Activity & Reasoning Disclosure:
 * - Default (`displayMode === 'minimal'`): Collapsed by default BOTH while streaming AND after completion!
 *   Shows a single borderless, quiet summary line (`[>-] Executed 7 actions ›`).
 * - Expanded state: Clean, borderless indented list of single-line monochrome `[>-]` / `🔍` step rows
 *   without nested card borders, colored traffic-light dots, or `#1 #2` boxes.
 * - Users can switch `displayMode` in Settings (`minimal` | `steps_only` | `expanded`).
 */
export function ActivityTraceDisclosure({
  thoughtText,
  thoughtDurationSec,
  steps,
  streaming: streamOpen,
  sessionId,
  runKey = '',
  activity,
  hasReplyText,
  displayMode = 'minimal',
  onOpenFile,
  onOpenWebLink,
}: {
  thoughtText: string;
  thoughtDurationSec: string;
  steps: ExecutionStep[];
  streaming: boolean;
  sessionId?: string;
  runKey?: string;
  activity?: PersonaState;
  hasReplyText: boolean;
  displayMode?: ReasoningDisplayMode;
  onOpenFile?: (path: string, name?: string) => void;
  onOpenWebLink?: (url: string, label?: string) => void;
}) {
  const active = streamOpen && (activity ? isBusyActivity(activity) : steps.at(-1)?.status !== 'failed');
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const [notesExpanded, setNotesExpanded] = useState(false);
  const {busy: streaming, elapsedSec: liveSec} = useActivityClock({
    active, sessionId, runKey, durationSec: thoughtDurationSec,
  });

  const {
    thoughtSegments,
    visibleSteps,
    allowNotes,
    hasExpandableBody,
  } = useMemo(
    () => projectActivityTraceContent(thoughtText, steps, displayMode),
    [thoughtText, steps, displayMode],
  );

  if (displayMode === 'hidden') {
    return null;
  }

  if (!streaming && !hasExpandableBody) {
    return null;
  }

  // Default collapsed in `minimal` and `steps_only`; auto-expanded only when user opted into `expanded` debug mode
  const isExpanded =
    userExpanded !== null
      ? userExpanded
      : displayMode === 'expanded' && hasExpandableBody;

  const durationNum = liveSec;
  const formattedDuration =
    durationNum >= 60
      ? `${Math.floor(Math.round(durationNum) / 60)}m ${Math.round(durationNum) % 60}s`
      : durationNum > 0.2
        ? `${durationNum.toFixed(1)}s`
        : '';

  const interrupted = activity === 'waiting' || activity === 'failed' ||
    (!streaming && visibleSteps.some(step => step.status !== 'done'));
  const headline = interrupted ? { icon: 'command', text: '操作记录' } : buildCollapsedHeadline({
    streaming,
    hasReplyText,
    visibleSteps,
    thoughtSegmentsCount: allowNotes ? thoughtSegments.length : 0,
  });

  const hasFailedStep = visibleSteps.some((s) => s.status === 'failed');
  const completedStepsCount = visibleSteps.filter((s) => s.status === 'done').length;
  const activeStepCountBadge =
    visibleSteps.length > 0 ? `${completedStepsCount}/${visibleSteps.length}` : '';

  return (
    <div
      data-testid="activity-trace-disclosure"
      data-streaming={streaming ? 'true' : 'false'}
      className={`select-none ${
        streaming
          ? 'relative my-1 overflow-hidden rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-3 py-2'
          : 'py-0.5'
      }`}
    >
      {/* Subtle matte indeterminate progress accent along top edge while streaming */}
      {streaming && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] overflow-hidden bg-[var(--dcc-divider)]"
        >
          <div className="dcc-progress-glide h-full w-1/3 rounded-full bg-[var(--dcc-running)] opacity-75" />
        </div>
      )}

      {/* Compact Activity Header: live matte capsule while streaming, quiet borderless disclosure once settled */}
      <button
        type="button"
        disabled={!hasExpandableBody}
        onClick={() => {
          if (hasExpandableBody) {
            setUserExpanded((prev) => (prev === null ? !isExpanded : !prev));
          }
        }}
        className={`group/act flex w-full min-w-0 items-center justify-between gap-2 rounded-md text-left text-[12.5px] transition-colors ${
          streaming ? 'py-0' : 'w-auto max-w-full px-1 py-0.5'
        } ${
          hasExpandableBody
            ? 'cursor-pointer text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
            : 'cursor-default text-[var(--dcc-muted)]'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {streaming ? (
            <ActivityDots size="compact" />
          ) : hasFailedStep ? (
            <AlertCircle size={13} className="shrink-0 text-[#f59e0b]" />
          ) : headline.icon === 'search' ? (
            <Search size={13} className="shrink-0 opacity-75" />
          ) : headline.icon === 'sparkles' ? (
            <Sparkles size={13} className="shrink-0 opacity-75" />
          ) : (
            <TerminalSquare size={13.5} className="shrink-0 opacity-80" />
          )}

          <span
            className={`truncate tracking-[-0.005em] ${
              streaming ? 'font-medium text-[var(--dcc-text)]' : 'font-normal text-[var(--dcc-muted)] group-hover/act:text-[var(--dcc-text)]'
            }`}
          >
            {headline.text}
          </span>
        </span>

        <span className="flex shrink-0 items-center gap-1.5">
          {streaming && activeStepCountBadge && (
            <span className="rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-1.5 py-[1px] font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
              {activeStepCountBadge}
            </span>
          )}

          {formattedDuration && (streaming || displayMode === 'expanded' || isExpanded) && (
            <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {formattedDuration}
            </span>
          )}

          {hasExpandableBody && (
            <ChevronRight
              size={13}
              className={`shrink-0 opacity-65 transition-transform duration-150 group-hover/act:opacity-100 ${
                isExpanded ? 'rotate-90' : ''
              }`}
            />
          )}
        </span>
      </button>

      {/* Indented Step Timeline */}
      {isExpanded && hasExpandableBody && (
        <div
          className={`space-y-1.5 border-l border-[var(--dcc-divider)] pl-3 text-[12px] ${
            streaming ? 'mt-2 ml-[5px] border-t-0 pt-0.5' : 'mt-1.5 ml-[7px]'
          }`}
        >
          {visibleSteps.map((st) => {
            const cleaned = cleanStepLine(st.text);
            const kind = classifyStepKind(cleaned);
            const webSources = extractWebSourcesFromStep(cleaned);
            const headlineOnly =
              webSources.length > 0
                ? cleaned.replace(/https?:\/\/[^\s)>"'`]+/gi, '').replace(/\s+/g, ' ').trim() ||
                  cleaned
                : cleaned;
            const isStepRunning = streaming && !interrupted && st.status === 'running';
            return (
              <div key={st.id} className="space-y-1.5 py-[1px]">
                <div
                  title={cleaned}
                  className="flex items-center justify-between gap-3 text-[var(--dcc-muted)]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {isStepRunning ? (
                      <Loader2 size={12} className="shrink-0 motion-safe:animate-spin text-[var(--dcc-running)]" />
                    ) : st.status === 'failed' ? (
                      <AlertCircle size={12} className="shrink-0 text-[#ef4444]" />
                    ) : st.status === 'done' ? (
                      <Check size={11.5} className="shrink-0 text-[var(--dcc-connected)] opacity-85" />
                    ) : kind === 'search' ? (
                      <Search size={12} className="shrink-0 opacity-65" />
                    ) : (
                      <TerminalSquare size={12.5} className="shrink-0 opacity-70" />
                    )}
                    <span
                      className={`truncate font-mono-tabular text-[11.6px] ${
                        isStepRunning ? 'font-medium text-[var(--dcc-text)]' : 'text-[var(--dcc-secondary)]'
                      }`}
                    >
                      {headlineOnly}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {st.file && onOpenFile && (
                      <button
                        type="button"
                        onClick={() => onOpenFile(st.file!.path, st.file!.name)}
                        className="font-mono-tabular text-[11px] text-[var(--dcc-link)] hover:underline"
                      >
                        {st.file.name}
                      </button>
                    )}
                    {st.durationMs && (
                      <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                        {st.durationMs}
                      </span>
                    )}
                  </div>
                </div>

                {webSources.length > 0 && (
                  <div className="grid grid-cols-2 gap-1.5 pl-5 sm:grid-cols-3 lg:grid-cols-4">
                    {webSources.map((src) => (
                      <button
                        key={src.url}
                        type="button"
                        onClick={() => onOpenWebLink?.(src.url, src.label.slice(0, 32))}
                        title={src.url}
                        className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1 text-left text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                      >
                        <Globe size={11} className="shrink-0 opacity-70" />
                        <span className="min-w-0 truncate">{src.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {/* Secondary Quiet Reasoning Notes (Auto-visible in `expanded` debug mode; folded into 1-line toggle in `minimal` mode) */}
          {allowNotes && thoughtSegments.length > 0 && (
            <div className={visibleSteps.length > 0 ? 'pt-1' : ''}>
              {displayMode === 'minimal' && visibleSteps.length > 0 && (
                <button
                  type="button"
                  onClick={() => setNotesExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 py-0.5 text-[11.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]"
                >
                  <span>
                    {notesExpanded
                      ? '收起思考笔记'
                      : `查看思考过程 (${thoughtSegments.length})`}
                  </span>
                  <ChevronRight
                    size={11.5}
                    className={`transition-transform ${notesExpanded ? 'rotate-90' : ''}`}
                  />
                </button>
              )}

              {(displayMode === 'expanded' || visibleSteps.length === 0 || notesExpanded) && (
                <div className="mt-1 space-y-1.5 pr-2 text-[12px] leading-[1.6] text-[var(--dcc-muted)] select-text">
                  {thoughtSegments.map((seg, idx) => (
                    <p key={idx} className="whitespace-pre-wrap break-words">
                      {seg}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
