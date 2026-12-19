import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { useEffect, useRef, useState } from 'react';
import { AgentFilePreview } from '@auroraview/agent-ui/file-preview';
import '@auroraview/agent-ui/file-preview.css';
import { Bold, Code2, Eye, FileText, Italic, List, ListOrdered, Pencil, Save } from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RightTab } from '../../types/workbench';

function getPersonalDocHeaderNote(fileName: string, agentName: string): string | null {
  const upper = fileName.toUpperCase();
  if (upper === 'IDENTITY.MD') {
    return `About this file. This is how ${agentName} describes itself. It records the name you gave ${agentName}, its character, and how it comes across. ${agentName} reads it at the start of each conversation so it stays consistent, and updates it when the two of you change these things together. You can edit it at any time. This note is not part of the file.`;
  }
  if (upper === 'SOUL.MD') {
    return `About this file. This is ${agentName}'s operating philosophy, tone, and craft boundaries across your DCC creative pipeline. ${agentName} loads it in Layer 1 of every turn. Edit with care. This note is not part of the file.`;
  }
  if (upper === 'MEMORY.MD') {
    return `About this file. This is ${agentName}'s curated long-term memory. It holds durable facts, studio conventions, and preferences ${agentName} has gathered across conversations over time. ${agentName} reads it at the start of each turn, and idle sleep-consolidation keeps it tidy. You can edit anything here, or ask ${agentName} to forget something. This note is not part of the file.`;
  }
  if (upper === 'HEARTBEAT.MD') {
    return `About this file. This checklist drives ${agentName}'s proactive background worker in CueMesh. On scheduled or manual pulses, ${agentName} reviews live DCC state and active tasks against these rules. This note is not part of the file.`;
  }
  return null;
}

