import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  RefreshCw,
  Rocket,
  ShieldCheck,
} from 'lucide-react';
import {
  formatByteSize,
  useDesktopUpdaterStore,
  type DesktopReleaseChannel,
} from '../../services/desktopUpdater';

export function DesktopUpdateCard() {
  const {
    phase,
    channel,
    autoUpdateEnabled,
    currentVersion,
    availableVersion,
    notes,
    percent,
    downloadedBytes,
    totalBytes,
    lastCheckedAt,
    errorMessage,
    setChannel,
    setAutoUpdateEnabled,
    checkForUpdate,
    installUpdate,
  } = useDesktopUpdaterStore();

  const [notesExpanded, setNotesExpanded] = useState(false);

  useEffect(() => {
    if (phase === 'idle') {
      void checkForUpdate({ silentAutoInstall: false });
    }
  }, [phase, checkForUpdate]);

  const isBusy = phase === 'checking' || phase === 'downloading' || phase === 'installing';

  const statusText = (() => {
    switch (phase) {
      case 'checking':
        return `正在校验 ${channel === 'nightly' ? 'Nightly' : 'Stable'} 签名发布源…`;
      case 'available':
        return `发现新版本 v${availableVersion}（Minisign 签名已就绪），可一键替换升级。`;
      case 'downloading':
        return `正在下载更新包 v${availableVersion || ''} · ${percent}%${
          totalBytes
            ? ` (${formatByteSize(downloadedBytes)} / ${formatByteSize(totalBytes)})`
            : ''
        }`;
      case 'installing':
        return '正在安全关闭本地 Sidecar 守护进程并执行安装替换…';
      case 'ready':
        return `v${availableVersion || ''} 安装完成，正在重启桌面端…`;
      case 'current':
        return `当前 v${currentVersion} 已是 ${
          channel === 'nightly' ? 'Nightly' : 'Stable'
        } 通道最新版本。`;
      case 'no-release':
        return `当前运行 v${currentVersion} 本地构建（GitHub Releases 尚未发布首个远端版本包）。`;
      case 'web-mode':
        return '当前通过 HTTP / Web 工作台访问，客户端二进制由宿主机 CueMesh / Desktop 统一托管。';
      case 'error':
        return errorMessage || '检查桌面更新失败，请稍后重试。';
      default:
        return `当前版本 v${currentVersion}`;
    }
  })();

  const statusBadge = (() => {
    if (phase === 'available') {
      return {
        label: `可升级 v${availableVersion}`,
        cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
      };
    }
    if (phase === 'downloading' || phase === 'installing') {
      return {
        label: `更新中 ${percent}%`,
        cls: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      };
    }
    if (phase === 'error') {
      return {
        label: '检查异常',
        cls: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
      };
    }
    return {
      label: `v${currentVersion}`,
      cls: 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)]',
    };
  })();

  return (
    <section className="space-y-3.5 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
              <Rocket size={13} />
            </span>
            <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
              DCC Buddy 桌面客户端自动更新 (Tauri v2 Minisign 签名)
            </h2>
            <span
              className={`rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] ${statusBadge.cls}`}
            >
              {statusBadge.label}
            </span>
          </div>
          <p className="text-[11.5px] leading-relaxed text-[var(--dcc-muted)]">
            支持 Windows (NSIS / MSI)、macOS (Apple Silicon &amp; Intel) 与 Linux (AppImage / DEB)
            多架构签名构建物；替换安装前自动释放本地 Sidecar 文件句柄，避免覆盖锁冲突。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5 text-[11px]">
            {(['stable', 'nightly'] as DesktopReleaseChannel[]).map((ch) => (
              <button
                key={ch}
                type="button"
                disabled={isBusy}
                onClick={() => void setChannel(ch)}
                className={`rounded-[6px] px-2.5 py-1 transition-colors disabled:opacity-50 ${
                  channel === ch
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]'
                }`}
              >
                {ch === 'stable' ? 'Stable 正式版' : 'Nightly 预览版'}
              </button>
            ))}
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={autoUpdateEnabled}
            onClick={() => setAutoUpdateEnabled(!autoUpdateEnabled)}
            className={`inline-flex h-[30px] items-center gap-1.5 rounded-full border px-3 text-[11.5px] transition-colors ${
              autoUpdateEnabled
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                autoUpdateEnabled ? 'bg-emerald-400' : 'bg-[var(--dcc-muted)]'
              }`}
            />
            <span>{autoUpdateEnabled ? '后台自动更新：开启' : '后台自动更新：关闭'}</span>
          </button>

          <button
            type="button"
            disabled={isBusy || phase === 'web-mode'}
            onClick={() => void checkForUpdate({ silentAutoInstall: false })}
            className="inline-flex h-[30px] items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] disabled:opacity-45"
          >
            <RefreshCw size={12} className={phase === 'checking' ? 'animate-spin' : ''} />
            <span>检查更新</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5 text-[11.5px]">
        <div className="flex min-w-0 items-center gap-2 text-[var(--dcc-secondary)]">
          {phase === 'current' || phase === 'no-release' ? (
            <CheckCircle2 size={14} className="shrink-0 text-emerald-400" />
          ) : phase === 'checking' || phase === 'downloading' || phase === 'installing' ? (
            <Loader2 size={14} className="shrink-0 animate-spin text-[var(--dcc-text)]" />
          ) : (
            <ShieldCheck size={14} className="shrink-0 text-[var(--dcc-muted)]" />
          )}
          <span className="truncate">{statusText}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {lastCheckedAt && (
            <span className="hidden font-mono-tabular text-[10.5px] text-[var(--dcc-muted)] sm:inline">
              上次检查 {new Date(lastCheckedAt).toLocaleTimeString()}
            </span>
          )}

          {(phase === 'available' || phase === 'downloading' || phase === 'installing') && (
            <button
              type="button"
              disabled={phase !== 'available'}
              onClick={() => void installUpdate({ restartAfterInstall: true })}
              className="inline-flex h-[28px] items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
            >
              <Download size={12} />
              <span>{phase === 'available' ? '立即下载并重启更新' : `安装中 ${percent}%`}</span>
            </button>
          )}
        </div>
      </div>

      {(phase === 'downloading' || phase === 'installing') && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--dcc-canvas)]">
          <div
            className="h-full rounded-full bg-[var(--dcc-text)] transition-all"
            style={{ width: `${Math.max(3, percent)}%` }}
          />
        </div>
      )}

      {notes && (
        <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2">
          <button
            type="button"
            onClick={() => setNotesExpanded((v) => !v)}
            className="flex w-full items-center justify-between text-left text-[11px] font-medium text-[var(--dcc-secondary)]"
          >
            <span>版本更新说明 (v{availableVersion})</span>
            {notesExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
          {notesExpanded && (
            <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-[var(--dcc-muted)]">
              {notes}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}

export default DesktopUpdateCard;
