import { useEffect, useState, type FormEvent } from 'react';
import { errorMessage, field, primary, read, secondary, type Connection, type Message, type TeamRun } from './client';
import type { Delivery, Trigger, WorkArtifact, WorkGrant, WorkIdentity, WorkItem, WorkRequest, Workspace } from './workTypes';

interface Page<T> { items: T[]; next_cursor?: string | null }
interface WorkEvent { seq: number; kind: string; actor_id: string; created_at: string }
interface Detail { runs: TeamRun[]; artifacts: WorkArtifact[]; events: WorkEvent[] }
const statuses: Record<string, string> = { triage: '待分流', ready: '待执行', in_progress: '进行中', in_review: '待验收', done: '已完成', closed: '已关闭' };
const transitions: Record<string, string[]> = {
  triage: ['ready', 'closed'], ready: ['in_progress', 'closed'], in_progress: ['ready', 'in_review', 'closed'],
  in_review: ['done', 'in_progress', 'closed'], done: ['ready'], closed: ['ready'],
};
const roles = { owner: '所有者', operator: '操作员', viewer: '访客', reviewer: '审批人' };
const limit = 16 * 1024 * 1024;

function form(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return new FormData(event.currentTarget);
}

function value(data: FormData, key: string) { return String(data.get(key) ?? '').trim(); }

function encode(file: File): Promise<string> {
  if (file.size === 0 || file.size > limit) return Promise.reject(new Error('文件大小须为 1 字节到 16 MiB。'));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('无法读取交付物。'));
    reader.readAsDataURL(file);
  });
}

