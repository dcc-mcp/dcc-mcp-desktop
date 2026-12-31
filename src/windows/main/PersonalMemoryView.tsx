import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import './personalMemory.css';
import { DocumentIcon, DownloadsIcon, SaveIcon } from '@auroraview/icons/ui';
import { LayersGlyph } from '../../components/ui/choiceIcons';
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  Clock,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import { getOriginHostOptions } from '../../config/dccCatalog';
import { personalMemoryBudget } from '../../lib/personalMemoryBudget';
import {
  resolveAgentDisplayName,
  useWorkbenchStore,
} from '../../stores/useWorkbenchStore';
import type { ExternalAgentMemoryItem, PersonalEpisodeSummary } from '../../types/workbench';

type MemoryTabId = 'core' | 'topics' | 'rollouts' | 'federation';

const MEMORY_TYPES = [
  { id: 'project', label: 'Project · 项目规范' },
  { id: 'user', label: 'User · 个人偏好' },
  { id: 'feedback', label: 'Feedback · 纠偏经验' },
  { id: 'reference', label: 'Reference · 外部索引' },
] as const;

const ORIGIN_HOSTS = getOriginHostOptions();

export function PersonalMemoryView({ onBack }: { onBack?: () => void } = {}) {
  const workspace = useWorkbenchStore((s) => s.personalMemory?.workspace_path);
  const refresh = useWorkbenchStore((s) => s.refreshPersonalMemory);
  useEffect(() => { void refresh(); }, [refresh]);
  const lead = useWorkbenchStore((s) => s.leadAgentId);
  return <MemoryWorkspace key={JSON.stringify([lead, workspace])} onBack={onBack} />;
}

type DocumentDraft = { text: string; hash: string };

