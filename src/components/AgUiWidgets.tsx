import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  GitPullRequest,
  Layers,
  PanelRightOpen,
  Sliders,
} from 'lucide-react';
import type { AttachedFileRef, ExecutionStep } from '../types/workbench';

/**
 * Mainstream Personal Agent Progressive Reasoning & Tool Accordion:
 * - While actively thinking (`streaming && !hasReplyYet`): shows a single live rolling ticker
 *   plus a compact 2-line preview of the latest thought/step (auto-rolling older steps into a count).
 * - As soon as final reply text starts streaming or finishes: auto-collapses into a single-line
 *   Codex-style quiet header (`用时 15.6s · 4 个步骤 >`), unless the user manually pinned it open.
 */
export function ProgressiveThoughtDisclosure({
  thoughtText,
  thoughtDurationSec,
  steps,
  streaming,
  hasReplyText,
  onOpenFile,
}: {
  thoughtText: string;
  thoughtDurationSec: string;
  steps: ExecutionStep[];
  streaming: boolean;
  hasReplyText: boolean;
  onOpenFile?: (path: string, name?: string) => void;
}) {
  const [userPinned, setUserPinned] = useState<boolean | null>(null);
  const [liveSec, setLiveSec] = useState<number>(() =>
    Math.max(0, Number.parseFloat(thoughtDurationSec || '0') || 0),
  );
  const startedWallMsRef = useRef<number>(performance.now());
  const streamScrollRef = useRef<HTMLDivElement | null>(null);

  // Real-time 100ms stopwatch while streaming so elapsed time ticks continuously
  useEffect(() => {
    const parsed = Number.parseFloat(thoughtDurationSec || '0') || 0;
    if (!streaming) {
      setLiveSec(parsed);
      return;
    }
    startedWallMsRef.current = performance.now() - parsed * 1000;
    const timer = window.setInterval(() => {
      const elapsed = Math.max(0, (performance.now() - startedWallMsRef.current) / 1000);
      setLiveSec(elapsed);
    }, 100);
    return () => window.clearInterval(timer);
  }, [streaming]);

  // Sync upward if backend event reports a larger elapsed baseline
  useEffect(() => {
    const parsed = Number.parseFloat(thoughtDurationSec || '0') || 0;
    if (!streaming) {
      setLiveSec(parsed);
    } else if (parsed > liveSec + 0.35) {
      startedWallMsRef.current = performance.now() - parsed * 1000;
      setLiveSec(parsed);
    }
  }, [thoughtDurationSec, streaming]);

  const thoughtSegments = useMemo(() => {
    if (!thoughtText.trim()) return [];
    return thoughtText
      .split(/\n{2,}|(?=\nRuntime confirmed:)|(?=\n5-Layer Personal)/g)
      .map((seg) => seg.trim())
      .filter(Boolean);
  }, [thoughtText]);

  // Keep live streaming preview scrolled to the newest reasoning token
  useEffect(() => {
    if (streaming && streamScrollRef.current) {
      streamScrollRef.current.scrollTop = streamScrollRef.current.scrollHeight;
    }
  }, [streaming, thoughtText, steps.length]);

  const totalItems = thoughtSegments.length + steps.length;
  if (!streaming && totalItems === 0) return null;

  const activelyThinkingPhase = streaming && !hasReplyText;
  const isExpanded = userPinned !== null ? userPinned : false;

  const runningToolStep = useMemo(
    () =>
      [...steps]
        .reverse()
        .find((s) => s.status === 'running' && !s.id.startsWith('step_cuemesh_')),
    [steps],
  );

  const latestActiveLine = useMemo(() => {
    if (runningToolStep) return `正在调用 ${runningToolStep.text}`;
    const lastSeg = thoughtSegments[thoughtSegments.length - 1];
    if (lastSeg) {
      const lines = lastSeg
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('Runtime confirmed:') && !l.startsWith('5-Layer Personal'));
      if (lines.length > 0) {
        return lines[lines.length - 1];
      }
    }
    const runningAny = [...steps].reverse().find((s) => s.status === 'running');
    if (runningAny) return runningAny.text;
    const lastStep = steps[steps.length - 1];
    return lastStep?.text || '正在实时分析上下文与调度工具…';
  }, [runningToolStep, steps, thoughtSegments]);

  const liveNarrativeSegments = useMemo(
    () =>
      thoughtSegments.filter(
        (seg) => !seg.startsWith('Runtime confirmed:') && !seg.startsWith('5-Layer Personal'),
      ),
    [thoughtSegments],
  );

  const durationNum = streaming ? liveSec : Number.parseFloat(thoughtDurationSec || '0') || 0;
  const formattedDuration =
    durationNum >= 60
      ? `${Math.floor(durationNum / 60)}m ${Math.round(durationNum % 60)}s`
      : `${durationNum.toFixed(1)}s`;

  const visibleToolCount = steps.filter(
    (s) => !s.id.startsWith('step_cuemesh_') && s.id !== 'step_mem_layers',
  ).length;

  return (
    <div className="space-y-1.5 select-none">
      {/* Unified Quiet Header Row (Codex `思考与调度 · Xs >` / Real-Time Streaming Ticker) */}
      <button
        type="button"
        onClick={() => setUserPinned((prev) => (prev === null ? true : !prev))}
        className="group/th inline-flex max-w-full items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-left text-[12px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]"
      >
        {streaming ? (
          <span className="dcc-pulse h-1.5 w-1.5 shrink-0 rounded-full bg-[#3b82f6]" />
        ) : (
          <Clock size={11.5} className="shrink-0 opacity-75" />
        )}

        {streaming ? (
          <span className="truncate font-medium text-[var(--dcc-secondary)]">
            {hasReplyText ? '正在输出回复' : '思考中'} · {latestActiveLine}
          </span>
        ) : (
          <span>
            思考与调度 {formattedDuration}
            {visibleToolCount > 0
              ? ` · ${visibleToolCount} 次工具调用`
              : steps.length > 0
                ? ` · ${steps.length} 个步骤`
                : ''}
            {liveNarrativeSegments.length > 0 ? ` · ${liveNarrativeSegments.length} 段推理` : ''}
          </span>
        )}

        {streaming && (
          <span className="shrink-0 font-mono-tabular text-[11px] opacity-80">
            {formattedDuration}
          </span>
        )}

        <ChevronRight
          size={12.5}
          className={`shrink-0 transition-transform duration-150 ${
            isExpanded ? 'rotate-90' : ''
          }`}
        />
      </button>

      {/* Real-Time Streaming Reasoning & Tool Feed while actively thinking */}
      {activelyThinkingPhase && !isExpanded && (thoughtSegments.length > 0 || steps.length > 0) && (
        <div
          onClick={() => setUserPinned(true)}
          className="cursor-pointer overflow-hidden rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-3 py-2 text-[11.5px] text-[var(--dcc-muted)]"
        >
          {steps.filter((s) => !s.id.startsWith('step_cuemesh_')).length > 0 && (
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              {steps
                .filter((s) => !s.id.startsWith('step_cuemesh_'))
                .slice(-3)
                .map((st) => (
                  <span
                    key={st.id}
                    className="inline-flex max-w-[260px] items-center gap-1.5 rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]"
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        st.status === 'running'
                          ? 'dcc-pulse bg-[#3b82f6]'
                          : st.status === 'failed'
                            ? 'bg-[#ef4444]'
                            : 'bg-[#22c55e]'
                      }`}
                    />
                    <span className="truncate">{st.text}</span>
                  </span>
                ))}
            </div>
          )}

          <div
            ref={streamScrollRef}
            className="max-h-[84px] overflow-y-auto font-mono-tabular leading-[1.55] text-[var(--dcc-secondary)] whitespace-pre-wrap"
          >
            {liveNarrativeSegments.length > 0
              ? liveNarrativeSegments.slice(-2).join('\n\n')
              : latestActiveLine}
          </div>

          {totalItems > 1 && (
            <div className="mt-1.5 flex items-center justify-between border-t border-[var(--dcc-divider)] pt-1 text-[10.5px] text-[var(--dcc-subtle)]">
              <span>实时流式推理中 · 已记录 {steps.length} 步调度与 {liveNarrativeSegments.length} 段思考</span>
              <span>点击展开完整轨迹 ▾</span>
            </div>
          )}
        </div>
      )}

      {/* Full Multi-Segment Timeline When Expanded */}
      {isExpanded && (
        <div className="space-y-2 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-3.5 py-2.5 text-[11.5px]">
          {steps.length > 0 && (
            <div className="space-y-1">
              {steps.map((st) => (
                <div key={st.id} className="flex items-center justify-between gap-2 py-0.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        st.status === 'running'
                          ? 'dcc-pulse bg-[#3b82f6]'
                          : st.status === 'failed'
                            ? 'bg-[#ef4444]'
                            : 'bg-[#22c55e]'
                      }`}
                    />
                    <span className="truncate font-mono-tabular text-[var(--dcc-secondary)]">
                      {st.text}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {st.durationMs && (
                      <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-subtle)]">
                        {st.durationMs}
                      </span>
                    )}
                    {st.file && onOpenFile && (
                      <button
                        type="button"
                        onClick={() => onOpenFile(st.file!.path, st.file!.name)}
                        className="font-mono-tabular text-[11px] text-[var(--dcc-link)] hover:underline"
                      >
                        {st.file.name}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {thoughtSegments.length > 0 && (
            <div
              className={`space-y-1.5 ${
                steps.length > 0 ? 'border-t border-[var(--dcc-divider)] pt-2' : ''
              }`}
            >
              {thoughtSegments.map((seg, idx) => (
                <div
                  key={idx}
                  className="rounded-[8px] bg-[var(--dcc-canvas)] px-2.5 py-1.5 font-mono-tabular text-[11.2px] leading-[1.58] text-[var(--dcc-muted)] whitespace-pre-wrap select-text"
                >
                  {thoughtSegments.length > 1 && (
                    <span className="mr-1.5 rounded bg-[var(--dcc-hover)] px-1 py-0.2 text-[10px] text-[var(--dcc-secondary)]">
                      #{idx + 1}
                    </span>
                  )}
                  {seg}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function inferDocBadgeMeta(nameOrExt: string): {
  badge: string;
  subtitle: string;
  accentBg: string;
  icon: 'doc' | 'sheet' | 'code' | '3d';
} {
  const low = nameOrExt.toLowerCase();
  if (/\.(csv|tsv|xlsx?)$/.test(low)) {
    return { badge: 'CSV', subtitle: 'SPREADSHEET', accentBg: '#15803d', icon: 'sheet' };
  }
  if (/\.json$/.test(low)) {
    return { badge: 'JSON', subtitle: 'DATA DOCUMENT', accentBg: '#0369a1', icon: 'sheet' };
  }
  if (/\.(docx?|rtf)$/.test(low)) {
    return { badge: 'DOCX', subtitle: 'DOCUMENT', accentBg: '#1d4ed8', icon: 'doc' };
  }
  if (/\.pdf$/.test(low)) {
    return { badge: 'PDF', subtitle: 'PDF DOCUMENT', accentBg: '#b91c1c', icon: 'doc' };
  }
  if (/\.(md|mdx|txt)$/.test(low)) {
    return { badge: 'MD', subtitle: 'MARKDOWN DOC', accentBg: '#2563eb', icon: 'doc' };
  }
  if (/\.(ma|mb|hip|hiplc|blend|fbx|obj|usd|usda|usdc)$/.test(low)) {
    const ext = low.split('.').pop()?.toUpperCase() || '3D';
    return { badge: ext, subtitle: 'DCC 3D ASSET', accentBg: '#0f766e', icon: '3d' };
  }
  const ext = low.split('.').pop()?.toUpperCase() || 'FILE';
  return { badge: ext.slice(0, 4), subtitle: 'SOURCE CODE', accentBg: '#374151', icon: 'code' };
}

/**
 * Visual Document & Attachment Preview Card (Matches 图三 `Hermes 智能体同事培训大纲 · DOCX`
 * and Codex Screenshot 5 `public-repos-20261207.csv`!)
 */
export function DocumentPreviewCard({
  name,
  path,
  previewText,
  sizeBytes,
  compact = false,
  onOpen,
}: {
  name: string;
  path: string;
  previewText?: string;
  sizeBytes?: number;
  compact?: boolean;
  onOpen: (filePath: string, title?: string) => void;
}) {
  const meta = inferDocBadgeMeta(name || path);
  const IconComp =
    meta.icon === 'sheet'
      ? FileSpreadsheet
      : meta.icon === 'code'
        ? FileCode2
        : meta.icon === '3d'
          ? Layers
          : FileText;

  const cleanHeading = useMemo(() => {
    if (previewText) {
      const h = previewText
        .split(/\r?\n/)
        .find((l) => l.trim().startsWith('#'))
        ?.replace(/^#+\s*/, '')
        .trim();
      if (h) return h;
    }
    return name.replace(/\.[^.]+$/, '');
  }, [name, previewText]);

  const previewLines = useMemo(() => {
    if (!previewText) return [];
    return previewText
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#>*`|-]+\s*/, '').trim())
      .filter((l) => l.length > 2)
      .slice(0, 4);
  }, [previewText]);

  if (compact || (meta.icon === 'sheet' && !previewText)) {
    return (
      <button
        type="button"
        onClick={() => onOpen(path, name)}
        title={`点击在右侧内置容器中打开 ${name}`}
        className="my-1 inline-flex max-w-[300px] items-center gap-2.5 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
      >
        <span
          style={{ backgroundColor: meta.accentBg }}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-white"
        >
          <IconComp size={14} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12.5px] font-semibold text-[var(--dcc-text)]">
            {name}
          </span>
          <span className="block font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
            {meta.badge}
            {sizeBytes ? ` · ${(sizeBytes / 1024).toFixed(1)} KB` : ''}
          </span>
        </span>
        <Download size={13} className="shrink-0 text-[var(--dcc-muted)]" />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onOpen(path, name)}
      title={`点击在右侧内置容器中展开阅读 ${name}`}
      className="group/doc my-2 flex w-[264px] max-w-full flex-col overflow-hidden rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-left transition-all hover:border-[var(--dcc-border-strong)]"
    >
      {/* Miniature Paper / Document Thumbnail Window (Matches 图三) */}
      <div className="flex h-[116px] w-full flex-col justify-between overflow-hidden border-b border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-3">
        <div className="space-y-1.5">
          <div className="truncate text-[12px] font-bold tracking-[-0.01em] text-[var(--dcc-text)]">
            {cleanHeading}
          </div>
          {previewLines.length > 0 ? (
            <div className="space-y-1">
              {previewLines.map((ln, idx) => (
                <div
                  key={idx}
                  className="truncate text-[9.5px] leading-[1.35] text-[var(--dcc-muted)]"
                >
                  {ln}
                </div>
              ))}
            </div>
          ) : (
            /* Clean schematic document wireframe bars when content hasn't been preloaded yet */
            <div className="space-y-1.5 pt-1">
              <div className="grid grid-cols-3 gap-1 rounded border border-[var(--dcc-divider)] p-1">
                <span className="h-2 rounded-sm bg-[var(--dcc-active)]" />
                <span className="col-span-2 h-2 rounded-sm bg-[var(--dcc-hover)]" />
                <span className="h-2 rounded-sm bg-[var(--dcc-hover)]" />
                <span className="col-span-2 h-2 rounded-sm bg-[var(--dcc-hover)]" />
              </div>
              <div className="h-1.5 w-5/6 rounded-full bg-[var(--dcc-hover)]" />
              <div className="h-1.5 w-3/5 rounded-full bg-[var(--dcc-hover)]" />
            </div>
          )}
        </div>
      </div>

      {/* Crisp Footer Row (`Icon + Title + DOCX/MARKDOWN Subtitle`) */}
      <div className="flex w-full items-center gap-2.5 px-3 py-2.5">
        <span
          style={{ backgroundColor: meta.accentBg }}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-[8px] text-white"
        >
          <IconComp size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px] font-semibold text-[var(--dcc-text)]">
            {name.replace(/\.[^.]+$/, '')}
          </div>
          <div className="font-mono-tabular text-[10px] tracking-wide text-[var(--dcc-muted)]">
            {meta.badge}
            {sizeBytes ? ` · ${(sizeBytes / 1024).toFixed(1)} KB` : ` · ${meta.subtitle}`}
          </div>
        </div>
        <PanelRightOpen
          size={13.5}
          className="shrink-0 text-[var(--dcc-muted)] opacity-60 transition-opacity group-hover/doc:opacity-100"
        />
      </div>
    </button>
  );
}

export function AttachedFileCardList({
  files,
  alignRight = false,
  onOpenFile,
}: {
  files: AttachedFileRef[];
  alignRight?: boolean;
  onOpenFile: (path: string, title?: string) => void;
}) {
  if (files.length === 0) return null;
  return (
    <div className={`flex flex-wrap gap-2 ${alignRight ? 'justify-end' : 'justify-start'}`}>
      {files.map((f) => (
        <DocumentPreviewCard
          key={f.id}
          name={f.name}
          path={f.path}
          previewText={f.previewContent}
          sizeBytes={f.sizeBytes}
          onOpen={onOpenFile}
        />
      ))}
    </div>
  );
}

export interface AgUiBlockPayload {
  type: 'choices' | 'form' | 'changed-files' | 'link-card' | string;
  title?: string;
  prompt?: string;
  mode?: 'send' | 'draft';
  options?: Array<{ label: string; value?: string; description?: string } | string>;
  fields?: Array<{
    key: string;
    label: string;
    type?: 'text' | 'number' | 'range' | 'select';
    defaultValue?: string | number;
    min?: number;
    max?: number;
    step?: number;
    choices?: string[];
  }>;
  submitLabel?: string;
  files?: Array<{ path: string; added?: number; removed?: number }>;
  url?: string;
  subtitle?: string;
  badge?: string;
}

/**
 * Declarative AG-UI / A2UI Interactive Widget Renderer:
 * Supports `choices` (tactile full-width decision rows matching 图二 & Codex Screenshot 6),
 * `form` (interactive DCC/automation parameter controls),
 * `changed-files` (Codex Screenshot 4 `已编辑 N 个文件 +X -Y · 查看变更`),
 * and `link-card` (Codex PR / Repo / Cross-Activity link card).
 */
export function AgUiInteractiveCard({
  spec,
  onSelectChoice,
  onOpenFile,
  onOpenWebLink,
}: {
  spec: AgUiBlockPayload;
  onSelectChoice?: (text: string, mode?: 'send' | 'draft') => void;
  onOpenFile?: (filePath: string) => void;
  onOpenWebLink?: (url: string, label?: string) => void;
}) {
  const [selectedChoice, setSelectedChoice] = useState<string | null>(null);
  const [filesExpanded, setFilesExpanded] = useState(true);
  const [formValues, setFormValues] = useState<Record<string, string | number>>(() => {
    const init: Record<string, string | number> = {};
    for (const f of spec.fields ?? []) {
      init[f.key] = f.defaultValue ?? '';
    }
    return init;
  });

  const normalizedType = (spec.type || '').replace(/^(?:a2ui|ag-ui|agui)[.:/_-]/i, '');
  const choiceList = spec.options ?? (spec as unknown as { choices?: AgUiBlockPayload['options'] }).choices;

  if (normalizedType === 'choices' && Array.isArray(choiceList) && choiceList.length > 0) {
    return (
      <div className="my-3 space-y-1.5 select-none">
        {spec.prompt && (
          <div className="px-0.5 text-[12.5px] font-medium text-[var(--dcc-secondary)]">
            {spec.prompt}
          </div>
        )}
        <div className="space-y-1.5">
          {choiceList.map((rawOpt, idx) => {
            const opt =
              typeof rawOpt === 'string'
                ? { label: rawOpt, value: rawOpt, description: undefined }
                : {
                    label: rawOpt.label,
                    value: rawOpt.value || rawOpt.label,
                    description: rawOpt.description,
                  };
            const isChosen = selectedChoice === opt.value;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setSelectedChoice(opt.value);
                  onSelectChoice?.(opt.value, spec.mode || 'draft');
                }}
                className={`flex w-full items-center justify-between gap-3 rounded-[10px] border px-3.5 py-2.5 text-left text-[13px] transition-colors ${
                  isChosen
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]'
                }`}
              >
                <div className="min-w-0">
                  <div>{opt.label}</div>
                  {opt.description && (
                    <div className="mt-0.5 text-[11.5px] font-normal text-[var(--dcc-muted)]">
                      {opt.description}
                    </div>
                  )}
                </div>
                {isChosen ? (
                  <Check size={14} className="shrink-0 text-[#22c55e]" />
                ) : (
                  <ChevronRight size={13.5} className="shrink-0 text-[var(--dcc-muted)]" />
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (normalizedType === 'form' && Array.isArray(spec.fields) && spec.fields.length > 0) {
    return (
      <div className="my-3 space-y-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3.5 text-[12.5px]">
        <div className="flex items-center gap-2 font-semibold text-[var(--dcc-text)]">
          <Sliders size={13.5} className="text-[var(--dcc-secondary)]" />
          <span>{spec.title || '参数确认面板 (A2UI)'}</span>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          {spec.fields.map((field) => (
            <label key={field.key} className="space-y-1">
              <div className="flex items-center justify-between text-[11.5px] text-[var(--dcc-secondary)]">
                <span>{field.label}</span>
                {field.type === 'range' && (
                  <span className="font-mono-tabular text-[var(--dcc-text)]">
                    {formValues[field.key]}
                  </span>
                )}
              </div>
              {field.type === 'select' && Array.isArray(field.choices) ? (
                <select
                  value={String(formValues[field.key] ?? '')}
                  onChange={(e) =>
                    setFormValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  className="h-[32px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px] text-[var(--dcc-text)]"
                >
                  {field.choices.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              ) : field.type === 'range' ? (
                <input
                  type="range"
                  min={field.min ?? 1}
                  max={field.max ?? 120}
                  step={field.step ?? 1}
                  value={Number(formValues[field.key] ?? field.min ?? 1)}
                  onChange={(e) =>
                    setFormValues((prev) => ({ ...prev, [field.key]: Number(e.target.value) }))
                  }
                  className="w-full accent-[var(--dcc-text)]"
                />
              ) : (
                <input
                  type={field.type === 'number' ? 'number' : 'text'}
                  value={String(formValues[field.key] ?? '')}
                  onChange={(e) =>
                    setFormValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  className="h-[32px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                />
              )}
            </label>
          ))}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => {
              const summary = (spec.fields ?? [])
                .map((f) => `${f.label}=${formValues[f.key]}`)
                .join('，');
              onSelectChoice?.(
                `${spec.title ? `[${spec.title}] ` : ''}按以下参数执行：${summary}`,
                spec.mode || 'draft',
              );
            }}
            className="rounded-[8px] bg-[var(--dcc-send-bg)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dcc-send-fg)] hover:opacity-90"
          >
            {spec.submitLabel || '确认参数至对话框'}
          </button>
        </div>
      </div>
    );
  }

  if (normalizedType === 'changed-files' && Array.isArray(spec.files) && spec.files.length > 0) {
    const totalAdded = spec.files.reduce((acc, f) => acc + (f.added || 0), 0);
    const totalRemoved = spec.files.reduce((acc, f) => acc + (f.removed || 0), 0);
    return (
      <div className="my-3 overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[12.5px]">
        <div className="flex items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-3.5 py-2">
          <button
            type="button"
            onClick={() => setFilesExpanded((v) => !v)}
            className="inline-flex items-center gap-2 font-medium text-[var(--dcc-text)]"
          >
            <FileCode2 size={13.5} className="text-[var(--dcc-secondary)]" />
            <span>{spec.title || `已关联 ${spec.files.length} 个文件`}</span>
            {(totalAdded > 0 || totalRemoved > 0) && (
              <span className="font-mono-tabular text-[11.5px]">
                <span className="text-[#16a34a] dark:text-[#22c55e]">+{totalAdded}</span>{' '}
                <span className="text-[#dc2626] dark:text-[#f87171]">-{totalRemoved}</span>
              </span>
            )}
            <ChevronDown
              size={13}
              className={`text-[var(--dcc-muted)] transition-transform ${
                filesExpanded ? '' : '-rotate-90'
              }`}
            />
          </button>
        </div>
        {filesExpanded && (
          <div className="divide-y divide-[var(--dcc-divider)]">
            {spec.files.map((file) => (
              <button
                key={file.path}
                type="button"
                onClick={() => onOpenFile?.(file.path)}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left font-mono-tabular text-[12px] transition-colors hover:bg-[var(--dcc-hover)]"
              >
                <span className="truncate text-[var(--dcc-text)]">{file.path}</span>
                <span className="shrink-0 text-[11px]">
                  {typeof file.added === 'number' && (
                    <span className="text-[#16a34a] dark:text-[#22c55e]">+{file.added} </span>
                  )}
                  {typeof file.removed === 'number' && (
                    <span className="text-[#dc2626] dark:text-[#f87171]">-{file.removed}</span>
                  )}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (normalizedType === 'link-card' && spec.url) {
    return (
      <button
        type="button"
        onClick={() => onOpenWebLink?.(spec.url!, spec.title)}
        className="my-2.5 flex w-full items-center justify-between gap-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <GitPullRequest size={15} className="mt-0.5 shrink-0 text-[#22c55e]" />
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold text-[var(--dcc-text)]">
              {spec.title || spec.url}
            </div>
            {spec.subtitle && (
              <div className="line-clamp-1 text-[11.5px] text-[var(--dcc-muted)]">
                {spec.subtitle}
              </div>
            )}
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--dcc-card)] px-2.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
          <span>{spec.badge || '右侧打开'}</span>
          <PanelRightOpen size={11} />
        </span>
      </button>
    );
  }

  return null;
}
