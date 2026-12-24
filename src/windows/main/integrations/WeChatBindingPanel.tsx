import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  beginWechatScanInstall,
  listWechatInstallations,
  pollWechatScanStatus,
  reconnectWechatInstallation,
  removeWechatInstallation,
  verifyWechatScanPin,
} from '../../../api/ecosystemClient';
import { SvgQrCode } from '../../../components/qr/SvgQrCode';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type { WechatInstallation } from '../../../types/ecosystem';

function renderWechatStateBadge(inst: WechatInstallation) {
  if (inst.connected || inst.runtime_state === 'connected') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-pr-ready-bg)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-pr-ready-fg)]">
        <Wifi size={10} />
        <span>iLink 在线</span>
      </span>
    );
  }
  if (inst.runtime_state === 'auth_expired') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-pr-error-bg)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-pr-error-fg)]">
        <WifiOff size={10} />
        <span>授权已过期，请重扫</span>
      </span>
    );
  }
  if (inst.runtime_state === 'connecting' || inst.runtime_state === 'reconnecting') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--dcc-pr-warn-bg)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-pr-warn-fg)]">
        <Loader2 size={10} className="animate-spin" />
        <span>{inst.runtime_state === 'connecting' ? '正在连接 iLink…' : '重连中…'}</span>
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
 * Native Personal WeChat (`Tencent iLink`) QR Pairing Panel backed directly by CueMesh Rust server.
 * Zero Python CLI setup required: scans QR in personal WeChat, handles optional pairing PIN,
 * encrypts bot token in CueMesh local vault, and runs an owner-only private chat bridge.
 */
