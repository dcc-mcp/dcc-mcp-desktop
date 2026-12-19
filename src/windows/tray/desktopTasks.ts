import { invoke } from '@tauri-apps/api/core';
import { read, type AgentResourceList, type AgentSkill, type Connection, type Run, type Session } from '../main/cuemesh/client';
import { localOrigin, type QuickPanelSnapshotV1 } from './quickPanelContract';

export interface DesktopTarget {
  appId: string;
  name: string;
  title: string;
  pid: number;
  hwnd: number;
}

export interface Discovery { enabled: boolean; targets: DesktopTarget[] }
export interface TaskOwner { agent: string; context: string; origin: string }
export interface DesktopJob {
  owner: TaskOwner;
  sessionId: string;
  runId: string;
  target: DesktopTarget;
  state: 'queued' | 'running' | 'approval' | 'completed' | 'cancelled' | 'failed' | 'stopping' | 'unknown';
  summary?: string;
}

export function taskOwner(snapshot: QuickPanelSnapshotV1 | null): TaskOwner | undefined {
  const origin = localOrigin(snapshot?.context.desktop_origin);
  if (!origin || !snapshot?.main_agent || snapshot.context.state !== 'connected') return;
  return { agent: snapshot.main_agent.id, context: snapshot.context.context_id, origin };
}

export function sameOwner(a?: TaskOwner, b?: TaskOwner) {
  return !!a && !!b && a.agent === b.agent && a.context === b.context && a.origin === b.origin;
}

export function targetKey(t: DesktopTarget) {
  return JSON.stringify([t.appId, t.pid, t.hwnd]);
}

export function listTargets() {
  return invoke<Discovery>('desktop_task_targets');
}

// Use the same Tauri bridge as the workbench. Only the native host resolves
// credentials for a managed loopback service. Never copy a token into the tray.
async function connection(owner: TaskOwner): Promise<Connection> {
  // The main workbench uses this same native bridge. The Tauri command resolves
  // managed loopback credentials, so rediscovering the endpoint on every poll
  // creates a needless race with startup and gateway restarts.
  if (!localOrigin(owner.origin)) throw new Error('本机工作区已变化，请刷新后重试。');
  return { baseUrl: owner.origin, token: '' };
}

function phase(status: string): DesktopJob['state'] {
  switch (status) {
    case 'succeeded': case 'completed': return 'completed';
    case 'failed': case 'error': return 'failed';
    case 'cancelled': case 'canceled': return 'cancelled';
    case 'blocked': case 'waiting_approval': case 'awaiting_approval': return 'approval';
    case 'queued': case 'pending': return 'queued';
    case 'running': return 'running';
    case 'cancelling': case 'cancellation_requested': return 'stopping';
    default: return 'unknown';
  }
}

export const finished = (job: DesktopJob) => ['failed', 'cancelled', 'completed'].includes(job.state);

function matches(run: Run, job: DesktopJob) {
  return !!run.id && run.id === job.runId && run.session_id === job.sessionId
    && (!run.agent_id || run.agent_id === job.owner.agent);
}

function project(job: DesktopJob, run: Run): DesktopJob {
  if (!matches(run, job)) throw new Error('任务归属与当前工作区不一致。');
  const state = phase(run.status);
  return { ...job, state: job.state === 'stopping' && (state === 'queued' || state === 'running') ? 'stopping' : state,
    summary: state === 'completed' && typeof run.output === 'string' ? run.output.trim().slice(0, 220) : undefined };
}

// Use a registered skill ID when the agent advertises it. Some providers
// expose the authorized ui-control route only as an MCP tool.
async function controlSkill(client: Connection, agentId: string) {
  const available = await read<{ skills: AgentResourceList<AgentSkill> }>(client, {
    kind: 'agent_skills', id: agentId,
  }).catch(() => undefined);
  if (available?.skills?.status !== 'supported') return {};
  const ids = new Set(['dcc-cua', 'cua-cli', 'dcc-cua-computer-use:cua-cli']);
  const skill = available.skills.items?.find(s => s.enabled && !s.drift && ids.has(s.id));
  return skill ? { skill_ids: [skill.id] } : {};
}

export async function submitTask(
  owner: TaskOwner, selected: DesktopTarget, text: string, stillCurrent: () => boolean,
): Promise<DesktopJob> {
  const prompt = text.trim();
  if (!prompt || prompt.length > 2000 || !stillCurrent()) throw new Error('请检查任务内容与目标。');
  const client = await connection(owner);
  const validate = async () => {
    const fresh = await invoke<DesktopTarget>('desktop_task_validate', { target: selected });
    if (!stillCurrent() || targetKey(fresh) !== targetKey(selected)) throw new Error('目标窗口已变化。');
    return fresh;
  };
  const [, options] = await Promise.all([validate(), controlSkill(client, owner.agent)]);
  if (!stillCurrent()) throw new Error('本机工作区已变化，请刷新后重试。');
  const session = await read<Session>(client, { kind: 'create_session', agent_id: owner.agent });
  if (!session.id || session.agent_id !== owner.agent) throw new Error('无法确认新会话的归属。');
  const target = await validate();
  const job: DesktopJob = { owner, target, sessionId: session.id, runId: '', state: 'unknown' };
  const key = crypto.randomUUID();
  try {
    const run = await read<Run>(client, {
      kind: 'create_run', session_id: session.id, key, options,
      content: [
        '桌面任务。只使用 DCC-MCP ui-control 与 dcc-cua，禁止其他电脑操控通道。',
        `仅操作 PID ${target.pid}、HWND ${target.hwnd} 的窗口。由 dcc-cua 核验身份、权限与新鲜观察，使用语义操作优先。`,
        '若目标不匹配、权限不足或工具不可用，停止并说明原因。完成后回读结果。',
        prompt,
      ].join('\n'),
      context: { kind: 'runtime', app: 'dcc-mcp-desktop', captured_at: new Date().toISOString(),
        attrs: { source: 'desktop_quick_task', provider: 'dcc-cua', route: 'ui-control',
          target_process_id: target.pid, target_window_handle: target.hwnd } },
    });
    if (!run.id || (run.session_id && run.session_id !== session.id)
      || (run.agent_id && run.agent_id !== owner.agent)) return job;
    // The acknowledged create endpoint is scoped to this dedicated session.
    return project({ ...job, runId: run.id }, { ...run, session_id: session.id });
  } catch {
    // The server may already be executing the command. Preserve the session
    // for inspection and never replay a submission on ambiguous transport loss.
    return job;
  }
}

export async function checkTask(job: DesktopJob, stop = false): Promise<DesktopJob> {
  if (!job.runId || finished(job)) return job;
  const client = await connection(job.owner);
  const run = await read<Run>(client, { kind: 'run', id: job.runId });
  const current = project(job, run);
  if (!stop || finished(current) || current.state === 'stopping') return current;
  await read(client, { kind: 'cancel_run', id: job.runId });
  // A cancellation request alone is not terminal evidence.
  return { ...current, state: 'stopping' };
}
