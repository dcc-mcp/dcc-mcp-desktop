import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DocumentIcon, SaveIcon } from '@auroraview/icons/ui';
import { DocumentGlyph } from '../ui/choiceIcons';
import { Bold, Eye, Italic, List, ListOrdered, Pencil } from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { resolvePreviewableMediaUrl, RichMarkdown } from '../RichMarkdown';
import { captureDraftGuard, useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { TextSelectionActions } from '../ui/TextSelectionActions';
import type { LoadedWorkspaceFile, RightTab } from '../../types/workbench';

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
  const { t } = useTranslation();
  const {
    runtimeConfig,
    refreshPersonalMemory,
    refreshTraceLogs,
    traceLogCategory,
    openFileInRightPane,
    openBrowserTab,
    openMediaInRightPane,
    triggerDccDeepLink,
    setLightboxImageUrl,
    showToast,
  } = useWorkbenchStore();

  const [draft, setDraft] = useState(tab.markdown || '');
  const [savedBaseline, setSavedBaseline] = useState(tab.markdown || '');
  const [expectedHash, setExpectedHash] = useState(tab.editorHash || '');
  const [mode, setMode] = useState<'split' | 'edit' | 'preview'>(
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
    const editorPath = tab.editorPath;
    if (!editorPath || saving) return;
    const savedDraft = draft;
    let nextHash = expectedHash;
    let savedFile: LoadedWorkspaceFile | undefined;
    setSaving(true);
    try {
      if (tab.editorScope === 'personal-memory') {
        const res = await cuemeshClient.writePersonalMemoryFile({
          agentId: 'voxy-lead',
          path: editorPath,
          content: savedDraft,
          expectedHash: expectedHash || undefined,
        });
        nextHash = res.hash;
        setExpectedHash(res.hash);
        await refreshPersonalMemory();
      } else {
        savedFile = await cuemeshClient.saveWorkspaceFile(editorPath, savedDraft);
      }
      setSavedBaseline(savedDraft);
      useWorkbenchStore.setState((s) => {
        let loadedFiles = s.loadedFiles;
        if (tab.editorScope === 'workspace' && savedFile?.updatedAt) {
          const prevLoaded = s.loadedFiles[editorPath];
          const synced: LoadedWorkspaceFile = {
            ...prevLoaded,
            ...savedFile,
            path: savedFile.path || prevLoaded?.path || editorPath,
            content: typeof savedFile.content === 'string' ? savedFile.content : savedDraft,
            updatedAt: savedFile.updatedAt,
          };
          loadedFiles = {
            ...s.loadedFiles,
            [editorPath]: synced,
            ...(synced.path && synced.path !== editorPath ? { [synced.path]: synced } : {}),
          };
        }
        return {
          loadedFiles,
          rightTabs: s.rightTabs.map((t) =>
            t.id === tab.id ? { ...t, markdown: savedDraft, editorHash: nextHash } : t,
          ),
        };
      });
      void cuemeshClient.postTraceLog({
        category: 'memory',
        action: 'memory.file_edited',
        summary: `Saved ${tab.title} (${tab.editorScope || 'workspace'}, ${savedDraft.length} chars)`,
        data: { path: editorPath, scope: tab.editorScope, bytes: savedDraft.length },
      });
      void refreshTraceLogs(traceLogCategory);
      showToast(`✓ 已保存 ${tab.title}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const state = useWorkbenchStore.getState();
  const loaded = tab.editorPath ? state.loadedFiles[tab.editorPath] : undefined;
  const activeTabRecord = state.rightTabs.find(entry => entry.id === tab.id) ?? tab;
  const canQuote = tab.editorScope === 'workspace' && !!loaded?.updatedAt &&
    loaded.content === draft && activeTabRecord.markdown === draft;
  const sourceScope = JSON.stringify([tab.id, loaded?.updatedAt, state.activeThreadId, state.draftGeneration]);
  const captureRecipient = () => {
    const before = useWorkbenchStore.getState();
    if (!canQuote || !before.threads.some(thread => thread.id === before.activeThreadId) ||
        before.activeRightTabId !== tab.id) return;
    const ownsDraft = captureDraftGuard(before);
    return (action: 'ask' | 'quote', text: string) => {
      const now = useWorkbenchStore.getState();
      const active = now.rightTabs.find(entry => entry.id === tab.id);
      const source = tab.editorPath ? now.loadedFiles[tab.editorPath] : undefined;
      if (!ownsDraft(now) || now.activeRightTabId !== tab.id || active?.markdown !== draft ||
          source?.updatedAt !== loaded?.updatedAt || source?.content !== draft) return;
      const quoted = text + '\n\n[Workspace document: ' + source.path + '; revision: ' + source.updatedAt + ']';
      now.setQuotedSelection([now.quotedSelection, quoted].filter(Boolean).join('\n\n'));
      if (action === 'ask' && !now.composerText) {
        now.setComposerText(t('chat.selectionAskQuestion', { defaultValue: 'Explain this selection.' }));
      }
      // Ask and quote never send or replace an existing draft.
      useWorkbenchStore.setState(current => ({ railView: 'home', composerFocusSeq: current.composerFocusSeq + 1 }));
    };
  };
  const renderPreview = () => {
    const markdown = <RichMarkdown
      content={draft}
      onOpenFile={(fp) => void openFileInRightPane(fp)}
      onOpenWebLink={(url, label) => openBrowserTab(url, label)}
      onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
      onZoomImage={(url) => setLightboxImageUrl(url)}
      onPinImageToBrowser={(url, title) => {
        const media = resolvePreviewableMediaUrl(url);
        openMediaInRightPane(url, title, media?.kind || 'image');
      }}
    />;
    return canQuote ? <TextSelectionActions scope={sourceScope}
      captureRecipient={captureRecipient} onCopyError={() => showToast(t('chat.fold.copyFailed'))}>
      {markdown}
    </TextSelectionActions> : markdown;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
      <div className="flex min-h-[42px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-1.5 text-[12px] select-none">
        <div className="flex min-w-0 items-center gap-1.5">
          <DocumentIcon decorative size={13.5} className="shrink-0 text-[var(--dcc-secondary)]" />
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
                { id: 'split' as const, label: '对照', icon: DocumentGlyph },
                { id: 'preview' as const, label: '阅读', icon: Eye },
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
            <SaveIcon decorative size={12} />
            <span>{saving ? '保存中…' : '保存'}</span>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[720px] space-y-5">
          {headerNote && (
            <div className="border-l-2 border-[var(--dcc-border-strong)] pl-4 text-[12.8px] italic leading-[1.62] text-[var(--dcc-secondary)]">
              <strong className="font-semibold text-[var(--dcc-text)]">About this file.</strong>{' '}
              {headerNote.replace(/^About this file\.\s*/i, '')}
            </div>
          )}

          {mode === 'edit' && (
            <textarea
              ref={editorRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void handleSave();
                }
              }}
              spellCheck={false}
              className="min-h-[480px] w-full resize-y rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 font-mono-tabular text-[13px] leading-[1.68] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-focus-border)]"
            />
          )}

          {mode === 'preview' && (
            <div className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-5 py-4">
              {renderPreview()}
            </div>
          )}

          {mode === 'split' && (
            <div className="space-y-4">
              <textarea
                ref={editorRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
                spellCheck={false}
                rows={11}
                className="w-full resize-y rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5 font-mono-tabular text-[12.8px] leading-[1.64] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-focus-border)]"
              />
              <div className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-5 py-4">
                {renderPreview()}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
