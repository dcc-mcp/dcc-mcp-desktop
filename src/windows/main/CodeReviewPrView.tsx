import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatIcon, TimelineBranchIcon } from '@auroraview/icons/ui';
import {
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Clapperboard,
  Copy,
  ExternalLink,
  FileCode2,
  GitMerge,
  GitPullRequest,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { fetchLivePrStatuses, formatRelativeIso } from '../../api/assayClient';
import { mergeGitHubPr, submitGitHubPrReview } from '../../api/ecosystemClient';
import { openExternalUrl } from '../../api/workbenchCommands';
import { PrStatusIcon, PrStatusPill } from '../../components/assay/PrStatusPill';
import { RichMarkdown } from '../../components/RichMarkdown';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';
import { GitHubConnectionCard } from './integrations/GitHubConnectionCard';
import {
  loadPrActionHooks,
  renderPrHookPrompt,
  subscribePrActionHooks,
} from '../../lib/prActionHooks';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type {
  AssayPrState,
  LivePrItem,
  LivePrStatusResponse,
  PrActionHookConfig,
} from '../../types/assay';

const PENDING_SETTINGS_TAB_KEY = 'dcc.settings.pendingTab';

export function requestOpenSettingsTab(tabId: string): void {
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(PENDING_SETTINGS_TAB_KEY, tabId);
    } catch {
      // Ignore storage errors
    }
  }
}

export function consumePendingSettingsTab(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY);
    if (val) window.sessionStorage.removeItem(PENDING_SETTINGS_TAB_KEY);
    return val;
  } catch {
    return null;
  }
}

