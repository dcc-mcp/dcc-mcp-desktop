import { useEffect, useState } from 'react';
import { read, secondary, type Agent, type Connection } from './client';

type Item = { id: string; name: string; enabled: boolean; version?: string | null };
type Inventory = { status: string; items?: Item[] };
type Result =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'empty' }
  | { state: 'ready'; agents: { agent: Agent; skills: Inventory; servers: Inventory }[] };

function InventoryList({ label, inventory }: { label: string; inventory: Inventory }) {
  return <div className="mt-2">
    <h6 className="text-xs font-semibold">{label}</h6>
    {!inventory.items ? <p className="text-xs text-[var(--dcc-muted)]">未能确认清单。</p>
      : inventory.items.length === 0 ? <p className="text-xs text-[var(--dcc-muted)]">暂无。</p>
      : <ul className="text-xs text-[var(--dcc-muted)]">{inventory.items.map((item) =>
        <li key={item.id}>{item.name}{item.version && ` · ${item.version}`}{!item.enabled && ' · 已停用'}</li>)}</ul>}
  </div>;
}

export default function MonicaConnection({ connection }: { connection: Connection }) {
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
      const bound = agents.filter((agent) => agent.type === 'monica');
      if (!bound.length) {
        publish({ state: 'empty' });
        return;
      }
      const inventories = await Promise.all(bound.map(async (agent) => {
        const [{ skills }, { servers }] = await Promise.all([
          read<{ skills: Inventory }>(connection, { kind: 'agent_skills', id: agent.id }),
          read<{ servers: Inventory }>(connection, { kind: 'agent_mcp_servers', id: agent.id }),
        ]);
        return { agent, skills, servers };
      }));
      publish({ state: 'ready', agents: inventories });
    }
    void check().catch((cause: unknown) => {
      if (!active) return;
      const code = /HTTP (\d{3})/.exec(String(cause))?.[1];
      const message = code === '401' ? '认证失败，请检查当前 CueMesh 连接。'
        : code === '403' ? '访问被拒绝，请检查 CueMesh 服务端的 Monica 授权或网络策略。'
        : '无法读取 Monica 清单，请检查当前 CueMesh 服务配置。';
      publish({ state: 'error', message });
    });
    return () => { active = false; };
  }, [attempt, connection]);

  return <section className="rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4" aria-label="Monica">
    <div className="flex items-center justify-between gap-2">
      <h5 className="text-sm font-semibold">Monica</h5>
      <button type="button" className={secondary} disabled={result?.state === 'loading'}
        onClick={() => setAttempt({ connection })}>检查连接</button>
    </div>
    <p className="mt-2 text-xs text-[var(--dcc-muted)]">只读查看当前 CueMesh 实例已绑定的 Monica Agent。凭据由 CueMesh 服务端配置。</p>
    {result?.state === 'loading' && <p role="status" className="mt-2 text-xs">正在读取 Monica 清单…</p>}
    {result?.state === 'error' && <p role="alert" className="mt-2 text-xs text-red-300">{result.message}</p>}
    {result?.state === 'empty' && <p className="mt-2 text-xs">当前实例未配置 Monica Agent。</p>}
    {result?.state === 'ready' && result.agents.map(({ agent, skills, servers }) => (
      <div key={agent.id} className="mt-3 border-t border-[var(--dcc-divider)] pt-3 text-sm">
        <strong>{agent.name ?? agent.id}</strong>
        <InventoryList label="技能" inventory={skills} />
        <InventoryList label="MCP 服务" inventory={servers} />
      </div>
    ))}
  </section>;
}