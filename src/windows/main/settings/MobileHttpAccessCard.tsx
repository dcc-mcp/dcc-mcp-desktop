import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  Cloud,
  Copy,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Terminal,
  Wifi,
} from 'lucide-react';
import {
  createMobilePairingTicket,
  getMobileNetworkStatus,
} from '../../../api/artifactsClient';
import {
  diagnoseLanAccess,
  getCueMeshHostStatus,
  isTauriRuntime,
  setCueMeshLanAccess,
  type LanDiagnosticsReport,
} from '../../../api/workbenchCommands';
import { SvgQrCode } from '../../../components/qr/SvgQrCode';
import type { MobileNetworkStatus, MobilePairTicketPayload } from '../../../types/artifacts';
import { CloudRelayTunnelSection } from './CloudRelayTunnelSection';

interface ResolvedQrOption {
  url: string;
  label: string;
  isRelay: boolean;
}

function buildVerifiedQrOptions(
  ticket: MobilePairTicketPayload | null,
  diagnostics: LanDiagnosticsReport | null,
  port: number,
  relayLabel: string,
  lanListening: boolean,
): ResolvedQrOption[] {
  if (!ticket) return [];
  const options: ResolvedQrOption[] = [];
  const seen = new Set<string>();

  if (ticket.relay_redeem_url) {
    options.push({ url: ticket.relay_redeem_url, label: relayLabel, isRelay: true });
    seen.add(ticket.relay_redeem_url);
  }

  // Extract ticket query path from any existing redeem URL so we can attach verified physical NIC IPs.
  let redeemPath = `/api/v1/web-auth/pair/redeem?ticket=${encodeURIComponent(ticket.ticket)}`;
  const sampleUrl = ticket.redeem_urls[0] || ticket.primary_redeem_url;
  if (sampleUrl) {
    try {
      const parsed = new URL(sampleUrl);
      redeemPath = `${parsed.pathname}${parsed.search}`;
    } catch {
      // Keep canonical fallback path
    }
  }

  // Only synthesize LAN candidate URLs when the listener is actually bound to LAN (not loopback-only).
  if (lanListening && diagnostics && diagnostics.candidates.length > 0) {
    for (const cand of diagnostics.candidates) {
      const url = `http://${cand.ip}:${port}${redeemPath}`;
      if (seen.has(url)) continue;
      seen.add(url);
      options.push({
        url,
        label: `${cand.adapterName} · ${cand.ip}`,
        isRelay: false,
      });
    }
  }

  for (let idx = 0; idx < ticket.redeem_urls.length; idx += 1) {
    const url = ticket.redeem_urls[idx];
    if (!url || seen.has(url)) continue;
    const isRelay = Boolean(ticket.relay_redeem_url && url === ticket.relay_redeem_url);
    seen.add(url);
    options.push({
      url,
      label: isRelay ? relayLabel : ticket.lan_hosts[idx] || `LAN #${idx + 1}`,
      isRelay,
    });
  }

  return options;
}

