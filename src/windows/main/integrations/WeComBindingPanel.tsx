import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  KeyRound,
  Link2,
  Loader2,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  beginWecomScanInstall,
  listWecomInstallations,
  pollWecomScanStatus,
  probeWecomCredentials,
  reconnectWecomInstallation,
  registerWecomByo,
  removeWecomInstallation,
} from '../../../api/ecosystemClient';
import { SvgQrCode } from '../../../components/qr/SvgQrCode';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type {
  DiscoveredWecomCandidate,
  WecomInstallation,
  WecomProbeResult,
} from '../../../types/ecosystem';

type WeComBindTab = 'scan' | 'existing';
type ExistingCredMode = 'aibot_longconn' | 'group_webhook';

const SCAN_ERROR_LABELS: Record<string, string> = {
  expired: '二维码已过期，请点击下方重新获取',
  generate_failed: '企业微信二维码拉取失败，请检查网络后重试，或切换「绑定已有企微」',
  integration_unconfigured: '当前已关闭企业微信官方扫码源，可在下方高级设置恢复默认源（cuemesh）或使用「绑定已有企微」',
  installation_conflict: '该企微机器人已绑定至其他工作区实例',
  bind_failed: '企微授权绑定失败，请重试',
  session_lost: '扫码会话已失效，请重新获取二维码',
};

function renderWsStatusBadge(inst: WecomInstallation) {
  if (inst.mode === 'group_webhook' || inst.ws_state === 'webhook_only') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
        <span>群 Webhook（单向推送）</span>
      </span>
    );
  }
  if (inst.ws_connected || inst.ws_state === 'connected') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-pr-ready-bg)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-pr-ready-fg)]">
        <Wifi size={10} />
        <span>WS 长连接在线</span>
      </span>
    );
  }
  if (inst.ws_state === 'auth_failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-pr-error-bg)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-pr-error-fg)]">
        <WifiOff size={10} />
        <span>凭据鉴权失败</span>
      </span>
    );
  }
  if (inst.ws_state === 'needs_secret' || inst.secret_reversible === false) {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-pr-warn-bg)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-pr-warn-fg)]">
        <AlertTriangle size={10} />
        <span>需重填 Secret 激活长连接</span>
      </span>
    );
  }
  if (inst.ws_state === 'connecting' || inst.ws_state === 'reconnecting') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-pr-warn-bg)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-pr-warn-fg)]">
        <Loader2 size={10} className="animate-spin" />
        <span>{inst.ws_state === 'connecting' ? '正在建立长连接…' : '断线重连中…'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
      <span>未连接</span>
    </span>
  );
}

/**
 * Enterprise WeChat (`WeCom`) Integration Panel backed by CueMesh:
 * 1. Official QR Scan (`scan`): Calls CueMesh `/wecom/install/begin` (default source `cuemesh` ->
 *    real `work.weixin.qq.com/ai/qc/generate` QR code) and hot-starts the live WebSocket connector.
 * 2. Connect Existing (`existing`):
 *    - Auto-discovers existing bots across CueMesh / `~/.workbuddy/channels.json`;
 *    - Supports BYO Smart Bot (`Bot ID` + `Secret`) with live WebSocket `aibot_subscribe` probe;
 *    - Supports Group Webhook for one-way notifications.
 */