function MemoryWorkspace({ onBack }: { onBack?: () => void }) {
  const { t } = useTranslation();
  const {
    runtimeConfig,
    cuemeshAgents,
    leadAgentId,
    personalMemory,
    externalMemories,
    refreshPersonalMemory,
    compactNowPersonalTimeline,
    importExternalMemory,
    showToast,
  } = useWorkbenchStore();

  const [tab, setTab] = useState<MemoryTabId>('core');
  const [topic, setTopic] = useState<string | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Map<string, DocumentDraft>>(() => new Map());
  const [loaded, setLoaded] = useState<Map<string, DocumentDraft>>(() => new Map());
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const scroller = useRef<HTMLElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const listPosition = useRef(0);
  const positions = useRef(new Map<string, number>());
  const selectedFilePath = tab === 'core' ? 'MEMORY.md' : tab === 'topics' ? topic : tab === 'rollouts' ? log : null;
  const draft = selectedFilePath ? drafts.get(selectedFilePath) : undefined;
  const hasDraft = draft !== undefined;
  const loadedDocument = selectedFilePath ? loaded.get(selectedFilePath) : undefined;
  const current = draft ?? (selectedFilePath === 'MEMORY.md' && personalMemory
    ? { text: personalMemory.memory_md ?? '', hash: personalMemory.hash ?? '' }
    : loadedDocument ?? null);

  // Quick Remember Bar (Claude + OpenMausBot style)
  const [quickFact, setQuickFact] = useState('');
  const [quickSource, setQuickSource] = useState('desktop');

  // New Typed Topic Modal / Form (Claude YAML frontmatter style)
  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [topicSlug, setTopicSlug] = useState('');
  const [topicType, setTopicType] = useState<'project' | 'user' | 'feedback' | 'reference'>('project');
  const [topicDesc, setTopicDesc] = useState('');
  const [topicBody, setTopicBody] = useState('');

  // Instant Recall Search (Antigravity FTS / CJK Recall)
  const [recallQuery, setRecallQuery] = useState('');
  const [recallHits, setRecallHits] = useState<string[] | null>(null);
  const [searching, setSearching] = useState(false);

  // External Federation Provider Filter (`all` | `claude` | `codex` | `antigravity`)
  const [extFilter, setExtFilter] = useState<'all' | 'claude' | 'codex' | 'antigravity'>('all');

  const refreshDocuments = async (update = refreshPersonalMemory) => {
    try {
      await update();
    } finally {
      setLoaded(new Map());
      setAttempt((previous) => previous + 1);
    }
  };

  useEffect(() => {
    setLoadFailed(false);
    if (!selectedFilePath || selectedFilePath === 'MEMORY.md' || hasDraft || loadedDocument) return;
    let active = true;
    void cuemeshClient.readPersonalMemoryFile(selectedFilePath).then((result) => {
      if (!active) return;
      if (result.path !== selectedFilePath) {
        setLoadFailed(true);
        return;
      }
      setLoaded((previous) => new Map(previous).set(selectedFilePath, { text: result.content, hash: result.hash }));
    }).catch(() => {
      if (active) setLoadFailed(true);
    });
    return () => { active = false; };
  }, [selectedFilePath, hasDraft, attempt, loadedDocument]);

  const loadedPath = current ? selectedFilePath : null;
  useLayoutEffect(() => {
    if (!loadedPath || !editor.current) return;
    editor.current.scrollTop = positions.current.get(loadedPath) ?? 0;
    if (loadedPath !== 'MEMORY.md' && opener.current) {
      editor.current.focus({ preventScroll: true });
      editor.current.scrollIntoView({ block: 'nearest' });
    }
  }, [loadedPath]);

  const openDocument = (button: HTMLButtonElement, path: string) => {
    opener.current = button;
    listPosition.current = scroller.current?.scrollTop ?? 0;
    if (tab === 'topics') setTopic(path);
    else setLog(path);
  };

  const returnToList = () => {
    if (tab === 'topics') setTopic(null);
    else setLog(null);
    const button = opener.current;
    opener.current = null;
    requestAnimationFrame(() => {
      if (scroller.current) scroller.current.scrollTop = listPosition.current;
      button?.focus({ preventScroll: true });
    });
  };

  const handleSaveEditor = async () => {
    if (!selectedFilePath || !draft || saving) return;
    setSaving(true);
    try {
      const res = await cuemeshClient.writePersonalMemoryFile({
        path: selectedFilePath, content: draft.text, expectedHash: draft.hash || undefined,
      });
      if (!res.ok || res.path !== selectedFilePath) throw new Error(t('memoryPage.saveFailed'));
      setLoaded((previous) => new Map(previous).set(selectedFilePath, { text: draft.text, hash: res.hash }));
      if (selectedFilePath === 'MEMORY.md') {
        useWorkbenchStore.setState((state) => state.personalMemory?.workspace_path === personalMemory?.workspace_path
          && state.leadAgentId === leadAgentId && state.personalMemory
          ? {
            personalMemory: { ...state.personalMemory, memory_md: draft.text, hash: res.hash, gauge: res.gauge },
            personalMemoryGauge: res.gauge,
          }
          : {});
      }
      await refreshPersonalMemory();
      setDrafts((previous) => {
        const next = new Map(previous);
        const pending = next.get(selectedFilePath);
        if (pending === draft) next.delete(selectedFilePath);
        else if (pending) next.set(selectedFilePath, { ...pending, hash: res.hash });
        return next;
      });
      showToast(t('memoryPage.saved', { path: selectedFilePath }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleQuickRemember = async () => {
    const trimmed = quickFact.trim();
    if (!trimmed) return;
    try {
      await cuemeshClient.updatePersonalMemory({
        action: 'remember',
        content: trimmed,
        source: quickSource,
      });
      setQuickFact('');
      await refreshPersonalMemory();
      showToast('已写入跨端互通核心记忆 (MEMORY.md)');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateTypedTopic = async () => {
    const cleanSlug = topicSlug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!cleanSlug || !topicBody.trim()) return;
    const relPath = `memory/${cleanSlug}.md`;
    const frontmatterMd = [
      '---',
      `name: ${cleanSlug}`,
      `description: "${(topicDesc.trim() || cleanSlug).replace(/"/g, "'")}"`,
      'metadata:',
      '  node_type: memory',
      `  type: ${topicType}`,
      `  originHost: ${quickSource}`,
      `  modified: ${new Date().toISOString()}`,
      '---',
      '',
      topicBody.trim(),
      '',
    ].join('\n');

    try {
      const res = await cuemeshClient.writePersonalMemoryFile({
        path: relPath,
        content: frontmatterMd,
      });
      if (!res.ok || res.path !== relPath) throw new Error(t('memoryPage.saveFailed'));
      setLoaded((previous) => new Map(previous).set(relPath, { text: frontmatterMd, hash: res.hash }));
      setDrafts((previous) => {
        const next = new Map(previous);
        next.delete(relPath);
        return next;
      });
      setAttempt((previous) => previous + 1);
      await cuemeshClient.updatePersonalMemory({
        action: 'remember',
        source: quickSource,
        content: `[${cleanSlug}](${relPath}) — ${topicDesc.trim() || topicBody.trim().slice(0, 80)}`,
      });
      setNewTopicOpen(false);
      setTopicSlug('');
      setTopicDesc('');
      setTopicBody('');
      await refreshPersonalMemory();
      setTab('topics');
      setTopic(relPath);
      showToast(`已创建专题记忆 ${relPath} 并同步至索引`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePromoteRolloutToPhase2 = async (ep: PersonalEpisodeSummary) => {
    try {
      await cuemeshClient.updatePersonalMemory({
        action: 'remember',
        source: 'phase2-consolidation',
        content: `[Phase-2 提炼 · ${ep.id}] ${ep.summary.slice(0, 220)}`,
      });
      await refreshPersonalMemory();
      showToast('已将 Stage-1 分集摘要提炼至 Phase-2 核心记忆');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunRecall = async () => {
    const q = recallQuery.trim();
    if (!q) {
      setRecallHits(null);
      return;
    }
    setSearching(true);
    try {
      const res = await cuemeshClient.recallPersonalMemory(q);
      setRecallHits(Array.isArray(res.results) ? res.results : []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const filteredExternal = useMemo(() => {
    if (extFilter === 'all') return externalMemories;
    return externalMemories.filter((m) => m.provider === extFilter);
  }, [externalMemories, extFilter]);

  const agentDisplayName = resolveAgentDisplayName({
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });
  const gauge = useMemo(
    () => personalMemoryBudget(personalMemory?.gauge, personalMemory?.memory_md),
    [personalMemory?.gauge, personalMemory?.memory_md],
  );
  const pct = gauge?.pct ?? 0;
  const documentEditor = selectedFilePath && (
    <div className="memory-editor min-w-0 self-start rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-card)]">
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-[var(--dcc-divider)] px-3 py-2 text-xs">
        {tab !== 'core' && (
          <button type="button" onClick={returnToList} title={t('memoryPage.backList')}
            aria-label={t('memoryPage.backList')} className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-[var(--dcc-hover)]">
            <ArrowLeft size={15} />
          </button>
        )}
        <DocumentIcon decorative size={14} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate font-mono-tabular" title={selectedFilePath}>{selectedFilePath}</span>
        <button type="button" disabled={!draft || saving} onClick={() => void handleSaveEditor()}
          className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--dcc-ink-btn)] px-3 text-[var(--dcc-ink-btn-fg)] disabled:opacity-50">
          <SaveIcon decorative size={13} />
          {saving ? t('memoryPage.saving') : t('memoryPage.save')}
        </button>
      </div>
      {current ? (
        <textarea key={selectedFilePath} ref={editor} aria-label={selectedFilePath} rows={15}
          value={current.text} onScroll={(event) => positions.current.set(selectedFilePath, event.currentTarget.scrollTop)}
          onChange={(event) => {
            const text = event.currentTarget.value;
            setDrafts((previous) => new Map(previous).set(selectedFilePath, { text, hash: current.hash }));
          }}
          className="block w-full resize-y rounded-b-xl bg-[var(--dcc-canvas)] p-3 font-mono-tabular text-[13px] leading-5 text-[var(--dcc-text)]"
        />
      ) : (
        <div role="status" className="p-3 text-sm text-[var(--dcc-secondary)]">
          {loadFailed || tab === 'core'
            ? <button type="button" onClick={() => tab === 'core' ? void refreshPersonalMemory() : setAttempt((n) => n + 1)}>{t('memoryPage.retry')}</button>
            : t('memoryPage.loading')}
        </div>
      )}
    </div>
  );

  return (
    <main ref={scroller} data-testid="memory-workspace" className="dcc-memory-page dcc-scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
      <div className="memory-content mx-auto max-w-[980px] space-y-4">
        <button type="button" className="inline-flex min-h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-sm hover:bg-[var(--dcc-hover)]"
          onClick={onBack ?? (() => useWorkbenchStore.getState().setRailView('home'))}>
          <ArrowLeft size={14} /> {t(onBack ? 'memoryPage.backSettings' : 'memoryPage.backChat')}
        </button>
        {/* Top Header + 200-Line Budget Gauge */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-[1_1_20rem]">
            <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
              {t('memoryPage.title')}
            </h1>
            <p className="mt-1 text-[13px] text-[var(--dcc-muted)]">
              {t('memoryPage.description', { agent: agentDisplayName })}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshDocuments(compactNowPersonalTimeline)}
              className="inline-flex h-[32px] items-center gap-1.5 rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-3 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <Archive size={13} />
              <span>归档压缩历史</span>
            </button>

            <button
              type="button"
              onClick={() => void refreshDocuments()}
              className="grid h-[32px] w-[32px] place-items-center rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              title="刷新记忆状态"
            >
              <RefreshCw size={13.5} />
            </button>
          </div>
        </div>

        {/* Budget Meter + Recall Search Bar */}
        <div className="memory-pair grid gap-3">
          {/* OpenMausBot / Claude 200-Line Always-Loaded Index Gauge */}
          <div className="rounded-[12px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
              <span className="font-medium text-[var(--dcc-text)]">
                核心记忆预算（MEMORY.md 常驻上下文）
              </span>
              <span className="font-mono-tabular text-[11.5px] text-[var(--dcc-secondary)]">
                {gauge?.label ?? '—'}
              </span>
            </div>
            <div className="mt-2 h-[5px] w-full overflow-hidden rounded-full bg-[var(--dcc-hover)]">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${pct}%`,
                  background:
                    pct >= 90 ? '#ef4444' : pct >= 75 ? '#f59e0b' : 'var(--dcc-text)',
                }}
              />
            </div>
            <div className="mt-1.5 truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {personalMemory?.workspace_path || '未连接个人记忆工作区'} · 超出自动归档至 archive.md
            </div>
          </div>

          {/* Antigravity-inspired Instant Pre-Turn Recall Tester */}
          <div className="rounded-[12px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-3.5">
            <div className="text-[12px] font-medium text-[var(--dcc-text)]">
              跨会话全文检索召回（支持中英文双字词与历史切片）
            </div>
            <div className="mt-2 flex min-w-0 gap-2">
              <div className="relative min-w-0 flex-1">
                <Search
                  size={13}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
                />
                <input
                  aria-label={t('memoryPage.search')}
                  value={recallQuery}
                  onChange={(e) => setRecallQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleRunRecall();
                  }}
                  placeholder="输入关键词测试召回（如：厘米、布料、Blender、FBX）"
                  className="h-[30px] w-full rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] pl-8 pr-2.5 text-[12px] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-border-strong)]"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleRunRecall()}
                disabled={searching}
                className="rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
              >
                召回
              </button>
            </div>
            {Array.isArray(recallHits) && (
              <div className="mt-2 max-h-[110px] space-y-1 overflow-y-auto font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                {recallHits.length === 0 ? (
                  <div className="text-[var(--dcc-muted)]">未命中相关历史记忆片段</div>
                ) : (
                  recallHits.map((hit, idx) => (
                    <div key={idx} className="rounded bg-[var(--dcc-canvas)] px-2 py-1">
                      {hit}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] pb-2.5">
          <div className="memory-tabs flex min-w-0 flex-wrap gap-1.5">
            {(
              [
                { id: 'core', label: '核心索引 (MEMORY.md)', icon: BookOpen },
                {
                  id: 'topics',
                  label: `专题节点 (${personalMemory?.topics?.length ?? 0})`,
                  icon: LayersGlyph,
                },
                {
                  id: 'rollouts',
                  label: `两阶段分集与日志 (${personalMemory?.episodes?.length ?? 0})`,
                  icon: Clock,
                },
                {
                  id: 'federation',
                  label: `本地 Agent 记忆联邦 (${externalMemories.length})`,
                  icon: ArrowUpRight,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] transition-colors ${
                    active
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
                  }`}
                >
                  <Icon size={13.5} />
                  <span className="min-w-0 truncate" title={item.label}>{item.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setNewTopicOpen((v) => !v)}
            className="inline-flex h-[28px] items-center gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
          >
            <Plus size={12.5} />
            <span>新建专题记忆</span>
          </button>
        </div>

        {/* Create Typed Topic Drawer (Claude Frontmatter Schema) */}
        {newTopicOpen && (
          <div className="space-y-3 rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-4">
            <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
              新建结构化专题记忆（Claude Frontmatter 规范 · 自动挂入 MEMORY.md 索引）
            </div>
            <div className="memory-form grid gap-2.5">
              <input
                aria-label="专题文件名"
                value={topicSlug}
                onChange={(e) => setTopicSlug(e.target.value)}
                placeholder="文件名标识 (如 maya-cloth-spec)"
                className="h-[32px] rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[12px] outline-none"
              />
              <select
                aria-label="专题类型"
                value={topicType}
                onChange={(e) =>
                  setTopicType(e.target.value as 'project' | 'user' | 'feedback' | 'reference')
                }
                className="h-[32px] rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] outline-none"
              >
                {MEMORY_TYPES.map((mt) => (
                  <option key={mt.id} value={mt.id}>
                    {mt.label}
                  </option>
                ))}
              </select>
              <input
                aria-label="专题摘要"
                value={topicDesc}
                onChange={(e) => setTopicDesc(e.target.value)}
                placeholder="一句话检索摘要 (用于按需召回)"
                className="h-[32px] rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] outline-none"
              />
            </div>
            <textarea
              rows={4}
              aria-label="专题正文"
              value={topicBody}
              onChange={(e) => setTopicBody(e.target.value)}
              placeholder="输入详细规范、路径约定或排查经验（支持 [[other-topic]] 双向引用）…"
              className="w-full rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-2.5 font-mono-tabular text-[12.5px] outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewTopicOpen(false)}
                className="rounded-full px-3 py-1 text-[12px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleCreateTypedTopic()}
                className="rounded-full bg-[var(--dcc-ink-btn)] px-3.5 py-1 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)]"
              >
                保存并写入索引
              </button>
            </div>
          </div>
        )}

        {/* TAB 1: Core MEMORY.md Index + Quick Remember */}
        {tab === 'core' && (
          <div className="space-y-4">
            {/* Quick Cross-Host Fact Input */}
            <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-2.5">
              <select
                aria-label="记忆来源"
                value={quickSource}
                onChange={(e) => setQuickSource(e.target.value)}
                className="h-[32px] rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] text-[var(--dcc-secondary)] outline-none"
              >
                {ORIGIN_HOSTS.map((h) => (
                  <option key={h.id} value={h.id}>
                    来源: {h.label}
                  </option>
                ))}
              </select>

              <input
                aria-label="快速写入记忆"
                value={quickFact}
                onChange={(e) => setQuickFact(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleQuickRemember();
                }}
                placeholder="快速写入跨端记忆（例如：本项目角色布料统一使用厘米单位，FBX 默认烘焙 1-48 帧）"
                className="h-[32px] min-w-0 flex-[1_1_14rem] rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-3 text-[12.5px] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-border-strong)]"
              />

              <button
                type="button"
                onClick={() => void handleQuickRemember()}
                className="inline-flex h-[32px] items-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
              >
                <Plus size={13} />
                <span>记住</span>
              </button>
            </div>

            {/* Live Markdown Editor with Optimistic Hash Lock */}
            {documentEditor}
          </div>
        )}

        {/* TAB 2: Claude-style Typed Topic Nodes (`memory/<topic>.md`) */}
        {tab === 'topics' && (
          <div className="memory-topics grid gap-3" data-detail={Boolean(topic)}>
            <div className="memory-topic-list dcc-scroll-thin min-w-0 space-y-1.5 overflow-y-auto">
              {(personalMemory?.topics ?? []).length === 0 ? (
                <div className="rounded-[12px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-4 text-[12.5px] text-[var(--dcc-muted)]">
                  暂无独立专题节点。点击右上角「新建专题记忆」或从「本地 Agent 记忆联邦」一键导入。
                </div>
              ) : (
                (personalMemory?.topics ?? []).map((tp) => {
                  const active = selectedFilePath === tp.path;
                  return (
                    <div
                      key={tp.path}
                      className={`flex items-start justify-between gap-2 rounded-[10px] border p-3 transition-colors ${
                        active
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-card)]'
                          : 'border-[var(--dcc-divider)] bg-transparent hover:bg-[var(--dcc-hover)]'
                      }`}
                    >
                      <button
                        type="button"
                        title={tp.title || tp.name}
                        aria-pressed={active}
                        onClick={(event) => openDocument(event.currentTarget, tp.path)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate text-[13px] font-semibold text-[var(--dcc-text)]">
                          {tp.title || tp.name}
                        </div>
                        <div className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--dcc-muted)]">
                          {tp.description || tp.path}
                        </div>
                        <div className="mt-1 font-mono-tabular text-[10.5px] text-[var(--dcc-subtle)]">
                          {tp.path} · {tp.bytes} B
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await cuemeshClient.deletePersonalMemoryFile(tp.path);
                            setDrafts((prev) => {
                              const next = new Map(prev);
                              next.delete(tp.path);
                              return next;
                            });
                            setLoaded((previous) => {
                              const next = new Map(previous);
                              next.delete(tp.path);
                              return next;
                            });
                            positions.current.delete(tp.path);
                            setTopic((path) => path === tp.path ? null : path);
                            await refreshPersonalMemory();
                          } catch (error) {
                            showToast(error instanceof Error ? error.message : String(error));
                          }
                        }}
                        title="删除专题文件"
                        className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[#ef4444]"
                      >
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {documentEditor || <p className="memory-pick text-sm text-[var(--dcc-muted)]">{t('memoryPage.select')}</p>}
          </div>
        )}

        {/* TAB 3: Codex v2 Two-Stage Episode Rollouts + Daily Diary Logs */}
        {tab === 'rollouts' && (
          <div className="memory-archive grid gap-3" data-detail={Boolean(log)}>
            {documentEditor || <div className="space-y-3">
              <div className="text-[12.5px] font-semibold text-[var(--dcc-secondary)]">
                Stage-1 自动会话分集摘要（闲置 30 分钟或超出滚动窗口自动生成，可提炼至 Phase-2 常驻记忆）
              </div>
              {(personalMemory?.episodes ?? []).length === 0 ? (
                <div className="rounded-[12px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-4 text-[12.5px] text-[var(--dcc-muted)]">
                  当前对话仍在高速滚动窗口内（&lt;= 18 条消息）。长对话或点击右上角「归档压缩历史」后将在此生成分集摘要。
                </div>
              ) : (
                (personalMemory?.episodes ?? []).map((ep) => (
                  <div
                    key={ep.id}
                    className="space-y-2 rounded-[12px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-3.5"
                  >
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2 font-mono-tabular text-[11.5px] text-[var(--dcc-secondary)]">
                        <span className="rounded bg-[var(--dcc-hover)] px-1.5 py-0.5">
                          {ep.reason}
                        </span>
                        <span>
                          seq #{ep.start_seq}..#{ep.end_seq}
                        </span>
                        <span className="text-[var(--dcc-muted)]">{ep.created_at.slice(0, 16)}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handlePromoteRolloutToPhase2(ep)}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
                      >
                        <Check size={11.5} />
                        <span>提炼至 Phase-2</span>
                      </button>
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-[var(--dcc-text)]">
                      {ep.summary}
                    </p>
                  </div>
                ))
              )}
            </div>}

            <div className="memory-log-list space-y-2">
              <div className="text-[12.5px] font-semibold text-[var(--dcc-secondary)]">
                每日对话流水日志 (`memory/log/`)
              </div>
              {(personalMemory?.logs ?? []).length === 0 ? (
                <div className="rounded-[12px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-3.5 text-[12px] text-[var(--dcc-muted)]">
                  暂无当日流水记录
                </div>
              ) : (
                (personalMemory?.logs ?? []).map((logPath) => (
                  <button
                    key={logPath}
                    type="button"
                    onClick={(event) => openDocument(event.currentTarget, logPath)}
                    className="flex w-full items-center justify-between rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-3 py-2 text-left font-mono-tabular text-[12px] text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                  >
                    <span>{logPath.replace('memory/log/', '')}</span>
                    <ArrowUpRight size={13} className="text-[var(--dcc-muted)]" />
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB 4: Real Local Agent Memory Federation (Codex + Claude + Antigravity on this machine) */}
        {tab === 'federation' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12.5px] text-[var(--dcc-muted)]">
                已自动扫描本机安装的 Claude (`~/.claude/projects/*/memory`)、Codex (`~/.codex/memories_v2_1.sqlite`) 与 Antigravity 历史记忆，可一键同步至 {agentDisplayName} 跨 DCC 记忆库。
              </p>
              <div className="flex min-w-0 flex-wrap gap-1">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'claude', label: 'Claude Memory' },
                    { id: 'codex', label: 'Codex v2 Rollouts' },
                    { id: 'antigravity', label: 'Antigravity' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setExtFilter(f.id)}
                    className={`rounded-full px-2.5 py-1 text-[11.5px] ${
                      extFilter === f.id
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="memory-pair grid gap-3">
              {filteredExternal.map((item: ExternalAgentMemoryItem) => {
                const alreadySynced = (personalMemory?.topics ?? []).some(
                  (t) => t.name.toLowerCase() === item.slug.toLowerCase(),
                );
                return (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-3 rounded-[12px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-4"
                  >
                    <div className="space-y-1.5">
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                          <span className="rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 uppercase">
                            {item.provider}
                          </span>
                          <span>·</span>
                          <span>{item.memoryType}</span>
                          {/blender|maya|houdini|unreal/i.test(
                            `${item.slug} ${item.title} ${item.projectLabel}`,
                          ) && (
                            <DccBrandLogo
                              dccApp={
                                /blender/i.test(item.slug + item.title)
                                  ? 'blender'
                                  : /houdini/i.test(item.slug + item.title)
                                    ? 'houdini'
                                    : /unreal/i.test(item.slug + item.title)
                                      ? 'unreal'
                                      : 'maya'
                              }
                              size={12}
                            />
                          )}
                        </div>
                        <span className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                          {item.projectLabel}
                        </span>
                      </div>

                      <div className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                        {item.title}
                      </div>

                      <p className="line-clamp-3 text-[12px] leading-relaxed text-[var(--dcc-secondary)]">
                        {item.description || item.preview}
                      </p>
                    </div>

                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--dcc-divider)] pt-2.5 text-[11.5px]">
                      <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                        {String(item.updatedAt || '').slice(0, 10)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void refreshDocuments(() => importExternalMemory(item))}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2.5 py-1 font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
                      >
                        {alreadySynced ? <Check size={12} /> : <DownloadsIcon decorative size={12} />}
                        <span>{alreadySynced ? '已同步 (点击更新)' : '同步到互通记忆'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
