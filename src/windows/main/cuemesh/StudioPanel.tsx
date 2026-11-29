import { ArrowRight, Box, Camera, Check, ExternalLink, Files, Globe2, Plug, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { errorMessage, read, type Connection, type DccInstance, type DccSkill, type Message } from './client';

interface Instance { instance_id: string; display_id: string; dcc_type: string }
interface SceneObject { name: string; type: string; location: [number, number, number] }
interface Step {
  action: string;
  name?: string;
  shape?: string;
  location?: number[];
  scale?: number[];
  size?: number;
  frame?: number;
  channel?: string;
  width?: number;
  segments?: number;
}
interface Execution {
  status: 'running' | 'completed' | 'failed';
  instance_id: string;
  completed_steps: number;
  receipts: Array<{ tool: string; message: string }>;
  error?: string;
}
interface Proposal {
  message_id: string;
  plan: { summary: string; steps: Step[] } | null;
  context?: Message['context'];
  execution: Execution | null;
}
const tabs = [
  { id: 'scene', label: '场景', icon: Box },
  { id: 'skills', label: 'MCP', icon: Plug },
  { id: 'web', label: '网页', icon: Globe2 },
  { id: 'files', label: '文件', icon: Files },
] as const;
type Tab = typeof tabs[number]['id'];

const stepLabels: Record<string, string> = {
  create: '创建对象', move: '移动', scale: '缩放', keyframe: '插入关键帧', frame: '定位帧', bevel: '倒角修型',
};

function stepParameters(step: Step) {
  return [
    step.shape, step.size !== undefined && '尺寸 ' + step.size,
    step.location && 'XYZ ' + step.location.join(' / '),
    step.scale && '比例 ' + step.scale.join(' / '),
    step.frame !== undefined && '第 ' + step.frame + ' 帧', step.channel,
    step.width !== undefined && '宽度 ' + step.width,
    step.segments !== undefined && step.segments + ' 段',
  ].filter(Boolean).join(' · ');
}

function SceneMap({ objects }: { objects: SceneObject[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const width = 480;
    const height = 260;
    const meshes = objects.filter((item) => item.type === 'MESH' && item.location?.length === 3);
    const extent = Math.max(4, ...meshes.flatMap((item) => item.location.slice(0, 2).map(Math.abs)));
    const unit = 93 / extent;
    const map = (x: number, y: number) => [width / 2 + (x - y) * unit, height / 2 + (x + y) * unit * .55] as const;
    context.clearRect(0, 0, width, height);
    for (let line = -4; line <= 4; line++) {
      const coordinate = line * extent / 4;
      for (const swap of [false, true]) {
        const start = swap ? map(-extent, coordinate) : map(coordinate, -extent);
        const end = swap ? map(extent, coordinate) : map(coordinate, extent);
        context.beginPath();
        context.strokeStyle = line === 0 ? (swap ? '#546347' : '#624743') : '#262b2d';
        context.moveTo(...start); context.lineTo(...end); context.stroke();
      }
    }
    for (const object of meshes) {
      const [x, ground] = map(object.location[0], object.location[1]);
      const y = ground - object.location[2] * unit;
      context.beginPath();
      context.strokeStyle = '#768f53';
      context.moveTo(x, ground); context.lineTo(x, y); context.stroke();
      context.beginPath();
      context.fillStyle = '#cce993';
      context.arc(x, y, 4, 0, Math.PI * 2); context.fill();
    }
  }, [objects]);
  return <canvas ref={canvas} width={480} height={260} aria-label="Blender 场景对象位置图" className="cm-scene-canvas" />;
}

function WebPreview() {
  const [address, setAddress] = useState('');
  const [page, setPage] = useState('');
  const [error, setError] = useState('');
  function navigate(event: FormEvent) {
    event.preventDefault();
    try {
      const url = new URL(address.trim());
      const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
      if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password) {
        throw new Error();
      }
      setAddress(url.href);
      setPage(url.href);
      setError('');
    } catch {
      setError('请输入 HTTPS 或本机 HTTP 地址。');
    }
  }
  return <div className="cm-preview-body">
    <form className="cm-address" onSubmit={navigate}>
      <input aria-label="预览网址" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://…" />
      <button type="submit" title="打开网页" aria-label="打开网页" className="cm-icon"><ArrowRight size={16} /></button>
    </form>
    {error && <p role="alert" className="cm-error">{error}</p>}
    {page ? <>
      <iframe key={page} title="网页预览" sandbox="allow-scripts" referrerPolicy="no-referrer" src={page} className="cm-frame" />
      <a className="cm-quiet-link" target="_blank" rel="noopener noreferrer" href={page}><ExternalLink size={13} />在浏览器打开</a>
    </> : <div className="cm-inspector-empty"><Globe2 size={26} /><p>在这里打开参考网页或本地 Web 服务。</p></div>}
  </div>;
}

