import { Box, Camera, Check, ChevronDown, Files, Globe2, Plug, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { errorMessage, read, type Connection, type DccInstance, type DccSkill, type Message } from './client';
import WebPreviewPanel from './WebPreviewPanel';
import type { WebPreviewAskAgent } from './webPreviewContext';
import './StudioPanel.css';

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
  node_class?: string;
  x?: number;
  y?: number;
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
type ResourceState = 'idle' | 'loading' | 'ready' | 'unsupported' | 'error';
const tabs = [
  { id: 'scene', label: '场景', icon: Box },
  { id: 'skills', label: 'MCP', icon: Plug },
  { id: 'web', label: '网页', icon: Globe2 },
  { id: 'files', label: '文件', icon: Files },
] as const;
type Tab = typeof tabs[number]['id'];

const stepLabels: Record<string, string> = {
  create: '创建对象', create_node: '创建节点', move: '移动', scale: '缩放', keyframe: '插入关键帧', frame: '定位帧', bevel: '倒角修型',
};

function stepParameters(step: Step) {
  return [
    step.shape, step.node_class && '类型 ' + step.node_class,
    step.x !== undefined && step.y !== undefined && '坐标 ' + step.x + ' / ' + step.y,
    step.size !== undefined && '尺寸 ' + step.size,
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
  return <canvas ref={canvas} width={480} height={260} aria-label="DCC 场景对象位置图" className="cm-scene-canvas" />;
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

function StudioState({ icon, title, detail, tone = 'neutral', busy = false, action }: {
  icon: ReactNode;
  title: string;
  detail?: string;
  tone?: 'neutral' | 'error';
  busy?: boolean;
  action?: ReactNode;
}) {
  return <div className="cmp-studio__state" data-tone={tone} role={tone === 'error' ? 'alert' : undefined}
    aria-live={tone === 'error' ? 'assertive' : undefined} aria-busy={busy || undefined}>
    <div className="cmp-studio__state-icon" aria-hidden>{icon}</div>
    <strong>{title}</strong>
    {detail && <p>{detail}</p>}
    {action}
  </div>;
}

export default function StudioPanel({ connection, agentId, sessionId, messageId, chatBusy, onRunning, inventory,
  targetId, approvalSlot, onAskAgent }: {
  connection: Connection | null; agentId: string; sessionId: string; messageId?: string;
  chatBusy: boolean;
  onRunning: (running: boolean) => void;
  inventory: DccInstance[];
  targetId?: string;
  approvalSlot?: HTMLElement | null;
  onAskAgent?: WebPreviewAskAgent;
}) {
  const [tab, setTab] = useState<Tab>('scene');
  const [instances, setInstances] = useState<Instance[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [catalogState, setCatalogState] = useState<ResourceState>('idle');
  const [catalogError, setCatalogError] = useState('');
  const [selected, setSelected] = useState('');
  const [objects, setObjects] = useState<SceneObject[]>([]);
  const [sceneState, setSceneState] = useState<ResourceState>('idle');
  const [sceneError, setSceneError] = useState('');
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
  const planAppId = (proposal?.context?.app || boundTarget?.dcc_type || '').trim();
  const planApp = planAppId ? planAppId[0].toUpperCase() + planAppId.slice(1) : 'DCC';

  useEffect(() => {
    let active = true;
    setError('');
    setEnabled(false);
    setInstances([]);
    setCatalogError('');
    setCatalogState(connection && agentId ? 'loading' : 'unsupported');
    if (!connection || !agentId) return;
    void read<{ enabled: boolean; instances: Instance[] }>(connection, { kind: 'studio_instances', id: agentId })
      .then((data) => {
        if (!active) return;
        setInstances(data.instances);
        setEnabled(data.enabled);
        setCatalogState(data.enabled ? 'ready' : 'unsupported');
        setSelected((current) => data.instances.some((item) => item.instance_id === current) ? current : '');
      })
      .catch((cause: unknown) => {
        if (!active) return;
        if (String(cause).includes('404')) {
          setCatalogState('unsupported');
          return;
        }
        setCatalogState('error');
        setCatalogError(errorMessage(cause));
      });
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
    setSceneError('');
    const available = instances.some((item) => item.instance_id === selected);
    setSceneState(connection && selected && enabled && available ? 'loading' : 'idle');
    if (!connection || !selected || !enabled || !available) return;
    let active = true;
    void read<{ objects: SceneObject[] }>(connection, { kind: 'studio_scene', id: agentId, instance_id: selected })
      .then((result) => {
        if (!active) return;
        setObjects(result.objects);
        setSceneState('ready');
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setSceneState('error');
        setSceneError(errorMessage(cause));
      });
    return () => { active = false; };
  }, [connection, selected, enabled, agentId, finishedAt, instances, refresh]);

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
    {boundTarget ? <small>目标：{boundTarget.display_id} · {boundTarget.instance_id}</small>
      : <small>计划绑定的实例当前不可用，无法执行。</small>}
    <p>{proposal.plan.summary}</p>
    {!proposal.execution && <p>操作会按顺序执行；失败时已完成的步骤不会自动撤销。</p>}
    <details><summary>{proposal.plan.steps.length} 项操作</summary><ol>
      {proposal.plan.steps.map((step, index) => <li key={index}>
        <span className="cm-step-index">{(proposal.execution?.completed_steps ?? 0) > index ? <Check size={12} /> : index + 1}</span>
        <div><strong>{stepLabels[step.action] ?? step.action} {step.name}</strong><small>{stepParameters(step)}</small></div>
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

  const catalogLoading = catalogState === 'idle' || catalogState === 'loading';
  const instancePlaceholder = catalogLoading ? '正在读取场景实例…'
    : catalogState === 'error' ? '场景实例读取失败'
      : !connection ? '连接 CueMesh 后可读取场景'
        : !enabled ? '当前 Agent 未启用场景工具'
          : instances.length ? '选择场景实例' : '暂无在线场景实例';

  return <aside className="cm-inspector cmp-studio" aria-label="预览与场景"
    data-catalog-state={catalogState} data-scene-state={sceneState}>
    {approvalSlot && planCard && createPortal(planCard, approvalSlot)}
    <nav className="cm-inspector-tabs cmp-studio__tabs" aria-label="预览页">
      {tabs.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-pressed={tab === id}
        onClick={() => setTab(id)}><Icon size={14} aria-hidden />{label}</button>)}
    </nav>
    <div hidden={tab !== 'web'} className="cm-preview-slot cmp-studio__secondary"><WebPreviewPanel onAskAgent={onAskAgent} /></div>
    <div hidden={tab !== 'files'} className="cm-preview-slot cmp-studio__secondary"><FilePreview /></div>
    {tab === 'skills' && connection && <SkillPanel key={targetId ?? selected} connection={connection}
      target={inventory.find(({ id }) => id === (targetId ?? selected))} />}
    {tab === 'scene' && <div className="cm-preview-body cmp-studio__body" aria-busy={catalogLoading || sceneState === 'loading'}>
      <div className="cm-scene-controls cmp-studio__toolbar">
        <div className="cmp-studio__select-wrap">
          <select aria-label="场景实例" value={selected}
            disabled={catalogState !== 'ready' || running || !!working}
            onChange={(event) => { setSelected(event.target.value); setError(''); }}>
            <option value="">{instancePlaceholder}</option>
            {instances.map((item) => {
              const instance = inventory.find(({ id }) => id === item.instance_id);
              const mode = instance?.instance_type;
              const label = [item.display_id, mode === 'standalone' ? 'Standalone' : mode === 'gui' ? 'GUI' : '未确认', ...(instance?.files ?? [])].join(' · ');
              return <option key={item.instance_id} value={item.instance_id}>{label}</option>;
            })}
            {selected && !instances.some((item) => item.instance_id === selected) &&
              <option value={selected}>实例暂不可用</option>}
          </select>
          <ChevronDown className="cmp-studio__select-icon" size={14} aria-hidden />
        </div>
        <button type="button" aria-label="刷新场景" title="刷新场景" className="cm-icon cmp-studio__icon-button"
          disabled={catalogLoading || running || !!working || !connection}
          onClick={() => setRefresh((value) => value + 1)}><RefreshCw size={15} /></button>
      </div>
      {error && <p role="alert" className="cm-error cmp-studio__alert">{error}</p>}
      {!approvalSlot && planCard}
      {catalogLoading ? <StudioState busy icon={<RefreshCw className="cmp-studio__spin" size={18} />}
        title="正在读取场景实例" detail="正在确认当前 Agent 的场景能力与在线 DCC 实例。" />
        : catalogState === 'error' ? <StudioState tone="error" icon={<Plug size={18} />}
          title="场景实例读取失败" detail={catalogError}
          action={<button type="button" className="cmp-studio__retry" onClick={() => setRefresh((value) => value + 1)}>重新读取</button>} />
          : !connection ? <StudioState icon={<Plug size={18} />} title="连接 CueMesh 网关后可查看场景"
            detail="场景实例和 DCC 能力由当前主 Agent 所在的网关提供。" />
            : !enabled ? <StudioState icon={<Plug size={18} />} title="当前 Agent 未启用场景工具"
              detail="此 Agent 没有可用的 DCC 场景能力。你仍可在主会话中继续其他工作。" />
              : !instances.length ? <StudioState icon={<Box size={18} />} title="暂无在线 DCC 实例"
                detail="启动 DCC 并连接当前 CueMesh Agent 后刷新。" />
                : !selected ? <StudioState icon={<Box size={18} />} title="选择一个场景实例"
                  detail="实例画面、对象和计划操作会显示在这里。" />
                  : !previewTarget ? <StudioState icon={<Plug size={18} />} title="所选实例暂时不可用"
                    detail="实例可能已离线或不再属于当前 CueMesh 上下文。" />
                    : sceneState === 'error' ? <StudioState tone="error" icon={<Box size={18} />}
                      title="场景读取失败" detail={sceneError}
                      action={<button type="button" className="cmp-studio__retry" onClick={() => setRefresh((value) => value + 1)}>重新读取</button>} />
                      : <div className="cmp-studio__scene" data-loading={sceneState !== 'ready' ? 'true' : undefined}>
                        <div className="cm-scene-preview cmp-studio__preview-frame">
                          {image?.instance === selected
                            ? <img src={image.value} alt={`${previewTarget.display_id} 视口`} decoding="async" className="cm-render" />
                            : <SceneMap objects={sceneState === 'ready' ? objects : []} />}
                          {viewportAvailable && <button type="button" className="cm-icon cm-capture cmp-studio__capture"
                            aria-label="获取 DCC 视口画面" title="获取 DCC 视口画面"
                            disabled={!!working || running || sceneState !== 'ready'} onClick={() => void capture()}><Camera size={15} /></button>}
                        </div>
                        <div className="cmp-studio__scene-meta">
                          <span>{previewTarget.display_id}</span>
                          <small>{sceneState === 'ready'
                            ? (working === 'capture' ? '正在捕获视口…' : `${objects.length} 个对象`)
                            : '正在读取场景…'}</small>
                        </div>
                        {sceneState === 'ready' && (objects.length
                          ? <ul className="cm-object-list cmp-studio__object-list">
                            {objects.map((object) => <li key={object.name}><Box size={13} /><span title={object.name}>{object.name}</span><small>{object.type}</small></li>)}
                          </ul>
                          : <div className="cmp-studio__list-empty">场景中暂无对象</div>)}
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
  if (!target) return <StudioState icon={<Plug size={18} />} title="尚未选择 DCC 实例"
    detail="使用 @ 选择要连接的 DCC 实例。" />;
  const filtered = skills?.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="cm-preview-body cmp-studio__body cmp-studio__skills">
    <strong className="cmp-studio__skill-target">{target.label}</strong>
    <input className="cm-field cmp-studio__search" type="search" aria-label="查找 DCC Skill" placeholder="查找 Skill"
      value={query} onChange={(event) => setQuery(event.target.value)} />
    {error && <p role="alert" className="cm-error cmp-studio__alert">{error}</p>}
    {!skills && !error && <StudioState busy icon={<RefreshCw className="cmp-studio__spin" size={18} />}
      title="正在读取 Skill" detail="正在从当前 DCC 实例读取可用能力。" />}
    {filtered?.length === 0 && <StudioState icon={<Plug size={18} />} title="没有匹配的 Skill"
      detail="换一个关键词继续查找。" />}
    {!!filtered?.length && <ul className="cm-object-list cmp-studio__object-list">
      {filtered.map(({ name, loaded, tool_count }) => <li key={name}>
        <Plug size={14} /><span title={name}>{name}</span><small>{tool_count} 个工具</small>
        {loaded ? <small>已加载</small> : <button type="button" disabled={Boolean(loading)}
          onClick={() => void load(name)}>{loading === name ? '加载中…' : '加载'}</button>}
      </li>)}
    </ul>}
  </div>;
}
