import { useEffect, useState } from 'react';
import { read, secondary, type Agent, type Connection, type RunOptionsCatalog } from './client';

const platformLabels: Record<string, string> = {
  monica: 'Monica',
  workbuddy: 'WorkBuddy',
  openbot: 'OpenBot',
  'cloud-bot': 'Cloud Bot',
  claude: 'Claude',
  'dcc-mcp': 'DCC-MCP',
  generic: '通用 Agent',
};

type Item = { id: string; name: string; enabled: boolean; version?: string | null };
type Inventory = { status: string; items?: Item[] };
type Result =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'empty' }
  | { state: 'ready'; inventory: { agent: Agent; skills?: Inventory; servers?: Inventory; options?: RunOptionsCatalog }[] };

function InventoryList({ label, inventory }: { label: string; inventory: Inventory }) {
  return <div className="mt-2">
    <h6 className="text-xs font-semibold">{label}</h6>
    {!inventory.items ? <p className="text-xs text-[var(--dcc-muted)]">未能确认清单。</p>
      : inventory.items.length === 0 ? <p className="text-xs text-[var(--dcc-muted)]">暂无。</p>
      : <ul className="text-xs text-[var(--dcc-muted)]">{inventory.items.map((item) =>
        <li key={item.id}>{item.name}{item.version && ` · ${item.version}`}{!item.enabled && ' · 已停用'}</li>)}</ul>}
  </div>;
}

export function PlatformConnection({ connection, platform, onOpenChat }: {
  connection: Connection;
  platform: string;
  onOpenChat?: (id: string) => void;
}) {
  const label = Object.hasOwn(platformLabels, platform) ? platformLabels[platform] : platform;
  const [attempt, setAttempt] = useState<{ connection: Connection }>();
  const [receipt, setReceipt] = useState<{ attempt: NonNullable<typeof attempt>; result: Result }>();
  const result = receipt && receipt.attempt === attempt && attempt?.connection === connection
    ? receipt.result : undefined;
  useEffect(() => {
    if (!attempt) return;
    if (attempt.connection !== connection) {
      setAttempt(undefined);
      setReceipt(undefined);
      return;
    }
    let active = true;
    const publish = (result: Result) => {
      if (active) setReceipt({ attempt, result });
    };
    publish({ state: 'loading' });
    async function check() {
      const { agents } = await read<{ agents: Agent[] }>(connection, { kind: 'agents' });
      if (!active) return;
      const bound = agents.filter((agent) => agent.type === platform);
      if (!bound.length) {
        publish({ state: 'empty' });
        return;
      }
      const inventory = await Promise.all(bound.map(async (agent) => {
        const [{ skills }, { servers }, options] = await Promise.all([
          (platform === 'monica' || agent.capabilities.skills === 'supported')
            ? read<{ skills: Inventory }>(connection, { kind: 'agent_skills', id: agent.id }) : { skills: undefined },
          (platform === 'monica' || agent.capabilities.mcp === 'supported')
            ? read<{ servers: Inventory }>(connection, { kind: 'agent_mcp_servers', id: agent.id }) : { servers: undefined },
          agent.capabilities.acp === 'supported'
            ? read<RunOptionsCatalog>(connection, { kind: 'options', id: agent.id }) : undefined,
        ]);
        return { agent, skills, servers, options };
      }));
      publish({ state: 'ready', inventory });
    }
    void check().catch((cause: unknown) => {
      if (!active) return;
      const code = /HTTP (\d{3})/.exec(String(cause))?.[1];
      const message = code === '401' ? '认证失败，请检查当前 CueMesh 连接。'
        : code === '403' ? '访问被拒绝，请检查平台授权或网络策略。'
        : '无法读取平台清单，请检查当前 CueMesh 服务配置。';
      publish({ state: 'error', message });
    });
    return () => { active = false; };
  }, [attempt, connection, platform]);

  return <section className="rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4" aria-label={label}>
    <div className="flex items-center justify-between gap-2">
      <h5 className="text-sm font-semibold">{label}</h5>
      <button type="button" className={secondary} disabled={result?.state === 'loading'}
        onClick={() => setAttempt({ connection })}>检查连接</button>
    </div>
    <p className="mt-2 text-xs text-[var(--dcc-muted)]">只读查看当前 CueMesh 实例绑定的 Agent 和能力。凭据由服务端配置。</p>
    {result?.state === 'loading' && <p role="status" className="mt-2 text-xs">正在读取 {label} 清单…</p>}
    {result?.state === 'error' && <p role="alert" className="mt-2 text-xs text-red-300">{result.message}</p>}
    {result?.state === 'empty' && <p className="mt-2 text-xs">当前实例未配置 {label} Agent。</p>}
    {result?.state === 'ready' && result.inventory.map(({ agent, skills, servers, options }) => (
      <div key={agent.id} className="mt-3 border-t border-[var(--dcc-divider)] pt-3 text-sm">
        <strong>{agent.name ?? agent.id}</strong>
        <p className="mt-2 text-xs text-[var(--dcc-muted)]">已配置模型：{agent.model ?? '未声明'}</p>
        {!!options?.models.length && <div className="mt-2">
          <h6 className="text-xs font-semibold">可用于本次运行的模型</h6>
          <ul className="text-xs text-[var(--dcc-muted)]">{options.models.map((model) =>
            <li key={model}>{options.model_labels?.[model] ?? model}</li>)}</ul>
          {onOpenChat && <button type="button" className={secondary} onClick={() => onOpenChat(agent.id)}>到对话选择运行模型</button>}
        </div>}
        {skills && <InventoryList label="技能" inventory={skills} />}
        {servers && <InventoryList label="MCP 服务" inventory={servers} />}
      </div>
    ))}
  </section>;
}

export default function PlatformConnections({ connection, agents, onOpenChat }: {
  connection: Connection;
  agents: readonly Agent[];
  onOpenChat?: (id: string) => void;
}) {
  const platforms = [...new Set(agents.map((agent) => agent.type))];
  return platforms.length > 0
    ? <>{platforms.map((platform) => <PlatformConnection key={platform} platform={platform}
      connection={connection} onOpenChat={onOpenChat} />)}</>
    : <p className="text-xs text-[var(--dcc-muted)]">当前 CueMesh 实例未配置平台 Agent。</p>;
}
