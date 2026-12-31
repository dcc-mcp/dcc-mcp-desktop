import React, { useState } from 'react';
import { DownloadsIcon } from '@auroraview/icons/ui';
import { Copy, Plus, Upload, X } from 'lucide-react';
import type { CueAgent, CueAgentTemplate, CueTargetEntity } from '../sdk/types';

const AVATAR_PRESETS = [
  'open-bot-avatar:controller',
  'open-bot-avatar:specialist',
  'open-bot-avatar:artisan',
  'open-bot-avatar:automator',
];

export function AgentStudioModal({
  mode,
  templates,
  editingAgent,
  errorMessage,
  onClose,
  onCreate,
  onUpdate,
}: {
  mode: 'create' | 'edit';
  templates: CueAgentTemplate[];
  editingAgent?: CueAgent;
  errorMessage?: string | null;
  onClose: () => void;
  onCreate: (payload: {
    templateId: string;
    name: string;
    avatar: string;
    description: string;
    instructions: string;
  }) => void | boolean | Promise<void | boolean>;
  onUpdate: (
    agentId: string,
    patch: Partial<Pick<CueAgent, 'name' | 'avatar' | 'description' | 'instructions'>>,
  ) => void | boolean | Promise<void | boolean>;
}) {
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [name, setName] = useState(editingAgent?.name ?? '');
  const [avatar, setAvatar] = useState(
    editingAgent?.avatar ?? templates[0]?.default_avatar ?? AVATAR_PRESETS[0],
  );
  const [description, setDescription] = useState(editingAgent?.description ?? '');
  const [instructions, setInstructions] = useState(editingAgent?.instructions ?? '');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    let succeeded = true;
    if (mode === 'create') {
      succeeded =
        (await onCreate({ templateId, name, avatar, description, instructions })) !== false;
    } else if (editingAgent) {
      succeeded =
        (await onUpdate(editingAgent.id, { name, avatar, description, instructions })) !== false;
    }
    if (succeeded) {
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[500px] space-y-3.5 rounded-[10px] border border-[#2e2e36] bg-[#17171b] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#24242b] pb-3">
          <div>
            <h3 className="text-[14px] font-semibold text-[#ececef]">
              {mode === 'create' ? '从模板克隆新 Agent (/api/v1/agents)' : '编辑 Agent 档案 (If-Match)'}
            </h3>
            <p className="font-mono text-[10px] text-[#71717a]">
              {mode === 'create'
                ? '继承模板运行时与工具绑定，拥有独立会话与记忆空间'
                : `ETag: ${editingAgent?.etag ?? '"rev"'}`}
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-[#71717a] hover:text-white">
            <X size={15} />
          </button>
        </div>

        {mode === 'create' && (
          <div className="space-y-1">
            <label className="block font-mono text-[10px] text-[#a1a1aa]">运行时模板 (Template)</label>
            <select
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[12px] text-[#ececef]"
            >
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} · {t.default_model}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label className="block font-mono text-[10px] text-[#a1a1aa]">显示名称</label>
            <input
              required
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：Lighting Copilot"
              className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[12px] text-[#ececef]"
            />
          </div>
          <div className="space-y-1">
            <label className="block font-mono text-[10px] text-[#a1a1aa]">Open Bot Avatar</label>
            <select
              value={avatar}
              onChange={(e) => setAvatar(e.target.value)}
              className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 font-mono text-[11px] text-[#d4d4d8]"
            >
              {AVATAR_PRESETS.map((av) => (
                <option key={av} value={av}>
                  {av}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label className="block font-mono text-[10px] text-[#a1a1aa]">角色职责描述</label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="简述该 Agent 负责的专项领域…"
            className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[12px] text-[#ececef]"
          />
        </div>

        <div className="space-y-1">
          <label className="block font-mono text-[10px] text-[#a1a1aa]">
            自定义系统指令 (Instructions · 下一轮唤醒生效)
          </label>
          <textarea
            rows={3}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="定义行为边界、输出格式与安全审批条件…"
            className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 font-mono text-[11px] text-[#ececef]"
          />
        </div>

        {errorMessage && (
          <div className="rounded-[6px] border border-[#ef4444]/35 bg-[#1b1415] px-3 py-2 font-mono text-[11px] text-[#fca5a5]">
            {errorMessage}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[6px] border border-[#32323b] bg-[#1d1d22] px-3 py-1.5 text-[11px] text-[#b4b4bc] hover:text-white"
          >
            取消
          </button>
          <button
            type="submit"
            className="inline-flex items-center gap-1 rounded-[6px] bg-[#ececef] px-3.5 py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
          >
            <Plus size={12} /> {mode === 'create' ? '创建角色' : '保存变更'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function SessionTranscriptModal({
  agentId,
  exportedText,
  onClose,
  onImport,
}: {
  agentId: string;
  exportedText: string;
  onClose: () => void;
  onImport: (agentId: string, title: string, rawText: string) => void;
}) {
  const [tab, setTab] = useState<'export' | 'import'>('export');
  const [importTitle, setImportTitle] = useState('');
  const [importRaw, setImportRaw] = useState(
    '[USER]\n请帮我汇总当前镜头的材质贴图规范。\n\n[ASSISTANT]\n当前项目统一使用 2048px UDIM 贴图与 ACEScg 色彩空间。',
  );
  const [copied, setCopied] = useState(false);

  const handleDownload = () => {
    const blob = new Blob([exportedText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cuemesh_transcript_${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[540px] space-y-3.5 rounded-[10px] border border-[#2e2e36] bg-[#17171b] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#24242b] pb-3">
          <div className="flex items-center gap-1 rounded-[6px] border border-[#28282f] bg-[#121215] p-0.5">
            <button
              type="button"
              onClick={() => setTab('export')}
              className={`rounded-[4px] px-2.5 py-1 text-[11px] ${
                tab === 'export' ? 'bg-[#e4e4e7] font-medium text-[#111112]' : 'text-[#8e8e93]'
              }`}
            >
              导出当前会话 (/export)
            </button>
            <button
              type="button"
              onClick={() => setTab('import')}
              className={`rounded-[4px] px-2.5 py-1 text-[11px] ${
                tab === 'import' ? 'bg-[#e4e4e7] font-medium text-[#111112]' : 'text-[#8e8e93]'
              }`}
            >
              导入历史对话 (/sessions/import)
            </button>
          </div>
          <button type="button" onClick={onClose} className="text-[#71717a] hover:text-white">
            <X size={15} />
          </button>
        </div>

        {tab === 'export' ? (
          <div className="space-y-3">
            <textarea
              readOnly
              rows={8}
              value={exportedText}
              className="w-full rounded-[6px] border border-[#282830] bg-[#0e0e10] p-3 font-mono text-[11px] text-[#d4d4d8]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(exportedText);
                  setCopied(true);
                }}
                className="inline-flex items-center gap-1 rounded-[6px] border border-[#32323b] bg-[#1d1d22] px-3 py-1.5 text-[11px] text-[#d4d4d8] hover:text-white"
              >
                <Copy size={12} /> {copied ? '已复制' : '复制全文'}
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-1 rounded-[6px] bg-[#ececef] px-3 py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
              >
                <DownloadsIcon decorative size={12} /> 下载 .txt
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <input
              type="text"
              value={importTitle}
              onChange={(e) => setImportTitle(e.target.value)}
              placeholder="导入后的会话标题（默认标记为已读，不触发 Outbox 噪音）"
              className="w-full rounded-[6px] border border-[#282830] bg-[#0e0e10] px-2.5 py-1.5 text-[12px] text-[#ececef]"
            />
            <textarea
              rows={6}
              value={importRaw}
              onChange={(e) => setImportRaw(e.target.value)}
              className="w-full rounded-[6px] border border-[#282830] bg-[#0e0e10] p-3 font-mono text-[11px] text-[#d4d4d8]"
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  onImport(agentId, importTitle, importRaw);
                  onClose();
                }}
                className="inline-flex items-center gap-1 rounded-[6px] bg-[#ececef] px-3.5 py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
              >
                <Upload size={12} /> 导入至持久化历史
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function WorkItemCreateModal({
  agents,
  targets,
  onClose,
  onCreate,
}: {
  agents: CueAgent[];
  targets: CueTargetEntity[];
  onClose: () => void;
  onCreate: (input: {
    title: string;
    description: string;
    moduleTag: string;
    priority: 'urgent' | 'high' | 'normal';
    assigneeAgentId: string | null;
    boundTargetId: string | null;
  }) => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [moduleTag, setModuleTag] = useState('Pipeline');
  const [priority, setPriority] = useState<'urgent' | 'high' | 'normal'>('high');
  const [assignee, setAssignee] = useState<string>('');
  const [targetId, setTargetId] = useState<string>(targets[0]?.id ?? '');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    onCreate({
      title,
      description,
      moduleTag,
      priority,
      assigneeAgentId: assignee || null,
      boundTargetId: targetId || null,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[480px] space-y-3 rounded-[10px] border border-[#2e2e36] bg-[#17171b] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#24242b] pb-2.5">
          <h3 className="text-[14px] font-semibold text-[#ececef]">
            新建协同工作项 (POST /workspaces/*/work-items)
          </h3>
          <button type="button" onClick={onClose} className="text-[#71717a] hover:text-white">
            <X size={15} />
          </button>
        </div>

        <input
          required
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="任务标题（未指派 Agent 将自动进入 Triage 分诊列）"
          className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[12px] text-[#ececef]"
        />

        <textarea
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="验收标准、目标产物规格或上下文说明…"
          className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[12px] text-[#ececef]"
        />

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block font-mono text-[10px] text-[#8e8e93]">模块分组</label>
            <input
              type="text"
              value={moduleTag}
              onChange={(e) => setModuleTag(e.target.value)}
              className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[11px] text-[#ececef]"
            />
          </div>
          <div>
            <label className="mb-1 block font-mono text-[10px] text-[#8e8e93]">优先级</label>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as 'urgent' | 'high' | 'normal')}
              className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[11px] text-[#ececef]"
            >
              <option value="urgent">urgent</option>
              <option value="high">high</option>
              <option value="normal">normal</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block font-mono text-[10px] text-[#8e8e93]">指派队友 Agent</label>
            <select
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
              className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[11px] text-[#ececef]"
            >
              <option value="">留空 → 进入 Triage 分诊池</option>
              {agents.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-mono text-[10px] text-[#8e8e93]">绑定目标环境</label>
            <select
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="w-full rounded-[6px] border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[11px] text-[#ececef]"
            >
              <option value="">无特定绑定</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.display_id}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[6px] border border-[#32323b] bg-[#1d1d22] px-3 py-1.5 text-[11px] text-[#b4b4bc]"
          >
            取消
          </button>
          <button
            type="submit"
            className="inline-flex items-center gap-1 rounded-[6px] bg-[#ececef] px-3.5 py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
          >
            <Plus size={12} /> 创建工单
          </button>
        </div>
      </form>
    </div>
  );
}
