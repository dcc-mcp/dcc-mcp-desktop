import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Download,
  ExternalLink,
  Globe,
  Hand,
  KeyRound,
  Lock,
  MousePointerClick,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  type BrowserAuthLiveStatus,
  embeddedBrowserAction,
  fetchBrowserAuthLiveStatus,
  isTauriRuntime,
  launchSharedCdpBrowser,
  LIVE_BRIDGE_HTTP,
  openExternalUrl,
  syncEmbeddedBrowser,
} from '../../api/workbenchCommands';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RightTab } from '../../types/workbench';
import {
  formatSidebarTabMention,
  isLoopbackSidebarOrigin,
  sanitizeSidebarBrowserUrl,
} from '../../utils/sidebarBrowserContext';

function normalizeNavigationInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'about:blank';
  if (/^https?:\/\//i.test(trimmed) || /^about:/i.test(trimmed)) {
    return trimmed;
  }
  if (/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed) && !/\s/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}`;
}

/**
 * Standard Full-Kernel Built-in Browser Surface (`StandardBrowserSurface`):
 * - Uses the genuine standard browser engine directly — NO stripped-down "simplified Markdown/Reader" view!
 * - In Tauri v2 Desktop: mounts a real native child `Webview` (Windows Edge/Chromium WebView2 / macOS WKWebView)
 *   over the exact pane bounds with persistent login profile (`~/.dcc-buddy/browser-profile`), full JS/CSS/WebGL/video,
 *   and zero `X-Frame-Options` restrictions.
 * - In Web / Dev Preview Runtime: renders the standard Chromium viewport frame directly (transparently stripping
 *   framing headers via `/api/web-proxy` only for external origins that forbid cross-origin framing, preserving
 *   100% of original HTML/CSS/JS styling).
 */
export function StandardBrowserSurface({
  tab,
  anyModalOpen,
  onOpenLightbox,
}: {
  tab: RightTab;
  anyModalOpen: boolean;
  onOpenLightbox: (url: string) => void;
}) {
  const {
    theme,
    rightPaneCollapsed,
    runtimeConfig,
    sidebarBrowserRuntime,
    navigateActiveBrowserTab,
    authorizeSidebarOrigin,
    takeoverSidebarBrowser,
    refreshSidebarBrowserState,
    setQuotedSelection,
    showToast,
  } = useWorkbenchStore();

  const activeUrl = tab.url || 'https://github.com/dcc-mcp/dcc-mcp-desktop';
  const [addressInput, setAddressInput] = useState(activeUrl);
  const [addressFocused, setAddressFocused] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [historyStack, setHistoryStack] = useState<string[]>([activeUrl]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const [authPopoverOpen, setAuthPopoverOpen] = useState(false);
  const [authStatus, setAuthStatus] = useState<BrowserAuthLiveStatus | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    setAddressInput(activeUrl);
    setHistoryStack((prev) => {
      if (prev[historyIdx] === activeUrl) return prev;
      const next = [...prev.slice(0, historyIdx + 1), activeUrl];
      setHistoryIdx(next.length - 1);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUrl]);

  useEffect(() => {
    if (!authPopoverOpen) return;
    void fetchBrowserAuthLiveStatus().then(setAuthStatus);
    void refreshSidebarBrowserState();
  }, [authPopoverOpen, refreshSidebarBrowserState]);

  const tabRuntime = useMemo(
    () => sidebarBrowserRuntime?.tabs.find((t) => t.tab_id === tab.id) ?? null,
    [sidebarBrowserRuntime, tab.id],
  );

  const sanitizedCurrent = useMemo(() => sanitizeSidebarBrowserUrl(activeUrl), [activeUrl]);
  const currentOrigin = sanitizedCurrent?.origin ?? null;
  const currentIsLoopbackOrigin = Boolean(currentOrigin && isLoopbackSidebarOrigin(currentOrigin));
  const isOriginAuthorized = Boolean(
    currentOrigin &&
      (currentIsLoopbackOrigin ||
        sidebarBrowserRuntime?.authorized_origins.includes(currentOrigin) ||
        tabRuntime?.authorized),
  );

  const pendingApprovalForTab =
    sidebarBrowserRuntime?.pending_approval &&
    sidebarBrowserRuntime.pending_approval.tab_id === tab.id
      ? sidebarBrowserRuntime.pending_approval
      : null;
  const activeHandoff = tabRuntime?.handoff ?? null;
  const isAgentControlling = Boolean(
    tabRuntime &&
      !activeHandoff &&
      (tabRuntime.controlled_by ||
        (tabRuntime.control_phase && tabRuntime.control_phase !== 'idle')),
  );

  const controlPhaseLabel = useMemo(() => {
    switch (tabRuntime?.control_phase) {
      case 'browsing':
      case 'reading':
        return 'Agent 正在浏览并读取当前页面';
      case 'clicking':
        return 'Agent 正在点击页面元素';
      case 'typing':
        return 'Agent 正在向页面输入文本';
      case 'scrolling':
        return 'Agent 正在滚动浏览页面';
      case 'acting':
        return 'Agent 正在操作当前页面';
      case 'waiting':
        return 'Agent 正在等待页面响应';
      default:
        return 'Agent 正在协作控制当前页面';
    }
  }, [tabRuntime?.control_phase]);

  const handoffReasonLabel = useMemo(() => {
    switch (activeHandoff?.reason) {
      case 'authentication':
        return '登录 / 身份验证';
      case 'captcha':
        return '人机验证';
      case 'payment':
        return '支付确认';
      case 'confirmation':
        return '敏感操作确认';
      default:
        return '需要人工接管';
    }
  }, [activeHandoff?.reason]);

  const isVideoUrl = useMemo(
    () =>
      Boolean(
        /\.(mp4|webm|mov)(\?.*)?$/i.test(activeUrl) ||
          (activeUrl.includes('/api/media?') &&
            /\.(mp4|webm|mov)(?:$|&)/i.test(decodeURIComponent(activeUrl))),
      ),
    [activeUrl],
  );

  const isImageUrl = useMemo(
    () =>
      Boolean(
        !isVideoUrl &&
          (/\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(activeUrl) ||
            activeUrl.includes('/api/image-preview?') ||
            activeUrl.includes('/api/media?')),
      ),
    [activeUrl, isVideoUrl],
  );

  const isLoopbackUrl = useMemo(
    () => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/i.test(activeUrl),
    [activeUrl],
  );

  const shouldMountNativeKernel = Boolean(
    isTauriRuntime() &&
      !rightPaneCollapsed &&
      !isImageUrl &&
      !isVideoUrl &&
      !anyModalOpen &&
      !authPopoverOpen &&
      activeUrl,
  );

  // Sync exact native child WebView2 bounds in Tauri Desktop
  useEffect(() => {
    if (!isTauriRuntime()) return;

    const syncBounds = () => {
      const el = containerRef.current;
      if (!el || !shouldMountNativeKernel) {
        void syncEmbeddedBrowser({
          url: activeUrl || 'about:blank',
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false,
          tabId: tab.id,
          title: tab.title,
          theme,
        });
        return;
      }
      const rect = el.getBoundingClientRect();
      void syncEmbeddedBrowser({
        url: activeUrl,
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
        visible: rect.width > 40 && rect.height > 40,
        tabId: tab.id,
        title: tab.title,
        theme,
      });
    };

    syncBounds();
    const ro = new ResizeObserver(() => syncBounds());
    if (containerRef.current) ro.observe(containerRef.current);
    window.addEventListener('resize', syncBounds);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncBounds);
      void syncEmbeddedBrowser({
        url: activeUrl || 'about:blank',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        visible: false,
        tabId: tab.id,
        title: tab.title,
        theme,
      });
    };
  }, [
    shouldMountNativeKernel,
    activeUrl,
    rightPaneCollapsed,
    tab.id,
    tab.title,
    theme,
    Boolean(pendingApprovalForTab),
    Boolean(activeHandoff),
    isAgentControlling,
  ]);

  const navigateTo = (rawTarget: string) => {
    const normalized = normalizeNavigationInput(rawTarget);
    navigateActiveBrowserTab(normalized);
  };

  const handleBack = () => {
    if (isTauriRuntime()) {
      void embeddedBrowserAction('back', tab.id);
    }
    if (historyIdx > 0) {
      const prevUrl = historyStack[historyIdx - 1]!;
      setHistoryIdx(historyIdx - 1);
      navigateActiveBrowserTab(prevUrl);
    }
  };

  const handleForward = () => {
    if (isTauriRuntime()) {
      void embeddedBrowserAction('forward', tab.id);
    }
    if (historyIdx + 1 < historyStack.length) {
      const nextUrl = historyStack[historyIdx + 1]!;
      setHistoryIdx(historyIdx + 1);
      navigateActiveBrowserTab(nextUrl);
    }
  };

  const handleReload = () => {
    if (isTauriRuntime()) {
      void embeddedBrowserAction('reload', tab.id);
    }
    setReloadNonce((n) => n + 1);
  };

  const displayOmnibox = addressFocused
    ? addressInput
    : addressInput.replace(/^https?:\/\//i, '').replace(/\/$/, '');

  const isHttps = /^https:\/\//i.test(activeUrl);

  // In non-Tauri browser preview mode, loopback renders directly; external sites pass through full HTML/CSS/JS web-proxy so X-Frame-Options never blocks standard rendering
  const standardFrameSrc = isLoopbackUrl
    ? activeUrl
    : `${LIVE_BRIDGE_HTTP}/api/web-proxy?url=${encodeURIComponent(activeUrl)}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
      {/* Standard Browser Navigation Chrome (Back / Forward / Reload / Omnibox / Session / External) */}
      <div className="relative flex h-[40px] shrink-0 items-center gap-1.5 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2.5 text-[12px] select-none">
        <button
          type="button"
          disabled={!isTauriRuntime() && historyIdx <= 0}
          onClick={handleBack}
          title="后退"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] disabled:opacity-35"
        >
          <ArrowLeft size={13.5} />
        </button>

        <button
          type="button"
          disabled={!isTauriRuntime() && historyIdx + 1 >= historyStack.length}
          onClick={handleForward}
          title="前进"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] disabled:opacity-35"
        >
          <ArrowRight size={13.5} />
        </button>

        <button
          type="button"
          onClick={handleReload}
          title="重新加载"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <RotateCw size={12.5} />
        </button>

        {/* Standard Browser Omnibox (URL or Search Query) */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigateTo(addressInput);
          }}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-1 transition-colors focus-within:border-[var(--dcc-focus-border)]"
        >
          {isHttps ? (
            <Lock size={11.5} className="shrink-0 text-[var(--dcc-connected)]" />
          ) : (
            <Globe size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
          )}
          <input
            type="text"
            value={displayOmnibox}
            onFocus={() => setAddressFocused(true)}
            onBlur={() => setAddressFocused(false)}
            onChange={(e) => setAddressInput(e.target.value)}
            placeholder="输入网址或搜索内容…"
            className="w-full min-w-0 bg-transparent font-mono-tabular text-[12px] text-[var(--dcc-text)] outline-none placeholder:text-[var(--dcc-muted)]"
          />
        </form>

        {/* Persistent Login Profile & Session Popover */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setAuthPopoverOpen((v) => !v)}
            title="标准浏览器内核登录态与持久化 Profile"
            className={`grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md transition-colors ${
              authPopoverOpen
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <KeyRound size={13} />
          </button>

          {authPopoverOpen && (
            <div
              className="absolute right-0 top-[34px] z-40 w-[300px] space-y-2.5 rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-3 text-[11.5px]"
              style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
            >
              <div className="font-semibold text-[var(--dcc-text)]">
                标准 Chromium / WebView2 浏览器内核
              </div>
              <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-2 text-[11px]">
                <div className="flex items-center justify-between font-medium text-[var(--dcc-text)]">
                  <span>持久化用户数据目录</span>
                  <span className="font-mono-tabular text-[10px] text-[var(--dcc-connected)]">
                    {isTauriRuntime() ? '● WebView2 原生内核' : '● 标准 Chromium 渲染'} ·{' '}
                    {theme === 'light' ? '浅色同步' : '深色同步'}
                  </span>
                </div>
                <div className="mt-0.5 truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                  {authStatus?.webviewProfileDir || '~/.dcc-buddy/browser-profile'}
                </div>
              </div>

              <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-2 text-[11px]">
                <div className="flex items-center justify-between font-medium text-[var(--dcc-text)]">
                  <span>侧边栏 Agent 自动化桥接</span>
                  <span
                    className={`font-mono-tabular text-[10px] ${
                      sidebarBrowserRuntime?.mcp_online
                        ? 'text-[var(--dcc-connected)]'
                        : 'text-[var(--dcc-muted)]'
                    }`}
                  >
                    {sidebarBrowserRuntime?.mcp_online ? '● MCP 就绪' : '○ 待机'}
                  </span>
                </div>
                <div className="mt-0.5 text-[10.5px] text-[var(--dcc-muted)]">
                  {currentOrigin
                    ? currentIsLoopbackOrigin
                      ? `本机地址 (${currentOrigin}) 默认允许 Agent 自动化`
                      : isOriginAuthorized
                        ? `当前站点 (${currentOrigin}) 已授权 Agent 操作`
                        : `当前站点 (${currentOrigin}) 默认只读，需授权后允许交互`
                    : '打开 http(s) 网页后可按站点控制 Agent 权限'}
                </div>
                {currentOrigin && !currentIsLoopbackOrigin && isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={() => void authorizeSidebarOrigin(currentOrigin, !isOriginAuthorized)}
                    className="mt-1.5 rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2 py-1 text-[10.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                  >
                    {isOriginAuthorized ? '撤销当前站点授权' : '授权 Agent 操作当前站点'}
                  </button>
                )}
              </div>

              <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-2 text-[11px]">
                <div className="flex items-center justify-between font-medium text-[var(--dcc-text)]">
                  <span>本机 Chrome / Edge 登录态同步</span>
                  <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                    {authStatus?.cdpOnline ? '● CDP 已连接' : '可选'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const msg = await launchSharedCdpBrowser('chrome', 9222, activeUrl);
                    if (!isTauriRuntime()) {
                      await navigator.clipboard.writeText(msg).catch(() => undefined);
                      showToast('已复制 Chrome CDP 登录态桥接命令');
                    } else {
                      showToast(msg);
                    }
                  }}
                  className="mt-1.5 rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2 py-1 text-[10.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  {isTauriRuntime() ? '同步本机 Chrome 会话' : '复制 CDP 启动命令'}
                </button>
              </div>

              {runtimeConfig?.browserAuth?.authorizedDomains && (
                <div className="flex flex-wrap gap-1">
                  {runtimeConfig.browserAuth.authorizedDomains.slice(0, 5).map((dom) => (
                    <span
                      key={dom}
                      className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]"
                    >
                      {dom}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            const a = document.createElement('a');
            a.href = activeUrl;
            a.download = activeUrl.split('?')[0]!.split('/').pop() || 'download';
            a.target = '_blank';
            a.rel = 'noreferrer';
            a.click();
          }}
          title="下载当前资源"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <Download size={13} />
        </button>

        <button
          type="button"
          onClick={() => {
            setQuotedSelection(
              formatSidebarTabMention({
                id: tab.id,
                title: tab.title,
                url: activeUrl,
              }),
            );
            showToast('已引用当前侧边栏标签页到对话框（已自动脱敏查询参数）');
          }}
          title="引用当前网页到对话"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <MousePointerClick size={13} />
        </button>

        <button
          type="button"
          onClick={() => void openExternalUrl(activeUrl)}
          title="在系统默认浏览器中打开"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <ExternalLink size={13} />
        </button>
      </div>

      {/* Contextual Agent Control / Human Handoff / Origin Approval Strips (Theme-Synced Matte Tokens) */}
      {pendingApprovalForTab && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-border-strong)] bg-[var(--dcc-pane)] px-3 py-2 text-[11.5px] text-[var(--dcc-text)]">
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert size={14} className="shrink-0 text-[var(--dcc-warning)]" />
            <span className="truncate">
              Agent 请求授权在{' '}
              <span className="font-mono-tabular font-medium">
                {pendingApprovalForTab.origin}
              </span>{' '}
              执行交互操作（{pendingApprovalForTab.action}）
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                void authorizeSidebarOrigin(pendingApprovalForTab.origin, true)
              }
              className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
            >
              <ShieldCheck size={12} />
              <span>允许此站点</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void authorizeSidebarOrigin(pendingApprovalForTab.origin, false)
              }
              className="rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-1 text-[11px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              拒绝
            </button>
          </div>
        </div>
      )}

      {activeHandoff && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-border-strong)] bg-[var(--dcc-pane)] px-3 py-2 text-[11.5px] text-[var(--dcc-text)]">
          <div className="flex min-w-0 items-center gap-2">
            <Hand size={14} className="shrink-0 text-[var(--dcc-warning)]" />
            <div className="min-w-0">
              <span className="mr-1.5 rounded border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--dcc-warning)]">
                {handoffReasonLabel}
              </span>
              <span className="text-[var(--dcc-secondary)]">{activeHandoff.message}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void takeoverSidebarBrowser(tab.id, 'resume')}
            className="shrink-0 rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
          >
            我已完成，继续
          </button>
        </div>
      )}

      {isAgentControlling && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-1.5 text-[11.5px] text-[var(--dcc-secondary)]">
          <div className="flex min-w-0 items-center gap-2">
            <Bot size={13.5} className="shrink-0 text-[var(--dcc-connected)]" />
            <span className="truncate">{controlPhaseLabel}</span>
            {tabRuntime?.controlled_by && (
              <span className="hidden rounded border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)] sm:inline">
                {tabRuntime.controlled_by}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void takeoverSidebarBrowser(tab.id, 'takeover')}
            className="shrink-0 rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
          >
            接管
          </button>
        </div>
      )}

      {/* Genuine Standard Browser Viewport (Native Tauri WebView2 Child Surface OR Full-Engine Frame) */}
      <div
        ref={containerRef}
        style={{ colorScheme: theme }}
        className="relative min-h-0 flex-1 overflow-hidden bg-[var(--dcc-canvas)]"
      >
        {isVideoUrl ? (
          <div className="flex h-full w-full items-center justify-center overflow-auto bg-[var(--dcc-canvas)] p-4">
            <video
              key={`${activeUrl}-${reloadNonce}`}
              src={activeUrl}
              controls
              autoPlay
              playsInline
              preload="metadata"
              className="max-h-full max-w-full rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] object-contain"
            />
          </div>
        ) : isImageUrl ? (
          <div className="flex h-full w-full items-center justify-center overflow-auto bg-[var(--dcc-canvas)] p-4">
            <img
              key={`${activeUrl}-${reloadNonce}`}
              src={activeUrl}
              alt={tab.title}
              onClick={() => onOpenLightbox(activeUrl)}
              className="max-h-full max-w-full cursor-zoom-in rounded-[10px] border border-[var(--dcc-card-border)] object-contain"
            />
          </div>
        ) : (
          !shouldMountNativeKernel && (
            <iframe
              ref={iframeRef}
              key={`${activeUrl}-${reloadNonce}`}
              src={standardFrameSrc}
              title={tab.title}
              style={{ colorScheme: theme }}
              allow="autoplay; clipboard-read; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
              className="h-full w-full border-0 bg-[var(--dcc-canvas)]"
            />
          )
        )}
      </div>
    </div>
  );
}
