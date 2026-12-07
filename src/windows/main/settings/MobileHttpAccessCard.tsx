import { useCallback, useEffect, useState } from 'react';
import { Check, Cloud, Copy, QrCode, RefreshCw, ShieldAlert, Smartphone, Wifi } from 'lucide-react';
import {
  createMobilePairingTicket,
  getMobileNetworkStatus,
} from '../../../api/artifactsClient';
import { SvgQrCode } from '../../../components/qr/SvgQrCode';
import type { MobileNetworkStatus, MobilePairTicketPayload } from '../../../types/artifacts';
import { CloudRelayTunnelSection } from './CloudRelayTunnelSection';

export function MobileHttpAccessCard() {
  const [network, setNetwork] = useState<MobileNetworkStatus | null>(null);
  const [ticket, setTicket] = useState<MobilePairTicketPayload | null>(null);
  const [selectedUrlIdx, setSelectedUrlIdx] = useState(0);
  const [loading, setLoading] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [remainingSecs, setRemainingSecs] = useState(0);

  const loadNetwork = useCallback(async () => {
    try {
      const status = await getMobileNetworkStatus();
      setNetwork(status);
    } catch {
      // CueMesh temporarily offline
    }
  }, []);

  useEffect(() => {
    void loadNetwork();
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
    try {
      const created = await createMobilePairingTicket('手机端 HTTP 工作台');
      setTicket(created);
      const relayIdx = created.relay_redeem_url
        ? created.redeem_urls.indexOf(created.relay_redeem_url)
        : -1;
      setSelectedUrlIdx(relayIdx >= 0 ? relayIdx : 0);
      await loadNetwork();
    } finally {
      setLoading(false);
    }
  };

  const activeQrUrl =
    ticket?.redeem_urls?.[selectedUrlIdx] || ticket?.primary_redeem_url || '';

  const copyLink = async (text: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 1800);
  };

  return (
    <section className="space-y-3.5 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Smartphone size={15} className="text-[var(--dcc-text)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
              手机端 HTTP 访问与免密扫码配对 (CueMesh 单端口网关)
            </h2>
          </div>
          <p className="text-[11.5px] text-[var(--dcc-muted)]">
            对标本地 Monica 无头守护进程模式：由 <code>CueMesh</code> 单端口统一托管响应式 Web
            工作台、多车道对话、3D/EXR 流式预览与 A2UI 远程审批，手机无需暴露多端口。
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void handleGenerateQr()}
          className="inline-flex h-[32px] shrink-0 items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
        >
          {loading ? <RefreshCw size={12} className="animate-spin" /> : <QrCode size={13} />}
          <span>{ticket && remainingSecs > 0 ? '刷新配对二维码' : '生成手机扫码配对码'}</span>
        </button>
      </div>

      {network && (
        <div className="grid gap-2 sm:grid-cols-3">
          <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2">
            <div className="text-[10.5px] text-[var(--dcc-muted)]">监听地址 / 模式</div>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
              <Wifi size={12} className="text-emerald-400" />
              <span>{network.bind}</span>
              <span className="text-[10.5px] text-[var(--dcc-muted)]">({network.mode})</span>
            </div>
          </div>
          <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2">
            <div className="text-[10.5px] text-[var(--dcc-muted)]">局域网 / Tailscale 可达 IP</div>
            <div className="mt-0.5 truncate font-mono-tabular text-[12px] text-[var(--dcc-text)]">
              {network.lan_hosts.join(' · ')}
            </div>
          </div>
          <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2">
            <div className="text-[10.5px] text-[var(--dcc-muted)]">已配对移动设备</div>
            <div className="mt-0.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]">
              {network.paired_sessions.length} 台在线会话
            </div>
          </div>
        </div>
      )}

      {network?.loopback_only && !network?.relay_connected && (
        <div className="flex items-start gap-2 rounded-[11px] border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11.5px] text-[var(--dcc-secondary)]">
          <ShieldAlert size={14} className="mt-0.5 shrink-0 text-amber-400" />
          <div>
            当前 CueMesh 默认仅监听本机回环（<code>{network.bind}</code>）。同机浏览器可直接验证移动端布局；若需实体手机通过
            Wi-Fi / Tailscale 直连，请以{' '}
            <code className="font-mono-tabular">
              cuemesh serve --mode remote --bind 0.0.0.0:{network.port} --token &lt;TOKEN&gt;
            </code>{' '}
            启动服务。
          </div>
        </div>
      )}

      <CloudRelayTunnelSection onStatusChange={() => void loadNetwork()} />

      {ticket && remainingSecs > 0 && activeQrUrl && (
        <div className="flex flex-col items-center gap-4 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-4 sm:flex-row">
          <div className="shrink-0 rounded-[12px] bg-white p-2.5 shadow-sm">
            <SvgQrCode value={activeQrUrl} size={148} />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
                手机相机 / 浏览器扫码即免密登录
              </span>
              <span className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                单次有效 · {remainingSecs}s
              </span>
            </div>
            <p className="text-[11.5px] text-[var(--dcc-muted)]">
              扫码后自动核销一次性票据并下发 12 小时 <code>HttpOnly</code> 会话 Cookie，无需在手机键盘输入长
              Token。
            </p>
            {ticket.redeem_urls.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {ticket.redeem_urls.map((url, idx) => {
                  const isRelay = Boolean(ticket.relay_redeem_url && url === ticket.relay_redeem_url);
                  const label = isRelay
                    ? '4G/5G 云端中继'
                    : ticket.lan_hosts[idx] || `LAN #${idx + 1}`;
                  return (
                    <button
                      key={url}
                      type="button"
                      onClick={() => setSelectedUrlIdx(idx)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono-tabular text-[11px] ${
                        selectedUrlIdx === idx
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
                      }`}
                    >
                      {isRelay && <Cloud size={11} />}
                      <span>{label}</span>
                    </button>
                  );
                })}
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
                className="inline-flex h-[30px] shrink-0 items-center gap-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
              >
                {copiedUrl ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedUrl ? '已复制' : '复制链接'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
