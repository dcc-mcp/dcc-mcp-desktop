import { useEffect, useMemo, useState } from 'react';
import { LayersIcon } from '@auroraview/icons/ui';
import {
  History,
  MessageSquarePlus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  AgentProjectSessionTree,
  type AgentProjectSessionItem,
} from '@auroraview/agent-ui/session-tree';
import {
  ExternalSourceIcon,
  externalSourceLabel,
  normalizeExternalSourceId,
} from '../../../components/ExternalSourceIcon';
import { formatRelativeIso } from '../../../api/assayClient';
import { supportsNativeResumeProvider } from '../../../api/externalSessionsClient';
import {
  resolveExternalRefDraftKey,
  useExternalSessionsStore,
} from '../../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { resolveExternalProjectName } from '../../../lib/externalSessionProject';
import type { LiveExternalSource } from '../../../types/externalSessions';
import { ExternalSessionLiveView } from '../ExternalSessionLiveView';

const PROVIDER_ORDER: LiveExternalSource[] = [
  'codex',
  'claude-code',
  'antigravity',
  'codebuddy',
  'workbuddy',
  'openmausbot',
  'grok-bot',
  'dsh',
];

function formatCompactSessionTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const now = new Date();
  const d = new Date(ts);
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * Dedicated Settings tab for browsing, searching, and bidirectionally resuming
 * federated cross-app conversations (Codex / Claude Code / Antigravity / CodeBuddy / WorkBuddy),
 * keeping the main conversation sidebar clean and focused on `@` references.
 */
