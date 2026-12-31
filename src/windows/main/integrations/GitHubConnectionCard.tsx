import { useCallback, useEffect, useRef, useState } from 'react';
import { TimelineBranchIcon } from '@auroraview/icons/ui';
import {
  Bell,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Unlink,
} from 'lucide-react';
import {
  beginGitHubDeviceFlow,
  checkGitHubWatchDeltas,
  disconnectGitHubToken,
  getGitHubStatus,
  pollGitHubDeviceFlow,
  prepareGitHubAppManifest,
  updateGitHubConfig,
} from '../../../api/ecosystemClient';
import { openExternalUrl } from '../../../api/workbenchCommands';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type {
  GitHubPrScope,
  GitHubStatusResponse,
} from '../../../types/ecosystem';

type ConnectMethodTab = 'app' | 'pat' | 'gh';

const AUTH_SOURCE_LABEL: Record<string, string> = {
  github_app_device: 'GitHub App (Device Flow)',
  pat: '自有 Token (PAT)',
  env_token: '环境变量 (GITHUB_TOKEN)',
  gh_cli: '本机 gh CLI',
  none: '未连接',
};

/**
 * Unified CueMesh-backed GitHub Connection & PR Automation Card.
 * Reused in both:
 * 1. Tools & Plugins -> GitHub plugin detail view (`PluginsMarketplaceView.tsx`)
 * 2. Code Review view (`CodeReviewPrView.tsx`) empty/unauthenticated onboarding & settings drawer.
 */