export function WeComBindingPanel({
  agentId,
  agentName,
  initialTab = 'scan',
  setupAction,
}: {
  agentId: string;
  agentName: string;
  initialTab?: WeComBindTab;
  setupAction?: string;
}) {
  const setupOnly = !!setupAction;
  const { saveBotBinding, showToast } = useWorkbenchStore();

  const [tab, setTab] = useState<WeComBindTab>(initialTab);
  const [installations, setInstallations] = useState<WecomInstallation[]>([]);
  const [discovered, setDiscovered] = useState<DiscoveredWecomCandidate[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(!setupOnly);

  // QR Scan Session State
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [providerMode, setProviderMode] = useState<string>('official_wecom_qc');
  const [scanStatus, setScanStatus] = useState<string>('creating');
  const [expiresIn, setExpiresIn] = useState<number | null>(null);
  const [pollSec, setPollSec] = useState<number>(2);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanErrorDetail, setScanErrorDetail] = useState<string | null>(null);
  const [sourceIdInput, setSourceIdInput] = useState('');
  const [sourceFoldOpen, setSourceFoldOpen] = useState(false);
  const mountedRef = useRef(true);

  // Bind Existing / BYO Credentials State
  const [credMode, setCredMode] = useState<ExistingCredMode>('aibot_longconn');
  const [botId, setBotId] = useState('');
  const [secret, setSecret] = useState('');
  const [botName, setBotName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [verifyBeforeSave, setVerifyBeforeSave] = useState(!setupOnly);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<WecomProbeResult | null>(null);
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const reloadInstallations = useCallback(async () => {
    if (setupOnly) return;
    setLoadingList(true);
    try {
      const res = await listWecomInstallations(agentId);
      if (!mountedRef.current) return;
      setInstallations(res.installations ?? []);
      setDiscovered(res.discovered_existing ?? []);
      if (res.active_source_id !== undefined) {
        setActiveSourceId(res.active_source_id ?? null);
      }
    } catch {
      // Keep graceful empty state
    } finally {
      if (mountedRef.current) setLoadingList(false);
    }
  }, [agentId, setupOnly]);

  const startQrSession = useCallback(async () => {
    setScanStatus('creating');
    setScanError(null);
    setScanErrorDetail(null);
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
      setProviderMode(res.provider_mode || 'official_wecom_qc');
      if (res.active_source_id !== undefined) {
        setActiveSourceId(res.active_source_id ?? null);
      }
      setQrUrl(res.qr_code_url || null);
      if (res.error_reason) setScanError(res.error_reason);
      if (res.error_detail) setScanErrorDetail(res.error_detail);
      if (typeof res.expires_in_seconds === 'number') setExpiresIn(res.expires_in_seconds);
      setPollSec(res.poll_interval_seconds || 2);
    } catch (err) {
      if (!mountedRef.current) return;
      setScanStatus('error');
      setScanError('generate_failed');
      setScanErrorDetail(err instanceof Error ? err.message : null);
    }
  }, [agentId, agentName, sourceIdInput]);

  useEffect(() => {
    mountedRef.current = true;
    void reloadInstallations();
    return () => {
      mountedRef.current = false;
    };
  }, [reloadInstallations]);

  // Periodically refresh live WebSocket connection status while installations exist
  useEffect(() => {
    if (setupOnly || installations.length === 0) return;
    const timer = window.setInterval(() => {
      void listWecomInstallations(agentId)
        .then((res) => {
          if (mountedRef.current) {
            setInstallations(res.installations ?? []);
          }
        })
        .catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [agentId, installations.length, setupOnly]);

  useEffect(() => {
    if (tab === 'scan' && !sessionId && scanStatus === 'creating') {
      void startQrSession();
    }
  }, [tab, sessionId, scanStatus, startQrSession]);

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
          showToast('企业微信智能机器人扫码绑定成功，已自动拉起长连接');
          return;
        }
        if (res.status === 'error') {
          setScanError(res.error_reason || 'bind_failed');
          if (res.error_detail) setScanErrorDetail(res.error_detail);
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

  const handleProbeCredentials = async () => {
    if (setupOnly) return;
    if (!botId.trim() || !secret.trim()) {
      setFormError('请先填写 Bot ID 与 Secret 再进行连接探测');
      return;
    }
    setProbing(true);
    setFormError(null);
    setProbeResult(null);
    try {
      const res = await probeWecomCredentials(agentId, botId.trim(), secret.trim());
      setProbeResult(res);
      if (res.ok) {
        showToast(`企微长连接凭据验证通过 (${res.latency_ms ?? 0}ms)`);
      } else {
        setFormError(res.errmsg || '凭据握手失败，请检查 Bot ID 与 Secret');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '连接探测失败');
    } finally {
      setProbing(false);
    }
  };

  const handleByoSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setSubmitting(true);
    setFormError(null);
    setProbeResult(null);
    try {
      const res = await registerWecomByo(agentId, {
        mode: credMode,
        bot_id: botId.trim(),
        secret: secret.trim(),
        bot_name: botName.trim() || `${agentName} · 企微助手`,
        webhook_url: webhookUrl.trim() || undefined,
        verify: !setupOnly && credMode === 'aibot_longconn' && verifyBeforeSave,
      });
      await syncToWorkbenchBindings(res.installation);
      await reloadInstallations();
      setBotId('');
      setSecret('');
      setBotName('');
      setWebhookUrl('');
      showToast(
        credMode === 'aibot_longconn'
          ? `已绑定「${res.installation.bot_name}」并启动 CueMesh 实时长连接`
          : `已绑定群 Webhook「${res.installation.bot_name}」`,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '凭证校验失败，请检查 Bot ID 与 Secret');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReconnect = async (id: string) => {
    setReconnectingId(id);
    try {
      await reconnectWecomInstallation(agentId, id);
      await reloadInstallations();
      showToast('已触发企业微信长连接重连');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '触发重连失败');
    } finally {
      setReconnectingId(null);
    }
  };

  const handleRemove = async (id: string) => {
    await removeWecomInstallation(agentId, id).catch(() => undefined);
    await reloadInstallations();
    showToast('已解绑该企业微信机器人并关闭长连接');
  };

  return (
    <div className="space-y-3.5" data-testid="wecom-binding-panel">
      {/* Bound WeCom Installations List with Live WebSocket Status */}
      {!loadingList && installations.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-medium text-[var(--dcc-muted)]">
            当前已绑定企微机器人 ({installations.length})
          </div>
          {installations.map((inst) => (
            <div
              key={inst.id}
              className="space-y-1.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5 text-[12px]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <strong className="truncate text-[var(--dcc-text)]">{inst.bot_name}</strong>
                    {renderWsStatusBadge(inst)}
                  </div>
                  <div className="mt-0.5 truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                    Bot ID: {inst.bot_id}
                    {inst.secret_masked ? ` · ${inst.secret_masked}` : inst.secret_configured ? ' · 密钥已加密保存' : ''}
                    {typeof inst.messages_received === 'number' && inst.messages_received > 0
                      ? ` · 收 ${inst.messages_received} / 回 ${inst.messages_replied ?? 0}`
                      : ''}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {inst.mode !== 'group_webhook' && inst.secret_reversible !== false && (
                    <button
                      type="button"
                      disabled={reconnectingId === inst.id}
                      onClick={() => void handleReconnect(inst.id)}
                      title="重新连接企微长连接"
                      className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] disabled:opacity-50"
                    >
                      <RefreshCw
                        size={12.5}
                        className={reconnectingId === inst.id ? 'animate-spin' : ''}
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleRemove(inst.id)}
                    title="解除绑定"
                    className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-pr-error-fg)]"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              {inst.last_error && !inst.ws_connected && (
                <div className="rounded-[7px] border border-[var(--dcc-pr-warn-border)] bg-[var(--dcc-pr-warn-bg)] px-2 py-1 text-[10.5px] text-[var(--dcc-secondary)]">
                  {inst.last_error}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Dual-Method Switch: Official QR Scan vs Connect Existing */}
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

      {/* MODE A: Official WeCom QR Scan */}
      {tab === 'scan' && (
        <div className="flex flex-col items-center gap-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-4 py-4 text-center">
          {scanStatus === 'creating' && !qrUrl && (
            <div className="flex flex-col items-center gap-2 py-8 text-[12px] text-[var(--dcc-muted)]">
              <Loader2 size={20} className="animate-spin text-[var(--dcc-secondary)]" />
              <span>正在向企业微信申请官方扫码二维码…</span>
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
                  扫码授权后由 CueMesh 自动建立官方长连接（免公网 IP / 回调域名），直接与 {agentName} 双向对话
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
            <div className="w-full space-y-2.5 py-2 text-left">
              <div className="rounded-[10px] border border-[var(--dcc-pr-warn-border)] bg-[var(--dcc-pr-warn-bg)] px-3 py-2.5 text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
                <div className="font-semibold text-[var(--dcc-text)]">
                  当前 CueMesh 实例未启用企业微信官方扫码源
                </div>
                <p className="mt-1 text-[11px] text-[var(--dcc-muted)]">
                  可直接切换到右侧「绑定已有企微」填入 <code>Bot ID</code> 与 <code>Secret</code>，或在下方高级选项中恢复默认扫码源（<code>cuemesh</code>）。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTab('existing')}
                className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
              >
                <KeyRound size={12} />
                <span>改用 Bot ID + Secret 长连接绑定</span>
              </button>
            </div>
          )}

          {scanStatus === 'success' && (
            <div className="flex flex-col items-center gap-2 py-5 text-center">
              <div className="grid h-9 w-9 place-items-center rounded-full bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]">
                <Check size={18} />
              </div>
              <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
                企业微信机器人扫码绑定完成，长连接已启动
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
            <div className="w-full space-y-2.5 py-3 text-center">
              <div className="text-[12px] font-medium text-[var(--dcc-pr-error-fg)]">
                {SCAN_ERROR_LABELS[scanError || ''] || scanError || '扫码会话异常'}
              </div>
              {scanErrorDetail && (
                <div className="rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2.5 py-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                  {scanErrorDetail}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void startQrSession()}
                  className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)]"
                >
                  <RefreshCw size={12} />
                  <span>重新获取二维码</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTab('existing')}
                  className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[12px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  <KeyRound size={12} />
                  <span>使用已有 Bot ID</span>
                </button>
              </div>
            </div>
          )}

          {/* Single Clean Advanced Source ID Foldout */}
          <div className="w-full border-t border-[var(--dcc-divider)] pt-2 text-left">
            <button
              type="button"
              onClick={() => setSourceFoldOpen((v) => !v)}
              className="text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]"
            >
              {sourceFoldOpen
                ? '▾ 收起扫码来源设置'
                : `▸ 高级：自定义企微扫码 Source ID（当前：${activeSourceId || 'cuemesh'}）`}
            </button>
            {sourceFoldOpen && (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  value={sourceIdInput}
                  onChange={(e) => setSourceIdInput(e.target.value)}
                  placeholder={`默认 ${activeSourceId || 'cuemesh'}，可填自定义合作方 Source ID…`}
                  className="h-[30px] flex-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
                />
                <button
                  type="button"
                  onClick={() => void startQrSession()}
                  className="h-[30px] rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  应用并刷新
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODE B: Bind Existing WeCom Bot (BYO Long-Connection with Live Probe + Group Webhook) */}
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
            className="space-y-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3.5"
          >
            {!setupOnly && <div className="flex items-center gap-1.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => setCredMode('aibot_longconn')}
                className={`rounded-[7px] border px-2.5 py-1 transition-colors ${
                  credMode === 'aibot_longconn'
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] text-[var(--dcc-muted)]'
                }`}
              >
                智能机器人长连接（双向对话）
              </button>
              <button
                type="button"
                onClick={() => setCredMode('group_webhook')}
                className={`rounded-[7px] border px-2.5 py-1 transition-colors ${
                  credMode === 'group_webhook'
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] text-[var(--dcc-muted)]'
                }`}
              >
                群机器人 Webhook（仅推送）
              </button>
            </div>}

            <label className="block space-y-1 text-[11.5px]">
              <span className="text-[var(--dcc-muted)]">机器人显示名称</span>
              <input
                value={botName}
                onChange={(e) => setBotName(e.target.value)}
                placeholder={`例如：${agentName} · 企微研发群`}
                className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px] text-[var(--dcc-text)]"
              />
            </label>

            {credMode === 'aibot_longconn' ? (
              <>
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--dcc-muted)]">Bot ID (aibotid)</span>
                  <input
                    value={botId}
                    onChange={(e) => setBotId(e.target.value)}
                    placeholder="在企业微信「智能机器人 → API 长连接」中复制 Bot ID"
                    required
                    className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                  />
                </label>

                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--dcc-muted)]">Long-Connection Secret</span>
                  <input
                    type="password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder="AES-256 加密存储于本机 CueMesh，绝不明文回传"
                    required
                    className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                  />
                </label>

                {!setupOnly && <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-[var(--dcc-muted)]">
                  <input
                    type="checkbox"
                    checked={verifyBeforeSave}
                    onChange={(e) => setVerifyBeforeSave(e.target.checked)}
                    className="accent-[var(--dcc-text)]"
                  />
                  <span>保存前实测企微 WebSocket 握手验活（推荐）</span>
                </label>}
              </>
            ) : (
              <label className="block space-y-1 text-[11.5px]">
                <span className="text-[var(--dcc-muted)]">企微群机器人 Webhook URL</span>
                <input
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                  required
                  className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
                />
              </label>
            )}

            {probeResult && probeResult.ok && (
              <div className="flex items-center gap-1.5 rounded-[8px] border border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] px-2.5 py-1.5 text-[11.5px] text-[var(--dcc-pr-ready-fg)]">
                <ShieldCheck size={13} />
                <span>握手验证成功（{probeResult.latency_ms ?? 0}ms），可直接保存绑定</span>
              </div>
            )}

            {formError && <div className="text-[11.5px] text-[var(--dcc-pr-error-fg)]">{formError}</div>}

            <div className="flex items-center gap-2">
              {!setupOnly && credMode === 'aibot_longconn' && (
                <button
                  type="button"
                  disabled={probing || submitting}
                  onClick={() => void handleProbeCredentials()}
                  className="inline-flex h-[34px] shrink-0 items-center justify-center gap-1.5 rounded-[9px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3 text-[12px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
                >
                  {probing ? <Loader2 size={13} className="animate-spin" /> : <Wifi size={13} />}
                  <span>测试连接</span>
                </button>
              )}
              <button
                type="submit"
                disabled={submitting || probing}
                className="inline-flex h-[34px] flex-1 items-center justify-center gap-1.5 rounded-[9px] bg-[var(--dcc-ink-btn)] text-[12.5px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {submitting ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                <span>
                  {credMode === 'aibot_longconn'
                    ? (setupAction ?? '验证并绑定长连接机器人')
                    : '保存群 Webhook 推送通道'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