export function CodeReviewPrView() {
  const { setRailView, setComposerText, openBrowserTab, showToast } = useWorkbenchStore();

  const [prResponse, setPrResponse] = useState<LivePrStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPrId, setSelectedPrId] = useState<string | null>(null);
  const [centerTab, setCenterTab] = useState<'summary' | 'changes'>('summary');
  const [dismissedBannerByPr, setDismissedBannerByPr] = useState<Record<string, boolean>>({});
  const [showAllChecks, setShowAllChecks] = useState(false);
  const [reviewMenuOpen, setReviewMenuOpen] = useState(false);
  const reviewMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const [mergeMenuOpen, setMergeMenuOpen] = useState(false);
  const mergeMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const [askDraft, setAskDraft] = useState('');
  const [githubSetupOpen, setGithubSetupOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reviewDraftsByPr, setReviewDraftsByPr] = useState<
    Record<
      string,
      {
        open: boolean;
        event: 'APPROVE' | 'COMMENT' | 'REQUEST_CHANGES';
        body: string;
      }
    >
  >({});
  const [submittingReview, setSubmittingReview] = useState(false);
  const [mergingPr, setMergingPr] = useState(false);
  const [confirmMergeMethod, setConfirmMergeMethod] = useState<'squash' | 'merge' | 'rebase' | null>(null);

  // Local UI-only preview overrides so users can preview Codex's green Open -> purple Merged transition safely
  const [simulatedMergedIds, setSimulatedMergedIds] = useState<Record<string, boolean>>({});
  const [recentlyMergedId, setRecentlyMergedId] = useState<string | null>(null);

  const [hooks, setHooks] = useState<PrActionHookConfig[]>(() => loadPrActionHooks());
  useEffect(() => subscribePrActionHooks(setHooks), []);

  const loadPrs = useCallback(async (force = false) => {
    try {
      if (force) setRefreshing(true);
      setLoadError(null);
      const data = await fetchLivePrStatuses({ forceRefresh: force });
      setPrResponse(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'GitHub PR 同步失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadPrs(false);
  }, [loadPrs]);

  const effectivePrs = useMemo<LivePrItem[]>(() => {
    const base = prResponse?.items ?? [];
    return base.map((item) => {
      if (!simulatedMergedIds[item.id]) return item;
      return {
        ...item,
        state: 'merged' as AssayPrState,
        raw_state: 'MERGED',
        merged_at: new Date().toISOString(),
        ci_summary:
          item.checks_total > 0
            ? `${item.checks_passed}/${item.checks_total} passed · merged (preview)`
            : 'Merged to default branch (preview)',
      };
    });
  }, [prResponse, simulatedMergedIds]);

  const filteredPrs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return effectivePrs;
    return effectivePrs.filter(
      (pr) =>
        pr.title.toLowerCase().includes(q) ||
        pr.repo.toLowerCase().includes(q) ||
        String(pr.number).includes(q) ||
        pr.url.toLowerCase().includes(q) ||
        pr.head_ref.toLowerCase().includes(q),
    );
  }, [effectivePrs, searchQuery]);

  const openPrs = useMemo(
    () => filteredPrs.filter((p) => p.raw_state === 'OPEN' || simulatedMergedIds[p.id]),
    [filteredPrs, simulatedMergedIds],
  );

  const mergedPrs = useMemo(
    () => filteredPrs.filter((p) => p.raw_state === 'MERGED' && !simulatedMergedIds[p.id]),
    [filteredPrs, simulatedMergedIds],
  );

  const selectedPr = useMemo(() => {
    if (selectedPrId) {
      const found = effectivePrs.find((p) => p.id === selectedPrId);
      if (found) return found;
    }
    return openPrs[0] ?? filteredPrs[0] ?? null;
  }, [effectivePrs, openPrs, filteredPrs, selectedPrId]);

  const primaryBannerHooks = useMemo(
    () => hooks.filter((h) => h.enabled && h.slot === 'banner_primary'),
    [hooks],
  );
  const menuHooks = useMemo(
    () => hooks.filter((h) => h.enabled && (h.slot === 'review_menu' || h.slot === 'merge_precheck')),
    [hooks],
  );

  const openHookSettings = () => {
    setReviewMenuOpen(false);
    setMergeMenuOpen(false);
    requestOpenSettingsTab('usage');
    setRailView('settings');
  };

  const dispatchPrHook = (hook: PrActionHookConfig, pr: LivePrItem) => {
    setReviewMenuOpen(false);
    setMergeMenuOpen(false);
    const prompt = renderPrHookPrompt(hook, pr);
    setComposerText(prompt);
    setRailView('home');
    showToast(`已调用「${hook.skillId}」处理 ${pr.repo}#${pr.number}`);
  };

  const handleToggleMergePreview = (pr: LivePrItem) => {
    setMergeMenuOpen(false);
    const isSimulated = Boolean(simulatedMergedIds[pr.id]);
    if (isSimulated) {
      setSimulatedMergedIds((prev) => {
        const next = { ...prev };
        delete next[pr.id];
        return next;
      });
      setRecentlyMergedId(null);
      showToast(`已还原 ${pr.repo}#${pr.number} 为实时已打开（绿）状态`);
    } else {
      setSimulatedMergedIds((prev) => ({ ...prev, [pr.id]: true }));
      setRecentlyMergedId(pr.id);
      showToast(`PR 状态流转预览：${pr.repo}#${pr.number}（已打开 绿 → 已合并 紫）`);
      window.setTimeout(() => {
        setRecentlyMergedId((cur) => (cur === pr.id ? null : cur));
      }, 1500);
    }
  };

  const handleCopyPrUrl = async (pr: LivePrItem) => {
    if (!pr.url) return;
    await navigator.clipboard.writeText(pr.url).catch(() => undefined);
    showToast(`已复制 PR 链接：${pr.repo}#${pr.number}`);
  };

  const activeReviewDraft = selectedPr
    ? reviewDraftsByPr[selectedPr.id] ?? { open: false, event: 'COMMENT' as const, body: '' }
    : { open: false, event: 'COMMENT' as const, body: '' };
  const inlineReviewOpen = activeReviewDraft.open;
  const reviewEvent = activeReviewDraft.event;
  const reviewBody = activeReviewDraft.body;

  const updateSelectedReviewDraft = useCallback(
    (
      prId: string,
      patch: Partial<{
        open: boolean;
        event: 'APPROVE' | 'COMMENT' | 'REQUEST_CHANGES';
        body: string;
      }>,
    ) => {
      setReviewDraftsByPr((prev) => {
        const cur = prev[prId] ?? { open: false, event: 'COMMENT' as const, body: '' };
        return {
          ...prev,
          [prId]: { ...cur, ...patch },
        };
      });
    },
    [],
  );

  const handleSubmitRealReview = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!selectedPr) return;
    const targetPr = selectedPr;
    const draft = reviewDraftsByPr[targetPr.id] ?? {
      open: false,
      event: 'COMMENT' as const,
      body: '',
    };
    setSubmittingReview(true);
    try {
      await submitGitHubPrReview('voxy-lead', {
        repo: targetPr.repo,
        number: targetPr.number,
        event: draft.event,
        body: draft.body.trim(),
      });
      setReviewDraftsByPr((prev) => {
        const next = { ...prev };
        delete next[targetPr.id];
        return next;
      });
      showToast(`已提交 ${draft.event} 审查至 ${targetPr.repo}#${targetPr.number}`);
      await loadPrs(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提交 GitHub 审查失败');
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleRealMerge = async (pr: LivePrItem, method: 'squash' | 'merge' | 'rebase') => {
    setMergingPr(true);
    try {
      await mergeGitHubPr('voxy-lead', {
        repo: pr.repo,
        number: pr.number,
        merge_method: method,
      });
      setMergeMenuOpen(false);
      setConfirmMergeMethod(null);
      setRecentlyMergedId(pr.id);
      showToast(`已在 GitHub 合并 ${pr.repo}#${pr.number} (${method})`);
      await loadPrs(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'GitHub 合并失败');
    } finally {
      setMergingPr(false);
    }
  };

  const isGitHubDisconnected =
    !loading &&
    (prResponse?.connected === false ||
      Boolean(prResponse?.auth_error) ||
      (Boolean(loadError) && effectivePrs.length === 0));

  const handleAskPrQuestion = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!selectedPr) return;
    const q = askDraft.trim() || `请分析 PR ${selectedPr.repo}#${selectedPr.number} 的核心变更与风险。`;
    const full = `针对 PR ${selectedPr.repo}#${selectedPr.number}（${selectedPr.title}，分支 \`${selectedPr.head_ref}\` → \`${selectedPr.base_ref}\`，${selectedPr.url}）：\n${q}`;
    setAskDraft('');
    setComposerText(full);
    setRailView('home');
    showToast(`已携带 ${selectedPr.repo}#${selectedPr.number} 上下文回到对话`);
  };

  const prStateLabelCn = (state: AssayPrState) => {
    if (state === 'merged') return '已合并';
    if (state === 'closed') return '已关闭';
    if (state === 'draft') return '草稿';
    return '已打开';
  };

  const renderPrListItem = (pr: LivePrItem) => {
    const active = selectedPr?.id === pr.id;
    const justMerged = recentlyMergedId === pr.id;
    const iconColor =
      pr.state === 'merged'
        ? 'text-[var(--dcc-pr-merged-fg)]'
        : pr.state === 'open_ready'
          ? 'text-[var(--dcc-pr-ready-fg)]'
          : pr.state === 'ci_failed' || pr.state === 'conflicting'
            ? 'text-[var(--dcc-pr-error-fg)]'
            : pr.state === 'needs_thread_fix'
              ? 'text-[var(--dcc-pr-thread-fg)]'
              : pr.state === 'ci_running'
                ? 'text-[var(--dcc-pr-warn-fg)]'
                : 'text-[var(--dcc-muted)]';

    return (
      <button
        key={pr.id}
        type="button"
        data-testid={`codex-pr-row-${pr.number}`}
        data-pr-id={pr.id}
        data-pr-state={pr.state}
        onClick={() => {
          setSelectedPrId(pr.id);
          setShowAllChecks(false);
          setReviewMenuOpen(false);
          setMergeMenuOpen(false);
          setConfirmMergeMethod(null);
        }}
        className={`group flex w-full items-start gap-2 rounded-[9px] px-2.5 py-2 text-left transition-colors ${
          active
            ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
            : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
        }`}
      >
        <span
          className={`mt-[2.5px] shrink-0 transition-colors duration-500 ${iconColor} ${
            justMerged ? 'dcc-pr-merge-burst rounded-full' : ''
          }`}
        >
          <PrStatusIcon state={pr.state} size={13.5} />
        </span>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="line-clamp-2 text-[12.5px] font-medium leading-[1.35] text-[var(--dcc-text)]">
            {pr.title}
          </div>
          <div className="flex items-center gap-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            <span className="truncate">{pr.repo.split('/')[1] || pr.repo}</span>
            <span>#{pr.number}</span>
            <span>·</span>
            <span className="shrink-0">{formatRelativeIso(pr.merged_at || pr.updated_at)}</span>
          </div>
        </div>
      </button>
    );
  };

  const visibleChecks = selectedPr
    ? showAllChecks
      ? selectedPr.checks
      : selectedPr.checks.slice(0, 6)
    : [];

  return (
    <div
      data-testid="codex-code-review-view"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dcc-canvas)] text-[var(--dcc-text)] md:flex-row"
    >
      {/* Column 1: Codex Code Review PR List Pane */}
      <aside className="flex max-h-[42%] min-h-0 w-full shrink-0 flex-col border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] select-none md:max-h-none md:w-[276px] md:border-r md:border-b-0">
        <div className="flex h-[46px] shrink-0 items-center justify-between px-3.5">
          <h1 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--dcc-text)]">
            代码审查
          </h1>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="codex-pr-open-usage-settings"
              onClick={openHookSettings}
              title="用量统计与快捷动作设置"
              className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <Settings2 size={13.5} />
            </button>
            <button
              type="button"
              data-testid="codex-pr-refresh"
              onClick={() => void loadPrs(true)}
              title="刷新 Pull Requests"
              className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        <div className="space-y-2 px-3 pb-2.5">
          <button
            type="button"
            data-testid="codex-pr-github-connect-pill"
            onClick={() => setGithubSetupOpen((v) => !v)}
            className={`flex w-full items-center justify-between gap-2 rounded-[8px] border px-2.5 py-1.5 text-[11px] transition-colors ${
              isGitHubDisconnected
                ? 'border-[var(--dcc-pr-warn-border)] bg-[var(--dcc-pr-warn-bg)] text-[var(--dcc-text)] hover:opacity-90'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  isGitHubDisconnected ? 'bg-[var(--dcc-pr-warn)]' : 'bg-[var(--dcc-pr-ready)]'
                }`}
              />
              <span className="truncate font-medium">
                {isGitHubDisconnected
                  ? '连接 GitHub 账号与自动化'
                  : prResponse?.login
                    ? `GitHub · @${prResponse.login}`
                    : 'GitHub 已连接'}
              </span>
            </span>
            <span className="shrink-0 text-[10px] text-[var(--dcc-muted)]">
              {githubSetupOpen ? '收起' : isGitHubDisconnected ? '去配置' : '范围/设置'}
            </span>
          </button>

          <div className="flex h-[30px] min-w-0 items-center gap-2 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-2.5 focus-within:border-[var(--dcc-border-strong)]">
            <Search
              size={12.5}
              className="pointer-events-none shrink-0 text-[var(--dcc-muted)]"
            />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索或粘贴 Pull Request 链接"
              data-testid="codex-pr-search"
              className="h-full min-w-0 flex-1 bg-transparent pr-1 text-[11.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="清除搜索" className="grid h-7 w-7 shrink-0 place-items-center whitespace-nowrap rounded-[6px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        <div className="dcc-scroll-thin min-h-0 min-w-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-2 pb-4">
          {loading && effectivePrs.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-[12px] text-[var(--dcc-muted)]">
              <Loader2 size={14} className="animate-spin" />
              <span>同步跨组织 PR 中…</span>
            </div>
          ) : (
            <>
              <section className="space-y-0.5">
                <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-muted)]">
                  <span>我创建的 / 进行中</span>
                  <span className="font-mono-tabular text-[10px]">{openPrs.length}</span>
                </div>
                {openPrs.length > 0 ? (
                  openPrs.map(renderPrListItem)
                ) : (
                  <div className="px-2.5 py-2 text-[11.5px] text-[var(--dcc-muted)]">
                    暂无进行中的 PR
                  </div>
                )}
              </section>

              <section className="space-y-0.5">
                <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-muted)]">
                  <span>近期已合并</span>
                  <span className="font-mono-tabular text-[10px]">{mergedPrs.length}</span>
                </div>
                {mergedPrs.length > 0 ? (
                  mergedPrs.map(renderPrListItem)
                ) : (
                  <div className="px-2.5 py-2 text-[11.5px] text-[var(--dcc-muted)]">
                    暂无已合并记录
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </aside>

      {/* Column 2 + 3: Main PR Workspace */}
      {selectedPr ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Top Codex Action Toolbar */}
          <header className="flex h-[46px] shrink-0 items-center justify-between gap-3 border-b border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-4 select-none">
            {/* Left Tabs: Overview | Changes (+add -del) */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="codex-pr-tab-summary"
                onClick={() => setCenterTab('summary')}
                className={`rounded-[8px] px-2.5 py-1 text-[12.5px] font-medium transition-colors ${
                  centerTab === 'summary'
                    ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                摘要
              </button>
              <button
                type="button"
                data-testid="codex-pr-tab-changes"
                onClick={() => setCenterTab('changes')}
                className={`inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[12.5px] font-medium transition-colors ${
                  centerTab === 'changes'
                    ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <span>更改</span>
                <span className="font-mono-tabular text-[11px] text-[var(--dcc-pr-ready-fg)]">
                  +{selectedPr.additions}
                </span>
                <span className="font-mono-tabular text-[11px] text-[var(--dcc-pr-error-fg)]">
                  -{selectedPr.deletions}
                </span>
              </button>
            </div>

            {/* Right Toolbar Actions: Refresh / Copy / GitHub / Review / Merge */}
            <div className="relative flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void loadPrs(true)}
                title="刷新当前 PR 状态"
                className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
              </button>
              <button
                type="button"
                onClick={() => void handleCopyPrUrl(selectedPr)}
                title="复制 PR 链接"
                className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Copy size={13} />
              </button>
              {selectedPr.url && (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(selectedPr.url)}
                  title="在 GitHub 中打开"
                  className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <ExternalLink size={13} />
                </button>
              )}

              {/* Hookable Review Dropdown */}
              <div className="relative">
                <button
                  ref={reviewMenuBtnRef}
                  type="button"
                  data-testid="codex-pr-review-menu-btn"
                  onClick={() => {
                    setReviewMenuOpen((v) => !v);
                    setMergeMenuOpen(false);
                  }}
                  className="inline-flex h-[28px] items-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)]"
                >
                  <span>审查</span>
                  <ChevronDown size={12} className="text-[var(--dcc-muted)]" />
                </button>

                <AnchoredPopover
                  open={reviewMenuOpen}
                  onClose={() => setReviewMenuOpen(false)}
                  anchorRef={reviewMenuBtnRef}
                  side="bottom"
                  align="end"
                  estimatedWidth={264}
                  estimatedHeight={220}
                  dataTestId="codex-pr-review-menu"
                  className="w-[264px] overflow-y-auto rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[12px]"
                >
                    <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                      PR 快捷动作
                    </div>
                    <button
                      type="button"
                      data-testid="codex-pr-open-inline-review"
                      onClick={() => {
                        setReviewMenuOpen(false);
                        updateSelectedReviewDraft(selectedPr.id, { open: true });
                      }}
                      className="flex w-full items-start justify-between gap-2 rounded-[8px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--dcc-hover)]"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--dcc-text)]">提交真实 GitHub 审查</div>
                        <div className="text-[10px] text-[var(--dcc-muted)]">
                          Approve / Comment / Request Changes
                        </div>
                      </div>
                      <CheckCircle2 size={12.5} className="mt-0.5 shrink-0 text-[var(--dcc-pr-ready-fg)]" />
                    </button>
                    {menuHooks.map((hk) => (
                      <button
                        key={hk.id}
                        type="button"
                        data-testid={`codex-pr-hook-${hk.id}`}
                        onClick={() => dispatchPrHook(hk, selectedPr)}
                        className="flex w-full items-start justify-between gap-2 rounded-[8px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--dcc-hover)]"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-[var(--dcc-text)]">{hk.label}</div>
                          <div className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                            Skill: {hk.skillId}
                          </div>
                        </div>
                        <Sparkles size={12.5} className="mt-0.5 shrink-0 text-[var(--dcc-pr-ready-fg)]" />
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={openHookSettings}
                      className="mt-1 flex w-full items-center gap-1.5 border-t border-[var(--dcc-divider)] px-2.5 pb-1 pt-2 text-[11.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                    >
                      <Settings2 size={12} />
                      <span>管理快捷动作…</span>
                    </button>
                </AnchoredPopover>
              </div>

              {/* Primary Merge / Transition Button (Real GitHub Merge + Safe Confirm) */}
              <div className="relative">
                <button
                  ref={mergeMenuBtnRef}
                  type="button"
                  data-testid="codex-pr-merge-btn"
                  onClick={() => {
                    if (simulatedMergedIds[selectedPr.id]) {
                      handleToggleMergePreview(selectedPr);
                    } else if (selectedPr.raw_state === 'OPEN') {
                      setReviewMenuOpen(false);
                      setConfirmMergeMethod(null);
                      setMergeMenuOpen((v) => !v);
                    }
                  }}
                  title={
                    simulatedMergedIds[selectedPr.id]
                      ? '还原为实时 Open（绿色）状态'
                      : selectedPr.raw_state === 'OPEN'
                        ? '选择合并方式（Squash / Merge / Rebase）或预览状态流转'
                        : '该 PR 已在 GitHub 合并'
                  }
                  className={`inline-flex h-[28px] items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-all duration-500 ${
                    selectedPr.state === 'merged'
                      ? 'border border-[var(--dcc-pr-merged-border)] bg-[var(--dcc-pr-merged-bg)] text-[var(--dcc-pr-merged-fg)]'
                      : 'bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] hover:opacity-90'
                  } ${recentlyMergedId === selectedPr.id ? 'dcc-pr-merge-burst' : ''}`}
                >
                  {selectedPr.state === 'merged' ? (
                    <>
                      <GitMerge size={12.5} />
                      <span>{simulatedMergedIds[selectedPr.id] ? '已合并 · 还原' : '已合并'}</span>
                    </>
                  ) : (
                    <>
                      <span>合并</span>
                      <ChevronDown size={12} />
                    </>
                  )}
                </button>

                <AnchoredPopover
                  open={mergeMenuOpen && selectedPr.raw_state === 'OPEN'}
                  onClose={() => {
                    setMergeMenuOpen(false);
                    setConfirmMergeMethod(null);
                  }}
                  anchorRef={mergeMenuBtnRef}
                  side="bottom"
                  align="end"
                  estimatedWidth={256}
                  estimatedHeight={210}
                  dataTestId="codex-pr-merge-menu"
                  className="w-[256px] rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[12px]"
                >
                  {confirmMergeMethod ? (
                    <div className="space-y-2.5 p-1">
                      <div className="font-semibold text-[var(--dcc-text)]">
                        确认合并 {selectedPr.repo}#{selectedPr.number}？
                      </div>
                      <p className="text-[11px] text-[var(--dcc-muted)]">
                        将通过 CueMesh 调用 GitHub API 以 <code>{confirmMergeMethod}</code> 方式正式合并到{' '}
                        <code>{selectedPr.base_ref || 'main'}</code>。
                      </p>
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmMergeMethod(null)}
                          className="rounded-[7px] border border-[var(--dcc-card-border)] px-2.5 py-1 text-[11.5px] text-[var(--dcc-secondary)]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={mergingPr}
                          onClick={() => void handleRealMerge(selectedPr, confirmMergeMethod)}
                          className="inline-flex items-center gap-1 rounded-[7px] bg-[var(--dcc-ink-btn)] px-3 py-1 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] disabled:opacity-50"
                        >
                          {mergingPr && <Loader2 size={11} className="animate-spin" />}
                          <span>确认合并</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                        GitHub 真实合并
                      </div>
                      {(
                        [
                          { id: 'squash' as const, label: 'Squash and merge（推荐）' },
                          { id: 'merge' as const, label: 'Create a merge commit' },
                          { id: 'rebase' as const, label: 'Rebase and merge' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setConfirmMergeMethod(m.id)}
                          className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-1.5 text-left text-[11.5px] text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                        >
                          <span>{m.label}</span>
                          <GitMerge size={12} className="text-[var(--dcc-muted)]" />
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => handleToggleMergePreview(selectedPr)}
                        className="mt-1 flex w-full items-center gap-1.5 border-t border-[var(--dcc-divider)] px-2.5 pb-1 pt-2 text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                      >
                        <RotateCcw size={11} />
                        <span>仅本地预览合并动效（不提交 GitHub）</span>
                      </button>
                    </div>
                  )}
                </AnchoredPopover>
              </div>
            </div>
          </header>

          {/* Split Body: Center PR Detail + Right Inspector Column */}
          <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            {/* Center Scrollable PR Content + Floating Quick-Ask Bar */}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <div className="flex-1 overflow-y-auto px-6 pb-24 pt-6 sm:px-9">
                <div className="mx-auto max-w-[760px] space-y-5">
                  {/* Inline GitHub Connection & Scope Drawer when user clicked top pill */}
                  {githubSetupOpen && (
                    <GitHubConnectionCard
                      agentId="voxy-lead"
                      compact
                      onConnected={() => {
                        setGithubSetupOpen(false);
                        void loadPrs(true);
                      }}
                      onConfigSaved={() => {
                        setGithubSetupOpen(false);
                        void loadPrs(true);
                      }}
                    />
                  )}

                  {/* Inline Real GitHub Review Composer */}
                  {inlineReviewOpen && (
                    <form
                      onSubmit={(e) => void handleSubmitRealReview(e)}
                      className="space-y-2.5 rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-3.5 text-[12px]"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--dcc-text)]">
                          提交 GitHub 审查 · {selectedPr.repo}#{selectedPr.number}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateSelectedReviewDraft(selectedPr.id, { open: false })}
                          className="text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                        >
                          <X size={13} />
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(
                          [
                            { id: 'APPROVE' as const, label: 'Approve（通过）' },
                            { id: 'COMMENT' as const, label: 'Comment（评论）' },
                            { id: 'REQUEST_CHANGES' as const, label: 'Request Changes（需修改）' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => updateSelectedReviewDraft(selectedPr.id, { event: opt.id })}
                            className={`rounded-[7px] border px-2.5 py-1 text-[11.5px] ${
                              reviewEvent === opt.id
                                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                                : 'border-[var(--dcc-card-border)] text-[var(--dcc-muted)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <textarea
                        rows={3}
                        value={reviewBody}
                        onChange={(e) =>
                          updateSelectedReviewDraft(selectedPr.id, { body: e.target.value })
                        }
                        placeholder={
                          reviewEvent === 'APPROVE'
                            ? '可选：补充通过说明（如 LGTM）…'
                            : '输入代码审查意见…'
                        }
                        required={reviewEvent !== 'APPROVE'}
                        className="w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-2.5 text-[12px] text-[var(--dcc-text)]"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => updateSelectedReviewDraft(selectedPr.id, { open: false })}
                          className="rounded-[7px] border border-[var(--dcc-card-border)] px-3 py-1 text-[11.5px] text-[var(--dcc-secondary)]"
                        >
                          取消
                        </button>
                        <button
                          type="submit"
                          disabled={submittingReview}
                          className="inline-flex items-center gap-1 rounded-[7px] bg-[var(--dcc-ink-btn)] px-3.5 py-1 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] disabled:opacity-50"
                        >
                          {submittingReview && <Loader2 size={11.5} className="animate-spin" />}
                          <span>提交审查</span>
                        </button>
                      </div>
                    </form>
                  )}
                  {/* PR Status Pill + Repo/Number */}
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        data-testid="codex-pr-status-pill"
                        data-pr-state={selectedPr.state}
                        onClick={() => {
                          if (selectedPr.raw_state === 'OPEN' || simulatedMergedIds[selectedPr.id]) {
                            handleToggleMergePreview(selectedPr);
                          }
                        }}
                        title="点击预览绿 Open ↔ 紫 Merged 状态流转"
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-[3px] text-[11.5px] font-medium transition-all duration-500 ${
                          selectedPr.state === 'merged'
                            ? 'border-[var(--dcc-pr-merged-border)] bg-[var(--dcc-pr-merged-bg)] text-[var(--dcc-pr-merged-fg)]'
                            : 'border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]'
                        } ${recentlyMergedId === selectedPr.id ? 'dcc-pr-merge-burst' : ''}`}
                      >
                        <PrStatusIcon state={selectedPr.state} size={12.5} />
                        <span>{prStateLabelCn(selectedPr.state)}</span>
                        <ChevronDown size={11} className="opacity-75" />
                      </button>

                      <span className="font-mono-tabular text-[12px] text-[var(--dcc-muted)]">
                        {selectedPr.repo.split('/')[1] || selectedPr.repo} #{selectedPr.number}
                      </span>

                      {selectedPr.state !== 'open_ready' && selectedPr.state !== 'merged' && (
                        <PrStatusPill
                          state={selectedPr.state}
                          unresolvedThreads={selectedPr.unresolved_threads}
                          compact
                        />
                      )}

                      {simulatedMergedIds[selectedPr.id] && (
                        <button
                          type="button"
                          onClick={() => handleToggleMergePreview(selectedPr)}
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2 py-0.5 text-[10.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                        >
                          <RotateCcw size={10} />
                          <span>状态预览中 · 还原 Open</span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-start gap-2">
                      <h2 className="text-[21px] font-semibold leading-[1.3] tracking-[-0.02em] text-[var(--dcc-text)]">
                        {selectedPr.title}
                      </h2>
                      <button
                        type="button"
                        onClick={() => void handleCopyPrUrl(selectedPr)}
                        title="复制 PR 链接"
                        className="mt-1 shrink-0 rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                      >
                        <Link2 size={14} />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--dcc-muted)]">
                      <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] font-mono-tabular text-[10px] font-semibold text-[var(--dcc-text)]">
                        {selectedPr.author.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="font-medium text-[var(--dcc-secondary)]">
                        {selectedPr.author}
                      </span>
                      <span>{formatRelativeIso(selectedPr.merged_at || selectedPr.updated_at)}</span>
                      <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-card)] px-1.5 py-[1px] font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                        <TimelineBranchIcon decorative size={11} className="text-[var(--dcc-muted)]" />
                        <span>{selectedPr.head_ref}</span>
                        <span className="text-[var(--dcc-muted)]">→</span>
                        <span>{selectedPr.base_ref || 'main'}</span>
                      </span>
                    </div>
                  </div>

                  {/* Codex-style Hookable PR Action Banner (Defaults to Official `stagecut` Skill!) */}
                  {primaryBannerHooks.length > 0 && !dismissedBannerByPr[selectedPr.id] && (
                    <div
                      data-testid="codex-pr-hook-banner"
                      className="space-y-2"
                    >
                      {primaryBannerHooks.map((hook) => (
                        <div
                          key={hook.id}
                          className="relative flex flex-wrap items-center justify-between gap-3 rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3.5"
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-3">
                            <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-[9px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)]">
                              <Clapperboard size={15} />
                            </span>
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[13px] font-semibold text-[var(--dcc-text)]">
                                  {hook.id === 'pr-record-demo'
                                    ? '向审阅者展示变更内容'
                                    : hook.label}
                                </span>
                                <span
                                  data-testid={`hook-skill-badge-${hook.id}`}
                                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] px-2 py-[1px] font-mono-tabular text-[10px] font-medium text-[var(--dcc-pr-ready-fg)]"
                                >
                                  <Sparkles size={9.5} />
                                  <span>{hook.skillId}</span>
                                </span>
                              </div>
                              <p className="text-[12px] leading-[1.45] text-[var(--dcc-muted)]">
                                {hook.description}
                              </p>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-2 pr-4">
                            <button
                              type="button"
                              onClick={openHookSettings}
                              title="配置快捷动作"
                              className="inline-flex h-[32px] items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-muted)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                            >
                              <Settings2 size={12} />
                              <span>设置</span>
                            </button>
                            <button
                              type="button"
                              data-testid={`codex-pr-banner-cta-${hook.id}`}
                              onClick={() => dispatchPrHook(hook, selectedPr)}
                              className="inline-flex h-[32px] items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                            >
                              <span>{hook.label}</span>
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setDismissedBannerByPr((prev) => ({ ...prev, [selectedPr.id]: true }))
                            }
                            aria-label="关闭提示"
                            className="absolute right-2.5 top-2.5 rounded p-0.5 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Center Tab Content: Summary Markdown vs Changed Files */}
                  {centerTab === 'summary' ? (
                    <article
                      data-testid="codex-pr-summary-body"
                      className="space-y-3 text-[13px] leading-[1.68] text-[var(--dcc-secondary)] [&_code]:rounded [&_code]:bg-[var(--dcc-code-pill)] [&_code]:px-1.5 [&_code]:py-[1px] [&_code]:font-mono-tabular [&_code]:text-[11.5px] [&_code]:text-[var(--dcc-text)] [&_h1]:text-[17px] [&_h1]:font-semibold [&_h1]:text-[var(--dcc-text)] [&_h2]:mt-5 [&_h2]:text-[15.5px] [&_h2]:font-semibold [&_h2]:text-[var(--dcc-text)] [&_h3]:mt-4 [&_h3]:text-[14px] [&_h3]:font-semibold [&_h3]:text-[var(--dcc-text)] [&_li]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-[10px] [&_pre]:border [&_pre]:border-[var(--dcc-divider)] [&_pre]:bg-[var(--dcc-code-block)] [&_pre]:p-3 [&_strong]:font-semibold [&_strong]:text-[var(--dcc-text)] [&_ul]:list-disc [&_ul]:pl-5"
                    >
                      {selectedPr.body?.trim() ? (
                        <RichMarkdown
                          content={selectedPr.body}
                          onOpenWebLink={(url, label) => {
                            openBrowserTab(url, label);
                            setRailView('home');
                          }}
                        />
                      ) : (
                        <div className="rounded-[12px] border border-dashed border-[var(--dcc-divider)] p-5 text-center text-[12px] text-[var(--dcc-muted)]">
                          此 Pull Request 暂无详细摘要正文。
                        </div>
                      )}
                    </article>
                  ) : (
                    <section
                      data-testid="codex-pr-changes-list"
                      className="space-y-2"
                    >
                      <div className="flex items-center justify-between text-[12px] text-[var(--dcc-muted)]">
                        <span>
                          已变更 {selectedPr.changed_files || selectedPr.files.length} 个文件
                        </span>
                        <span className="font-mono-tabular">
                          <span className="text-[var(--dcc-pr-ready-fg)]">+{selectedPr.additions}</span>{' '}
                          <span className="text-[var(--dcc-pr-error-fg)]">-{selectedPr.deletions}</span>
                        </span>
                      </div>
                      {selectedPr.files.length > 0 ? (
                        <div className="divide-y divide-[var(--dcc-divider)] overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
                          {selectedPr.files.map((f) => (
                            <div
                              key={f.path}
                              className="flex items-center justify-between gap-3 px-3.5 py-2.5 font-mono-tabular text-[12px]"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <FileCode2 size={13.5} className="shrink-0 text-[var(--dcc-muted)]" />
                                <span className="truncate text-[var(--dcc-text)]">{f.path}</span>
                              </div>
                              <div className="flex shrink-0 items-center gap-2 text-[11px]">
                                <span className="rounded bg-[var(--dcc-canvas)] px-1.5 py-[1px] text-[10px] text-[var(--dcc-muted)]">
                                  {f.change_type}
                                </span>
                                <span className="text-[var(--dcc-pr-ready-fg)]">+{f.additions}</span>
                                <span className="text-[var(--dcc-pr-error-fg)]">-{f.deletions}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-[12px] border border-dashed border-[var(--dcc-divider)] p-5 text-center text-[12px] text-[var(--dcc-muted)]">
                          暂无文件 diff 列表，请点击右上角在 GitHub 中查看完整更改。
                        </div>
                      )}
                    </section>
                  )}
                </div>
              </div>

              {/* Floating Bottom Quick-Ask Composer (matches Codex App bottom pill) */}
              <form
                onSubmit={handleAskPrQuestion}
                className="pointer-events-none absolute bottom-4 left-0 right-0 flex justify-center px-6"
              >
                <div
                  className="pointer-events-auto flex w-full max-w-[460px] items-center gap-2 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] px-3 py-1.5"
                  style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
                >
                  <Plus size={14} className="shrink-0 text-[var(--dcc-muted)]" />
                  <input
                    value={askDraft}
                    onChange={(e) => setAskDraft(e.target.value)}
                    placeholder="就此拉取请求提问…"
                    data-testid="codex-pr-quick-ask"
                    className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    aria-label="发送提问"
                    className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                  >
                    <ArrowUp size={13} />
                  </button>
                </div>
              </form>
            </div>

            {/* Column 3: Codex Right Inspector Sidebar (Reviewers / Checks / Preview) */}
            <aside
              data-testid="codex-pr-right-inspector"
              className="hidden w-[252px] shrink-0 flex-col gap-5 overflow-y-auto border-l border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-4 py-5 xl:flex"
            >
              {/* Reviewers */}
              <section className="space-y-2">
                <div className="flex items-center justify-between text-[12px] font-semibold text-[var(--dcc-text)]">
                  <span>审阅者</span>
                  <Users size={13} className="text-[var(--dcc-muted)]" />
                </div>
                {selectedPr.reviewers.length > 0 ? (
                  <div className="space-y-1.5">
                    {selectedPr.reviewers.map((r) => (
                      <div
                        key={r.login}
                        className="flex items-center justify-between gap-2 text-[12px]"
                      >
                        <span className="flex min-w-0 items-center gap-1.5 text-[var(--dcc-secondary)]">
                          <UserCheck size={12.5} className="shrink-0 text-[var(--dcc-muted)]" />
                          <span className="truncate">{r.login}</span>
                        </span>
                        <span
                          className={`shrink-0 font-mono-tabular text-[10px] ${
                            r.state === 'APPROVED'
                              ? 'text-[var(--dcc-pr-ready-fg)]'
                              : r.state === 'CHANGES_REQUESTED'
                                ? 'text-[var(--dcc-pr-error-fg)]'
                                : 'text-[var(--dcc-muted)]'
                          }`}
                        >
                          {r.state}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11.5px] text-[var(--dcc-muted)]">暂无指定审阅者</div>
                )}
              </section>

              {/* Checks */}
              <section className="space-y-2 border-t border-[var(--dcc-divider)] pt-4">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-semibold text-[var(--dcc-text)]">检查</span>
                  <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                    {selectedPr.checks_passed}/{selectedPr.checks_total}
                  </span>
                </div>

                {visibleChecks.length > 0 ? (
                  <div className="space-y-1.5">
                    {visibleChecks.map((chk, idx) => (
                      <button
                        key={`${chk.name}-${idx}`}
                        type="button"
                        onClick={() => chk.details_url && void openExternalUrl(chk.details_url)}
                        className="flex w-full items-center gap-2 rounded-[6px] py-0.5 text-left text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                      >
                        {chk.bucket === 'passed' ? (
                          <CheckCircle2
                            size={12.5}
                            className="shrink-0 text-[var(--dcc-pr-ready-fg)]"
                          />
                        ) : chk.bucket === 'failed' ? (
                          <XCircle
                            size={12.5}
                            className="shrink-0 text-[var(--dcc-pr-error-fg)]"
                          />
                        ) : (
                          <Circle
                            size={11}
                            className="shrink-0 animate-pulse fill-[var(--dcc-pr-warn)] text-[var(--dcc-pr-warn)]"
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate">{chk.name}</span>
                      </button>
                    ))}
                    {selectedPr.checks.length > 6 && (
                      <button
                        type="button"
                        onClick={() => setShowAllChecks((v) => !v)}
                        className="pt-0.5 text-[11.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                      >
                        {showAllChecks
                          ? '收起检查'
                          : `显示更多 (${selectedPr.checks.length - 6})`}
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="text-[11.5px] text-[var(--dcc-muted)]">{selectedPr.ci_summary}</div>
                )}
              </section>

              {/* Review Threads */}
              <section className="space-y-1.5 border-t border-[var(--dcc-divider)] pt-4">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-semibold text-[var(--dcc-text)]">评注线程</span>
                  <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                    <ChatIcon decorative size={11} />
                    <span>{selectedPr.unresolved_threads} 未解决</span>
                  </span>
                </div>
              </section>

              {/* StageCut Demo Preview Slot */}
              <section className="space-y-2 border-t border-[var(--dcc-divider)] pt-4">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-semibold text-[var(--dcc-text)]">演示预览</span>
                  <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                    StageCut
                  </span>
                </div>
                <div className="rounded-[10px] border border-dashed border-[var(--dcc-divider)] bg-[var(--dcc-card)]/60 p-3 text-[11.5px] text-[var(--dcc-muted)]">
                  <div>无预览</div>
                  {primaryBannerHooks[0] && (
                    <button
                      type="button"
                      onClick={() => dispatchPrHook(primaryBannerHooks[0]!, selectedPr)}
                      className="mt-2 inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--dcc-link)] hover:underline"
                    >
                      <Clapperboard size={12} />
                      <span>用 {primaryBannerHooks[0].skillId} 录制演示视频</span>
                    </button>
                  )}
                </div>
              </section>

              {/* Quick Link to Assay & Token Telemetry in Settings */}
              <section className="mt-auto border-t border-[var(--dcc-divider)] pt-4">
                <button
                  type="button"
                  onClick={openHookSettings}
                  className="flex w-full items-center justify-between rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  <span className="flex items-center gap-1.5">
                    <ShieldCheck size={13} className="text-[var(--dcc-pr-ready-fg)]" />
                    <span>用量统计与动作设置</span>
                  </span>
                  <Check size={12} className="text-[var(--dcc-muted)]" />
                </button>
              </section>
            </aside>
          </div>
        </div>
      ) : (
        <div className="dcc-scroll-thin flex min-h-0 min-w-0 flex-1 flex-col items-center justify-start overflow-x-hidden overflow-y-auto px-3 py-8 md:px-6">
          {isGitHubDisconnected || githubSetupOpen ? (
            <div className="w-full max-w-[680px] space-y-3">
              {loadError && !prResponse?.auth_error && (
                <div className="rounded-[10px] border border-[var(--dcc-pr-warn-border)] bg-[var(--dcc-pr-warn-bg)] px-3.5 py-2 text-[12px] text-[var(--dcc-secondary)]">
                  PR 列表同步提示：{loadError}
                </div>
              )}
              <GitHubConnectionCard
                agentId="voxy-lead"
                onConnected={() => {
                  setGithubSetupOpen(false);
                  void loadPrs(true);
                }}
                onConfigSaved={() => {
                  setGithubSetupOpen(false);
                  void loadPrs(true);
                }}
              />
            </div>
          ) : (
            <div className="my-auto flex w-full min-w-0 flex-col items-center justify-center gap-3 text-center text-[12.5px] text-[var(--dcc-muted)]">
              <GitPullRequest size={26} className="opacity-50" />
              <div>当前同步范围内暂无待审查的 Pull Request</div>
              <button
                type="button"
                onClick={() => setGithubSetupOpen(true)}
                className="inline-flex h-11 max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[12px] text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] md:h-[30px]"
              >
                <TimelineBranchIcon decorative size={12.5} />
                <span className="min-w-0 truncate">调整 GitHub 关注组织 / 仓库范围</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