function FilePreview() {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<{ url?: string; text?: string }>();
  useEffect(() => {
    setPreview(undefined);
    if (!file) return;
    if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
      const url = URL.createObjectURL(file);
      setPreview({ url });
      return () => URL.revokeObjectURL(url);
    }
    let active = true;
    void file.slice(0, 256 * 1024).text().then((text) => { if (active) setPreview({ text }); })
      .catch(() => { if (active) setPreview({ text: '无法读取文件。' }); });
    return () => { active = false; };
  }, [file]);
  return <div className="cm-preview-body">
    <label className="cm-file-pick"><Files size={15} />选择本地文件
      <input type="file" accept="image/*,video/*,.txt,.md,.json,.log" onChange={(event) => setFile(event.target.files?.[0])} />
    </label>
    {file && <div className="cm-object-label" title={file.name}>{file.name}</div>}
    {file && preview?.url && (file.type.startsWith('image/')
      ? <img className="cm-render" src={preview.url} alt={file.name} />
      : <video className="cm-render" src={preview.url} controls />)}
    {preview?.text !== undefined && <pre className="cm-file-text">{preview.text}</pre>}
    {!file && <div className="cm-inspector-empty"><Files size={26} /><p>预览图片、视频或文本。</p></div>}
  </div>;
}

