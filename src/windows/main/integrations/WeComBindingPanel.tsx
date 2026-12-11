import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  KeyRound,
  Link2,
  Loader2,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  beginWecomScanInstall,
  confirmWecomScanSession,
  listWecomInstallations,
  pollWecomScanStatus,
  registerWecomByo,
  removeWecomInstallation,
} from '../../../api/ecosystemClient';
import { SvgQrCode } from '../../../components/qr/SvgQrCode';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type {
  DiscoveredWecomCandidate,
  WecomInstallation,
} from '../../../types/ecosystem';

type WeComBindTab = 'scan' | 'existing';
type ExistingCredMode = 'aibot_longconn' | 'group_webhook';

const SCAN_ERROR_LABELS: Record<string, string> = {
  expired: '二维码已过期，请点击下方重新获取',
  generate_failed: '企业微信二维码生成失败，请重试或改用「绑定已有」',
  integration_unconfigured: '未配置企业微信扫码源 ID，可使用下方连接已有机器人',
  installation_conflict: '该企微机器人已绑定至其他工作区实例',
  bind_failed: '企微授权绑定失败，请重试',
  session_lost: '扫码会话已失效，请重新获取二维码',
};

/**
 * Multica-inspired Enterprise WeChat (`WeCom`) Integration Panel:
 * 1. QR Quick Bind (`scan`): Polled QR session (`/wecom/install/begin` -> `/wecom/install/:id`)
 *    with crisp white-plate QR code, expiry countdown, and 1-click companion confirmation.
 * 2. Bind Existing WeCom (`existing`):
 *    - Auto-discovers existing WeCom bots across CueMesh / `~/.workbuddy/channels.json` for 1-click reuse;
 *    - Supports Multica BYO Smart Bot (`Bot ID` + `Secret` WebSocket long-connection — zero public callback IP!)
 *      as well as existing WeCom Group Webhook bots.
 */