export function ExternalSessionsSettingsPage() {
  const {
    sessions,
    counts,
    loading,
    sourceFilter,
    activeSession,
    setSourceFilter,
    refreshSessions,
    openExternalSession,
    closeExternalSession,
    attachExternalRef,
  } = useExternalSessionsStore();
  const { setRailView, showToast } = useWorkbenchStore();

  const [query, setQuery] = useState('');

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  const providerIds = useMemo(() => {
    const present = new Set(sessions.map((s) => normalizeExternalSourceId(s.source)));
    const ordered = PROVIDER_ORDER.filter((id) => present.has(id));
    if (ordered.length > 0) return ordered;
    return ['codex', 'claude-code', 'antigravity', 'codebuddy', 'workbuddy'] as LiveExternalSource[];
  }, [sessions]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((s) => {
      if (sourceFilter !== 'all') {
        if (normalizeExternalSourceId(s.source) !== normalizeExternalSourceId(sourceFilter)) {
          return false;
        }
      }
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        (s.space_name || '').toLowerCase().includes(q) ||
        (s.git_branch || '').toLowerCase().includes(q) ||
        externalSourceLabel(s.source).toLowerCase().includes(q)
      );
    });
  }, [sessions, sourceFilter, query]);

  const sessionById = useMemo(() => {
    const map = new Map<string, (typeof filtered)[number]>();
    for (const s of filtered) map.set(s.id, s);
    return map;
  }, [filtered]);

  const treeItems = useMemo<AgentProjectSessionItem[]>(
    () =>
      filtered.slice(0, 80).map((sess) => {
        const branch = sess.git_branch || undefined;
        return {
          id: sess.id,
          externalId: sess.external_id,
          title: sess.title,
          provider: normalizeExternalSourceId(sess.source),
          projectDir: sess.project_dir,
          projectName: resolveExternalProjectName(sess.space_name, sess.project_dir),
          branch,
          parentId: sess.parent_session_id,
          agentNickname: sess.agent_nickname,
          agentRole: sess.agent_role,
          isSubagent: Boolean(sess.is_subagent),
          updatedAt: sess.updated_at,
          updatedEpoch: sess.updated_epoch,
          updatedLabel: formatCompactSessionTime(sess.updated_at),
          messageCount: sess.message_count,
          isMainBranch: branch === 'main' || branch === 'master',
        };
      }),
    [filtered],
  );

  return (
    <div
      data-testid="settings-external-sessions-page"
      className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--dcc-canvas)]"
    >
      {/* Left Column: Provider Filters, Search & Orca Project Session Tree */}
      <aside className="flex w-[304px] shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-pane)] select-none">
        <div className="space-y-2.5 border-b border-[var(--dcc-divider)] px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
                跨端会话
              </span>
              <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                {filtered.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void refreshSessions()}
              title="刷新本机跨端会话"
              aria-label="刷新跨端会话"
              className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>

          <div className="flex h-[30px] min-w-0 items-center gap-2 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-2.5 focus-within:border-[var(--dcc-border-strong)]">
            <Search
              size={12.5}
              className="pointer-events-none shrink-0 text-[var(--dcc-muted)]"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题、项目或分支…"
              data-testid="settings-ext-search"
              className="h-full min-w-0 flex-1 bg-transparent pr-1 text-[12px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清除搜索"
                className="grid h-7 w-7 shrink-0 place-items-center whitespace-nowrap rounded-[6px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
              >
                <X size={12} />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="settings-ext-filter-all"
              title={`全部来源 (${sessions.length})`}
              onClick={() => setSourceFilter('all')}
              className={`grid h-[26px] w-[26px] place-items-center rounded-[7px] transition-colors ${
                sourceFilter === 'all'
                  ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)] ring-1 ring-[var(--dcc-border-strong)]'
                  : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <LayersIcon decorative size={13} />
            </button>

            {providerIds.map((src) => {
              const active = sourceFilter === src;
              const cnt = counts[src] ?? 0;
              return (
                <button
                  key={src}
                  type="button"
                  data-testid={`settings-ext-filter-${src}`}
                  title={`${externalSourceLabel(src)} (${cnt}) · ${
                    supportsNativeResumeProvider(src) ? '支持原线续聊' : '只读引用/分叉'
                  }`}
                  onClick={() => setSourceFilter(active ? 'all' : src)}
                  className={`relative grid h-[26px] w-[26px] place-items-center rounded-[7px] transition-colors ${
                    active
                      ? 'bg-[var(--dcc-active)] ring-1 ring-[var(--dcc-border-strong)]'
                      : 'opacity-75 hover:bg-[var(--dcc-hover)] hover:opacity-100'
                  }`}
                >
                  <ExternalSourceIcon source={src} size={14} />
                  {cnt > 0 && (
                    <span className="pointer-events-none absolute -bottom-0.5 -right-0.5 min-w-[12px] rounded-full bg-[var(--dcc-canvas)] px-[2px] text-center font-mono-tabular text-[8.5px] leading-[12px] text-[var(--dcc-secondary)]">
                      {cnt > 99 ? '99' : cnt}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <p className="text-[11px] leading-[1.45] text-[var(--dcc-muted)]">
            Codex 与 Claude Code 支持原线续聊；CodeBuddy、WorkBuddy、Antigravity 与 OpenMausBot 为只读引用/分叉。主对话输入 <span className="font-mono-tabular text-[var(--dcc-secondary)]">@</span> 即可只读引用。
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {filtered.length === 0 ? (
            <div className="px-3 py-8 text-center text-[12px] text-[var(--dcc-muted)]">
              {loading ? '正在扫描本机跨端会话…' : '暂无匹配的跨端会话'}
            </div>
          ) : (
            <AgentProjectSessionTree
              items={treeItems}
              activeId={activeSession?.id ?? null}
              initialExpandedProjects={6}
              initialVisibleChildren={8}
              renderProviderIcon={(provider, sz) => (
                <ExternalSourceIcon source={provider} size={sz ?? 13.5} />
              )}
              onSelectSession={(item) => {
                const sess = sessionById.get(item.id);
                if (sess) {
                  void openExternalSession(sess);
                }
              }}
              renderRowActions={(item) => {
                const sess = sessionById.get(item.id);
                if (!sess) return null;
                return (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const draftKey = resolveExternalRefDraftKey(
                        useWorkbenchStore.getState().activeThreadId,
                      );
                      void attachExternalRef(sess, draftKey);
                      closeExternalSession();
                      setRailView('home');
                      showToast(
                        `已引用 @${externalSourceLabel(sess.source)}：${sess.title.slice(0, 22)}`,
                      );
                    }}
                    title="压缩为 @ 上下文引用到主对话"
                    aria-label="引用到主对话"
                    className="grid h-5 w-5 shrink-0 place-items-center rounded font-mono-tabular text-[11px] font-semibold text-[var(--dcc-muted)] hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)]"
                  >
                    @
                  </button>
                );
              }}
            />
          )}
        </div>
      </aside>

      {/* Right Column: Full Live Transcript & Bidirectional Resume Composer */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {activeSession ? (
          <ExternalSessionLiveView embeddedInSettings />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
            <div className="mb-3 grid h-11 w-11 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]">
              <History size={20} />
            </div>
            <h2 className="text-[15px] font-semibold text-[var(--dcc-text)]">
              选择一个跨端会话继续对话
            </h2>
            <p className="mt-1.5 max-w-[400px] text-[13px] leading-[1.6] text-[var(--dcc-muted)]">
              Codex 与 Claude Code 支持原线续聊；CodeBuddy、WorkBuddy、Antigravity 与 OpenMausBot 支持只读查看、@ 引用及跨端分叉（Fork）。
            </p>
            {filtered[0] && (
              <button
                type="button"
                data-testid="settings-ext-open-latest"
                onClick={() => void openExternalSession(filtered[0]!)}
                className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-hover)]"
              >
                <MessageSquarePlus size={13} />
                <span className="max-w-[240px] truncate">
                  打开最近会话：{filtered[0].title}
                </span>
                <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                  · {formatRelativeIso(filtered[0].updated_at)}
                </span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