export function RightMarkdownEditorSurface({ tab }: { tab: RightTab }) {
  const {
    runtimeConfig,
    refreshPersonalMemory,
    refreshTraceLogs,
    traceLogCategory,
    showToast,
  } = useWorkbenchStore();

  const [draft, setDraft] = useState(tab.markdown || '');
  const [savedBaseline, setSavedBaseline] = useState(tab.markdown || '');
  const [expectedHash, setExpectedHash] = useState(tab.editorHash || '');
  const [mode, setMode] = useState<'split' | 'edit' | 'preview' | 'raw'>(
    tab.editorScope === 'workspace' ? 'preview' : 'split',
  );
  const [saving, setSaving] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setDraft(tab.markdown || '');
    setSavedBaseline(tab.markdown || '');
    setExpectedHash(tab.editorHash || '');
    setMode(tab.editorScope === 'workspace' ? 'preview' : 'split');
  }, [tab.id, tab.editorPath, tab.editorScope, tab.markdown, tab.editorHash]);

  const isDirty = draft !== savedBaseline;
  const agentName = runtimeConfig?.agentName || BUDDY_NAME;
  const headerNote = getPersonalDocHeaderNote(tab.title, agentName);

  const applyWrap = (before: string, after = '') => {
    const el = editorRef.current;
    if (!el) {
      setDraft((d) => `${d}${before}${after}`);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const selected = draft.slice(start, end) || 'text';
    const next = `${draft.slice(0, start)}${before}${selected}${after}${draft.slice(end)}`;
    setDraft(next);
    window.setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    }, 10);
  };

  const applyLinePrefix = (prefix: string) => {
    const el = editorRef.current;
    if (!el) {
      setDraft((d) => `${d}\n${prefix}`);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const lineStart = draft.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const next = `${draft.slice(0, lineStart)}${prefix}${draft.slice(lineStart)}`;
    setDraft(next);
    window.setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    }, 10);
  };

  const handleSave = async () => {
    if (!tab.editorPath || saving) return;
    setSaving(true);
    try {
      if (tab.editorScope === 'personal-memory') {
        const res = await cuemeshClient.writePersonalMemoryFile({
          agentId: 'voxy-lead',
          path: tab.editorPath,
          content: draft,
          expectedHash: expectedHash || undefined,
        });
        setExpectedHash(res.hash);
        await refreshPersonalMemory();
      } else {
        await cuemeshClient.saveWorkspaceFile(tab.editorPath, draft);
      }
      setSavedBaseline(draft);
      useWorkbenchStore.setState((s) => ({
        rightTabs: s.rightTabs.map((t) =>
          t.id === tab.id ? { ...t, markdown: draft, editorHash: expectedHash } : t,
        ),
      }));
      void cuemeshClient.postTraceLog({
        category: 'memory',
        action: 'memory.file_edited',
        summary: `Saved ${tab.title} (${tab.editorScope || 'workspace'}, ${draft.length} chars)`,
        data: { path: tab.editorPath, scope: tab.editorScope, bytes: draft.length },
      });
      void refreshTraceLogs(traceLogCategory);
      showToast(`✓ 已保存 ${tab.title}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
      <div className="flex min-h-[42px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-1.5 text-[12px] select-none">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileText size={13.5} className="shrink-0 text-[var(--dcc-secondary)]" />
          <span className="max-w-[140px] truncate font-semibold text-[var(--dcc-text)]">
            {tab.title}
          </span>
          <span
            className={`shrink-0 font-mono-tabular text-[10.5px] ${
              isDirty ? 'text-[#f59e0b]' : 'text-[var(--dcc-muted)]'
            }`}
          >
            {isDirty ? '● 未保存' : '已同步'}
          </span>
        </div>

        <div className="hidden items-center gap-0.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1 py-0.5 text-[var(--dcc-secondary)] 2xl:flex">
          <button
            type="button"
            title="加粗 (Bold)"
            onClick={() => applyWrap('**', '**')}
            className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Bold size={12.5} />
          </button>
          <button
            type="button"
            title="斜体 (Italic)"
            onClick={() => applyWrap('*', '*')}
            className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Italic size={12.5} />
          </button>
          <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--dcc-divider)]" />
          {(['H1', 'H2', 'H3'] as const).map((h, idx) => (
            <button
              key={h}
              type="button"
              onClick={() => applyLinePrefix(`${'#'.repeat(idx + 1)} `)}
              className="h-6 rounded px-1.5 font-mono-tabular text-[11px] font-semibold hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              {h}
            </button>
          ))}
          <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--dcc-divider)]" />
          <button
            type="button"
            title="无序列表"
            onClick={() => applyLinePrefix('- ')}
            className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <List size={13} />
          </button>
          <button
            type="button"
            title="有序列表"
            onClick={() => applyLinePrefix('1. ')}
            className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <ListOrdered size={13} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-0.5 text-[11px]">
            {(
              [
                { id: 'edit' as const, label: '编辑', icon: Pencil },
                { id: 'split' as const, label: '对照', icon: FileText },
                { id: 'preview' as const, label: '阅读', icon: Eye },
                { id: 'raw' as const, label: '原文', icon: Code2 },
              ] as const
            ).map((m) => {
              const active = mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  className={`rounded-[5px] px-2 py-0.5 transition-colors ${
                    active
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={saving || !isDirty}
            onClick={() => void handleSave()}
            className={`inline-flex h-[27px] items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium transition-opacity ${
              isDirty
                ? 'bg-[var(--dcc-send-bg)] text-[var(--dcc-send-fg)] hover:opacity-90'
                : 'border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
            }`}
          >
            <Save size={12} />
            <span>{saving ? '保存中…' : '保存'}</span>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto max-w-[720px]">
            <AgentFilePreview
              fileName={tab.editorPath || tab.title}
              content={draft}
              format="markdown"
              mode={mode}
              onModeChange={(next) => setMode(next)}
              onChange={setDraft}
              editorRef={editorRef}
              onCopy={async (source) => {
                await navigator.clipboard.writeText(source).catch(() => undefined);
                showToast('已复制原文');
              }}
              showToolbar={false}
              note={headerNote ? (
                <span>
                  <strong className="font-semibold text-[var(--dcc-text)]">About this file.</strong>{' '}
                  {headerNote.replace(/^About this file\.\s*/i, '')}
                </span>
              ) : undefined}
              labels={{
                preview: '阅读',
                edit: '编辑',
                split: '对照',
                raw: '原文',
                copy: '复制原文',
                copied: '已复制',
                empty: '文件为空',
                invalidJson: 'JSON 格式无效',
              }}
              className="min-h-0"
            />
          </div>
      </div>
    </div>
  );
}
