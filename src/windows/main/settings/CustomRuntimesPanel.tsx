import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChatIcon } from '@auroraview/icons/ui';
import {
  Activity,
  Check,
  Copy,
  FileCode2,
  FolderLock,
  Link2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { cuemeshClient } from '../../../api/cuemeshClient';
import {
  deleteCustomRuntime,
  exportCustomRuntimeYaml,
  handshakeCustomRuntime,
  listCustomRuntimes,
  probeCustomRuntime,
  saveCustomRuntime,
  type CustomRuntimeEnvelope,
  type CustomRuntimeKind,
  type CustomRuntimeSpec,
  type RuntimeAuthMode,
  type RuntimeHandshakeResponse,
} from '../../../api/cuemeshNextClient';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

const RUNTIME_PRESETS: Array<{
  id: string;
  label: string;
  kind: CustomRuntimeKind;
  direction: 'outbound' | 'inbound' | 'bidirectional';
  hint: string;
  defaultConfig: Record<string, unknown>;
}> = [
  {
    id: 'codex-desktop',
    label: 'Codex App-Server (双向)',
    kind: 'codex-app-server',
    direction: 'bidirectional',
    hint: '本地 Codex 兼容桌面端或动态代理端口（如 config.toml 自动解析）',
    defaultConfig: {
      binary_path: '',
      codex_home: '',
      default_model: 'gpt-6.1-terra',
    },
  },
  {
    id: 'acp-cli',
    label: 'ACP CLI 工具',
    kind: 'acp-cli',
    direction: 'bidirectional',
    hint: '任意本地 ACP/CLI Agent 二进制，通过 env secret_ref 注入凭据',
    defaultConfig: {
      command: [''],
    },
  },
  {
    id: 'model-api',
    label: 'Model API Worker',
    kind: 'model-api',
    direction: 'outbound',
    hint: 'OpenAI / Anthropic 兼容本地或私有推理服务（安全凭据引用 secret_ref）',
    defaultConfig: {
      base_url: 'https://api.example-studio.internal/v1',
      model: 'default',
      secret_ref: 'env:OPENAI_API_KEY',
    },
  },
  {
    id: 'dcc-mcp-fpt',
    label: 'DCC-MCP FPT (ShotGrid)',
    kind: 'work-tracker',
    direction: 'bidirectional',
    hint: '通过本机 DCC-MCP Gateway 连接 ShotGrid / Flow Production Tracking',
    defaultConfig: {
      driver: 'dcc-mcp-fpt',
      gateway_url: 'http://127.0.0.1:9765',
      default_project: 'Studio_Show',
    },
  },
  {
    id: 'kitsu',
    label: 'CGWire Kitsu',
    kind: 'work-tracker',
    direction: 'bidirectional',
    hint: 'CGWire Kitsu / Zou 制作追踪与审片预览服务（HTTPS + secret_ref）',
    defaultConfig: {
      driver: 'kitsu',
      base_url: 'https://kitsu.example-studio.internal/api',
      default_project: 'DemoShow',
      secret_ref: 'env:KITSU_TOKEN',
    },
  },
  {
    id: 'ayon',
    label: 'Ynput AYON',
    kind: 'work-tracker',
    direction: 'bidirectional',
    hint: 'Ynput AYON 层级资产/镜头管线与自定义状态映射（HTTPS + secret_ref）',
    defaultConfig: {
      driver: 'ayon',
      base_url: 'https://ayon.example-studio.internal',
      default_project: 'StudioShow',
      secret_ref: 'env:AYON_API_KEY',
    },
  },
  {
    id: 'multica',
    label: '自部署 Multica / Issues',
    kind: 'work-tracker',
    direction: 'bidirectional',
    hint: '私有自部署任务看板 / Multica 桌面端服务端（HTTPS + secret_ref）',
    defaultConfig: {
      driver: 'multica',
      base_url: 'https://issues.example-studio.internal',
      secret_ref: 'env:MULTICA_TOKEN',
    },
  },
  {
    id: 'jira',
    label: 'Jira Issues Bridge',
    kind: 'work-tracker',
    direction: 'bidirectional',
    hint: 'Jira Cloud / Server 双向工单同步（Epic/Story/Task/Bug/Sub-task + dry_run 门控）',
    defaultConfig: {
      driver: 'jira',
      base_url: 'https://your-org.atlassian.net',
      default_project: 'PROD',
      secret_ref: 'env:JIRA_API_TOKEN',
    },
  },
  {
    id: 'tapd',
    label: 'TAPD 需求与缺陷 Bridge',
    kind: 'work-tracker',
    direction: 'bidirectional',
    hint: 'TAPD 需求/任务双向桥接与自定义元数据扩展（HTTPS + secret_ref）',
    defaultConfig: {
      driver: 'tapd',
      base_url: 'https://api.tapd.cn',
      workspace_id: '100001',
      secret_ref: 'env:TAPD_API_TOKEN',
    },
  },
  {
    id: 'ftrack',
    label: 'ftrack 制作追踪',
    kind: 'work-tracker',
    direction: 'bidirectional',
    hint: 'ftrack Studio 资产/镜头任务同步与审片流转（HTTPS + secret_ref）',
    defaultConfig: {
      driver: 'ftrack',
      base_url: 'https://studio.ftrackapp.com',
      secret_ref: 'env:FTRACK_API_KEY',
    },
  },
];

function healthDotClass(status?: string | null): string {
  switch (status) {
    case 'online':
      return 'bg-[var(--dcc-connected)]';
    case 'degraded':
      return 'bg-[var(--dcc-deferred)]';
    case 'offline':
      return 'bg-[var(--dcc-failed)]';
    default:
      return 'border border-[var(--dcc-muted)] bg-transparent';
  }
}

function healthLabel(status?: string | null): string {
  switch (status) {
    case 'online':
      return '在线';
    case 'degraded':
      return '降级';
    case 'offline':
      return '离线';
    default:
      return '未探测';
  }
}

export function CustomRuntimesPanel({ compact = false }: { compact?: boolean }) {
  const { showToast, setRailView, selectAgent, createNewThread } = useWorkbenchStore();

  const [runtimes, setRuntimes] = useState<CustomRuntimeEnvelope[]>([]);
  const [runtimesDir, setRuntimesDir] = useState<string>('~/.cuemesh/runtimes');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [probingAll, setProbingAll] = useState(false);

  const [inspectorTab, setInspectorTab] = useState<'probe' | 'handshake' | 'yaml'>('probe');
  const [handshakeFormat, setHandshakeFormat] = useState<
    'codex_toml' | 'mcp_json' | 'stdio_cli' | 'a2a_card'
  >('codex_toml');
  const [handshakeMode, setHandshakeMode] = useState<'super-agent' | 'legacy'>('super-agent');
  const [handshakeResult, setHandshakeResult] = useState<RuntimeHandshakeResponse | null>(null);
  const [handshakeBusy, setHandshakeBusy] = useState(false);
  const [exportedYaml, setExportedYaml] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [presetId, setPresetId] = useState(RUNTIME_PRESETS[0]!.id);
  const [draftId, setDraftId] = useState('');
  const [draftName, setDraftName] = useState('');
  const [draftAuthMode, setDraftAuthMode] = useState<RuntimeAuthMode>('inherit_session');
  const [draftSubLabel, setDraftSubLabel] = useState('本机订阅复用');
  const [draftChatEnabled, setDraftChatEnabled] = useState(true);
  const [draftDelegateEnabled, setDraftDelegateEnabled] = useState(true);
  const [draftConfigJson, setDraftConfigJson] = useState(
    JSON.stringify(RUNTIME_PRESETS[0]!.defaultConfig, null, 2),
  );
  const [saving, setSaving] = useState(false);

  const syncDesktopAgentCatalog = useCallback(async () => {
    try {
      const agents = await cuemeshClient.listAgents();
      useWorkbenchStore.setState({ cuemeshAgents: agents });
    } catch {
      // Ignore if offline
    }
  }, []);

  const loadRuntimes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listCustomRuntimes();
      setRuntimes(data.runtimes || []);
      if (data.runtimes_dir) setRuntimesDir(data.runtimes_dir);
      setSelectedId((prev) =>
        prev && (data.runtimes || []).some((r) => r.spec.id === prev)
          ? prev
          : data.runtimes?.[0]?.spec.id ?? null,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRuntimes();
  }, [loadRuntimes]);

  const selected = useMemo(
    () => runtimes.find((r) => r.spec.id === selectedId) ?? runtimes[0] ?? null,
    [runtimes, selectedId],
  );

  const handleProbeOne = async (id: string) => {
    setProbingId(id);
    try {
      await probeCustomRuntime(id);
      await loadRuntimes();
      setSelectedId(id);
      setInspectorTab('probe');
      showToast(`已完成 ${id} 协议实时探活`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setProbingId(null);
    }
  };

  const handleProbeAll = async () => {
    setProbingAll(true);
    try {
      for (const item of runtimes) {
        await probeCustomRuntime(item.spec.id).catch(() => undefined);
      }
      await loadRuntimes();
      showToast(`已完成 ${runtimes.length} 个本地运行时的实时探活`);
    } finally {
      setProbingAll(false);
    }
  };

  const handlePreviewHandshake = async (
    id: string,
    format: 'codex_toml' | 'mcp_json' | 'stdio_cli' | 'a2a_card' = handshakeFormat,
    apply = false,
    mode: 'super-agent' | 'legacy' = handshakeMode,
  ) => {
    setHandshakeBusy(true);
    try {
      const res = await handshakeCustomRuntime(id, { format, mode, apply });
      setHandshakeResult(res);
      setInspectorTab('handshake');
      if (apply) {
        showToast(
          res.backup_path
            ? `已备份并写入双向握手配置 (.bak)`
            : `已应用 ${id} 双向握手配置`,
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setHandshakeBusy(false);
    }
  };

  const handleExportYaml = async (id: string) => {
    try {
      const res = await exportCustomRuntimeYaml(id);
      setExportedYaml(res.yaml);
      setInspectorTab('yaml');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopiedKey(key);
    showToast('已复制到剪贴板');
    window.setTimeout(() => setCopiedKey(null), 1400);
  };

  const handleDeleteRuntime = async (id: string) => {
    try {
      await deleteCustomRuntime(id);
      showToast(`已移除私有运行时 ${id}`);
      await Promise.all([loadRuntimes(), syncDesktopAgentCatalog()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSelectPreset = (nextPresetId: string) => {
    setPresetId(nextPresetId);
    const preset = RUNTIME_PRESETS.find((p) => p.id === nextPresetId);
    if (preset) {
      setDraftConfigJson(JSON.stringify(preset.defaultConfig, null, 2));
    }
  };

  const handleCreateRuntime = async (e: React.FormEvent) => {
    e.preventDefault();
    const preset = RUNTIME_PRESETS.find((p) => p.id === presetId) ?? RUNTIME_PRESETS[0]!;
    const cleanId = draftId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-');
    if (!cleanId || !draftName.trim()) {
      showToast('请填写运行时 ID 与显示名称');
      return;
    }
    let parsedConfig: Record<string, unknown>;
    try {
      parsedConfig = JSON.parse(draftConfigJson) as Record<string, unknown>;
    } catch {
      showToast('配置 JSON 格式无效，请检查语法');
      return;
    }
    setSaving(true);
    try {
      const spec: CustomRuntimeSpec = {
        id: cleanId,
        name: draftName.trim(),
        kind: preset.kind,
        enabled: true,
        direction: preset.direction,
        auth_mode: draftAuthMode,
        subscription_label: draftSubLabel.trim() || undefined,
        chat_enabled: draftChatEnabled,
        delegate_enabled: draftDelegateEnabled,
        config: parsedConfig,
      };
      await saveCustomRuntime(spec);
      setAddOpen(false);
      setDraftId('');
      setDraftName('');
      await Promise.all([loadRuntimes(), syncDesktopAgentCatalog()]);
      setSelectedId(cleanId);
      showToast(`已写入私有运行时 ${cleanId}.yaml 并热投影至主对话目录`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const onlineCount = runtimes.filter((r) => r.health?.status === 'online').length;
  const trackerCount = runtimes.filter((r) => r.spec.kind === 'work-tracker').length;

  return (
    <div
      data-testid="custom-runtimes-panel"
      className={compact ? 'space-y-4' : 'space-y-5'}
    >
      {/* Header strip */}
      <section className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <FolderLock size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
              <h2 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
                私有本地运行时注册中心 (Custom Runtimes)
              </h2>
              <span className="rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-[1px] font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                {onlineCount}/{runtimes.length} 在线
              </span>
              {trackerCount > 0 && (
                <button
                  type="button"
                  onClick={() => setRailView('work')}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-[1px] font-mono-tabular text-[10.5px] text-[var(--dcc-link)] hover:border-[var(--dcc-border-strong)]"
                >
                  <span>{trackerCount} 个追踪器 → 打开任务视图</span>
                </button>
              )}
            </div>
            <p className="text-[12px] leading-[1.55] text-[var(--dcc-muted)]">
              所有私有桌面端、内部模型网关与制作追踪器均仅保存在本机{' '}
              <code className="rounded bg-[var(--dcc-canvas)] px-1.5 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                {runtimesDir.replace(/^[A-Za-z]:\\Users\\[^\\]+/i, '~').replace(/^\/Users\/[^/]+/, '~')}
              </code>
              ，开源仓库零硬编码，支持动态端口解析、预览优先双向握手与脱敏 YAML 导出。
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="custom-runtimes-probe-all"
              disabled={probingAll || runtimes.length === 0}
              onClick={() => void handleProbeAll()}
              className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-45"
            >
              <Activity size={12.5} className={probingAll ? 'animate-pulse' : ''} />
              <span>{probingAll ? '探活中…' : '全部探活'}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadRuntimes()}
              disabled={loading}
              aria-label="刷新运行时列表"
              className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={12.5} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              data-testid="custom-runtimes-add-btn"
              onClick={() => setAddOpen((v) => !v)}
              className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
            >
              <Plus size={13} />
              <span>新增运行时</span>
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-3 rounded-[8px] border border-[color-mix(in_srgb,var(--dcc-failed)_35%,transparent)] bg-[color-mix(in_srgb,var(--dcc-failed)_10%,transparent)] px-3 py-2 text-[12px] text-[var(--dcc-failed)]"
          >
            读取私有运行时失败：{error}
          </div>
        )}
      </section>

      {/* Inline Add Custom Runtime Form */}
      {addOpen && (
        <form
          onSubmit={(e) => void handleCreateRuntime(e)}
          data-testid="custom-runtimes-add-form"
          className="space-y-3.5 rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-4 text-[12px]"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
              快速注册本地自定义运行时（写入 $CUEMESH_HOME/runtimes/*.yaml）
            </div>
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="grid h-6 w-6 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <X size={13} />
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {RUNTIME_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.id)}
                className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                  presetId === preset.id
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[var(--dcc-secondary)]">
                运行时 ID（文件名 slug）
              </span>
              <input
                value={draftId}
                onChange={(e) => setDraftId(e.target.value)}
                placeholder="例如：local-codex-desktop / studio-fpt"
                className="h-[34px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[var(--dcc-secondary)]">
                显示名称
              </span>
              <input
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="例如：Local Codex Desktop"
                className="h-[34px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-text)]"
              />
            </label>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--dcc-secondary)]">
                鉴权与订阅复用策略
              </span>
              <select
                value={draftAuthMode}
                onChange={(e) => setDraftAuthMode(e.target.value as RuntimeAuthMode)}
                className="h-[34px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] text-[var(--dcc-text)]"
              >
                <option value="inherit_session">继承本机 CLI / 桌面登录订阅 (inherit_session)</option>
                <option value="oauth_local">复用本机 OAuth 凭据 (oauth_local)</option>
                <option value="secret_ref">环境变量 / 密钥库引用 (secret_ref)</option>
                <option value="none">无鉴权本地服务 (none)</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--dcc-secondary)]">
                订阅 / Token 池标签（主对话切换器展示）
              </span>
              <input
                value={draftSubLabel}
                onChange={(e) => setDraftSubLabel(e.target.value)}
                placeholder="例如：本机 Codex Pro 订阅"
                className="h-[34px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-text)]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-[var(--dcc-secondary)]">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={draftChatEnabled}
                onChange={(e) => setDraftChatEnabled(e.target.checked)}
              />
              <span>允许在主对话切换器中直接聊天</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={draftDelegateEnabled}
                onChange={(e) => setDraftDelegateEnabled(e.target.checked)}
              />
              <span>允许作为子代理池由主 Agent 派活</span>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--dcc-secondary)]">
              协议配置 JSON（凭据仅允许使用 <code className="font-mono-tabular">env:VAR</code> 或{' '}
              <code className="font-mono-tabular">secret:name</code> 间接引用）
            </span>
            <textarea
              rows={5}
              value={draftConfigJson}
              onChange={(e) => setDraftConfigJson(e.target.value)}
              className="w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-code-block)] p-2.5 font-mono-tabular text-[11.5px] leading-[1.55] text-[var(--dcc-text)]"
            />
          </label>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="h-[30px] shrink-0 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-[30px] shrink-0 whitespace-nowrap rounded-[7px] bg-[var(--dcc-ink-btn)] px-3.5 text-[11.5px] font-semibold text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-45"
            >
              {saving ? '保存中…' : '保存并热加载'}
            </button>
          </div>
        </form>
      )}

      {/* Main Two-Column Master/Detail Layout */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        {/* Left: Registered Runtimes List */}
        <section className="space-y-2 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3">
          <div className="flex items-center justify-between px-1 pb-1">
            <span className="font-mono-tabular text-[10px] font-medium uppercase tracking-[0.14em] text-[var(--dcc-muted)]">
              REGISTERED RUNTIMES ({runtimes.length})
            </span>
            <span className="text-[10.5px] text-[var(--dcc-muted)]">热投影至 CueMesh Agent 目录</span>
          </div>

          {runtimes.length === 0 ? (
            <div className="rounded-[9px] border border-dashed border-[var(--dcc-divider)] px-4 py-8 text-center text-[12px] text-[var(--dcc-muted)]">
              尚未在 <code className="font-mono-tabular">{runtimesDir}</code> 注册私有运行时。点击右上角「新增运行时」即可接入。
            </div>
          ) : (
            <div className="space-y-1.5">
              {runtimes.map((entry) => {
                const isSelected = selected?.spec.id === entry.spec.id;
                const status = entry.health?.status;
                const latency =
                  typeof entry.health?.latency_ms === 'number'
                    ? `${entry.health.latency_ms}ms`
                    : null;
                return (
                  <div
                    key={entry.spec.id}
                    data-testid={`custom-runtime-row-${entry.spec.id}`}
                    onClick={() => {
                      setSelectedId(entry.spec.id);
                      setHandshakeResult(null);
                      setExportedYaml(null);
                      setInspectorTab('probe');
                    }}
                    className={`group flex cursor-pointer items-center justify-between gap-2.5 rounded-[9px] border px-3 py-2.5 transition-colors ${
                      isSelected
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                        : 'border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] hover:border-[var(--dcc-card-border)] hover:bg-[var(--dcc-hover)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${healthDotClass(status)}`}
                          title={healthLabel(status)}
                        />
                        <span className="truncate text-[12.5px] font-semibold text-[var(--dcc-text)]">
                          {entry.spec.name}
                        </span>
                        <span className="hidden shrink-0 rounded border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-1.5 py-[1px] font-mono-tabular text-[10px] text-[var(--dcc-secondary)] xl:inline">
                          {entry.spec.kind}
                        </span>
                      </div>
                      <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                        {entry.health?.detected_endpoint || entry.health?.resolved_endpoint || entry.spec.id}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={`rounded-full px-2 py-[1px] font-mono-tabular text-[10px] font-medium ${
                          status === 'online'
                            ? 'bg-[color-mix(in_srgb,var(--dcc-connected)_15%,transparent)] text-[var(--dcc-connected)]'
                            : status === 'offline'
                              ? 'bg-[color-mix(in_srgb,var(--dcc-failed)_15%,transparent)] text-[var(--dcc-failed)]'
                              : 'bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
                        }`}
                      >
                        {healthLabel(status)}
                        {latency ? ` · ${latency}` : ''}
                      </span>
                      <button
                        type="button"
                        data-testid={`custom-runtime-probe-${entry.spec.id}`}
                        disabled={probingId === entry.spec.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleProbeOne(entry.spec.id);
                        }}
                        className="h-[24px] shrink-0 whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-45"
                      >
                        {probingId === entry.spec.id ? '探测…' : '探活'}
                      </button>
                      {entry.projected_agent && entry.spec.chat_enabled !== false && (
                        <button
                          type="button"
                          data-testid={`custom-runtime-chat-${entry.spec.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void (async () => {
                              await syncDesktopAgentCatalog();
                              await selectAgent(entry.spec.id);
                              await createNewThread(entry.spec.id);
                              setRailView('home');
                              showToast(`已使用 ${entry.spec.name} 开启主对话`);
                            })();
                          }}
                          className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] px-2 text-[10.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                        >
                          <ChatIcon decorative size={10.5} />
                          <span>直聊</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Protocol Inspector, Bidirectional Handshake & Redacted Export */}
        <section className="flex min-w-0 flex-col rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5">
          {!selected ? (
            <div className="grid flex-1 place-items-center py-12 text-[12px] text-[var(--dcc-muted)]">
              选择一个运行时以查看实时探活结果、双向 MCP 握手配置与脱敏 YAML
            </div>
          ) : (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] pb-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
                      {selected.spec.name}
                    </span>
                    {selected.projected_agent && (
                      <span className="shrink-0 rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-[1px] font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                        hot-projected
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                    id={selected.spec.id} · direction={selected.spec.direction || 'outbound'}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-testid="custom-runtime-handshake-btn"
                    disabled={handshakeBusy}
                    onClick={() => void handlePreviewHandshake(selected.spec.id, handshakeFormat, false)}
                    className={`inline-flex h-[27px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border px-2.5 text-[11px] transition-colors ${
                      inspectorTab === 'handshake'
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    <Link2 size={11.5} />
                    <span>双向握手预览</span>
                  </button>
                  <button
                    type="button"
                    data-testid="custom-runtime-export-btn"
                    onClick={() => void handleExportYaml(selected.spec.id)}
                    className={`inline-flex h-[27px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border px-2.5 text-[11px] transition-colors ${
                      inspectorTab === 'yaml'
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    <FileCode2 size={11.5} />
                    <span>脱敏 YAML</span>
                  </button>
                  <button
                    type="button"
                    title="删除此私有运行时"
                    onClick={() => void handleDeleteRuntime(selected.spec.id)}
                    className="grid h-[27px] w-[27px] shrink-0 place-items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:border-[color-mix(in_srgb,var(--dcc-failed)_40%,transparent)] hover:text-[var(--dcc-failed)]"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>

              {/* Probe Metadata Grid */}
              <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-y-1.5 text-[11.5px]">
                <span className="text-[var(--dcc-muted)]">健康状态</span>
                <span className="font-mono-tabular text-[var(--dcc-text)]">
                  {healthLabel(selected.health?.status)}
                  {typeof selected.health?.latency_ms === 'number'
                    ? ` (${selected.health.latency_ms} ms)`
                    : ''}
                </span>
                <span className="text-[var(--dcc-muted)]">解析端点</span>
                <span
                  className="truncate font-mono-tabular text-[var(--dcc-text)]"
                  title={selected.health?.detected_endpoint || selected.health?.resolved_endpoint || ''}
                >
                  {selected.health?.detected_endpoint || selected.health?.resolved_endpoint || '—'}
                </span>
                <span className="text-[var(--dcc-muted)]">探测模型</span>
                <span className="truncate font-mono-tabular text-[var(--dcc-text)]">
                  {selected.health?.detected_models?.length
                    ? selected.health.detected_models.join(', ')
                    : '—'}
                </span>
                <span className="text-[var(--dcc-muted)]">诊断信息</span>
                <span className="text-[var(--dcc-secondary)]">
                  {selected.health?.message || '点击「探活」执行协议级实时连通测试'}
                </span>
              </div>

              {/* Inspector Output Area */}
              {inspectorTab === 'handshake' && handshakeResult && (
                <div
                  data-testid="custom-runtime-handshake-preview"
                  className="space-y-2.5 rounded-[9px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-3"
                >
                  {/* MCP Facade Mode Selector: super-agent (7 tools, -72% schema) vs legacy (/mcp) */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] pb-2">
                    <div className="flex items-center gap-1 rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-inset)] p-0.5">
                      {(
                        [
                          ['super-agent', 'super-agent (7 工具 · -72%)'],
                          ['legacy', 'legacy (/mcp)'],
                        ] as const
                      ).map(([m, label]) => (
                        <button
                          key={m}
                          type="button"
                          data-testid={`handshake-mode-${m}`}
                          onClick={() => {
                            setHandshakeMode(m);
                            void handlePreviewHandshake(selected.spec.id, handshakeFormat, false, m);
                          }}
                          className={`rounded-[5px] px-2 py-0.5 font-mono-tabular text-[10.5px] transition-colors ${
                            handshakeMode === m
                              ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                              : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <span className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-connected)]">
                      {handshakeResult.cuemesh_mcp_url}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      {(['codex_toml', 'mcp_json', 'stdio_cli', 'a2a_card'] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => {
                            setHandshakeFormat(fmt);
                            void handlePreviewHandshake(selected.spec.id, fmt, false, handshakeMode);
                          }}
                          className={`rounded-[6px] px-2 py-0.5 font-mono-tabular text-[10.5px] transition-colors ${
                            handshakeResult.format === fmt
                              ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                              : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                          }`}
                        >
                          {fmt}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCopyText('handshake', handshakeResult.snippet)}
                        className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                      >
                        {copiedKey === 'handshake' ? <Check size={11} /> : <Copy size={11} />}
                        <span>复制</span>
                      </button>
                      {handshakeResult.format === 'codex_toml' && (
                        <button
                          type="button"
                          disabled={handshakeBusy}
                          onClick={() =>
                            void handlePreviewHandshake(
                              selected.spec.id,
                              'codex_toml',
                              true,
                              handshakeMode,
                            )
                          }
                          className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] bg-[var(--dcc-ink-btn)] px-2.5 text-[10.5px] font-semibold text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                        >
                          <ShieldCheck size={11} />
                          <span>备份并写入 (.bak)</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {handshakeResult.target_path_hint && (
                    <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                      Target: {handshakeResult.target_path_hint} · mode={handshakeResult.mode || handshakeMode} · applied={String(handshakeResult.applied)}
                    </div>
                  )}
                  <pre className="max-h-[210px] overflow-auto rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-code-block)] p-2.5 font-mono-tabular text-[11px] leading-[1.55] text-[var(--dcc-text)]">
                    {handshakeResult.snippet}
                  </pre>
                </div>
              )}

              {inspectorTab === 'yaml' && exportedYaml && (
                <div className="space-y-2 rounded-[9px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--dcc-secondary)]">
                      脱敏共享模板（自动将本机主目录替换为 &lt;USER_HOME&gt;）
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyText('yaml', exportedYaml)}
                      className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                    >
                      {copiedKey === 'yaml' ? <Check size={11} /> : <Copy size={11} />}
                      <span>复制 YAML</span>
                    </button>
                  </div>
                  <pre className="max-h-[210px] overflow-auto rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-code-block)] p-2.5 font-mono-tabular text-[11px] leading-[1.55] text-[var(--dcc-text)]">
                    {exportedYaml}
                  </pre>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
