import { useState } from 'react';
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
import { GitPullRequest } from 'lucide-react';
import type { AttachedFileRef } from '../types/workbench';
import { publicFileLabel } from '../lib/chatAttachments';
import { FileAttachment } from './chat/ChatAttachments';
export { ActivityTraceDisclosure as ProgressiveThoughtDisclosure } from './chat/ActivityTraceDisclosure';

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
        <FileAttachment key={f.id} file={f} onOpenFile={onOpenFile} />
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
 * Supports `choices` (tactile full-width decision rows),
 * `form` (interactive DCC/automation parameter controls),
 * `changed-files` ("Edited N files +X -Y · View changes"),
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
    const sharedFields: AgentParameterField[] = spec.fields.map((field) => ({
      id: field.key,
      label: field.label,
      kind:
        field.type === 'select'
          ? 'select'
          : field.type === 'range'
            ? 'range'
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

  if (normalizedType === 'changed-files' && Array.isArray(spec.files) && spec.files.length > 0) {
    const sharedFiles: AgentChangedFile[] = spec.files.map((file, idx) => ({
      id: String(idx),
      path: publicFileLabel(file.path),
      additions: file.added,
      deletions: file.removed,
    }));
    return (
      <AgentChangedFilesCard
        files={sharedFiles}
        title={spec.title || `已关联 ${spec.files.length} 个文件`}
        defaultExpanded
        onOpenFile={onOpenFile ? file => onOpenFile(spec.files![Number(file.id)].path) : undefined}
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
        icon={<GitPullRequest size={15} className="text-[var(--dcc-connected)]" />}
        openLabel={spec.badge || '右侧打开'}
        onOpen={onOpenWebLink ? () => onOpenWebLink(spec.url!, spec.title) : undefined}
        className="my-2.5 !max-w-full"
      />
    );
  }

  return null;
}
