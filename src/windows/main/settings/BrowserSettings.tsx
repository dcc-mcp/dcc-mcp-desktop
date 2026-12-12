import { useCallback, useEffect, useState } from 'react';
import { Eraser, FolderOpen, Link2 } from 'lucide-react';
import { SettingsSwitch } from '../../../components/settings/SettingsSwitch';
import {
  clearEmbeddedBrowserData,
  fetchBrowserAuthLiveStatus,
  isTauriRuntime,
} from '../../../api/workbenchCommands';
import {
  CLEAR_BROWSER_DATA_UNAVAILABLE_NOTICE,
  clearBrowserDataNotice,
  interpretClearBrowserDataResult,
} from '../../../lib/browserClearData';
import { useBrowserSettingsStore } from '../../../stores/useBrowserSettingsStore';

const CARD = 'rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]';
const ROW = 'flex items-center gap-3 px-4 py-3';

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Codex-style "Browser" settings page. It only lists controls that change real
 * behavior of the built-in browser; nothing here is a placeholder.
 */
export function BrowserSettingsPage() {
  const showFullUrl = useBrowserSettingsStore((state) => state.showFullUrl);
  const setShowFullUrl = useBrowserSettingsStore((state) => state.setShowFullUrl);
  const [profileDir, setProfileDir] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetchBrowserAuthLiveStatus()
      .then((status) => setProfileDir(status.webviewProfileDir ?? null))
      .catch(() => setProfileDir(null));
  }, []);

  const clearData = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      if (!isTauriRuntime()) {
        setNotice(CLEAR_BROWSER_DATA_UNAVAILABLE_NOTICE);
        return;
      }
      const cleared = await clearEmbeddedBrowserData();
      setNotice(clearBrowserDataNotice(interpretClearBrowserDataResult(cleared)));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }, []);

  return (
    <div className="space-y-5" data-testid="browser-settings">
      {error && (
        <div role="alert" className="rounded-[12px] border border-[var(--dcc-warning)] px-3 py-2 text-[12px] text-[var(--dcc-warning)]">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-[12px] border border-[var(--dcc-card-border)] px-3 py-2 text-[12px] text-[var(--dcc-secondary)]">
          {notice}
        </div>
      )}

      <section aria-label="常规" className="space-y-2">
        <h3 className="px-1 text-[12.5px] font-semibold text-[var(--dcc-text)]">常规</h3>
        <div className={`${CARD} divide-y divide-[var(--dcc-divider)]`}>
          <div className={ROW}>
            <Link2 size={18} className="shrink-0 text-[var(--dcc-secondary)]" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">显示完整 URL</div>
              <p className="text-[11.5px] text-[var(--dcc-muted)]">
                关闭时地址栏隐藏 https:// 与结尾斜杠;聚焦输入时始终显示完整地址。
              </p>
            </div>
            <SettingsSwitch label="显示完整 URL" checked={showFullUrl} onChange={setShowFullUrl} />
          </div>

          <div className={ROW}>
            <FolderOpen size={18} className="shrink-0 text-[var(--dcc-secondary)]" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">浏览器数据位置</div>
              <p className="min-w-0 truncate font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                {profileDir ?? '~/.dcc-buddy/browser-profile'}
              </p>
            </div>
          </div>

          <div className={ROW}>
            <Eraser size={18} className="shrink-0 text-[var(--dcc-secondary)]" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">清除浏览数据</div>
              <p className="text-[11.5px] text-[var(--dcc-muted)]">
                清除内置浏览器的 Cookie、缓存和站点数据,已登录的网站需要重新登录。
              </p>
            </div>
            {confirming ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void clearData()}
                  className="whitespace-nowrap rounded-[7px] border border-[var(--dcc-warning)] px-2.5 py-1 text-[11.5px] text-[var(--dcc-warning)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
                >
                  {busy ? '清除中…' : '确认清除'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                  className="whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] px-2.5 py-1 text-[11.5px] hover:bg-[var(--dcc-hover)]"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                className="shrink-0 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] px-2.5 py-1 text-[11.5px] hover:bg-[var(--dcc-hover)]"
              >
                清除数据
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