export function WeChatBindingPanel({
  agentId,
  agentName,
}: {
  agentId: string;
  agentName: string;
}) {
  const { saveBotBinding, showToast } = useWorkbenchStore();

  const [installations, setInstallations] = useState<WechatInstallation[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [scanStatus, setScanStatus] = useState<string>('idle');
  const [expiresIn, setExpiresIn] = useState<number | null>(null);
  const [pollSec, setPollSec] = useState<number>(2);
  const [scanError, setScanError] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const reloadInstallations = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await listWechatInstallations(agentId);
      if (!mountedRef.current) return;
      setInstallations(res.installations ?? []);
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
    setPinInput('');
    try {
      const res = await beginWechatScanInstall(agentId, {
        bot_name: `${agentName} · 个人微信`,
      });
      if (!mountedRef.current) return;
      setSessionId(res.session_id);
      setScanStatus(res.status || 'pending');
      setQrUrl(res.qr_code_url || null);
      if (res.error_detail || res.error_reason) {
        setScanError(res.error_detail || res.error_reason || '获取微信二维码失败');
      }
      if (typeof res.expires_in_seconds === 'number') setExpiresIn(res.expires_in_seconds);
      setPollSec(res.poll_interval_seconds || 2);
    } catch (err) {
      if (!mountedRef.current) return;
      setScanStatus('error');
      setScanError(err instanceof Error ? err.message : '无法连接 CueMesh iLink 微信服务');
    }
  }, [agentId, agentName]);

  useEffect(() => {
    mountedRef.current = true;
    void reloadInstallations();
    return () => {
      mountedRef.current = false;
    };
  }, [reloadInstallations]);

  useEffect(() => {
    if (scanStatus === 'idle') {
      void startQrSession();
    }
  }, [scanStatus, startQrSession]);

  useEffect(() => {
    if (installations.length === 0) return;
    const timer = window.setInterval(() => {
      void listWechatInstallations(agentId)
        .then((res) => {
          if (mountedRef.current) setInstallations(res.installations ?? []);
        })
        .catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [agentId, installations.length]);

  useEffect(() => {
    if (!sessionId) return;
    if (scanStatus !== 'pending' && scanStatus !== 'scanned') return;

    let cancelled = false;
    let timer: number | null = null;
    const intervalMs = Math.max(1500, pollSec * 1000);

    const poll = async () => {
      if (cancelled) return;
      try {
        const res = await pollWechatScanStatus(agentId, sessionId);
        if (cancelled) return;
        setScanStatus(res.status);
        if (res.qr_code_url) setQrUrl(res.qr_code_url);
        if (typeof res.expires_in_seconds === 'number') setExpiresIn(res.expires_in_seconds);
        if (res.status === 'success') {
          if (res.installation) {
            await saveBotBinding({
              agentId,
              platform: 'wechat',
              botName: res.installation.bot_name || `${agentName} · 个人微信`,
              appId: res.installation.bot_id,
              webhookUrl: '',
              secretSign: 'sealed',
              enabled: true,
              autoReply: true,
            }).catch(() => undefined);
          }
          await reloadInstallations();
          showToast('个人微信 iLink 配对成功，后台托管长轮询已启动');
          return;
        }
        if (res.status === 'error') {
          setScanError(res.error_detail || res.error_reason || '微信扫码配对失败');
          return;
        }
        if (res.status === 'needs_verify_code') {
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
  }, [agentId, agentName, sessionId, scanStatus, pollSec, reloadInstallations, saveBotBinding, showToast]);

  const handleSubmitPin = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!sessionId || !pinInput.trim()) return;
    setVerifyingPin(true);
    setScanError(null);
    try {
      const res = await verifyWechatScanPin(agentId, sessionId, pinInput.trim());
      setScanStatus(res.status);
      if (res.status === 'success') {
        await reloadInstallations();
        showToast('验证码校验通过，个人微信已成功绑定');
      } else if (res.status === 'error') {
        setScanError(res.error_detail || res.error_reason || '验证码验证失败');
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : '验证码提交失败');
    } finally {
      setVerifyingPin(false);
    }
  };

  const handleReconnect = async (id: string) => {
    setReconnectingId(id);
    try {
      await reconnectWechatInstallation(agentId, id);
      await reloadInstallations();
      showToast('已重新拉起个人微信 iLink 连接');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重连失败');
    } finally {
      setReconnectingId(null);
    }
  };

  const handleRemove = async (id: string) => {
    await removeWechatInstallation(agentId, id).catch(() => undefined);
    await reloadInstallations();
    showToast('已解绑个人微信通道');
  };

  return (
    <div className="space-y-3.5" data-testid="wechat-binding-panel">
      {/* Bound Personal WeChat Accounts */}
      {!loadingList && installations.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-medium text-[var(--dcc-muted)]">
            已绑定个人微信 ({installations.length})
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
                    {renderWechatStateBadge(inst)}
                  </div>
                  <div className="mt-0.5 truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                    Bot: {inst.bot_id} · 仅响应机主私聊 ({inst.owner_id_masked || '已绑定'})
                    {typeof inst.messages_received === 'number' && inst.messages_received > 0
                      ? ` · 收 ${inst.messages_received} / 回 ${inst.messages_replied ?? 0}`
                      : ''}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={reconnectingId === inst.id}
                    onClick={() => void handleReconnect(inst.id)}
                    title="重新连接微信 iLink"
                    className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] disabled:opacity-50"
                  >
                    <RefreshCw
                      size={12.5}
                      className={reconnectingId === inst.id ? 'animate-spin' : ''}
                    />
                  </button>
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
              {inst.last_error && !inst.connected && (
                <div className="rounded-[7px] border border-[var(--dcc-pr-warn-border)] bg-[var(--dcc-pr-warn-bg)] px-2 py-1 text-[10.5px] text-[var(--dcc-secondary)]">
                  {inst.last_error}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* QR Pairing Card */}
      <div className="flex flex-col items-center gap-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-4 py-4 text-center">
        {(scanStatus === 'idle' || scanStatus === 'creating') && !qrUrl && (
          <div className="flex flex-col items-center gap-2 py-8 text-[12px] text-[var(--dcc-muted)]">
            <Loader2 size={20} className="animate-spin text-[var(--dcc-secondary)]" />
            <span>正在向微信 iLink 申请扫码配对二维码…</span>
          </div>
        )}

        {(scanStatus === 'pending' || scanStatus === 'scanned') && qrUrl && (
          <>
            <SvgQrCode value={qrUrl} size={184} label="Personal WeChat iLink Pairing QR Code" />
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--dcc-text)]">
                <Smartphone size={13.5} className="text-[var(--dcc-pr-ready-fg)]" />
                <span>
                  {scanStatus === 'scanned'
                    ? '已扫码，请在手机微信上点击「确认登录」'
                    : '打开个人微信「扫一扫」直接与本机智能体私聊'}
                </span>
              </div>
              <p className="text-[11px] text-[var(--dcc-muted)]">
                由 CueMesh 原生托管腾讯 iLink 协议，无需公网 IP 或额外命令行
                {typeof expiresIn === 'number' && expiresIn > 0 ? ` · 有效期 ${expiresIn}s` : ''}
              </p>
            </div>

            <button
              type="button"
              onClick={() => void startQrSession()}
              className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={11.5} />
              <span>刷新二维码</span>
            </button>
          </>
        )}

        {scanStatus === 'needs_verify_code' && (
          <form onSubmit={(e) => void handleSubmitPin(e)} className="w-full space-y-2.5 py-2 text-left">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--dcc-text)]">
              <KeyRound size={13.5} />
              <span>微信要求输入配对验证码</span>
            </div>
            <p className="text-[11.5px] text-[var(--dcc-muted)]">
              请输入手机微信屏幕上显示的数字验证码以完成安全绑定：
            </p>
            <div className="flex items-center gap-2">
              <input
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="输入纯数字验证码…"
                inputMode="numeric"
                required
                className="h-[34px] flex-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 font-mono-tabular text-[13px] tracking-widest text-[var(--dcc-text)]"
              />
              <button
                type="submit"
                disabled={verifyingPin}
                className="inline-flex h-[34px] items-center gap-1 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] disabled:opacity-50"
              >
                {verifyingPin ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                <span>确认</span>
              </button>
            </div>
            {scanError && <div className="text-[11.5px] text-[var(--dcc-pr-error-fg)]">{scanError}</div>}
          </form>
        )}

        {scanStatus === 'success' && (
          <div className="flex flex-col items-center gap-2 py-5 text-center">
            <div className="grid h-9 w-9 place-items-center rounded-full bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]">
              <Check size={18} />
            </div>
            <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
              个人微信扫码绑定成功，已接入 {agentName}
            </div>
            <button
              type="button"
              onClick={() => void startQrSession()}
              className="mt-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-1 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              重新生成二维码
            </button>
          </div>
        )}

        {scanStatus === 'error' && (
          <div className="w-full space-y-2.5 py-3 text-center">
            <div className="text-[12px] font-medium text-[var(--dcc-pr-error-fg)]">
              {scanError || '个人微信二维码拉取失败'}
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

        <div className="flex w-full items-start gap-2 border-t border-[var(--dcc-divider)] pt-2.5 text-left text-[11px] text-[var(--dcc-muted)]">
          <ShieldCheck size={13} className="mt-0.5 shrink-0 text-[var(--dcc-secondary)]" />
          <span>
            隐私保护：个人微信通道严格仅响应当前扫码机主的私聊指令，自动忽略一切群聊与非机主消息；凭据经 AES-256 加密存储于本机 CueMesh。
          </span>
        </div>
      </div>
    </div>
  );
}