export default function StudioPanel({ connection, agentId, sessionId, messageId, chatBusy, onRunning, inventory,
  targetId, approvalSlot }: {
  connection: Connection | null; agentId: string; sessionId: string; messageId?: string;
  chatBusy: boolean;
  onRunning: (running: boolean) => void;
  inventory: DccInstance[];
  targetId?: string;
  approvalSlot?: HTMLElement | null;
}) {
  const [tab, setTab] = useState<Tab>('scene');
  const [instances, setInstances] = useState<Instance[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [selected, setSelected] = useState('');
  const [objects, setObjects] = useState<SceneObject[]>([]);
  const [proposal, setProposal] = useState<Proposal>();
  const [image, setImage] = useState<{ instance: string; value: string }>();
  const [error, setError] = useState('');
  const [working, setWorking] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [approvalRevision, setApprovalRevision] = useState(0);
  const running = proposal?.execution?.status === 'running';
  const boundId = proposal?.context?.attrs?.gateway_session;
  const boundTarget = typeof boundId === 'string' ? instances.find((item) => item.instance_id === boundId) : undefined;
  const previewTarget = instances.find((item) => item.instance_id === selected);
  const viewportAvailable = previewTarget && inventory.find(({ id }) => id === selected)?.instance_type !== 'standalone';
  const planApp = proposal?.context?.app === 'maya' ? 'Maya' : 'Blender';

  useEffect(() => {
    let active = true;
    setError('');
    setEnabled(false);
    setInstances([]);
    if (!connection || !agentId) return;
    void read<{ enabled: boolean; instances: Instance[] }>(connection, { kind: 'studio_instances', id: agentId })
      .then((data) => {
        if (!active) return;
        setInstances(data.instances);
        setEnabled(data.enabled);
        setSelected((current) => data.instances.some((item) => item.instance_id === current) ? current : '');
      })
      .catch((cause: unknown) => { if (active && !String(cause).includes('404')) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, agentId, refresh]);

  useEffect(() => { setProposal(undefined); }, [connection, sessionId, messageId]);
  useEffect(() => {
    if (targetId) setSelected(targetId);
  }, [targetId, instances]);

  useEffect(() => {
    if (!connection || !sessionId || !enabled) { setProposal(undefined); return; }
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const fetchPlan = async () => {
      try {
        const result = await read<Proposal>(connection, { kind: 'dcc_plan', session_id: sessionId });
        if (!active) return;
        setProposal(result);
        const target = result.context?.attrs?.gateway_session;
        if (!targetId && result.context?.kind === 'dcc' && typeof target === 'string') setSelected(target);
        if (result.plan && (!result.execution || result.execution.status === 'running')) {
          timer = setTimeout(() => { void fetchPlan(); }, 1500);
        }
      } catch (cause) {
        if (active) setError(errorMessage(cause));
      }
    };
    void fetchPlan();
    return () => { active = false; clearTimeout(timer); };
  }, [connection, sessionId, messageId, enabled, refresh, approvalRevision, targetId]);

  useEffect(() => {
    onRunning(running || working === 'apply');
  }, [running, working, onRunning]);
  useEffect(() => () => onRunning(false), [onRunning]);

  const finishedAt = proposal?.execution?.status === 'completed' ? proposal.message_id : undefined;
  useEffect(() => {
    setObjects([]);
    setImage(undefined);
    if (!connection || !selected || !enabled) return;
    let active = true;
    void read<{ objects: SceneObject[] }>(connection, { kind: 'studio_scene', id: agentId, instance_id: selected })
      .then((result) => { if (active) setObjects(result.objects); })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, selected, enabled, agentId, finishedAt, refresh]);

  async function approve() {
    if (!connection || !proposal?.plan || proposal.execution || !boundTarget || working || chatBusy) return;
    setWorking('apply');
    setError('');
    try {
      const execution = await read<Execution>(connection, {
        kind: 'approve_plan', session_id: sessionId, message_id: proposal.message_id, instance_id: boundTarget.instance_id,
      });
      setProposal({ ...proposal, execution });
      setApprovalRevision((value) => value + 1);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setWorking('');
    }
  }

  async function capture() {
    if (!connection || !selected || working || !viewportAvailable) return;
    setWorking('capture');
    setError('');
    try {
      const result = await read<{ image: string }>(connection, { kind: 'studio_preview', id: agentId, instance_id: selected });
      if (result.image.startsWith('data:image/png;base64,')) setImage({ instance: selected, value: result.image });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setWorking('');
    }
  }

  const planCard = proposal?.plan && proposal.message_id === messageId && <section className="cm-proposal" aria-label="DCC 操作计划">
    <h3>{proposal.execution ? `${planApp} 执行记录` : `${planApp} 操作计划`}</h3>
    {boundTarget && <small>{boundTarget.display_id}</small>}
    <p>{proposal.plan.summary}</p>
    <details><summary>{proposal.plan.steps.length} 项操作</summary><ol>
      {proposal.plan.steps.map((step, index) => <li key={index}>
        <span className="cm-step-index">{(proposal.execution?.completed_steps ?? 0) > index ? <Check size={12} /> : index + 1}</span>
        <div><strong>{stepLabels[step.action]} {step.name}</strong><small>{stepParameters(step)}</small></div>
      </li>)}
    </ol></details>
    <div className="cm-proposal-footer">
      {proposal.execution ? <p role="status">
        {proposal.execution.status === 'completed' ? '执行完成' : proposal.execution.status === 'failed' ? '执行失败' : '执行中…'}
        {' · '}{proposal.execution.completed_steps}/{proposal.plan.steps.length}
      </p> : <button type="button" className="cm-primary" disabled={!boundTarget || !!working || chatBusy}
        onClick={() => void approve()}>确认并全部执行</button>}
      {(proposal.execution?.error || (approvalSlot && error)) &&
        <p role="alert" className="cm-error">{proposal.execution?.error || error}</p>}
    </div>
  </section>;

  return <aside className="cm-inspector" aria-label="预览与场景">
    {approvalSlot && planCard && createPortal(planCard, approvalSlot)}
    <nav className="cm-inspector-tabs" aria-label="预览页">
      {tabs.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-pressed={tab === id}
        onClick={() => setTab(id)}><Icon size={14} aria-hidden />{label}</button>)}
    </nav>
    <div hidden={tab !== 'web'} className="cm-preview-slot"><WebPreview /></div>
    <div hidden={tab !== 'files'} className="cm-preview-slot"><FilePreview /></div>
    {tab === 'skills' && connection && <SkillPanel key={targetId ?? selected} connection={connection}
      target={inventory.find(({ id }) => id === (targetId ?? selected))} />}
    {tab === 'scene' && <div className="cm-preview-body">
      <div className="cm-scene-controls">
        <select aria-label="场景实例" value={selected}
          disabled={!enabled || running || !!working}
          onChange={(event) => { setSelected(event.target.value); setError(''); }}>
          <option value="">{instances.length ? '选择场景实例' : '暂无在线场景实例'}</option>
          {instances.map((item) => {
            const instance = inventory.find(({ id }) => id === item.instance_id);
            const mode = instance?.instance_type;
            const label = [item.display_id, mode === 'standalone' ? 'Standalone' : mode === 'gui' ? 'GUI' : '未确认', ...(instance?.files ?? [])].join(' · ');
            return <option key={item.instance_id} value={item.instance_id}>{label}</option>;
          })}
          {selected && !instances.some((item) => item.instance_id === selected) &&
            <option value={selected}>实例暂不可用</option>}
        </select>
        <button type="button" aria-label="刷新场景" title="刷新场景" className="cm-icon" disabled={running || !!working || !connection}
          onClick={() => setRefresh((value) => value + 1)}><RefreshCw size={15} /></button>
      </div>
      {error && <p role="alert" className="cm-error">{error}</p>}
      {!approvalSlot && planCard}
      {selected ? <>
        {previewTarget && <div className="cm-scene-preview">
          {image?.instance === selected ? <img src={image.value} alt={`${previewTarget.display_id} 视口`} decoding="async" className="cm-render" />
            : <SceneMap objects={objects} />}
          {viewportAvailable && <button type="button" className="cm-icon cm-capture" aria-label="获取 DCC 视口画面" title="获取 DCC 视口画面" disabled={!!working || running} onClick={() => void capture()}><Camera size={15} /></button>}
        </div>}
        <div className="cm-scene-count">{working === 'capture' ? '正在捕获视口…' : objects.length + ' 个对象'}</div>
        <ul className="cm-object-list">
          {objects.map((object) => <li key={object.name}><Box size={13} /><span title={object.name}>{object.name}</span><small>{object.type}</small></li>)}
        </ul>
      </> : <div className="cm-inspector-empty">
        <Box size={26} />
        <p>{enabled ? '选择实例查看场景。' : '此 Agent 暂无场景计划绑定。'}</p>
      </div>}
    </div>}
  </aside>;
}

function SkillPanel({ connection, target }: { connection: Connection; target?: DccInstance }) {
  const [skills, setSkills] = useState<DccSkill[]>();
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const id = target?.id;
  useEffect(() => {
    if (!id) return;
    let active = true;
    void read<{ skills: DccSkill[] }>(connection, { kind: 'dcc_skills', instance_id: id })
      .then((result) => { if (active) setSkills(result.skills); })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, id, revision]);
  async function load(name: string) {
    if (!id || loading) return;
    setLoading(name);
    setError('');
    try {
      await read(connection, { kind: 'load_dcc_skill', instance_id: id, name });
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading('');
    }
  }
  if (!target) return <div className="cm-inspector-empty"><Plug size={26} /><p>使用 @ 选择要连接的 DCC 实例。</p></div>;
  const filtered = skills?.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="cm-preview-body">
    <strong>{target.label}</strong>
    <input className="cm-field" type="search" aria-label="查找 DCC Skill" placeholder="查找 Skill"
      value={query} onChange={(event) => setQuery(event.target.value)} />
    {error && <p role="alert" className="cm-error">{error}</p>}
    {!skills && !error && <p role="status">正在读取 Skill…</p>}
    {filtered?.length === 0 && <p>没有匹配的 Skill</p>}
    <ul className="cm-object-list">{filtered?.map(({ name, loaded, tool_count }) => <li key={name}>
      <Plug size={14} /><span title={name}>{name}</span><small>{tool_count} 个工具</small>
      {loaded ? <small>已加载</small> : <button type="button" disabled={Boolean(loading)}
        onClick={() => void load(name)}>{loading === name ? '加载中…' : '加载'}</button>}
    </li>)}</ul>
  </div>;
}
