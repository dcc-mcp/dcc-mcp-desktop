import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  GitPullRequest,
  Layers,
  PanelRightOpen,
  Sliders,
} from 'lucide-react';
import type { AttachedFileRef } from '../types/workbench';
export { ActivityTraceDisclosure as ProgressiveThoughtDisclosure } from './chat/ActivityTraceDisclosure';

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
