import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppWindow, Globe, Compass, MonitorCog, RefreshCw, Trash2 } from 'lucide-react';
import {
  BROWSER_EXTENSION_STORE_URL,
  DEFAULT_COMPUTER_CONTROL_SETTINGS,
  getBrowserExtensionStatus,
  getComputerControlSettings,
  installBrowserNativeHost,
  isAppAllowed,
  isComputerControlAvailable,
  listComputerControlApps,
  saveComputerControlSettings,
  withAppAllowed,
  type BrowserExtensionStatus,
  type ComputerControlSettings,
  type ControlledBrowser,
  type DetectedApp,
} from '../../../api/computerControlClient';

const BROWSERS: Array<{ id: ControlledBrowser; label: string; icon: typeof Globe }> = [
  { id: 'chrome', label: 'Google Chrome', icon: Compass },
  { id: 'edge', label: 'Microsoft Edge', icon: Globe },
];

const CARD = 'rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]';
const ROW = 'flex items-center gap-3 px-4 py-3';

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-[20px] w-[34px] shrink-0 rounded-full transition-colors disabled:opacity-40 ${
        checked ? 'bg-[var(--dcc-text)]' : 'bg-[var(--dcc-border-strong)]'
      }`}
    >
      <span
        className={`absolute top-[2px] h-[16px] w-[16px] rounded-full bg-[var(--dcc-canvas)] transition-all ${
          checked ? 'left-[16px]' : 'left-[2px]'
        }`}
      />
    </button>
  );
}

/**
 * Codex-style "Computer control" page: always-allowed apps, per-browser extension
 * state and a master switch. Everything defaults to off; nothing is detected until
 * the person opens this page.
 */
export function ComputerControlPage() {
  const available = isComputerControlAvailable();
  const [settings, setSettings] = useState<ComputerControlSettings>(DEFAULT_COMPUTER_CONTROL_SETTINGS);
  const [apps, setApps] = useState<DetectedApp[]>([]);
  const [browsers, setBrowsers] = useState<Partial<Record<ControlledBrowser, BrowserExtensionStatus>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshBrowsers = useCallback(async () => {
    const entries = await Promise.all(
      BROWSERS.map(async ({ id }) => {
        try {
          return [id, await getBrowserExtensionStatus(id)] as const;
        } catch {
          return [id, undefined] as const;
        }
      }),
    );
    setBrowsers(Object.fromEntries(entries.filter(([, status]) => status)));
  }, []);

  const refreshApps = useCallback(async () => {
    setBusy('apps');
    try {
      setApps(await listComputerControlApps());
      setError(null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    if (!available) return;
    void getComputerControlSettings().then(setSettings).catch((cause) => setError(errorText(cause)));
    void refreshApps();
    void refreshBrowsers();
  }, [available, refreshApps, refreshBrowsers]);

  const persist = useCallback(async (next: ComputerControlSettings) => {
    setSettings(next);
    try {
      setSettings(await saveComputerControlSettings(next));
      setError(null);
    } catch (cause) {
      setError(errorText(cause));
    }
  }, []);

  const installHost = useCallback(
    async (browser: ControlledBrowser) => {
      setBusy(browser);
      try {
        const status = await installBrowserNativeHost(browser);
        setBrowsers((prev) => ({ ...prev, [browser]: status }));
        setError(null);
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  // Allowed apps that are not running still need a row so they can be revoked.
  const allowedRows = useMemo(
    () =>
      settings.allowed_apps.map((item) => ({
        ...item,
        running: apps.some((app) => app.id === item.id && app.running),
      })),
    [apps, settings.allowed_apps],
  );
  const candidates = useMemo(
    () => apps.filter((app) => !isAppAllowed(settings, app)),
    [apps, settings],
  );

  if (!available) {
    return (
      <section className={`${CARD} p-4 text-[12.5px] text-[var(--dcc-muted)]`}>
        电脑操控仅在桌面客户端可用。手机与外部访问端无法授权本机应用。
      </section>
    );
  }

  return (
    <div className="space-y-5" data-testid="computer-control-settings">
      {error && (
        <div role="alert" className="rounded-[12px] border border-[var(--dcc-warning)] px-3 py-2 text-[12px] text-[var(--dcc-warning)]">
          {error}
        </div>
      )}

      <section className={CARD} aria-label="通用电脑操控">
        <div className={ROW}>
          <MonitorCog size={18} className="shrink-0 text-[var(--dcc-secondary)]" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium">通用电脑操控</div>
            <p className="text-[11.5px] text-[var(--dcc-muted)]">
              允许 Agent 查看并操作已授权的桌面应用。默认关闭,首次操作未授权应用时会先询问。
            </p>
          </div>
          <Switch
            label="通用电脑操控"
            checked={settings.general_enabled}
            onChange={(next) => void persist({ ...settings, general_enabled: next })}
          />
        </div>
      </section>

      <section aria-label="始终允许的应用" className="space-y-2">
        <h3 className="px-1 text-[12.5px] font-semibold text-[var(--dcc-text)]">始终允许的应用</h3>
        <div className={`${CARD} divide-y divide-[var(--dcc-divider)]`}>
          {allowedRows.length === 0 && (
            <div className="px-4 py-3 text-[12px] text-[var(--dcc-muted)]">
              还没有始终允许的应用。从下方「检测到的应用」中添加。
            </div>
          )}
          {allowedRows.map((item) => (
            <div key={item.id} className={ROW}>
              <AppWindow size={18} className="shrink-0 text-[var(--dcc-secondary)]" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{item.name}</div>
                <p className="min-w-0 truncate text-[11.5px] text-[var(--dcc-muted)]">
                  {item.running ? '运行中 · ' : ''}
                  {item.path ?? 'Agent 无需再次询问即可使用此应用'}
                </p>
              </div>
              <button
                type="button"
                aria-label={`撤销 ${item.name}`}
                title="撤销授权"
                onClick={() => void persist(withAppAllowed(settings, item, false))}
                className="inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] text-[var(--dcc-warning)] hover:bg-[var(--dcc-hover)]"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="浏览器控制" className="space-y-2">
        <h3 className="px-1 text-[12.5px] font-semibold text-[var(--dcc-text)]">控制</h3>
        <div className={`${CARD} divide-y divide-[var(--dcc-divider)]`}>
          {BROWSERS.map(({ id, label, icon: Icon }) => {
            const status = browsers[id];
            const registered = status?.native_host_registered === true;
            return (
              <div key={id} className={ROW} data-testid={`browser-row-${id}`}>
                <Icon size={18} className="shrink-0 text-[var(--dcc-secondary)]" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">{label}</div>
                  <p className="min-w-0 truncate text-[11.5px] text-[var(--dcc-muted)]">
                    {registered ? '● 浏览器扩展通道已就绪' : '未配置扩展通道'}
                  </p>
                </div>
                {!registered && (
                  <>
                    <a
                      href={BROWSER_EXTENSION_STORE_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] px-2.5 py-1 text-[11.5px] hover:bg-[var(--dcc-hover)]"
                    >
                      获取扩展
                    </a>
                    <button
                      type="button"
                      disabled={busy === id}
                      onClick={() => void installHost(id)}
                      className="shrink-0 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] px-2.5 py-1 text-[11.5px] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
                    >
                      {busy === id ? '配置中…' : '配置通道'}
                    </button>
                  </>
                )}
                <Switch
                  label={`${label} 控制`}
                  checked={settings[id].enabled}
                  disabled={!registered}
                  onChange={(next) => void persist({ ...settings, [id]: { enabled: next } })}
                />
              </div>
            );
          })}
        </div>
      </section>

      <section aria-label="检测到的应用" className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-[12.5px] font-semibold text-[var(--dcc-text)]">检测到的应用</h3>
          <button
            type="button"
            onClick={() => void refreshApps()}
            disabled={busy === 'apps'}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] px-2 py-1 text-[11.5px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
          >
            <RefreshCw size={12} className={busy === 'apps' ? 'animate-spin' : ''} />
            刷新
          </button>
        </div>
        <div className={`${CARD} max-h-[320px] divide-y divide-[var(--dcc-divider)] overflow-y-auto`}>
          {candidates.length === 0 && (
            <div className="px-4 py-3 text-[12px] text-[var(--dcc-muted)]">
              {busy === 'apps' ? '正在检测…' : '没有可添加的应用。'}
            </div>
          )}
          {candidates.map((app) => (
            <div key={app.id} className={ROW}>
              <AppWindow size={18} className="shrink-0 text-[var(--dcc-secondary)]" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{app.name}</div>
                <p className="min-w-0 truncate text-[11.5px] text-[var(--dcc-muted)]">
                  {app.running ? '运行中' : '未运行'}
                  {app.path ? ` · ${app.path}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void persist(withAppAllowed(settings, app, true))}
                className="shrink-0 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] px-2.5 py-1 text-[11.5px] hover:bg-[var(--dcc-hover)]"
              >
                始终允许
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