export function MobileHttpAccessCard() {
  const { t } = useTranslation();
  const [network, setNetwork] = useState<MobileNetworkStatus | null>(null);
  const [diagnostics, setDiagnostics] = useState<LanDiagnosticsReport | null>(null);
  const [ticket, setTicket] = useState<MobilePairTicketPayload | null>(null);
  const [selectedUrlIdx, setSelectedUrlIdx] = useState(0);
  const [loading, setLoading] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedFwCmd, setCopiedFwCmd] = useState(false);
  const [remainingSecs, setRemainingSecs] = useState(0);
  const [togglingLan, setTogglingLan] = useState(false);
  const [lanManagedByDesktop, setLanManagedByDesktop] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadDiagnostics = useCallback(() => {
    void diagnoseLanAccess()
      .then((diag) => {
        if (diag) setDiagnostics(diag);
      })
      .catch(() => {
        // Diagnostics are advisory and must never block network controls.
      });
  }, []);

  const loadNetwork = useCallback(async () => {
    try {
      const [status, host] = await Promise.all([
        getMobileNetworkStatus(),
        getCueMeshHostStatus(),
      ]);
      setNetwork(status);
      setLanManagedByDesktop(host?.mode === 'inproc');
      setActionError(null);
      loadDiagnostics();
      return true;
    } catch {
      // Embedded CueMesh may still be finishing startup on first render
      return false;
    }
  }, [loadDiagnostics]);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | null = null;
    void loadNetwork().then((ok) => {
      if (!ok && !cancelled) {
        retryTimer = window.setTimeout(() => {
          if (!cancelled) void loadNetwork();
        }, 1200);
      }
    });
    return () => {
      cancelled = true;
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, [loadNetwork]);

  useEffect(() => {
    if (!ticket) {
      setRemainingSecs(0);
      return;
    }
    const updateRemaining = () => {
      const left = Math.max(0, ticket.expires_at - Math.floor(Date.now() / 1000));
      setRemainingSecs(left);
    };
    updateRemaining();
    const timer = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(timer);
  }, [ticket]);

  const handleGenerateQr = async () => {
    setLoading(true);
    setActionError(null);
    try {
      const created = await createMobilePairingTicket(
        t('mobileAccess.deviceLabel', 'Mobile HTTP Workbench'),
      );
      setTicket(created);
      setSelectedUrlIdx(0);
      await loadNetwork();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : t('mobileAccess.qrError', 'Failed to generate mobile pairing QR code'),
      );
    } finally {
      setLoading(false);
    }
  };

  const handleToggleLanAccess = async (nextEnabled: boolean) => {
    setTogglingLan(true);
    setActionError(null);
    try {
      await setCueMeshLanAccess(nextEnabled);
      setTicket(null);
      await loadNetwork();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : t('mobileAccess.lanToggleError', 'Failed to toggle LAN listener mode'),
      );
    } finally {
      setTogglingLan(false);
    }
  };

  const qrOptions = useMemo(
    () =>
      buildVerifiedQrOptions(
        ticket,
        diagnostics,
        network?.port ?? 17342,
        t('mobileAccess.cloudRelayLabel', '4G/5G Cloud Relay'),
        network?.loopback_only === false,
      ),
    [ticket, diagnostics, network?.port, network?.loopback_only, t],
  );

  const activeQrUrl =
    qrOptions[selectedUrlIdx]?.url || qrOptions[0]?.url || ticket?.primary_redeem_url || '';

  const copyLink = async (text: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 1800);
  };

  const copyFirewallCommand = async (cmd: string) => {
    if (!cmd) return;
    await navigator.clipboard.writeText(cmd);
    setCopiedFwCmd(true);
    setTimeout(() => setCopiedFwCmd(false), 1800);
  };

  const displayLanSummary = useMemo(() => {
    if (diagnostics && diagnostics.candidates.length > 0) {
      return diagnostics.candidates.map((c) => `${c.adapterName} · ${c.ip}`).join(' | ');
    }
    return (network?.lan_hosts ?? []).join(' · ') || '—';
  }, [diagnostics, network?.lan_hosts]);

  return (
    <section className="space-y-3.5 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Smartphone size={15} className="text-[var(--dcc-text)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
              {t(
                'mobileAccess.title',
                'Mobile HTTP Access & Passwordless QR Pairing (CueMesh Single-Port Gateway)',
              )}
            </h2>
          </div>
          <p className="text-[11.5px] text-[var(--dcc-muted)]">
            {t(
              'mobileAccess.subtitle',
              'Powered by the local CueMesh single-port daemon: serves the responsive Web workbench, synced chat threads, live viewport streaming, and remote approvals without exposing multiple ports.',
            )}
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void handleGenerateQr()}
          className="inline-flex h-[32px] shrink-0 items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium whitespace-nowrap text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
        >
          {loading ? <RefreshCw size={12} className="animate-spin" /> : <QrCode size={13} />}
          <span>
            {ticket && remainingSecs > 0
              ? t('mobileAccess.refreshQr', 'Refresh Pairing QR')
              : t('mobileAccess.generateQr', 'Generate Mobile QR')}
          </span>
        </button>
      </div>

      {network && (
        <div className="grid gap-2 sm:grid-cols-3">
          <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2">
            <div className="text-[10.5px] text-[var(--dcc-muted)]">
              {t('mobileAccess.bindAddress', 'Listen Address / Mode')}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
              <Wifi size={12} className="shrink-0 text-[var(--dcc-connected)]" />
              <span className="truncate">{network.bind}</span>
              <span className="shrink-0 text-[10.5px] text-[var(--dcc-muted)]">
                ({network.mode})
              </span>
            </div>
          </div>
          <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2">
            <div className="text-[10.5px] text-[var(--dcc-muted)]">
              {t('mobileAccess.reachableLan', 'Verified LAN / Tailscale IPs')}
            </div>
            <div
              title={displayLanSummary}
              className="mt-0.5 truncate font-mono-tabular text-[12px] text-[var(--dcc-text)]"
            >
              {displayLanSummary}
            </div>
          </div>
          <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2">
            <div className="text-[10.5px] text-[var(--dcc-muted)]">
              {t('mobileAccess.pairedDevices', 'Paired Mobile Sessions')}
            </div>
            <div className="mt-0.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]">
              {t('mobileAccess.pairedCount', '{{count}} active sessions', {
                count: (network.paired_sessions ?? []).length,
              })}
            </div>
          </div>
        </div>
      )}

      {network?.loopback_only && !network?.relay_connected && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border border-[color-mix(in_srgb,var(--dcc-warning)_25%,transparent)] bg-[color-mix(in_srgb,var(--dcc-warning)_10%,transparent)] px-3 py-2.5 text-[11.5px] text-[var(--dcc-secondary)]">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <ShieldAlert size={14} className="mt-0.5 shrink-0 text-[var(--dcc-warning)]" />
            <div>
              {t(
                'mobileAccess.loopbackNotice',
                'Embedded CueMesh defaults to loopback ({{bind}}) to avoid firewall prompts. Enable LAN Wi-Fi listening (protected by a 256-bit token + one-time QR cookie) or configure Cloud Relay below for phone access.',
                { bind: network.bind },
              )}
            </div>
          </div>
          {isTauriRuntime() && lanManagedByDesktop && (
            <button
              type="button"
              disabled={togglingLan}
              onClick={() => void handleToggleLanAccess(true)}
              className="inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-3 text-[11px] font-medium whitespace-nowrap text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
            >
              <Wifi size={11.5} />
              <span>
                {togglingLan
                  ? t('mobileAccess.switching', 'Switching...')
                  : t('mobileAccess.enableLan', 'Enable LAN Wi-Fi (0.0.0.0:{{port}})', {
                      port: network.port,
                    })}
              </span>
            </button>
          )}
        </div>
      )}

      {network && !network.loopback_only && isTauriRuntime() && lanManagedByDesktop && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border border-[color-mix(in_srgb,var(--dcc-connected)_25%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_10%,transparent)] px-3 py-2 text-[11.5px] text-[var(--dcc-secondary)]">
          <div className="flex min-w-0 items-center gap-2">
            <Wifi size={13.5} className="shrink-0 text-[var(--dcc-connected)]" />
            <span className="min-w-0">
              {t(
                'mobileAccess.lanEnabledBanner',
                'LAN Wi-Fi direct access is active ({{bind}} · 256-bit Bearer auth + one-time QR cookie pairing).',
                { bind: network.bind },
              )}
            </span>
          </div>
          <button
            type="button"
            disabled={togglingLan}
            onClick={() => void handleToggleLanAccess(false)}
            className="inline-flex h-[26px] shrink-0 items-center rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] whitespace-nowrap text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] disabled:opacity-50"
          >
            {togglingLan
              ? t('mobileAccess.switching', 'Switching...')
              : t('mobileAccess.revertLoopback', 'Revert to Loopback Only')}
          </button>
        </div>
      )}

      {/* Windows Firewall Inbound Self-Check Banner */}
      {network &&
        !network.loopback_only &&
        diagnostics?.firewallRulePresent === false &&
        diagnostics.firewallFixCommand && (
          <div className="space-y-2 rounded-[11px] border border-[color-mix(in_srgb,var(--dcc-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--dcc-warning)_10%,transparent)] px-3 py-2.5 text-[11.5px] text-[var(--dcc-secondary)]">
            <div className="flex items-start gap-2">
              <ShieldAlert size={14} className="mt-0.5 shrink-0 text-[var(--dcc-warning)]" />
              <div className="min-w-0 flex-1">
                <div className="font-medium text-[var(--dcc-text)]">
                  {t(
                    'mobileAccess.firewallBlockedTitle',
                    'Windows Firewall may block LAN devices (Profile: {{profile}})',
                    { profile: diagnostics.activeNetworkProfile || 'Public' },
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--dcc-muted)]">
                  {t(
                    'mobileAccess.firewallBlockedHint',
                    'No inbound allow rule was found for this executable on the active Windows network profile. Run the command below in an elevated terminal to allow LAN connections:',
                  )}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                <Terminal size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
                <span className="min-w-0 truncate">{diagnostics.firewallFixCommand}</span>
              </div>
              <button
                type="button"
                onClick={() => void copyFirewallCommand(diagnostics.firewallFixCommand!)}
                className="inline-flex h-[28px] shrink-0 items-center gap-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] whitespace-nowrap text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
              >
                {copiedFwCmd ? <Check size={11.5} /> : <Copy size={11.5} />}
                <span>
                  {copiedFwCmd
                    ? t('mobileAccess.copied', 'Copied')
                    : t('mobileAccess.copyCommand', 'Copy Command')}
                </span>
              </button>
            </div>
          </div>
        )}

      {/* Corporate VLAN / AP Isolation Advisory */}
      {network && !network.loopback_only && diagnostics?.corporateVlanWarning && !network.relay_connected && (
        <div className="flex items-start gap-2 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-[11px] text-[var(--dcc-muted)]">
          <Cloud size={13.5} className="mt-0.5 shrink-0 text-[var(--dcc-secondary)]" />
          <div>
            {t(
              'mobileAccess.corporateVlanHint',
              'Detected a corporate wired subnet without a local 192.168.x.x Wi-Fi adapter. If your phone on office Wi-Fi cannot reach this IP due to VLAN/AP isolation, enable Cloud Relay below or connect via Tailscale.',
            )}
          </div>
        </div>
      )}

      {actionError && (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--dcc-warning)_25%,transparent)] bg-[color-mix(in_srgb,var(--dcc-warning)_10%,transparent)] px-3 py-1.5 font-mono-tabular text-[11px] text-[var(--dcc-warning)]">
          {actionError}
        </div>
      )}

      <CloudRelayTunnelSection onStatusChange={() => void loadNetwork()} />

      {ticket && remainingSecs > 0 && activeQrUrl && (
        <div className="flex flex-col items-center gap-4 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-4 sm:flex-row">
          <div className="shrink-0 rounded-[12px] bg-white p-2.5 shadow-sm">
            <SvgQrCode value={activeQrUrl} size={168} label="Mobile Pairing QR Code" />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            {/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(activeQrUrl) && (
              <div className="rounded-[9px] border border-[color-mix(in_srgb,var(--dcc-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--dcc-warning)_10%,transparent)] px-2.5 py-1.5 text-[11px] text-[var(--dcc-secondary)]">
                {t(
                  'mobileAccess.loopbackQrWarning',
                  'This QR code points to loopback (127.0.0.1), which phones cannot reach. Enable LAN Wi-Fi listening or configure Cloud Relay above, then refresh the QR code.',
                )}
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
                {t('mobileAccess.scanToLogin', 'Scan with phone camera or browser to sign in')}
              </span>
              <span className="shrink-0 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                {t('mobileAccess.oneTimeBadge', 'One-time · {{secs}}s', { secs: remainingSecs })}
              </span>
            </div>
            <p className="text-[11.5px] text-[var(--dcc-muted)]">
              {t(
                'mobileAccess.cookieHint',
                'Scanning redeems the one-time ticket and issues a 12-hour HttpOnly session cookie — no manual token entry required.',
              )}
            </p>
            {qrOptions.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {qrOptions.map((opt, idx) => (
                  <button
                    key={opt.url}
                    type="button"
                    onClick={() => setSelectedUrlIdx(idx)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono-tabular text-[11px] whitespace-nowrap ${
                      selectedUrlIdx === idx
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
                    }`}
                  >
                    {opt.isRelay && <Cloud size={11} />}
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={activeQrUrl}
                className="h-[30px] min-w-0 flex-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]"
              />
              <button
                type="button"
                onClick={() => void copyLink(activeQrUrl)}
                className="inline-flex h-[30px] shrink-0 items-center gap-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] whitespace-nowrap text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
              >
                {copiedUrl ? <Check size={12} /> : <Copy size={12} />}
                <span>
                  {copiedUrl
                    ? t('mobileAccess.copied', 'Copied')
                    : t('mobileAccess.copyLink', 'Copy Link')}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
