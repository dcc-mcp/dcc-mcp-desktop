import { useEffect, useState } from 'react';
import {
  Check,
  RefreshCw,
  Server,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import {
  fetchDccMcpBindingSnapshot,
  saveDccMcpBindingPolicy,
} from '../../../api/ecosystemClient';
import { DccBrandLogo } from '../../../components/DccBrandLogo';
import { getFeaturedBindingTargets } from '../../../config/dccCatalog';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type {
  DccMcpBindingMode,
  DccMcpBindingPolicy,
  DccMcpBindingScope,
  DccMcpEnvironmentDiscovery,
  DccMcpTransportPref,
} from '../../../types/ecosystem';

const COMMON_DCC_TARGETS = getFeaturedBindingTargets();

const MODE_CARDS: Array<{
  id: DccMcpBindingMode;
  title: string;
  badge: string;
  desc: string;
}> = [
  {
    id: 'auto',
    title: '智能兼容（优先复用用户已有配置）',
    badge: '默认推荐',
    desc: '自动识别用户本机已配置的 dcc-mcp（如个人 PATH / Rez / Lightbox / 自定义 MCP 条目）并无缝接入；仅在未启动时由 Desktop 托管兜底，绝不覆盖用户自有配置。',
  },
  {
    id: 'external',
    title: '仅连接用户已有 / 工作室网关',
    badge: '零侵入',
    desc: '完全使用用户自行维护或团队共享的 DCC-MCP Gateway 地址，Desktop 不拉起内置网关实例、不改写任何本地适配器文件。',
  },
  {
    id: 'managed',
    title: '仅使用 Desktop 内置托管实例',
    badge: '开箱即用',
    desc: '统一由 Desktop 内置 Sidecar 与 SDK 生命周期托管网关和桥接配置，适合全新机器免配置直接使用。',
  },
];

const SCOPE_OPTIONS: Array<{
  id: DccMcpBindingScope;
  label: string;
  hint: string;
}> = [
  {
    id: 'all_online',
    label: '自动绑定全部在线 DCC',
    hint: '网关内注册上线的软件自动挂载进当前会话',
  },
  {
    id: 'selected_dccs',
    label: '仅默认绑定勾选的常用软件',
    hint: '降低多软件并发环境干扰，其余软件可通过 @软件名 随时调用',
  },
  {
    id: 'on_demand_mention',
    label: '极简按需绑定（仅 @软件 时挂载）',
    hint: '日常对话零 DCC 上下文注入，输入 @Maya / @Blender 时精准激活',
  },
];

export function DccMcpBindingCard() {
  const { showToast } = useWorkbenchStore();
  const [policy, setPolicy] = useState<DccMcpBindingPolicy>({
    mode: 'auto',
    default_scope: 'all_online',
    transport_preference: 'gateway',
    external_gateway_url: 'http://127.0.0.1:9765',
    respect_user_configs: true,
    backup_before_provision: true,
    selected_dccs: [],
  });
  const [discovery, setDiscovery] = useState<DccMcpEnvironmentDiscovery | null>(null);
  const [liveCount, setLiveCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const reload = async () => {
    setLoading(true);
    try {
      const snap = await fetchDccMcpBindingSnapshot();
      if (snap?.policy && typeof snap.policy.mode === 'string') {
        setPolicy((prev) => ({
          ...prev,
          ...snap.policy,
          selected_dccs: Array.isArray(snap.policy.selected_dccs)
            ? snap.policy.selected_dccs
            : prev.selected_dccs,
        }));
      }
      if (snap?.discovery) {
        setDiscovery(snap.discovery);
      }
      setLiveCount(snap?.live_instances_count ?? 0);
    } catch {
      // Keep safe defaults
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  const persist = async (next: DccMcpBindingPolicy) => {
    setPolicy(next);
    setSaving(true);
    try {
      const snap = await saveDccMcpBindingPolicy(next);
      if (snap?.policy && typeof snap.policy.mode === 'string') {
        setPolicy((prev) => ({
          ...prev,
          ...snap.policy,
          selected_dccs: Array.isArray(snap.policy.selected_dccs)
            ? snap.policy.selected_dccs
            : prev.selected_dccs,
        }));
      }
      if (snap?.discovery) {
        setDiscovery(snap.discovery);
      }
      showToast('已更新 DCC-MCP 绑定与用户配置兼容策略');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存 DCC-MCP 策略失败');
    } finally {
      setSaving(false);
    }
  };

  const toggleDcc = (dccId: string) => {
    const exists = policy.selected_dccs.includes(dccId);
    const nextList = exists
      ? policy.selected_dccs.filter((id) => id !== dccId)
      : [...policy.selected_dccs, dccId];
    void persist({ ...policy, selected_dccs: nextList });
  };

  return (
    <section className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--dcc-text)]">
            <Server size={14} className="text-[var(--dcc-secondary)]" />
            <span>DCC-MCP 默认绑定策略与用户已有配置兼容</span>
          </h2>
          <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
            同时支持用户自建/工作室已有 `dcc-mcp` 环境与 Desktop 托管实例；采用备份优先（Backup-First）策略，仅管理本应用创建的条目。
          </p>
        </div>

        <button
          type="button"
          onClick={() => void reload()}
          className="inline-flex h-[28px] items-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
        >
          <RefreshCw size={11.5} className={loading ? 'animate-spin' : ''} />
          <span>重新扫描环境</span>
        </button>
      </div>

      {/* Live Detected User DCC-MCP Environment Summary */}
      {discovery && (
        <div className="space-y-2 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3 text-[11.5px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-[var(--dcc-text)]">
              <ShieldCheck size={13.5} className="text-[#22c55e]" />
              <span>
                {discovery.has_user_custom_config
                  ? '已检测到用户自有 DCC-MCP 配置（已开启无损兼容保护）'
                  : '本机 DCC-MCP 环境探测正常'}
              </span>
            </div>
            <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
              在线实例 {liveCount} · 注册表项 {discovery.active_registry_entries}
            </span>
          </div>

          <div className="grid gap-1.5 font-mono-tabular text-[11px] text-[var(--dcc-muted)] sm:grid-cols-2">
            <div className="truncate" title={discovery.user_cli_path || ''}>
              CLI: {discovery.user_cli_version ? `dccmcp ${discovery.user_cli_version}` : '使用内置 Sidecar'}{' '}
              {discovery.user_cli_path ? `(${discovery.user_cli_path})` : ''}
            </div>
            <div className="truncate" title={discovery.registry_dir}>
              Registry: {discovery.registry_dir}
            </div>
          </div>

          {discovery.detected_agent_configs.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {discovery.detected_agent_configs.map((entry) => (
                <span
                  key={entry.path}
                  title={entry.path}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 text-[10.5px] text-[var(--dcc-secondary)]"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      entry.ownership === 'user_configured' ? 'bg-[#38bdf8]' : 'bg-[#22c55e]'
                    }`}
                  />
                  <span className="font-mono-tabular">{entry.agent}</span>
                  <span className="text-[var(--dcc-muted)]">
                    · {entry.ownership === 'user_configured' ? '用户自配 (保留)' : 'Desktop 托管'}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3 Coexistence Modes */}
      <div className="grid gap-2.5 sm:grid-cols-3">
        {MODE_CARDS.map((card) => {
          const active = policy.mode === card.id;
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => void persist({ ...policy, mode: card.id })}
              className={`flex flex-col justify-between gap-2 rounded-[12px] border p-3 text-left transition-colors ${
                active
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:bg-[var(--dcc-hover)]'
              }`}
            >
              <div className="space-y-1">
                <div className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
                  {card.title}
                </div>
                <span className="inline-block rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                  {card.badge}
                </span>
              </div>
              <p className="text-[11px] leading-[1.5] text-[var(--dcc-muted)]">{card.desc}</p>
            </button>
          );
        })}
      </div>

      {/* External / Custom Gateway URL when `auto` or `external` */}
      {(policy.mode === 'external' || policy.mode === 'auto') && (
        <div className="flex flex-wrap items-end gap-2 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3 text-[11.5px]">
          <label className="min-w-[240px] flex-1 space-y-1">
            <span className="text-[var(--dcc-muted)]">
              {policy.mode === 'external'
                ? '用户自有 / 工作室远端 DCC-MCP Gateway 地址'
                : '优先探测的本机 / 自定义 DCC-MCP Gateway 地址'}
            </span>
            <input
              value={policy.external_gateway_url}
              onChange={(e) =>
                setPolicy((prev) => ({ ...prev, external_gateway_url: e.target.value }))
              }
              placeholder="http://127.0.0.1:9765"
              className="h-[32px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
            />
          </label>
          <button
            type="button"
            disabled={saving}
            onClick={() => void persist(policy)}
            className="inline-flex h-[32px] items-center gap-1 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]"
          >
            <Check size={12} />
            <span>应用端点</span>
          </button>
        </div>
      )}

      {/* Flexible Default Binding Scope & Transport */}
      <div className="grid gap-3 border-t border-[var(--dcc-divider)] pt-3.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--dcc-text)]">
            <Sliders size={12.5} className="text-[var(--dcc-secondary)]" />
            <span>会话默认 DCC 绑定范围</span>
          </div>
          <div className="space-y-1.5">
            {SCOPE_OPTIONS.map((sc) => {
              const active = policy.default_scope === sc.id;
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => void persist({ ...policy, default_scope: sc.id })}
                  className={`w-full rounded-[9px] border px-3 py-2 text-left transition-colors ${
                    active
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:bg-[var(--dcc-hover)]'
                  }`}
                >
                  <div className="text-[12px] font-medium text-[var(--dcc-text)]">{sc.label}</div>
                  <div className="text-[10.5px] text-[var(--dcc-muted)]">{sc.hint}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[var(--dcc-text)]">MCP 路由粒度</div>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  ['gateway', 'Gateway 统一聚合入口'],
                  ['direct_per_dcc', '单软件直连 MCP'],
                ] as Array<[DccMcpTransportPref, string]>
              ).map(([tp, label]) => (
                <button
                  key={tp}
                  type="button"
                  onClick={() => void persist({ ...policy, transport_preference: tp })}
                  className={`h-[34px] rounded-[8px] border px-2.5 text-[11.5px] transition-colors ${
                    policy.transport_preference === tp
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {policy.default_scope === 'selected_dccs' && (
            <div className="space-y-1.5">
              <div className="text-[11.5px] text-[var(--dcc-muted)]">选择默认自动挂载的软件</div>
              <div className="flex flex-wrap gap-1.5">
                {COMMON_DCC_TARGETS.map((item) => {
                  const checked = policy.selected_dccs.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggleDcc(item.id)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                        checked
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
                      }`}
                    >
                      <DccBrandLogo dccApp={item.id} size={12} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2 pt-1 text-[11.5px] text-[var(--dcc-secondary)]">
            <input
              type="checkbox"
              checked={policy.respect_user_configs}
              onChange={(e) =>
                void persist({ ...policy, respect_user_configs: e.target.checked })
              }
              className="accent-[var(--dcc-text)]"
            />
            <span>保护用户手动写入的 Claude / Codex / Cursor `dcc-mcp` 配置不被改写</span>
          </label>
        </div>
      </div>
    </section>
  );
}
