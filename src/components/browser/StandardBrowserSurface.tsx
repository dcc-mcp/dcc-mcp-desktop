import { useMountedLesson } from '../../lib/useFirstUseLessons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from 'react-i18next';
import { DownloadsIcon } from '@auroraview/icons/ui';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ExternalLink,
  FolderOpen,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  MessageSquarePlus,
  MousePointerClick,
  RotateCw,
  Terminal,
  X,
} from 'lucide-react';
import { playUiSound } from '../../lib/uiSounds';
import {
  formatBrowserAnnotationMessage,
  type BrowserElementAnnotation,
} from '../../lib/richRefs';
import { WorkbenchAvatar } from '../WorkbenchAvatar';
import {
  type BrowserAuthLiveStatus,
  type BrowserDownloadEventPayload,
  downloadBrowserUrl,
  embeddedBrowserAction,
  BROWSER_PROFILE_DISPLAY_PATH,
  fetchBrowserAuthLiveStatus,
  isTauriRuntime,
  launchSharedCdpBrowser,
  LIVE_BRIDGE_HTTP,
  openExternalUrl,
  openPathInOs,
  revealPathInExplorer,
  syncEmbeddedBrowser,
} from '../../api/workbenchCommands';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useBrowserSettingsStore } from '../../stores/useBrowserSettingsStore';
import { formatOmniboxUrl } from '../../lib/omnibox';
import {
  registerEmbeddedBrowserHost,
  toBrowserBuddyDispatch,
  useEmbeddedBrowserAgentState,
} from '../../lib/embeddedBrowserAgent';
import { ViewportBuddyOverlay } from '../viewport/ViewportBuddyOverlay';
import type { RightTab } from '../../types/workbench';

