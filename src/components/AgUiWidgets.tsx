import { useMemo, useState } from 'react';
import {
  AgentChangedFilesCard,
  AgentChoiceCard,
  AgentParameterForm,
  AgentResourceCard,
  type AgentChangedFile,
  type AgentChoiceOption,
  type AgentParameterField,
  type AgentParameterValue,
} from '@auroraview/agent-ui';
import {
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
  const [formValues, setFormValues] = useState<Record<string, AgentParameterValue>>(() => {
    const init: Record<string, AgentParameterValue> = {};
    for (const f of spec.fields ?? []) {
      init[f.key] = f.defaultValue ?? '';
    }
    return init;
  });

  const normalizedType = (spec.type || '').replace(/^(?:a2ui|ag-ui|agui)[.:/_-]/i, '');
  const choiceList = spec.options ?? (spec as unknown as { choices?: AgUiBlockPayload['options'] }).choices;

  if (normalizedType === 'choices' && Array.isArray(choiceList) && choiceList.length > 0) {
    const sharedOptions: AgentChoiceOption[] = choiceList.map((rawOpt, idx) =>
      typeof rawOpt === 'string'
        ? { id: rawOpt || `choice-${idx}`, label: rawOpt }
        : {
            id: rawOpt.value || rawOpt.label || `choice-${idx}`,
            label: rawOpt.label,
            description: rawOpt.description,
          },
    );
    return (
      <AgentChoiceCard
        title={spec.title}
        description={spec.prompt}
        options={sharedOptions}
        selectedId={selectedChoice ?? undefined}
        onSelect={(option) => {
          setSelectedChoice(option.id);
          onSelectChoice?.(option.id, spec.mode || 'draft');
        }}
        className="my-3"
      />
    );
  }

  if (normalizedType === 'form' && Array.isArray(spec.fields) && spec.fields.length > 0) {
    const hasRangeField = spec.fields.some((field) => field.type === 'range');
    if (!hasRangeField) {
      const sharedFields: AgentParameterField[] = spec.fields.map((field) => ({
        id: field.key,
        label: field.label,
        kind:
          field.type === 'select'
            ? 'select'
            : field.type === 'number'
              ? 'number'
              : 'text',
        min: field.min,
        max: field.max,
        step: field.step,
        defaultValue: field.defaultValue,
        options: field.choices?.map((c) => ({ value: c, label: c })),
      }));
      return (
        <AgentParameterForm
          title={spec.title || '参数确认面板 (A2UI)'}
          fields={sharedFields}
          values={formValues}
          onChange={(fieldId, val) =>
            setFormValues((prev) => ({ ...prev, [fieldId]: val }))
          }
          onSubmit={(submitted) => {
            const summary = (spec.fields ?? [])
              .map((f) => `${f.label}=${submitted[f.key]}`)
              .join('，');
            onSelectChoice?.(
              `${spec.title ? `[${spec.title}] ` : ''}按以下参数执行：${summary}`,
              spec.mode || 'draft',
            );
          }}
          labels={{ submit: spec.submitLabel || '确认参数至对话框' }}
          className="my-3"
        />
      );
    }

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
                    {String(formValues[field.key] ?? '')}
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
    const sharedFiles: AgentChangedFile[] = spec.files.map((file, idx) => ({
      id: `${file.path}-${idx}`,
      path: file.path,
      additions: file.added,
      deletions: file.removed,
    }));
    return (
      <AgentChangedFilesCard
        files={sharedFiles}
        title={spec.title || `已关联 ${spec.files.length} 个文件`}
        defaultExpanded
        onOpenFile={onOpenFile ? (file) => onOpenFile(file.path) : undefined}
        labels={{
          openFile: '查看变更',
          showFiles: '展开文件列表',
          hideFiles: '收起文件列表',
        }}
        className="my-3"
      />
    );
  }

  if (normalizedType === 'link-card' && spec.url) {
    return (
      <AgentResourceCard
        resource={{
          id: spec.url,
          title: spec.title || spec.url,
          subtitle: spec.subtitle,
          badge: spec.badge || '右侧打开',
        }}
        icon={<GitPullRequest size={15} className="text-[#22c55e]" />}
        openLabel={spec.badge || '右侧打开'}
        onOpen={onOpenWebLink ? () => onOpenWebLink(spec.url!, spec.title) : undefined}
        className="my-2.5 !max-w-full"
      />
    );
  }

  return null;
}
