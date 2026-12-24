import { useCallback, useEffect, useState } from 'react';
import { Bug, RefreshCw } from 'lucide-react';
import {
  getDebugBridgeStatus,
  restartApp,
  setDebugBridge,
  type DebugBridgeStatus,
} from '../../../api/debugBridge';

/**
 * Opt-in automation endpoint.
 *
 * Debug builds ship with it on; a released build only opens the CDP port after
 * the person turns it on here, because anything that can drive the UI can also
 * read what is on screen. The switch needs a restart: WebView2 reads the policy
 * while it creates the browser process.
 */
export function DevBridgeCard() {
  const [status, setStatus] = useState<DebugBridgeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await getDebugBridgeStatus());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = useCallback(async () => {
    if (!status || busy) return;
    setBusy(true);
    try {
      setStatus(await setDebugBridge(!status.enabled));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [busy, status]);

  return (
    <section
      aria-label="自动化调试桥"
      className="rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
    >
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Bug size={14} className="text-[var(--dcc-secondary)]" />
          <h3 className="text-[13px] font-medium">自动化调试桥</h3>
        </div>
        <span
          className="rounded-full px-2 py-0.5 text-[10.5px]"
          data-state={status?.enabled ? 'on' : 'off'}
          style={{
            background: status?.enabled ? 'rgba(34,197,94,0.12)' : 'var(--dcc-hover)',
            color: status?.enabled ? '#22c55e' : 'var(--dcc-muted)',
          }}
        >
          {status?.enabled ? '已开启' : '已关闭'}
        </span>
      </header>

      <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
        开启后本机其他工具可以通过 CDP 连接并驱动这个客户端，用于自动化测试。
        {status?.developmentBuild ? ' 当前是开发构建，默认已开启。' : ' 正式版需要手动开启，并重启生效。'}
      </p>

      {status ? (
        <dl className="mt-2 space-y-1 font-mono text-[10.5px] text-[var(--dcc-muted)]">
          <div className="flex gap-2">
            <dt className="shrink-0">端点</dt>
            <dd className="truncate">{status.endpoint}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="shrink-0">端口</dt>
            <dd>{status.port}</dd>
          </div>
        </dl>
      ) : null}

      {error ? (
        <p className="mt-2 text-[11px] text-[#f0a3a3]">{error}</p>
      ) : null}

      {status?.restartRequired ? (
        <p className="mt-2 text-[11px] text-[#eab978]">设置已保存，重启后生效。</p>
      ) : null}

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={() => void toggle()}
          disabled={busy || !status}
          className="rounded bg-[var(--dcc-ink-btn)] px-2.5 py-1.5 text-[11px] text-[var(--dcc-ink-btn-fg)] disabled:opacity-50"
        >
          {status?.enabled ? '关闭调试桥' : '开启调试桥'}
        </button>
        {status?.restartRequired ? (
          <button
            type="button"
            onClick={() => void restartApp()}
            className="inline-flex items-center gap-1 rounded border border-[var(--dcc-border-strong)] px-2.5 py-1.5 text-[11px] text-[var(--dcc-text)]"
          >
            <RefreshCw size={11} /> 立即重启
          </button>
        ) : null}
      </div>
    </section>
  );
}