export function GitHubConnectionCard({
  agentId = 'voxy-lead',
  compact = false,
  onConnected,
  onConfigSaved,
}: {
  agentId?: string;
  compact?: boolean;
  onConnected?: (status: GitHubStatusResponse) => void;
  onConfigSaved?: (status: GitHubStatusResponse) => void;
}) {
  const { showToast } = useWorkbenchStore();

  const [status, setStatus] = useState<GitHubStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [methodTab, setMethodTab] = useState<ConnectMethodTab>('app');

  // PAT & Enterprise inputs
  const [patInput, setPatInput] = useState('');
  const [gheFoldOpen, setGheFoldOpen] = useState(false);
  const [apiBaseInput, setApiBaseInput] = useState('https://api.github.com');
  const [webBaseInput, setWebBaseInput] = useState('https://github.com');

  // GitHub App Manifest + Device Flow state
  const [manifestOrg, setManifestOrg] = useState('');
  const [manifestAppName, setManifestAppName] = useState('');
  const [clientIdInput, setClientIdInput] = useState('');
  const [creatingManifest, setCreatingManifest] = useState(false);
  const [deviceSessionId, setDeviceSessionId] = useState<string | null>(null);
  const [deviceUserCode, setDeviceUserCode] = useState<string | null>(null);
  const [deviceVerifyUri, setDeviceVerifyUri] = useState<string | null>(null);
  const [devicePollSec, setDevicePollSec] = useState<number>(5);
  const [deviceStatus, setDeviceStatus] = useState<'idle' | 'pending' | 'success' | 'error'>('idle');
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Scope & Automation preferences
  const [prScope, setPrScope] = useState<GitHubPrScope>('my_prs');
  const [orgsText, setOrgsText] = useState('');
  const [reposText, setReposText] = useState('');
  const [autoWatch, setAutoWatch] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingWatch, setCheckingWatch] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const mountedRef = useRef(true);

  const loadStatus = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setActionError(null);
      try {
        const res = await getGitHubStatus(agentId, refresh);
        if (!mountedRef.current) return;
        setStatus(res);
        setApiBaseInput(res.api_base_url || 'https://api.github.com');
        setWebBaseInput(res.web_base_url || 'https://github.com');
        setClientIdInput(res.client_id || '');
        setPrScope(res.pr_scope || 'my_prs');
        setOrgsText((res.watched_orgs ?? []).join(', '));
        setReposText((res.watched_repos ?? []).join(', '));
        setAutoWatch(Boolean(res.auto_watch_enabled));
        if (!res.connected && !res.client_id_configured && res.gh_cli_authenticated) {
          setMethodTab('gh');
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setActionError(
          err instanceof Error ? err.message : '无法获取 CueMesh GitHub 连接状态',
        );
      } finally {
        if (mountedRef.current) setLoading(false);
      }
    },
    [agentId],
  );

  useEffect(() => {
    mountedRef.current = true;
    void loadStatus(false);
    return () => {
      mountedRef.current = false;
    };
  }, [loadStatus]);

  // Poll GitHub Device Flow until authorized or expired
  useEffect(() => {
    if (!deviceSessionId || deviceStatus !== 'pending') return;
    let cancelled = false;
    let timer: number | null = null;
    const intervalMs = Math.max(3000, devicePollSec * 1000);

    const poll = async () => {
      if (cancelled) return;
      try {
        const res = await pollGitHubDeviceFlow(agentId, deviceSessionId);
        if (cancelled) return;
        if (res.poll_interval_seconds) setDevicePollSec(res.poll_interval_seconds);
        if (res.status === 'success') {
          setDeviceStatus('success');
          const refreshed = await getGitHubStatus(agentId, true);
          if (!cancelled) {
            setStatus(refreshed);
            showToast(`GitHub 账号 @${refreshed.login || 'connected'} 授权成功`);
            onConnected?.(refreshed);
          }
          return;
        }
        if (res.status === 'error') {
          setDeviceStatus('error');
          setDeviceError(res.error_detail || '设备授权失败，请重试');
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
  }, [agentId, deviceSessionId, deviceStatus, devicePollSec, onConnected, showToast]);

  const handleSavePat = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!patInput.trim()) {
      setActionError('请输入 GitHub Personal Access Token（ghp_... 或 github_pat_...）');
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      const updated = await updateGitHubConfig(agentId, {
        pat_token: patInput.trim(),
        api_base_url: apiBaseInput.trim() || undefined,
        web_base_url: webBaseInput.trim() || undefined,
      });
      setStatus(updated);
      setPatInput('');
      showToast(`已连接 GitHub 账号 @${updated.login || 'GitHub'}（凭据已本地加密）`);
      onConnected?.(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'GitHub Token 校验失败');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateAppViaCueMesh = async () => {
    setCreatingManifest(true);
    setActionError(null);
    try {
      const res = await prepareGitHubAppManifest(agentId, {
        app_name: manifestAppName.trim() || undefined,
        org: manifestOrg.trim() || undefined,
      });
      await openExternalUrl(res.launch_url);
      showToast('已在浏览器打开 CueMesh 一键创建 GitHub App 引导页，创建完成后点「刷新状态」');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '发起 GitHub App Manifest 失败');
    } finally {
      setCreatingManifest(false);
    }
  };

  const handleStartDeviceFlow = async () => {
    setDeviceError(null);
    setActionError(null);
    try {
      const res = await beginGitHubDeviceFlow(agentId, {
        client_id: clientIdInput.trim() || undefined,
      });
      setDeviceSessionId(res.session_id);
      setDeviceUserCode(res.user_code);
      setDeviceVerifyUri(res.verification_uri);
      setDevicePollSec(res.poll_interval_seconds || 5);
      setDeviceStatus('pending');
      await navigator.clipboard.writeText(res.user_code).catch(() => undefined);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
      await openExternalUrl(res.verification_uri);
      showToast(`已复制授权码 ${res.user_code} 并打开 GitHub 验证页`);
    } catch (err) {
      setDeviceStatus('error');
      setDeviceError(err instanceof Error ? err.message : '无法启动 GitHub Device Flow');
    }
  };

  const handleSaveScopeAndWatch = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setSaving(true);
    setActionError(null);
    try {
      const watched_orgs = orgsText
        .split(/[\s,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const watched_repos = reposText
        .split(/[\s,，]+/)
        .map((s) => s.trim())
        .filter((s) => s.includes('/'));
      const updated = await updateGitHubConfig(agentId, {
        pr_scope: prScope,
        watched_orgs,
        watched_repos,
        auto_watch_enabled: autoWatch,
        client_id: clientIdInput.trim() || undefined,
      });
      setStatus(updated);
      showToast('已更新 GitHub PR 同步范围与自动化巡检配置');
      onConfigSaved?.(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '保存 GitHub 配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnect = async () => {
    await disconnectGitHubToken(agentId).catch(() => undefined);
    await loadStatus(true);
    showToast('已清除本机保存的 GitHub Token');
  };

  const handleCheckWatchNow = async () => {
    setCheckingWatch(true);
    try {
      const res = await checkGitHubWatchDeltas(agentId);
      if (!res.connected) {
        showToast('请先连接 GitHub 账号再执行 PR 巡检');
      } else if (res.events.length === 0) {
        showToast('巡检完成：当前关注的 PR 暂无新增 CI 失败或未解决评注');
      } else {
        showToast(`巡检发现 ${res.events.length} 条 PR 状态变更，已记录至个人智能体轨迹`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'PR 巡检失败');
    } finally {
      setCheckingWatch(false);
    }
  };

  const patUrl =
    status?.pat_create_url ||
    'https://github.com/settings/tokens/new?scopes=repo,read:org,workflow&description=DCC-Buddy-Code-Review';

  return (
    <div
      data-testid="github-connection-card"
      className={`space-y-4 rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-left ${
        compact ? 'p-4' : 'p-5'
      }`}
    >
      {/* Header + Live Connection Pill */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <TimelineBranchIcon decorative size={15} className="text-[var(--dcc-text)]" />
            <h3 className="text-[14px] font-semibold text-[var(--dcc-text)]">
              GitHub 账号连接与代码审查自动化
            </h3>
            {loading ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--dcc-hover)] px-2 py-0.5 text-[10.5px] text-[var(--dcc-muted)]">
                <Loader2 size={10} className="animate-spin" />
                <span>检测中…</span>
              </span>
            ) : status?.connected ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--dcc-pr-ready-bg)] px-2 py-0.5 font-mono-tabular text-[10.5px] font-medium text-[var(--dcc-pr-ready-fg)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-pr-ready)]" />
                <span>@{status.login || 'connected'}</span>
                <span>· {AUTH_SOURCE_LABEL[status.auth_source] || status.auth_source}</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--dcc-pr-warn-bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--dcc-pr-warn-fg)]">
                <span>未连接 GitHub</span>
              </span>
            )}
          </div>
          <p className="text-[11.5px] leading-relaxed text-[var(--dcc-muted)]">
            通过 CueMesh 统一管理 GitHub 凭据与 PR 同步：免装 <code>gh</code> 也可直连 GitHub GraphQL/REST API，支持一键创建官方 GitHub App、自有 Token 或自动复用本机 <code>gh</code> 登录态。
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadStatus(true)}
            disabled={loading}
            className="inline-flex h-[28px] items-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <RefreshCw size={11.5} className={loading ? 'animate-spin' : ''} />
            <span>刷新状态</span>
          </button>
          {status?.connected &&
            (status.auth_source === 'pat' || status.auth_source === 'github_app_device') && (
              <button
                type="button"
                onClick={() => void handleDisconnect()}
                className="inline-flex h-[28px] items-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-muted)] hover:border-[var(--dcc-pr-error-border)] hover:text-[var(--dcc-pr-error-fg)]"
              >
                <Unlink size={11.5} />
                <span>断开 Token</span>
              </button>
            )}
        </div>
      </div>

      {/* Connected Metadata Strip */}
      {status?.connected && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-3 py-2 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
          <span>API: {status.api_base_url}</span>
          {status.token_masked && <span>Token: {status.token_masked}</span>}
          {status.scopes.length > 0 && <span>Scopes: {status.scopes.join(', ')}</span>}
          {typeof status.rate_limit_remaining === 'number' && (
            <span>配额剩余: {status.rate_limit_remaining}</span>
          )}
          {status.app_slug && <span>App: {status.app_slug}</span>}
        </div>
      )}

      {/* 3-Path Connection Tabs */}
      <div className="space-y-3 rounded-[11px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-3.5">
        <div className="grid grid-cols-3 gap-1.5 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-1">
          <button
            type="button"
            data-testid="github-tab-app"
            onClick={() => setMethodTab('app')}
            className={`inline-flex h-[28px] items-center justify-center gap-1 rounded-[7px] text-[11.5px] transition-colors ${
              methodTab === 'app'
                ? 'bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Sparkles size={12} />
            <span>CueMesh 建 App / 一键授权</span>
          </button>
          <button
            type="button"
            data-testid="github-tab-pat"
            onClick={() => setMethodTab('pat')}
            className={`inline-flex h-[28px] items-center justify-center gap-1 rounded-[7px] text-[11.5px] transition-colors ${
              methodTab === 'pat'
                ? 'bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <KeyRound size={12} />
            <span>自有 Token (PAT)</span>
          </button>
          <button
            type="button"
            data-testid="github-tab-gh"
            onClick={() => setMethodTab('gh')}
            className={`inline-flex h-[28px] items-center justify-center gap-1 rounded-[7px] text-[11.5px] transition-colors ${
              methodTab === 'gh'
                ? 'bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Terminal size={12} />
            <span>本机 gh CLI</span>
          </button>
        </div>

        {/* PATH A: CueMesh 1-Click GitHub App Manifest + Device Flow */}
        {methodTab === 'app' && (
          <div className="space-y-3 text-[12px]">
            <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--dcc-text)]">
                  第 1 步：通过 CueMesh 快速创建专属 GitHub App（免公网后端）
                </span>
                {status?.client_id_configured && (
                  <span className="rounded bg-[var(--dcc-pr-ready-bg)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-pr-ready-fg)]">
                    已就绪
                  </span>
                )}
              </div>
              <p className="text-[11px] leading-relaxed text-[var(--dcc-muted)]">
                利用 GitHub 官方 App Manifest 流程，CueMesh 会自动生成权限清单并把新应用的 <code>Client ID</code> 回调保存回本机，随后即可用 8 位授权码一键登录。
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  value={manifestAppName}
                  onChange={(e) => setManifestAppName(e.target.value)}
                  placeholder="应用名（留空自动生成，如 DCC Buddy Studio）"
                  className="h-[32px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-text)]"
                />
                <input
                  value={manifestOrg}
                  onChange={(e) => setManifestOrg(e.target.value)}
                  placeholder="归属组织（可选，留空建在个人账号下）"
                  className="h-[32px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-text)]"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="github-create-manifest-btn"
                  disabled={creatingManifest}
                  onClick={() => void handleCreateAppViaCueMesh()}
                  className="inline-flex h-[32px] items-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
                >
                  {creatingManifest ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <ExternalLink size={12} />
                  )}
                  <span>通过 CueMesh 一键创建 GitHub App</span>
                </button>
                {status?.app_html_url && (
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(status.app_html_url!)}
                    className="inline-flex h-[32px] items-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                  >
                    <ExternalLink size={11.5} />
                    <span>打开已绑应用 ({status.app_slug})</span>
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 space-y-2">
              <div className="font-semibold text-[var(--dcc-text)]">
                第 2 步：Device Flow 一键授权登录（无需放 Client Secret）
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={clientIdInput}
                  onChange={(e) => setClientIdInput(e.target.value)}
                  placeholder="GitHub App / OAuth Client ID（如 Iv1.xxx）"
                  className="h-[32px] min-w-[200px] flex-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
                />
                <button
                  type="button"
                  data-testid="github-device-flow-btn"
                  onClick={() => void handleStartDeviceFlow()}
                  className="inline-flex h-[32px] shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  <ShieldCheck size={12.5} />
                  <span>获取 8 位授权码登录</span>
                </button>
              </div>

              {deviceStatus === 'pending' && deviceUserCode && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[9px] border border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] px-3 py-2">
                  <div className="space-y-0.5">
                    <div className="text-[11px] text-[var(--dcc-secondary)]">
                      请在浏览器中输入此授权码并点 Authorize（自动轮询中…）
                    </div>
                    <div className="font-mono-tabular text-[18px] font-bold tracking-[0.18em] text-[var(--dcc-text)]">
                      {deviceUserCode}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(deviceUserCode);
                        setCopiedCode(true);
                        window.setTimeout(() => setCopiedCode(false), 1800);
                      }}
                      className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-text)]"
                    >
                      {copiedCode ? <Check size={11.5} /> : <Copy size={11.5} />}
                      <span>{copiedCode ? '已复制' : '复制'}</span>
                    </button>
                    {deviceVerifyUri && (
                      <button
                        type="button"
                        onClick={() => void openExternalUrl(deviceVerifyUri)}
                        className="inline-flex h-[28px] items-center gap-1 rounded-[7px] bg-[var(--dcc-ink-btn)] px-2.5 text-[11px] font-medium text-[var(--dcc-ink-btn-fg)]"
                      >
                        <ExternalLink size={11.5} />
                        <span>打开验证页</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {deviceError && <div className="text-[11.5px] text-[var(--dcc-pr-error-fg)]">{deviceError}</div>}
            </div>
          </div>
        )}

        {/* PATH B: Direct Personal Access Token (PAT) + GitHub Enterprise */}
        {methodTab === 'pat' && (
          <form onSubmit={(e) => void handleSavePat(e)} className="space-y-3 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void openExternalUrl(patUrl)}
                className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
              >
                <ExternalLink size={12} />
                <span>一键前往 GitHub 生成 Token（已预填权限）</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void openExternalUrl(
                    status?.fine_grained_pat_url ||
                      'https://github.com/settings/personal-access-tokens/new',
                  )
                }
                className="inline-flex h-[30px] items-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              >
                <span>细粒度 Token（按仓库授权）</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                data-testid="github-pat-input"
                value={patInput}
                onChange={(e) => setPatInput(e.target.value)}
                placeholder="粘贴 ghp_... 或 github_pat_...（AES-256 加密存储于本机 CueMesh）"
                className="h-[34px] min-w-[220px] flex-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
              />
              <button
                type="submit"
                data-testid="github-pat-submit"
                disabled={saving}
                className="inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] px-4 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
              >
                {saving ? <Loader2 size={12.5} className="animate-spin" /> : <Check size={12.5} />}
                <span>验证并连接</span>
              </button>
            </div>

            <div>
              <button
                type="button"
                onClick={() => setGheFoldOpen((v) => !v)}
                className="text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]"
              >
                {gheFoldOpen ? '▾ 收起自建 GitHub Enterprise 端点配置' : '▸ 高级：自建 GitHub Enterprise Server 端点（可选）'}
              </button>
              {gheFoldOpen && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <input
                    value={apiBaseInput}
                    onChange={(e) => setApiBaseInput(e.target.value)}
                    placeholder="https://api.github.com 或 https://git.corp/api/v3"
                    className="h-[30px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
                  />
                  <input
                    value={webBaseInput}
                    onChange={(e) => setWebBaseInput(e.target.value)}
                    placeholder="https://github.com 或 https://git.corp"
                    className="h-[30px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
                  />
                </div>
              )}
            </div>
          </form>
        )}

        {/* PATH C: Local gh CLI Auto-Detection */}
        {methodTab === 'gh' && (
          <div className="space-y-2.5 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2.5">
              <div className="space-y-0.5">
                <div className="font-medium text-[var(--dcc-text)]">
                  本机 GitHub CLI (<code>gh</code>)：
                  {status?.gh_cli_authenticated
                    ? '已安装且已登录（CueMesh 会自动复用）'
                    : status?.gh_cli_installed
                      ? '已安装，但尚未执行登录'
                      : '未检测到安装'}
                </div>
                <div className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                  在终端运行 <code>gh auth login -s repo,read:org,workflow</code> 后点击「刷新状态」即可零配置接入
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText('gh auth login -s repo,read:org,workflow');
                    showToast('已复制 gh 登录命令');
                  }}
                  className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  <Copy size={11.5} />
                  <span>复制命令</span>
                </button>
                <button
                  type="button"
                  onClick={() => void openExternalUrl('https://cli.github.com')}
                  className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  <ExternalLink size={11.5} />
                  <span>下载 gh</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* PR Sync Scope & Automation Watcher Configuration */}
      <form
        onSubmit={(e) => void handleSaveScopeAndWatch(e)}
        className="space-y-2.5 rounded-[11px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-3.5 text-[12px]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-[var(--dcc-text)]">
            PR 同步范围与自动化巡检
          </span>
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: 'my_prs' as const, label: '我参与的 PR (默认)' },
                { id: 'orgs' as const, label: '指定组织' },
                { id: 'repos' as const, label: '指定仓库' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPrScope(opt.id)}
                className={`rounded-[7px] border px-2 py-1 text-[11px] transition-colors ${
                  prScope === opt.id
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {prScope === 'orgs' && (
          <input
            value={orgsText}
            onChange={(e) => setOrgsText(e.target.value)}
            placeholder="输入 GitHub 组织名，逗号分隔（例如：my-studio, dcc-mcp）"
            className="h-[32px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
          />
        )}

        {prScope === 'repos' && (
          <input
            value={reposText}
            onChange={(e) => setReposText(e.target.value)}
            placeholder="输入 owner/repo，逗号分隔（例如：octocat/hello-world）"
            className="h-[32px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
          />
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] text-[var(--dcc-secondary)]">
            <input
              type="checkbox"
              checked={autoWatch}
              onChange={(e) => setAutoWatch(e.target.checked)}
              className="accent-[var(--dcc-text)]"
            />
            <Bell size={12.5} className="text-[var(--dcc-muted)]" />
            <span>启用 CI 失败 / 新增评注自动巡检提醒</span>
          </label>

          <div className="flex items-center gap-1.5">
            {status?.connected && (
              <button
                type="button"
                disabled={checkingWatch}
                onClick={() => void handleCheckWatchNow()}
                className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)] disabled:opacity-50"
              >
                {checkingWatch ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                <span>立即巡检</span>
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-[28px] items-center gap-1 rounded-[7px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
            >
              <span>保存范围与设置</span>
            </button>
          </div>
        </div>
      </form>

      {(actionError || status?.verify_error) && (
        <div className="rounded-[9px] border border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] px-3 py-2 text-[11.5px] text-[var(--dcc-pr-error-fg)]">
          {actionError || status?.verify_error}
        </div>
      )}
    </div>
  );
}