export function WeComBindingPanel({
  agentId,
  agentName,
}: {
  agentId: string;
  agentName: string;
}) {
  const { saveBotBinding, showToast } = useWorkbenchStore();

  const [tab, setTab] = useState<WeComBindTab>('scan');
  const [installations, setInstallations] = useState<WecomInstallation[]>([]);
  const [discovered, setDiscovered] = useState<DiscoveredWecomCandidate[]>([]);
  const [loadingList, setLoadingList] = useState(true);

  // QR Scan Session State
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [providerMode, setProviderMode] = useState<string>('local_companion_qr');
  const [scanStatus, setScanStatus] = useState<string>('creating');
  const [expiresIn, setExpiresIn] = useState<number | null>(null);
  const [pollSec, setPollSec] = useState<number>(2);
  const [scanError, setScanError] = useState<string | null>(null);
  const [sourceIdInput, setSourceIdInput] = useState('');
  const [sourceFoldOpen, setSourceFoldOpen] = useState(false);
  const mountedRef = useRef(true);

  // Bind Existing / BYO Credentials State
  const [credMode, setCredMode] = useState<ExistingCredMode>('aibot_longconn');
  const [botId, setBotId] = useState('');
  const [secret, setSecret] = useState('');
  const [botName, setBotName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const reloadInstallations = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await listWecomInstallations(agentId);
      if (!mountedRef.current) return;
      setInstallations(res.installations ?? []);
      setDiscovered(res.discovered_existing ?? []);
    } catch {
      // Keep graceful empty state
    } finally {
      if (mountedRef.current) setLoadingList(false);
    }
  }, [agentId]);

  const startQrSession = useCallback(async () => {
    setScanStatus('creating');
    setScanError(null);
    setQrUrl(null);
    setSessionId(null);
    try {
      const res = await beginWecomScanInstall(agentId, {
        source_id: sourceIdInput.trim() || undefined,
        bot_name: `${agentName} 企微助手`,
      });
      if (!mountedRef.current) return;
      setSessionId(res.session_id);
      setScanStatus(res.status || 'pending');
      setProviderMode(res.provider_mode || 'local_companion_qr');
      setQrUrl(res.qr_code_url || null);
      if (res.error_reason) setScanError(res.error_reason);
      if (typeof res.expires_in_seconds === 'number') setExpiresIn(res.expires_in_seconds);
      setPollSec(res.poll_interval_seconds || 2);
    } catch (err) {
      if (!mountedRef.current) return;
      setScanStatus('error');
      setScanError(err instanceof Error ? err.message : 'generate_failed');
    }
  }, [agentId, agentName, sourceIdInput]);

  useEffect(() => {
    mountedRef.current = true;
    void reloadInstallations();
    return () => {
      mountedRef.current = false;
    };
  }, [reloadInstallations]);

  useEffect(() => {
    if (tab === 'scan' && !sessionId && scanStatus === 'creating') {
      void startQrSession();
    }
  }, [tab, sessionId, scanStatus, startQrSession]);

  // Bounded session polling loop (mirrors Multica's `WecomChannelAuthorization` effect)
  useEffect(() => {
    if (tab !== 'scan' || !sessionId) return;
    if (scanStatus !== 'creating' && scanStatus !== 'pending') return;

    let cancelled = false;
    let timer: number | null = null;
    const intervalMs = Math.max(1500, pollSec * 1000);

    const poll = async () => {
      if (cancelled) return;
      try {
        const res = await pollWecomScanStatus(agentId, sessionId);
        if (cancelled) return;
        setScanStatus(res.status);
        if (res.qr_code_url) setQrUrl(res.qr_code_url);
        if (typeof res.expires_in_seconds === 'number') setExpiresIn(res.expires_in_seconds);
        if (res.status === 'success') {
          if (res.installation) {
            await syncToWorkbenchBindings(res.installation);
          }
          await reloadInstallations();
          showToast('企业微信智能机器人扫码绑定成功');
          return;
        }
        if (res.status === 'error') {
          setScanError(res.error_reason || 'bind_failed');
          return;
        }
        timer = window.setTimeout(poll, intervalMs);
      } catch {
        if (!cancelled) {
          timer = window.setTimeout(poll, intervalMs);
        }
      }
    };

    timer = window.setTimeout(poll, intervalMs);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, agentId, sessionId, scanStatus, pollSec]);

  const syncToWorkbenchBindings = async (inst: WecomInstallation) => {
    await saveBotBinding({
      agentId,
      platform: 'wecom',
      botName: inst.bot_name || `${agentName} · 企微`,
      appId: inst.bot_id,
      webhookUrl: inst.webhook_url || '',
      secretSign: inst.secret_configured ? 'sealed' : '',
      enabled: true,
      autoReply: true,
    }).catch(() => undefined);
  };

  const handleConfirmCompanionScan = async () => {
    if (!sessionId) return;
    setSubmitting(true);
    try {
      const res = await confirmWecomScanSession(agentId, sessionId, {
        bot_name: `${agentName} · 企微智能机器人`,
      });
      setScanStatus('success');
      await syncToWorkbenchBindings(res.installation);
      await reloadInstallations();
      showToast(`已完成扫码授权并绑定「${res.installation.bot_name}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '扫码确认失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBindDiscovered = async (cand: DiscoveredWecomCandidate) => {
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await registerWecomByo(agentId, {
        bot_id: cand.bot_id,
        bot_name: cand.bot_name,
        webhook_url: cand.webhook_url || undefined,
        mode: 'reused_existing',
        existing_candidate_id: cand.candidate_id,
      });
      await syncToWorkbenchBindings(res.installation);
      await reloadInstallations();
      showToast(`已复用绑定现有企微通道「${cand.bot_name}」`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '绑定已有通道失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleByoSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await registerWecomByo(agentId, {
        mode: credMode,
        bot_id: botId.trim(),
        secret: secret.trim(),
        bot_name: botName.trim() || `${agentName} · 企微助手`,
        webhook_url: webhookUrl.trim() || undefined,
      });
      await syncToWorkbenchBindings(res.installation);
      await reloadInstallations();
      setBotId('');
      setSecret('');
      setBotName('');
      setWebhookUrl('');
      showToast(`已成功绑定已有企业微信机器人「${res.installation.bot_name}」`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '凭证校验失败，请检查 Bot ID 与 Secret');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemove = async (id: string) => {
    await removeWecomInstallation(agentId, id).catch(() => undefined);
    await reloadInstallations();
    showToast('已解绑该企业微信机器人');
  };

  return (
    <div className="space-y-3.5">
      {/* Bound WeCom Installations List */}
      {!loadingList && installations.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-medium text-[var(--dcc-muted)]">
            当前已绑定企微机器人 ({installations.length})
          </div>
          {installations.map((inst) => (
            <div
              key={inst.id}
              className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-[12px]"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#22c55e]" />
                  <strong className="truncate text-[var(--dcc-text)]">{inst.bot_name}</strong>
                  <span className="rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                    {inst.mode === 'group_webhook' ? '群 Webhook' : '长连接智能机器人'}
                  </span>
                </div>
                <div className="mt-0.5 truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                  Bot ID: {inst.bot_id} {inst.secret_configured ? '· 密钥已加密封存' : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleRemove(inst.id)}
                title="解除绑定"
                className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[#ef4444]"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Multica Dual-Method Switch: Scan QR vs Connect Existing */}
      <div className="grid grid-cols-2 gap-1.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-1">
        <button
          type="button"
          onClick={() => setTab('scan')}
          className={`inline-flex h-[30px] items-center justify-center gap-1.5 rounded-[7px] text-[12px] transition-colors ${
            tab === 'scan'
              ? 'bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]'
              : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]'
          }`}
        >
          <QrCode size={13} />
          <span>扫码快捷绑定</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('existing')}
          className={`inline-flex h-[30px] items-center justify-center gap-1.5 rounded-[7px] text-[12px] transition-colors ${
            tab === 'existing'
              ? 'bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]'
              : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]'
          }`}
        >
          <KeyRound size={13} />
          <span>绑定已有企微</span>
        </button>
      </div>

      {/* MODE A: Scan QR Code to Create & Bind WeCom Smart Bot */}
      {tab === 'scan' && (
        <div className="flex flex-col items-center gap-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-4 py-4 text-center">
          {scanStatus === 'creating' && !qrUrl && (
            <div className="flex flex-col items-center gap-2 py-8 text-[12px] text-[var(--dcc-muted)]">
              <Loader2 size={20} className="animate-spin text-[var(--dcc-secondary)]" />
              <span>正在创建企业微信扫码授权会话…</span>
            </div>
          )}

          {scanStatus === 'pending' && providerMode === 'official_wecom_qc' && qrUrl && (
            <>
              <SvgQrCode value={qrUrl} size={184} label="Enterprise WeChat Binding QR Code" />
              <div className="space-y-1">
                <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                  打开企业微信「扫一扫」一键创建并绑定智能机器人
                </div>
                <p className="text-[11px] text-[var(--dcc-muted)]">
                  采用长连接通道（免公网 IP 与复杂回调配置），扫码后自动与 {agentName} 关联
                  {typeof expiresIn === 'number' && expiresIn > 0 ? ` · 有效期 ${expiresIn}s` : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void startQrSession()}
                  className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  <RefreshCw size={11.5} />
                  <span>刷新二维码</span>
                </button>
              </div>
            </>
          )}

          {scanStatus === 'pending' && providerMode !== 'official_wecom_qc' && (
            <div className="w-full space-y-3 py-2 text-left">
              <div className="rounded-[10px] border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
                <div className="font-semibold text-[var(--dcc-text)]">
                  企业微信官方「扫一扫一键建机器人」需配置合作方 Source ID
                </div>
                <p className="mt-1 text-[11px] text-[var(--dcc-muted)]">
                  若您是个人或自建企业，推荐直接使用右侧「绑定已有企微」填入机器人{' '}
                  <code>Bot ID</code> 与 <code>Secret</code>（官方长连接通道，免公网 IP、无需回调域名，立即可用）。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTab('existing')}
                  className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                >
                  <KeyRound size={12} />
                  <span>使用 Bot ID + Secret 长连接绑定（推荐）</span>
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleConfirmCompanionScan()}
                  className="inline-flex h-[30px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)] disabled:opacity-50"
                >
                  <ShieldCheck size={12} />
                  <span>创建本地占位绑定</span>
                </button>
              </div>

              <div className="space-y-1.5 border-t border-[var(--dcc-divider)] pt-2.5">
                <div className="text-[11px] font-medium text-[var(--dcc-secondary)]">
                  已有企业微信官方扫码 Source ID？填入后立即拉取真实企微扫码二维码：
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    value={sourceIdInput}
                    onChange={(e) => setSourceIdInput(e.target.value)}
                    placeholder="输入企业微信 /ai/qc/generate Source ID…"
                    className="h-[30px] min-w-0 flex-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
                  />
                  <button
                    type="button"
                    onClick={() => void startQrSession()}
                    className="inline-flex h-[30px] shrink-0 items-center whitespace-nowrap rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                  >
                    生成官方二维码
                  </button>
                </div>
              </div>
            </div>
          )}

          {scanStatus === 'success' && (
            <div className="flex flex-col items-center gap-2 py-5 text-center">
              <div className="grid h-9 w-9 place-items-center rounded-full bg-[#22c55e]/15 text-[#22c55e]">
                <Check size={18} />
              </div>
              <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
                企业微信机器人扫码绑定完成
              </div>
              <button
                type="button"
                onClick={() => void startQrSession()}
                className="mt-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-1 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              >
                继续扫码添加新机器人
              </button>
            </div>
          )}

          {scanStatus === 'error' && (
            <div className="space-y-2.5 py-4">
              <div className="text-[12px] text-[#ef4444]">
                {SCAN_ERROR_LABELS[scanError || ''] || scanError || '扫码会话异常'}
              </div>
              <button
                type="button"
                onClick={() => void startQrSession()}
                className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)]"
              >
                <RefreshCw size={12} />
                <span>重新获取二维码</span>
              </button>
            </div>
          )}

          {/* Optional Custom Enterprise Source ID Foldout */}
          <div className="w-full border-t border-[var(--dcc-divider)] pt-2 text-left">
            <button
              type="button"
              onClick={() => setSourceFoldOpen((v) => !v)}
              className="text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]"
            >
              {sourceFoldOpen ? '▾ 收起私有化企微扫码源配置' : '▸ 高级：配置企业微信官方扫码 Source ID（可选）'}
            </button>
            {sourceFoldOpen && (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  value={sourceIdInput}
                  onChange={(e) => setSourceIdInput(e.target.value)}
                  placeholder="输入企业微信 /ai/qc/generate Source ID…"
                  className="h-[30px] flex-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
                />
                <button
                  type="button"
                  onClick={() => void startQrSession()}
                  className="h-[30px] rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)]"
                >
                  应用并刷新
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODE B: Bind Existing WeCom Bot (Auto-Discovered Reuse + Multica BYO Bot ID & Secret / Group Webhook) */}
      {tab === 'existing' && (
        <div className="space-y-3">
          {discovered.length > 0 && (
            <div className="space-y-1.5 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3">
              <div className="text-[11px] font-semibold text-[var(--dcc-secondary)]">
                检测到本机已配置的企微通道（一键复用绑定）
              </div>
              {discovered.map((cand) => (
                <div
                  key={cand.candidate_id}
                  className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-2 text-[11.5px]"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-[var(--dcc-text)]">
                      {cand.bot_name}
                    </div>
                    <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                      {cand.bot_id} · 来源 {cand.origin}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleBindDiscovered(cand)}
                    className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[7px] bg-[var(--dcc-ink-btn)] px-2.5 text-[11px] font-medium text-[var(--dcc-ink-btn-fg)]"
                  >
                    <Link2 size={11} />
                    <span>直接绑定</span>
                  </button>
                </div>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => void handleByoSubmit(e)}
            className="space-y-2.5 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3 text-[11.5px]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--dcc-text)]">连接已有企微机器人凭证</span>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setCredMode('aibot_longconn')}
                  className={`rounded-[6px] px-2 py-0.5 text-[10.5px] ${
                    credMode === 'aibot_longconn'
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)]'
                  }`}
                >
                  智能机器人 (Bot ID)
                </button>
                <button
                  type="button"
                  onClick={() => setCredMode('group_webhook')}
                  className={`rounded-[6px] px-2 py-0.5 text-[10.5px] ${
                    credMode === 'group_webhook'
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)]'
                  }`}
                >
                  群 Webhook
                </button>
              </div>
            </div>

            {credMode === 'aibot_longconn' ? (
              <>
                <p className="text-[11px] leading-[1.5] text-[var(--dcc-muted)]">
                  在企业微信管理后台「智能机器人 → API 长连接模式」复制已创建机器人的 Bot ID 与 Secret（密钥在本地加密封存，不落明文）。
                </p>
                <label className="block space-y-1">
                  <span className="text-[var(--dcc-muted)]">Bot ID (aibotid) *</span>
                  <input
                    required
                    value={botId}
                    onChange={(e) => setBotId(e.target.value)}
                    placeholder="aib_..."
                    className="h-[32px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[var(--dcc-muted)]">长连接 Secret *</span>
                  <input
                    required
                    type="password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder="输入智能机器人长连接密钥…"
                    className="h-[32px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                  />
                </label>
              </>
            ) : (
              <label className="block space-y-1">
                <span className="text-[var(--dcc-muted)]">已有企微群机器人 Webhook URL *</span>
                <input
                  required
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                  className="h-[32px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
                />
              </label>
            )}

            <label className="block space-y-1">
              <span className="text-[var(--dcc-muted)]">群内显示名称（可选，用于精准识别 @提及）</span>
              <input
                value={botName}
                onChange={(e) => setBotName(e.target.value)}
                placeholder={`${agentName} 企微助手`}
                className="h-[32px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px] text-[var(--dcc-text)]"
              />
            </label>

            {formError && <div className="text-[11px] text-[#ef4444]">{formError}</div>}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-[34px] w-full items-center justify-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
            >
              <Send size={12.5} />
              <span>{submitting ? '正在校验并绑定…' : '连接并绑定已有企微机器人'}</span>
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