interface NativeHistory {
  location: string;
  canGoBack: boolean;
  canGoForward: boolean;
}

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
  useMountedLesson('browser', !anyModalOpen);
  const { t } = useTranslation();
  const {
    theme,
    rightPaneCollapsed,
    runtimeConfig,
    composerText,
    setComposerText,
    openBrowserTab,
    navigateActiveBrowserTab,
    setQuotedSelection,
    showToast,
  } = useWorkbenchStore();

  const activeUrl = tab.url || 'https://github.com/dcc-mcp/dcc-mcp-desktop';
  const [nativeHistory, setNativeHistory] = useState<NativeHistory>();
  const [addressInput, setAddressInput] = useState(activeUrl);
  const [addressFocused, setAddressFocused] = useState(false);
  const showFullUrl = useBrowserSettingsStore((state) => state.showFullUrl);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [historyStack, setHistoryStack] = useState<string[]>([activeUrl]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const [authPopoverOpen, setAuthPopoverOpen] = useState(false);
  const [downloadsPopoverOpen, setDownloadsPopoverOpen] = useState(false);
  const [authStatus, setAuthStatus] = useState<BrowserAuthLiveStatus | null>(null);
  const [pickerActive, setPickerActive] = useState(false);
  const [pageLoading, setPageLoading] = useState(true);
  const [pageLoadTimedOut, setPageLoadTimedOut] = useState(false);
  const [recentDownloads, setRecentDownloads] = useState<BrowserDownloadEventPayload[]>([]);
  const [activeDownloadBanner, setActiveDownloadBanner] =
    useState<BrowserDownloadEventPayload | null>(null);
  const [downloadingNow, setDownloadingNow] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const browserAgentState = useEmbeddedBrowserAgentState();
  const activeBrowserDispatch = useMemo(
    () => toBrowserBuddyDispatch(browserAgentState),
    [browserAgentState],
  );

  useEffect(() => {
    setAddressInput(activeUrl);
    setNativeHistory(undefined);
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
  }, [authPopoverOpen]);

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
      !downloadsPopoverOpen &&
      activeUrl,
  );

  const themeRef = useRef(theme);
  themeRef.current = theme;

  const loadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearLoadTimeout = useCallback(() => {
    if (loadTimeoutRef.current !== null) {
      clearTimeout(loadTimeoutRef.current);
      loadTimeoutRef.current = null;
    }
  }, []);

  // Hide native child WebView2 only when StandardBrowserSurface actually unmounts,
  // never on in-place URL navigation or theme toggles (which caused flicker & multi-second stalls).
  useEffect(() => {
    if (!isTauriRuntime()) return;
    return () => {
      void syncEmbeddedBrowser({
        url: 'about:blank',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        visible: false,
        theme: themeRef.current,
      });
    };
  }, []);

  // Sync exact native child WebView2 bounds & URL in Tauri Desktop (rAF-throttled ResizeObserver)
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let rafId = 0;
    let cancelled = false;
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
          theme: themeRef.current,
        });
        return;
      }
      const rect = el.getBoundingClientRect();
      void Promise.resolve(
        syncEmbeddedBrowser({
          url: activeUrl,
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.max(0, Math.round(rect.width)),
          height: Math.max(0, Math.round(rect.height)),
          visible: !pageLoadTimedOut && rect.width > 40 && rect.height > 40,
          theme: themeRef.current,
        }),
      ).then((nativeLoading) => {
        if (!cancelled && nativeLoading === false) {
          clearLoadTimeout();
          setPageLoadTimedOut(false);
          setPageLoading(false);
        }
      });
    };

    const scheduleSync = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncBounds();
      });
    };

    syncBounds();
    const ro = new ResizeObserver(scheduleSync);
    if (containerRef.current) ro.observe(containerRef.current);
    window.addEventListener('resize', scheduleSync);
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('resize', scheduleSync);
    };
  }, [shouldMountNativeKernel, activeUrl, rightPaneCollapsed, pageLoadTimedOut, clearLoadTimeout]);

  // Sync live color scheme immediately when the user toggles Light / Dark theme.
  useEffect(() => {
    if (!isTauriRuntime() || !shouldMountNativeKernel) return;
    void embeddedBrowserAction(theme === 'light' ? 'theme:light' : 'theme:dark');
  }, [theme, shouldMountNativeKernel]);

  const toggleElementPicker = useCallback(() => {
    if (!isTauriRuntime()) {
      showToast('Element comment picker is available in the desktop app.');
      return;
    }
    setPickerActive((prev) => {
      const next = !prev;
      playUiSound('pin-drop');
      void embeddedBrowserAction(next ? 'picker:start' : 'picker:stop');
      return next;
    });
  }, [showToast]);

  // Keyboard shortcut `Ctrl+Shift+.` (matching Codex Ask-on-Element UX).
  useEffect(() => {
    if (!shouldMountNativeKernel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === '.') {
        e.preventDefault();
        toggleElementPicker();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shouldMountNativeKernel, toggleElementPicker]);

  // Receive pinned element / drag-selected region annotations emitted from WebView2.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlistenPromise = listen<BrowserElementAnnotation & { dispatch?: boolean }>(
      'embedded-browser://element-comment',
      ({ payload }) => {
        setPickerActive(false);
        playUiSound('pin-drop');
        const formatted = formatBrowserAnnotationMessage(payload);
        const st = useWorkbenchStore.getState();
        if (payload.dispatch !== false) {
          st.setRailView('home');
          void st.sendPrompt(formatted);
          showToast(t('browser.commentPinned', 'Sent webpage annotation to active thread'));
        } else {
          setQuotedSelection(`<${payload.tag}> ${payload.text || payload.selector} (${payload.url})`);
          setComposerText(composerText ? `${composerText}\n\n${formatted}` : formatted);
          showToast(t('browser.commentPinned', 'Pinned webpage element comment to Agent composer'));
        }
      },
    );
    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, [composerText, setComposerText, setQuotedSelection, showToast, t]);

  // Show loading shimmer + skeleton backdrop while navigating or mounting WebView2.
  useEffect(() => {
    clearLoadTimeout();
    setPageLoading(true);
    setPageLoadTimedOut(false);
    loadTimeoutRef.current = setTimeout(() => {
      loadTimeoutRef.current = null;
      setPageLoadTimedOut(true);
    }, 10_000);
    return clearLoadTimeout;
  }, [activeUrl, reloadNonce, clearLoadTimeout]);

  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    let mounted = true;
    const unlistenPromise = listen<Partial<NativeHistory> & { loading?: boolean }>(
      'embedded-browser://nav-state',
      ({ payload }) => {
        if (!mounted) return;
        if (typeof payload?.loading === 'boolean') {
          setPageLoading(payload.loading);
          if (!payload.loading) {
            clearLoadTimeout();
            setPageLoadTimedOut(false);
          }
        }
        const {location, canGoBack, canGoForward} = payload ?? {};
        if (typeof location === 'string' && /^https?:\/\//i.test(location)
            && typeof canGoBack === 'boolean' && typeof canGoForward === 'boolean') {
          setNativeHistory({location, canGoBack, canGoForward});
        }
      },
    );
    return () => {
      mounted = false;
      void unlistenPromise.then((fn) => fn());
    };
  }, [clearLoadTimeout]);

  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    let mounted = true;
    const unlistenPromise = listen<BrowserDownloadEventPayload>(
      'embedded-browser://download',
      ({ payload }) => {
        if (!mounted || !payload?.fileName) return;
        setActiveDownloadBanner(payload);
        setRecentDownloads((prev) => {
          const rest = prev.filter(
            (item) => !(item.url === payload.url && item.fileName === payload.fileName),
          );
          return [payload, ...rest].slice(0, 12);
        });
        if (payload.phase === 'completed') {
          setDownloadingNow(false);
          showToast?.(`已下载：${payload.fileName}`);
        } else if (payload.phase === 'failed') {
          setDownloadingNow(false);
          showToast?.(payload.error || `下载失败：${payload.fileName}`);
        } else if (payload.phase === 'started') {
          setDownloadingNow(true);
        }
      },
    );
    return () => {
      mounted = false;
      void unlistenPromise.then((fn) => fn());
    };
  }, [showToast]);

  const navigateTo = useCallback(
    (rawTarget: string) => {
      const normalized = normalizeNavigationInput(rawTarget);
      if (typeof navigateActiveBrowserTab === 'function') {
        navigateActiveBrowserTab(normalized);
        return;
      }
      const shortTitle = normalized
        .replace(/^https?:\/\//i, '')
        .replace(/\/$/, '')
        .slice(0, 28);
      openBrowserTab(normalized, shortTitle || '网页');
    },
    [navigateActiveBrowserTab, openBrowserTab],
  );

  // Register this mounted StandardBrowserSurface with the Agent Embedded Browser Controller
  const activeUrlRef = useRef(activeUrl);
  activeUrlRef.current = activeUrl;
  useEffect(() => {
    return registerEmbeddedBrowserHost({
      getIframe: () => iframeRef.current,
      getCurrentUrl: () => activeUrlRef.current,
      navigate: (url) => navigateTo(url),
    });
  }, [navigateTo]);

  const moveHistory = (action: 'back' | 'forward') => {
    if (shouldMountNativeKernel) {
      // The child owns its redirects and in-page navigation. Only its history
      // event can confirm the destination. Never issue a second tab request.
      void embeddedBrowserAction(action);
      return;
    }
    const next = historyIdx + (action === 'back' ? -1 : 1);
    const url = historyStack[next];
    if (!url) return;
    setHistoryIdx(next);
    openBrowserTab(url, url.replace(/^https?:\/\//i, '').slice(0, 28));
  };

  const handleReload = () => {
    if (isTauriRuntime()) {
      void embeddedBrowserAction('reload');
    }
    setReloadNonce((n) => n + 1);
  };

  const pageUrl = !isImageUrl && !isVideoUrl && nativeHistory ? nativeHistory.location : activeUrl;
  const displayOmnibox = formatOmniboxUrl(addressFocused ? addressInput : pageUrl, addressFocused, showFullUrl);
  const isHttps = /^https:\/\//i.test(pageUrl) && (!addressFocused || addressInput === pageUrl);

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
          disabled={shouldMountNativeKernel ? nativeHistory?.canGoBack === false : historyIdx <= 0}
          onClick={() => moveHistory('back')}
          title="后退"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] disabled:opacity-35"
        >
          <ArrowLeft size={13.5} />
        </button>

        <button
          type="button"
          disabled={shouldMountNativeKernel ? nativeHistory?.canGoForward === false : historyIdx + 1 >= historyStack.length}
          onClick={() => moveHistory('forward')}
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

        {/* Icon-first Ask Agent / Element Comment Pin Toggle (`Ctrl+Shift+.`) */}
        <button
          type="button"
          onClick={toggleElementPicker}
          aria-pressed={pickerActive}
          aria-label={t('browser.askElement', 'Ask Agent')}
          title={t(
            'browser.askElementHint',
            'Point to a webpage element to comment or ask Agent (Ctrl+Shift+.)',
          )}
          className={`relative grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md border transition-colors ${
            pickerActive
              ? 'border-[var(--dcc-running)] bg-[color-mix(in_srgb,var(--dcc-running)_18%,transparent)] text-[var(--dcc-running)]'
              : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
          }`}
        >
          <MessageSquarePlus size={13} />
          {pickerActive && (
            <span
              aria-hidden="true"
              className="absolute right-[3px] top-[3px] h-1.5 w-1.5 rounded-full bg-[var(--dcc-running)]"
            />
          )}
        </button>

        {/* Standard Browser Omnibox (URL or Search Query) */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigateTo(addressInput);
          }}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-1 transition-colors focus-within:border-[var(--dcc-focus-border)]"
        >
          {isLoopbackUrl ? (
            <Terminal size={11.5} className="shrink-0 text-[var(--dcc-running)]" />
          ) : isHttps ? (
            <Lock size={11.5} className="shrink-0 text-[var(--dcc-connected)]" />
          ) : (
            <Globe size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
          )}
          <input
            type="text"
            value={displayOmnibox}
            onFocus={(e) => {
              setAddressInput(pageUrl);
              setAddressFocused(true);
              e?.currentTarget?.select?.();
            }}
            onBlur={() => setAddressFocused(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setAddressInput(pageUrl);
                setAddressFocused(false);
                e.currentTarget?.blur?.();
              }
            }}
            onChange={(e) => setAddressInput(e.target.value)}
            placeholder="输入网址或搜索内容…"
            className="w-full min-w-0 bg-transparent font-mono-tabular text-[12px] text-[var(--dcc-text)] outline-none placeholder:text-[var(--dcc-muted)]"
          />
        </form>

        {/* Active Agent Browser Control Indicator Pill */}
        {browserAgentState.running && (
          <div
            data-testid="embedded-browser-agent-pill"
            className="inline-flex h-[24px] max-w-[180px] shrink-0 items-center gap-1.5 rounded-full border border-[color-mix(in_srgb,var(--dcc-running)_48%,transparent)] bg-[color-mix(in_srgb,var(--dcc-running)_14%,transparent)] px-2 text-[10.5px] font-medium text-[var(--dcc-running)]"
          >
            <span className="dcc-pulse h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-running)]" />
            <span className="truncate">{browserAgentState.label || 'Agent 操控中'}</span>
          </div>
        )}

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
                Chromium / WebView2
              </div>
              <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-2 text-[11px]">
                <div className="flex items-center justify-between font-medium text-[var(--dcc-text)]">
                  <span>Profile</span>
                  <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[10px] text-[var(--dcc-connected)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
                    {isTauriRuntime() ? 'WebView2' : 'Chromium'}
                  </span>
                </div>
                <div className="mt-0.5 truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                  {BROWSER_PROFILE_DISPLAY_PATH}
                </div>
              </div>

              <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-2 text-[11px]">
                <div className="flex items-center justify-between font-medium text-[var(--dcc-text)]">
                  <span>CDP 登录态</span>
                  <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        authStatus?.cdpOnline ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-muted)]'
                      }`}
                    />
                    {authStatus?.cdpOnline ? 'CDP' : '未连'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const msg = await launchSharedCdpBrowser('chrome', 9222, pageUrl);
                    if (!isTauriRuntime()) {
                      await navigator.clipboard.writeText(msg).catch(() => undefined);
                      showToast('已复制 Chrome CDP 登录态桥接命令');
                    } else {
                      showToast(msg);
                    }
                  }}
                  className="mt-1.5 rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2 py-1 text-[10.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  {isTauriRuntime() ? '同步 Chrome' : '复制 CDP 命令'}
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

        <div className="relative">
          <button
            type="button"
            data-testid="embedded-browser-download-btn"
            onClick={() => {
              if (recentDownloads.length > 0 && !downloadingNow) {
                setAuthPopoverOpen(false);
                setDownloadsPopoverOpen((v) => !v);
                return;
              }
              if (isTauriRuntime()) {
                setDownloadingNow(true);
                const suggested = pageUrl.split('?')[0]!.split('/').pop() || undefined;
                void downloadBrowserUrl(pageUrl, suggested)
                  .catch((err) => {
                    setDownloadingNow(false);
                    showToast?.(`下载失败：${err instanceof Error ? err.message : String(err)}`);
                  });
                return;
              }
              const a = document.createElement('a');
              a.href = pageUrl;
              a.download = pageUrl.split('?')[0]!.split('/').pop() || 'download';
              a.target = '_blank';
              a.rel = 'noreferrer';
              a.click();
            }}
            title="下载当前资源 / 查看下载记录"
            className={`relative grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md transition-colors ${
              downloadsPopoverOpen
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            {downloadingNow ? (
              <Loader2 size={13} className="animate-spin text-[var(--dcc-running)]" />
            ) : (
              <DownloadsIcon decorative size={13} />
            )}
            {recentDownloads.length > 0 && !downloadingNow && (
              <span
                aria-hidden="true"
                className="absolute right-[3px] top-[3px] h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]"
              />
            )}
          </button>

          {downloadsPopoverOpen && (
            <div
              data-testid="embedded-browser-downloads-popover"
              className="absolute right-0 top-[34px] z-40 w-[300px] space-y-2 rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-3 text-[11.5px]"
              style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--dcc-text)]">浏览器下载</span>
                <button
                  type="button"
                  onClick={() => {
                    setDownloadsPopoverOpen(false);
                    if (isTauriRuntime()) {
                      setDownloadingNow(true);
                      const suggested = pageUrl.split('?')[0]!.split('/').pop() || undefined;
                      void downloadBrowserUrl(pageUrl, suggested).catch((err) => {
                        setDownloadingNow(false);
                        showToast?.(`下载失败：${err instanceof Error ? err.message : String(err)}`);
                      });
                    }
                  }}
                  className="rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  下载当前地址
                </button>
              </div>
              <div className="max-h-[220px] space-y-1.5 overflow-y-auto">
                {recentDownloads.map((item) => (
                  <div
                    key={`${item.url}-${item.fileName}`}
                    className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-[var(--dcc-text)]">
                        {item.fileName}
                      </div>
                      <div className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                        {item.phase === 'started'
                          ? '正在下载…'
                          : item.phase === 'failed'
                            ? item.error || '下载失败'
                            : item.bytes !== null
                              ? `${Math.max(1, Math.round(item.bytes / 1024))} KB · 已完成`
                              : '已完成'}
                      </div>
                    </div>
                    {item.path && item.phase === 'completed' && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          title="在文件夹中显示"
                          onClick={() => {
                            setDownloadsPopoverOpen(false);
                            void revealPathInExplorer(item.path!);
                          }}
                          className="grid h-6 w-6 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <FolderOpen size={12} />
                        </button>
                        <button
                          type="button"
                          title="打开文件"
                          onClick={() => {
                            setDownloadsPopoverOpen(false);
                            void openPathInOs(item.path!);
                          }}
                          className="rounded border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 py-0.5 text-[10px] text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                        >
                          打开
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setQuotedSelection(`[网页上下文: ${pageUrl}]`);
            showToast('已引用当前浏览器网址到对话框');
          }}
          title="引用当前网页到对话"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <MousePointerClick size={13} />
        </button>

        <button
          type="button"
          onClick={() => void openExternalUrl(pageUrl)}
          title="在系统默认浏览器中打开"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <ExternalLink size={13} />
        </button>
      </div>

      {/* Slim Non-Occluding Download Status Strip (rendered above native WebView2 bounds) */}
      {activeDownloadBanner && (
        <div
          data-testid="embedded-browser-download-banner"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-3 py-1.5 text-[11.5px]"
        >
          <div className="flex min-w-0 items-center gap-2">
            {activeDownloadBanner.phase === 'started' ? (
              <Loader2 size={12.5} className="shrink-0 animate-spin text-[var(--dcc-running)]" />
            ) : activeDownloadBanner.phase === 'completed' ? (
              <Check size={12.5} className="shrink-0 text-[var(--dcc-connected)]" />
            ) : (
              <X size={12.5} className="shrink-0 text-[var(--dcc-failed)]" />
            )}
            <span className="truncate font-medium text-[var(--dcc-text)]">
              {activeDownloadBanner.fileName}
            </span>
            <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {activeDownloadBanner.phase === 'started'
                ? '正在下载到下载目录…'
                : activeDownloadBanner.phase === 'failed'
                  ? activeDownloadBanner.error || '下载失败'
                  : activeDownloadBanner.bytes !== null
                    ? `${Math.max(1, Math.round(activeDownloadBanner.bytes / 1024))} KB`
                    : '下载完成'}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {activeDownloadBanner.path && activeDownloadBanner.phase === 'completed' && (
              <>
                <button
                  type="button"
                  data-testid="embedded-browser-download-reveal"
                  onClick={() => void revealPathInExplorer(activeDownloadBanner.path!)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-0.5 text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  <FolderOpen size={11} />
                  <span>打开文件夹</span>
                </button>
                <button
                  type="button"
                  data-testid="embedded-browser-download-open"
                  onClick={() => void openPathInOs(activeDownloadBanner.path!)}
                  className="rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  打开
                </button>
              </>
            )}
            <button
              type="button"
              aria-label="关闭下载提示"
              onClick={() => setActiveDownloadBanner(null)}
              className="grid h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <X size={11} />
            </button>
          </div>
        </div>
      )}

      {/* Slim Browser Navigation Progress Shimmer Bar */}
      <div className="relative h-[2px] w-full shrink-0 overflow-hidden bg-transparent">
        {pageLoading && (
          <div className="dcc-progress-glide h-full w-1/3 rounded-full bg-[var(--dcc-secondary)]" />
        )}
      </div>

      {/* Genuine Standard Browser Viewport (Native Tauri WebView2 Child Surface OR Full-Engine Frame) */}
      <div
        ref={containerRef}
        className="relative min-h-0 flex-1 overflow-hidden bg-[var(--dcc-canvas)]"
      >
        {/* Matte Webpage Skeleton + Mascot Backdrop (shown while WebView2 cold-mounts or during occlusion) */}
        {!isVideoUrl && !isImageUrl && pageLoading && !pageLoadTimedOut && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex flex-col gap-4 bg-[var(--dcc-canvas)] p-6 select-none"
          >
            <div className="flex items-center gap-3">
              <div className="dcc-mascot-float grid h-9 w-9 shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
                <WorkbenchAvatar size={22} live={false} />
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="truncate text-[12px] font-medium text-[var(--dcc-secondary)]">
                  {t('browser.loadingPage', 'Loading {{host}}…', {
                    host: pageUrl.replace(/^https?:\/\//i, '').split('/')[0] || pageUrl,
                  })}
                </div>
                <div className="dcc-skeleton-bar h-[8px] w-2/5 rounded" />
              </div>
            </div>
            <div className="dcc-skeleton-bar h-[140px] w-full rounded-[12px]" />
            <div className="space-y-2.5">
              <div className="dcc-skeleton-bar h-[14px] w-3/4 rounded" />
              <div className="dcc-skeleton-bar h-[12px] w-full rounded" />
              <div className="dcc-skeleton-bar h-[12px] w-5/6 rounded" />
              <div className="dcc-skeleton-bar h-[12px] w-2/3 rounded" />
            </div>
          </div>
        )}
        {!isVideoUrl && !isImageUrl && pageLoading && pageLoadTimedOut && (
          <div
            role="alert"
            className="absolute inset-0 z-20 flex items-center justify-center bg-[var(--dcc-canvas)]/95 p-6"
          >
            <div className="max-w-[420px] space-y-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-5 text-center shadow-lg">
              <div className="text-[13px] font-medium text-[var(--dcc-text)]">
                {t('browser.loadingTimeout', '网页加载时间较长')}
              </div>
              <p className="text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
                {t('browser.loadingTimeoutHint', '页面没有在预期时间内完成加载，可以重新加载或继续等待。')}
              </p>
              <button
                type="button"
                onClick={() => {
                  setPageLoadTimedOut(false);
                  setPageLoading(true);
                  handleReload();
                }}
                className="inline-flex h-8 items-center rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]"
              >
                {t('browser.reload', '重新加载')}
              </button>
            </div>
          </div>
        )}

        {isVideoUrl ? (
          <div className="flex h-full w-full items-center justify-center overflow-auto bg-black p-4">
            <video
              key={`${activeUrl}-${reloadNonce}`}
              src={activeUrl}
              controls
              autoPlay
              playsInline
              preload="metadata"
              className="max-h-full max-w-full rounded-[10px] bg-black object-contain"
            />
          </div>
        ) : isImageUrl ? (
          <div className="flex h-full w-full items-center justify-center overflow-auto bg-[var(--dcc-canvas)] p-4">
            <img
              key={`${activeUrl}-${reloadNonce}`}
              src={activeUrl}
              alt={tab.title}
              onClick={() => onOpenLightbox(activeUrl)}
              className="max-h-full max-w-full cursor-zoom-in rounded-[10px] object-contain"
            />
          </div>
        ) : (
          !shouldMountNativeKernel && !isTauriRuntime() && (
            <>
              <iframe
                ref={iframeRef}
                data-testid="embedded-browser-iframe"
                key={`${activeUrl}-${reloadNonce}`}
                src={standardFrameSrc}
                title={tab.title}
                onLoad={() => {
                  clearLoadTimeout();
                  setPageLoadTimedOut(false);
                  setPageLoading(false);
                }}
                allow="autoplay; clipboard-read; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                className="relative z-10 h-full w-full border-0 bg-[var(--dcc-canvas)]"
              />
              <ViewportBuddyOverlay dispatch={activeBrowserDispatch} />
            </>
          )
        )}
      </div>
    </div>
  );
}