function saveFile(artifact: WorkArtifact, data: string) {
  const blob = new Blob([Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0))], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = artifact.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function WorkItems({ connection, active, onSession }: {
  connection: Connection | null; active: boolean; onSession: (id: string) => Promise<void>;
}) {
  const [paired, setPaired] = useState<Connection>();
  const current = paired ?? connection;
  const [identity, setIdentity] = useState<WorkIdentity>();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspace, setWorkspace] = useState('');
  const [rows, setRows] = useState<WorkItem[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [selectedId, setSelectedId] = useState('');
  const [details, setDetails] = useState<Detail>();
  const [messages, setMessages] = useState<Message[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const selected = rows.find((row) => row.id === selectedId);
  const space = { workspace };
  const item = { workspace, item: selectedId };
  const owner = identity?.role === 'owner';
  const canOperate = owner || identity?.role === 'operator';
  const canReview = owner || identity?.role === 'reviewer';

  async function call<T>(operation: WorkRequest) {
    if (!current) throw new Error('请先连接 CueMesh。');
    return read<T>(current, operation);
  }

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  function reload() { setRefresh((prev) => prev + 1); }

  useEffect(() => {
    setIdentity(undefined);
    setWorkspaces([]);
    setWorkspace('');
    setRows([]);
    setSelectedId('');
  }, [current]);

  useEffect(() => {
    if (!active || !current) return;
    let live = true;
    void Promise.all([
      read<WorkIdentity>(current, { kind: 'work', operation: 'me' }),
      read<Page<Workspace>>(current, { kind: 'work', operation: 'workspaces' }),
    ]).then(([me, spaces]) => {
      if (!live) return;
      setIdentity(me);
      setWorkspaces(spaces.items);
      setWorkspace((prev) => spaces.items.some((entry) => entry.id === prev) ? prev : spaces.items[0]?.id ?? '');
    }).catch((cause: unknown) => {
      if (live) { setIdentity(undefined); setRows([]); setSelectedId(''); setDetails(undefined); setMessages(undefined); setError(errorMessage(cause)); }
    });
    return () => { live = false; };
  }, [current, active, refresh]);

  useEffect(() => {
    if (!active || !current || !workspace) return;
    let live = true;
    void read<Page<WorkItem>>(current, { kind: 'work', operation: 'items', workspace }).then((page) => {
      if (!live) return;
      setRows(page.items);
      setCursor(page.next_cursor ?? undefined);
    }).catch((cause: unknown) => { if (live) { setRows([]); setError(errorMessage(cause)); } });
    return () => { live = false; };
  }, [current, active, workspace, refresh]);

  useEffect(() => {
    setDetails(undefined);
    setMessages(undefined);
  }, [current, workspace, selectedId]);

  useEffect(() => {
    if (!active || !current || !workspace || !selectedId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (!current) return;
      try {
        const path = { kind: 'work', operation: 'item_view', workspace, item: selectedId } as const;
        const [runPage, artifactPage, timeline] = await Promise.all([
          read<Page<TeamRun>>(current, { ...path, view: 'runs' }),
          read<Page<WorkArtifact>>(current, { ...path, view: 'artifacts' }),
          read<{ events: WorkEvent[] }>(current, { ...path, view: 'events' }),
        ]);
        if (live) setDetails({ runs: runPage.items, artifacts: artifactPage.items, events: timeline.events });
      } catch (cause) {
        if (live) {
          setDetails(undefined);
          setMessages(undefined);
          setError(errorMessage(cause));
        }
      }
      if (live) timer = setTimeout(() => void load(), 4000);
    }
    void load();
    return () => { live = false; clearTimeout(timer); };
  }, [current, active, workspace, selectedId, refresh]);

  async function pair(data: FormData) {
    const baseUrl = value(data, 'address') || connection?.baseUrl;
    if (!baseUrl) throw new Error('请输入 CueMesh 服务地址。');
    const result = await read<{ token: string }>({ baseUrl, token: '' }, { kind: 'work', operation: 'pair', code: value(data, 'code') });
    setPaired({ baseUrl, token: result.token });
  }

  return <div className="cm-work">
    <div className="cm-work-controls">
      {identity && <strong aria-label="工作项身份">{identity.label ?? roles[identity.role]} · {roles[identity.role]}</strong>}
      <button className={secondary} type="button" onClick={reload}>刷新工作项</button>
      {paired && <button className={secondary} type="button" onClick={() => setPaired(undefined)}>退出配对会话</button>}
      <details open={!current || undefined}>
        <summary>配对审核设备</summary>
        <form className="cm-work-form" onSubmit={(event) => { const data = form(event); void perform(() => pair(data)); }}>
          <label>服务地址<input className={field} name="address" type="url" defaultValue={current?.baseUrl ?? ''} /></label>
          <label>配对码<input className={field} name="code" type="password" autoComplete="off" required /></label>
          <button className={primary} type="submit" disabled={busy}>兑换配对码</button>
        </form>
      </details>
    </div>
    {error && <p className="cm-error" role="alert">{error}</p>}
    {identity && <div className="cm-work-grid">
      <aside className="cm-work-column">
        {workspaces.length > 0 && <label>工作区<select className={field} aria-label="工作区" value={workspace}
          onChange={(event) => { setWorkspace(event.target.value); setRows([]); setSelectedId(''); }}>
          {workspaces.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select></label>}
        {owner && <details><summary>新建工作区</summary>
          <form className="cm-work-form" onSubmit={(event) => { const data = form(event); void perform(async () => {
            await call({ kind: 'work', operation: 'save_workspace', workspace: value(data, 'id'), name: value(data, 'name') });
            reload();
          }); }}>
            <label>工作区 ID<input className={field} name="id" required /></label>
            <label>工作区名称<input className={field} name="name" required /></label>
            <button className={primary} type="submit" disabled={busy}>保存工作区</button>
          </form>
        </details>}
        {workspace && canOperate && <details><summary>新建工作项</summary>
          <form className="cm-work-form" onSubmit={(event) => { const data = form(event); void perform(async () => {
            const created = await call<WorkItem>({ kind: 'work', operation: 'create_item', ...space, data: {
              title: value(data, 'title'), description: value(data, 'description'),
            } });
            setSelectedId(created.id); reload();
          }); }}>
            <label>标题<input className={field} name="title" maxLength={180} required /></label>
            <label>说明<textarea className={field} name="description" /></label>
            <button className={primary} type="submit" disabled={busy}>创建工作项</button>
          </form>
        </details>}
        <div className="cm-work-list" aria-label="工作项列表">
          {rows.length === 0 && <p>暂无工作项</p>}
          {rows.map((row) => <button key={row.id} type="button" className={secondary}
            aria-current={row.id === selectedId ? 'true' : undefined} onClick={() => setSelectedId(row.id)}>
            <strong>{row.title}</strong><small>{statuses[row.status]} · {row.external_id ?? row.id.slice(-8)}</small>
          </button>)}
          {cursor && <button type="button" className={secondary} disabled={busy} onClick={() => void perform(async () => {
            const page = await call<Page<WorkItem>>({ kind: 'work', operation: 'items', ...space, after: cursor });
            setRows((prev) => [...prev, ...page.items]); setCursor(page.next_cursor ?? undefined);
          })}>加载更多</button>}
        </div>
        {owner && current && workspace && <WorkSettings key={workspace} connection={current} workspace={workspace}
          onItem={(id) => { setSelectedId(id); reload(); }} />}
      </aside>
      <div className="cm-work-column" aria-label="工作项详情">
        {selected ? <>
          <div><h2>{selected.title}</h2><p>{selected.description}</p>
            <p>{statuses[selected.status]}{selected.assignee ? ` · ${selected.assignee}` : ''}</p>
          </div>
          {canOperate && <form key={`${selected.id}:${selected.revision}`} className="cm-work-form cm-work-inline"
            onSubmit={(event) => { const data = form(event); void perform(async () => {
              await call({ kind: 'work', operation: 'edit_item', ...item, data: {
                revision: selected.revision, status: value(data, 'status'), assignee: value(data, 'assignee'),
              } }); reload();
            }); }}>
            <label>状态<select className={field} name="status" defaultValue={selected.status}>
              {[selected.status, ...(transitions[selected.status] ?? [])].map((status) => <option key={status} value={status}>{statuses[status]}</option>)}
            </select></label>
            <label>负责人<input className={field} name="assignee" defaultValue={selected.assignee ?? ''} /></label>
            <button className={secondary} type="submit" disabled={busy}>保存状态</button>
          </form>}
          {owner && ['ready', 'in_progress'].includes(selected.status) && <form className="cm-work-form cm-work-inline"
            onSubmit={(event) => { const data = form(event); void perform(async () => {
              await call({ kind: 'work', operation: 'start_work', ...item, bot_id: value(data, 'bot'), key: crypto.randomUUID() });
              reload();
            }); }}>
            <label>Bot ID<input className={field} name="bot" required /></label>
            <button className={secondary} type="submit" disabled={busy}>执行工作项</button>
          </form>}
          {selected.session_id && <button className={secondary} type="button" onClick={() => void perform(async () => {
            if (owner && !paired && selected.session_id) return onSession(selected.session_id);
            const reply = await call<{ messages: Message[] }>({ kind: 'work', operation: 'item_view', ...item, view: 'session' });
            setMessages(reply.messages);
          })}>打开关联会话</button>}
          {messages && <div className="cm-work-form" aria-label="关联会话">
            {messages.length ? messages.map((message) => <p key={message.id}>{message.role} · {message.content}</p>) : <p>会话暂无消息</p>}
          </div>}
          <h3>执行记录</h3>
          {details?.runs.length ? details.runs.map((run) => <details key={run.id}>
            <summary>{run.name} · {run.status}</summary>
            <p>{run.instance_id}{run.error ? ` · ${run.error}` : ''}</p>
            {run.steps.map((step) => <p key={step.id}>{step.label} · {step.status}</p>)}
          </details>) : <p>暂无执行</p>}
          <h3>交付物</h3>
          {canOperate && <form className="cm-work-form cm-work-inline" onSubmit={(event) => {
            const data = form(event); void perform(async () => {
              const file = data.get('file');
              if (!(file instanceof File)) return;
              const version = value(data, 'version');
              const content = await encode(file);
              if (version) {
                const entry = details?.artifacts.find((artifact) => artifact.artifact_id === version);
                if (!entry) throw new Error('交付物已改变，请刷新。');
                await call({ kind: 'work', operation: 'append_artifact', ...item, artifact: version,
                  data: { expected_version: entry.version, data: content } });
              } else {
                await call({ kind: 'work', operation: 'upload_artifact', ...item, data: { name: file.name, data: content } });
              }
              reload();
            });
          }}>
            <label>交付文件<input className={field} type="file" name="file" required /></label>
            <label>上传方式<select className={field} name="version"><option value="">新交付物</option>
              {details?.artifacts.filter((a, i, all) => all.findIndex((entry) => entry.artifact_id === a.artifact_id) === i)
                .map((entry) => <option key={entry.artifact_id} value={entry.artifact_id}>为 {entry.name} 添加版本</option>)}
            </select></label>
            <button className={primary} type="submit" disabled={busy}>上传交付物</button>
          </form>}
          {details?.artifacts.map((entry) => {
            const version = { ...item, artifact: entry.artifact_id, version: String(entry.version) };
            return <section className="cm-work-version" key={`${entry.artifact_id}:${entry.version}`}>
              <strong>{entry.name} · v{entry.version}</strong>
              <small title={entry.sha256}>{entry.sha256.slice(0, 12)} · {entry.size.toLocaleString()} B</small>
              {entry.review && <p>{entry.review.decision === 'approved' ? '已批准' : '要求修改'} · {entry.review.actor_id} {entry.review.note}</p>}
              <button className={secondary} type="button" disabled={busy} onClick={() => void perform(async () => {
                const file = await call<{ artifact: WorkArtifact; data: string }>({ kind: 'work', operation: 'download_artifact', ...version });
                saveFile(file.artifact, file.data);
              })}>下载 v{entry.version}</button>
              {!entry.review && canReview && <form className="cm-work-form cm-work-inline" onSubmit={(event) => {
                const data = form(event);
                const decision = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
                if (!decision) return;
                void perform(async () => {
                  await call({ kind: 'work', operation: 'review_artifact', ...version, data: { decision, note: value(data, 'note') } });
                  reload();
                });
              }}>
                <input className={field} name="note" aria-label={`v${entry.version} 审批备注`} placeholder="审批备注" />
                <button className={primary} type="submit" value="approved" disabled={busy}>批准 v{entry.version}</button>
                <button className={secondary} type="submit" value="changes_requested" disabled={busy}>要求修改 v{entry.version}</button>
              </form>}
            </section>;
          })}
          <h3>工作项活动</h3>
          {details?.events.map((event) => <p key={event.seq}>{event.kind} · {event.actor_id}</p>)}
        </> : <p>请选择工作项</p>}
      </div>
    </div>}
  </div>;
}

function WorkSettings({ connection, workspace, onItem }: { connection: Connection; workspace: string; onItem: (id: string) => void }) {
  const [grants, setGrants] = useState<WorkGrant[]>([]);
  const [triggers, setTriggers] = useState<Trigger[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function apply(operation?: () => Promise<void>) {
    setBusy(true); setError('');
    try {
      await operation?.();
      const [access, events] = await Promise.all([
        read<Page<WorkGrant>>(connection, { kind: 'work', operation: 'grants', workspace }),
        read<Page<Trigger>>(connection, { kind: 'work', operation: 'triggers', workspace }),
      ]);
      setGrants(access.items); setTriggers(events.items);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  return <details onToggle={(event) => { if (event.currentTarget.open) void apply(); }}>
    <summary>工作区授权与触发器</summary>
    {error && <p role="alert" className="cm-error">{error}</p>}
    <form className="cm-work-form" onSubmit={(event) => { const data = form(event); void apply(async () => {
      const invite = await read<{ code: string }>(connection, { kind: 'work', operation: 'invite', workspace,
        data: { label: value(data, 'label'), role: value(data, 'role'), kind: value(data, 'kind') } });
      setCode(invite.code);
    }); }}>
      <label>授权名称<input className={field} name="label" required /></label>
      <label>角色<select className={field} name="role"><option value="reviewer">审批人</option><option value="operator">操作员</option><option value="viewer">访客</option></select></label>
      <label>授权对象<select className={field} name="kind"><option value="device">设备</option><option value="plugin">插件</option></select></label>
      <button className={primary} type="submit" disabled={busy}>生成一次性配对码</button>
      {code && <label>一次性配对码<input className={field} value={code} readOnly /></label>}
    </form>
    {grants.map((grant) => <p key={grant.id}>{grant.label} · {roles[grant.role]} · {grant.revoked ? '已撤销' : grant.paired ? '已配对' : '待配对'}
      {!grant.revoked && <button type="button" className={secondary} disabled={busy} onClick={() => void apply(async () => {
        await read(connection, { kind: 'work', operation: 'revoke', workspace, id: grant.id }); setCode('');
      })}>撤销 {grant.label}</button>}
    </p>)}
    <form className="cm-work-form" onSubmit={(event) => { const data = form(event); void apply(async () => {
      await read(connection, { kind: 'work', operation: 'create_trigger', workspace, data: {
        source: value(data, 'source'), event_type: value(data, 'event'), bot_id: value(data, 'bot') || null,
        secret_env: value(data, 'secret'),
      } });
    }); }}>
      <label>来源 ID<input className={field} name="source" required /></label>
      <label>事件类型<input className={field} name="event" placeholder="workitem.created" required /></label>
      <label>自动执行 Bot ID<input className={field} name="bot" /></label>
      <label>签名环境变量<input className={field} name="secret" placeholder="CUEMESH_WEBHOOK_PROJECT" required /></label>
      <button className={primary} type="submit" disabled={busy}>创建触发器</button>
    </form>
    {triggers.map((trigger) => <section className="cm-work-version" key={trigger.id}>
      <strong>{trigger.source} · {trigger.event_type}</strong>
      <small>/api/v1/work/ingress/{trigger.id}</small>
      <button type="button" className={secondary} disabled={busy} onClick={() => void apply(async () => {
        const page = await read<Page<Delivery>>(connection, { kind: 'work', operation: 'deliveries', workspace, id: trigger.id });
        setDeliveries(page.items);
      })}>查看投递回执</button>
      {trigger.enabled && <button type="button" className={secondary} disabled={busy} onClick={() => void apply(async () => {
        await read(connection, { kind: 'work', operation: 'disable_trigger', workspace, id: trigger.id });
      })}>停用触发器</button>}
    </section>)}
    {deliveries.map((entry) => <button type="button" className={secondary} key={entry.event_id} onClick={() => onItem(entry.item_id)}>
      {entry.event_id} · {entry.run_id ? '已派发' : '已收录'}
    </button>)}
  </details>;
}
