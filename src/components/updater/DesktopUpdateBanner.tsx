import { Download, Loader2, Rocket, X } from 'lucide-react';
import {
  formatByteSize,
  useDesktopUpdaterStore,
} from '../../services/desktopUpdater';

export function DesktopUpdateBanner() {
  const {
    phase,
    channel,
    availableVersion,
    percent,
    downloadedBytes,
    totalBytes,
    bannerDismissedVersion,
    installUpdate,
    dismissBanner,
  } = useDesktopUpdaterStore();

  const isActionable =
    phase === 'available' ||
    phase === 'downloading' ||
    phase === 'installing' ||
    phase === 'ready';

  if (!isActionable || !availableVersion) {
    return null;
  }
  if (phase === 'available' && bannerDismissedVersion === availableVersion) {
    return null;
  }

  const isBusy = phase === 'downloading' || phase === 'installing';

  return (
    <div
      role="region"
      aria-label="桌面客户端版本更新提示"
      className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-4 py-2 text-[12px] text-[var(--dcc-text)]"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
          <Rocket size={13} />
        </span>
        <div className="min-w-0 truncate">
          {phase === 'downloading' ? (
            <span>
              正在下载签名更新包 <strong>v{availableVersion}</strong> ({percent}%
              {totalBytes
                ? ` · ${formatByteSize(downloadedBytes)} / ${formatByteSize(totalBytes)}`
                : ''}
              )…
            </span>
          ) : phase === 'installing' ? (
            <span>
              正在安全关闭本地 Sidecar 并安装 <strong>v{availableVersion}</strong>…
            </span>
          ) : phase === 'ready' ? (
            <span>
              <strong>DCC Buddy v{availableVersion}</strong> 已就绪，即将重启以完成版本切换。
            </span>
          ) : (
            <span>
              发现新版本 <strong>DCC Buddy v{availableVersion}</strong>
              <span className="ml-1.5 rounded border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                {channel === 'nightly' ? 'Nightly' : 'Stable'}
              </span>
            </span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {isBusy && (
          <div className="h-1.5 w-28 overflow-hidden rounded-full bg-[var(--dcc-canvas)]">
            <div
              className="h-full rounded-full bg-[var(--dcc-text)] transition-all"
              style={{ width: `${Math.max(4, percent)}%` }}
            />
          </div>
        )}

        {phase === 'available' && (
          <button
            type="button"
            onClick={() => void installUpdate({ restartAfterInstall: true })}
            className="inline-flex h-[27px] items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
          >
            <Download size={12} />
            <span>立即更新并重启</span>
          </button>
        )}

        {isBusy && (
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--dcc-muted)]">
            <Loader2 size={12} className="animate-spin" />
            <span>{percent}%</span>
          </span>
        )}

        {phase === 'available' && (
          <button
            type="button"
            onClick={dismissBanner}
            title="稍后提醒"
            className="rounded-md p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <X size={13} />
          </button>
        )}
      </div>
    </div>
  );
}
