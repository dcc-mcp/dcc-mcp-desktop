import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, CheckCircle2, ChevronLeft, ExternalLink, Monitor, RefreshCw, Square } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openMainWindow } from '../../api/tauriCommands';
import { openCueMeshLocation } from './quickPanelClient';
import type { QuickPanelSnapshotV1 } from './quickPanelContract';
import {
  checkTask, finished, listTargets, sameOwner, submitTask, targetKey, taskOwner,
  type DesktopJob, type Discovery,
} from './desktopTasks';
import './desktopTasks.css';

const Voice = lazy(() => import('../main/cuemesh/VoiceInput').then(({ DraftVoiceInput }) => ({ default: DraftVoiceInput })));
const labels: Record<DesktopJob['state'], string> = {
  queued: '已排队', running: 'Agent 正在执行', approval: '等待你在会话中确认',
  completed: 'Agent 已回复', cancelled: '已停止', failed: '任务失败', stopping: '正在确认停止', unknown: '结果待核实',
};

export default function DesktopTaskPanel({ snapshot, visible, onBack }: {
  snapshot: QuickPanelSnapshotV1 | null; visible: boolean; onBack: () => void;
}) {
  const owner = taskOwner(snapshot);
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const [apps, setApps] = useState<Discovery>();
  const [choice, setChoice] = useState('');
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const [job, setJob] = useState<DesktopJob>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);
  const revision = useRef(0);
  const submittingRef = useRef(false);
  const actionRef = useRef(false);
  const selected = apps?.targets.find(t => targetKey(t) === choice);
  const current = !!job && sameOwner(job.owner, owner);
  const field = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    const id = ++revision.current;
    setLoading(true);
    setError('');
    try {
      const fresh = await listTargets();
      if (id !== revision.current) return;
      setApps(fresh);
      setChoice(old => fresh.targets.some(item => targetKey(item) === old) ? old : '');
    } catch {
      if (id === revision.current) {
        setApps(undefined);
        setChoice('');
        setError('无法读取可用窗口。请检查 dcc-cua 后刷新。');
      }
    } finally {
      if (id === revision.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible || job) return;
    void load();
    field.current?.focus();
    return () => { ++revision.current; };
  }, [visible, load, job]);

  // Keep one outstanding read, and stop polling as soon as the panel is hidden.
  useEffect(() => {
    if (!visible || !job?.runId || !current || finished(job) || checking) return;
    let active = true;
    let timer: number | undefined;
    const update = async () => {
      try {
        const next = await checkTask(job);
        if (active && !actionRef.current) setJob(next);
      } catch {
        if (active && !actionRef.current) setError('未能确认任务状态。请刷新或打开会话查看。');
      }
    };
    timer = window.setTimeout(update, job.state === 'unknown' ? 3000 : 1200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [visible, job, current, checking]);

  async function control(stop: boolean) {
    if (!job || !current || actionRef.current) return;
    actionRef.current = true;
    setChecking(true);
    setError('');
    try {
      setJob(await checkTask(job, stop));
    } catch {
      setError(stop ? '停止尚未确认，请在会话里核对。' : '暂时无法读取状态，请重试。');
    } finally {
      actionRef.current = false;
      setChecking(false);
    }
  }

  const ready = !!owner && apps?.enabled && selected && !loading && !listening && !submitting && text.trim() && text.length <= 2000;
  const start = async () => {
    if (!ready || !owner || !selected || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      const next = await submitTask(owner, selected, text, () => sameOwner(ownerRef.current, owner));
      setJob(next);
      if (next.runId) setText('');
    } catch {
      setChoice('');
      setApps(undefined);
      setError('未提交任务。请刷新窗口列表，确认授权和本机 Agent 连接。');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const returnToSession = async () => {
    if (!job || !current) return;
    try {
      await openCueMeshLocation({ kind: 'conversation', context_id: job.owner.context,
        main_agent_id: job.owner.agent, session_id: job.sessionId });
      await getCurrentWindow().hide();
    } catch { setError('无法打开原会话，请从主窗口的会话列表查看。'); }
  };

  const settings = async () => {
    try { await openMainWindow('desktop-control'); await getCurrentWindow().hide(); }
    catch { setError('无法打开电脑操控设置。'); }
  };

  const enabled = !!apps?.enabled && !!owner;
  return <section className="desktop-task" aria-label="桌面任务">
    <div className="dt-row">
      <button className="dt-link" onClick={onBack}><ChevronLeft size={15}/>快速面板</button>
      <button className="dt-link" onClick={() => void settings()}>电脑操控设置<ExternalLink size={13}/></button>
    </div>
    <h2>桌面任务</h2>
    <p className="dt-owner">{snapshot?.main_agent?.name ?? '等待本机 Agent'} · dcc-cua</p>
    {job ? <div className="dt-progress" role="status" aria-live="polite">
      <div className="dt-state">{finished(job) ? <CheckCircle2 size={17}/> : <Monitor size={17}/>}{labels[job.state]}</div>
      <strong>{job.target.name}</strong>
      <p>{job.target.title || '未命名窗口'}</p>
      <p className="dt-meta">PID {job.target.pid} · HWND {job.target.hwnd}</p>
      {!current ? <p>请切回发起任务的工作区与 Agent。</p>
        : <p>{job.summary || (job.state === 'unknown' ? '服务端可能已接收请求。请先核对原会话，避免重复提交。' : '打开会话查看执行过程、审批与结果。')}</p>}
      <div className="dt-row dt-actions">
        <button className="dt-primary" disabled={!current} onClick={() => void returnToSession()}>打开会话<ExternalLink size={14}/></button>
        {finished(job) || !job.runId
          ? <button disabled={checking} onClick={() => { setJob(undefined); setError(''); }}>新任务</button>
          : <button disabled={!current || checking || job.state === 'stopping'} onClick={() => void control(true)}><Square size={12}/>停止</button>}
        {job.runId && !finished(job) && <button title="刷新状态" aria-label="刷新状态" disabled={checking || !current} onClick={() => void control(false)}><RefreshCw size={15}/></button>}
      </div>
    </div> : <>
      <label htmlFor="dt-window">目标窗口</label>
      <div className="dt-row">
        <select id="dt-window" value={choice} disabled={!enabled || submitting || loading} onChange={e => setChoice(e.target.value)}>
          <option value="">{loading ? '正在检查窗口…' : '选择已允许的窗口'}</option>
          {apps?.targets.map(t => <option key={targetKey(t)} value={targetKey(t)}>{t.name} · {t.title || t.pid} · {t.hwnd}</option>)}
        </select>
        <button disabled={loading || submitting} aria-label="刷新窗口" title="刷新窗口" onClick={() => void load()}><RefreshCw size={15}/></button>
      </div>
      <p className="dt-meta">{!owner ? '请连接本机工作区，并选择主 Agent。' :
        apps && !apps.enabled ? '电脑操控已关闭。请在设置中开启并选择允许的应用。' :
        apps && !apps.targets.length ? '请打开已允许的应用，恢复窗口后刷新。' :
        selected ? `PID ${selected.pid} · HWND ${selected.hwnd}` : '只列出已允许、可见的应用窗口。'}</p>
      <label htmlFor="dt-text">任务说明</label>
      <textarea id="dt-text" ref={field} rows={3} placeholder="例如，检查当前模型的法线方向，先不要修改。" value={text}
        maxLength={2000} disabled={submitting || listening} onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
            e.preventDefault(); void start();
          }
        }}/>
      <div className="dt-row dt-actions">
        <Suspense fallback={<span>正在加载听写…</span>}>
          {visible && <Voice disabled={!enabled || submitting} text={text} onText={setText} onListeningChange={setListening}/>}
        </Suspense>
        <button type="button" className="dt-primary" disabled={!ready} onClick={() => void start()}>{submitting ? '正在提交…' : '开始任务'}<ArrowUp size={15}/></button>
      </div>
      <p className="dt-meta">听写只填入草稿。Ctrl + Enter 提交，操作权限由 dcc-cua 核验。</p>
    </>}
    {error && <p className="dt-error" role="alert">{error}</p>}
  </section>;
}
