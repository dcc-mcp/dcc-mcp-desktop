import type { CueMeshPromptEvent } from '../api/cuemeshClient';
import type { ExecutionStep } from '../types/workbench';
import { activitySources, commandSummary, eventToolName, publicActivityText } from './chatActivity';
import { classifyCommandReceipt, parseCommandReceipt } from './commandReceipts';
import { publicCommandLabel, publicToolName } from './publicOperation.mjs';
import { publicProgressStep } from './publicProgress';

interface RunActivity {
  attempt: number;
  cursor: number;
  draft: string;
  steps: ExecutionStep[];
  failed: boolean;
}

/** A bounded, read-only projection of one connection's session events. Never
 * replays a tool, builds execution input or consumes private thought deltas. */
export class SessionActivity {
  private readonly runs = new Map<string, RunActivity>();

  constructor(private readonly sessionId: string) {}

  steps(runId?: string) {
    return runId ? this.runs.get(runId)?.steps : undefined;
  }

  failed(runId?: string) {
    return runId ? this.runs.get(runId)?.failed === true : false;
  }

  snapshot(): ReadonlyMap<string, ExecutionStep[]> {
    return new Map(Array.from(this.runs, ([id, run]) => [id, run.steps]));
  }

  append(events: readonly CueMeshPromptEvent[], include: (runId: string) => boolean) {
    const changed = new Set<string>();
    for (const event of events) {
      const data = event?.data;
      const runId = data?.run_id;
      if (!this.sessionId || event?.session_id !== this.sessionId ||
          (data?.session_id != null && data.session_id !== this.sessionId) ||
          typeof runId !== 'string' || !runId.trim() || runId.length > 256 || !include(runId) ||
          !Number.isSafeInteger(event.seq) || event.seq < 0) continue;
      let run = this.runs.get(runId);
      const attempt = data.attempt ?? run?.attempt ?? 0;
      if (!Number.isSafeInteger(attempt) || attempt < 0 ||
          (run && (attempt < run.attempt || event.seq <= run.cursor))) continue;
      if (!run || attempt > run.attempt || event.event_type === 'prompt.started') {
        if (run?.steps.length) changed.add(runId);
        run = { attempt, cursor: -1, draft: '', steps: [], failed: false };
        this.runs.set(runId, run);
        if (this.runs.size > 60) this.runs.delete(this.runs.keys().next().value!);
      }
      run.cursor = event.seq;
      if (event.event_type === 'prompt.delta' && typeof data.delta === 'string') {
        if (run.draft.length < 1024) run.draft = (run.draft + data.delta).slice(0, 1024);
        continue;
      }
      if (event.event_type === 'prompt.reply.promote_to_thought') {
        const text = publicActivityText(run.draft);
        run.draft = '';
        if (!text) continue;
        run.steps = [...run.steps, { id: 'summary_' + event.seq, status: 'done', kind: 'summary', text }];
      } else if (event.event_type === 'prompt.progress') {
        const step = publicProgressStep(event, { sessionId: this.sessionId, runId, attempt });
        if (!step) continue;
        run.steps = [...run.steps, step];
      } else if (event.event_type === 'prompt.completed' || event.event_type === 'prompt.failed' ||
          event.event_type === 'prompt.cancelled') {
        run.draft = '';
        const runFailed = event.event_type === 'prompt.failed';
        if (runFailed) run.failed = true;
        if (!run.steps.some(step => step.status === 'running')) {
          if (!runFailed) continue;
        } else {
          run.steps = run.steps.map(step => {
            if (step.status !== 'running') return step;
            if (event.event_type === 'prompt.cancelled') return { ...step, cancelled: true, status: 'failed' };
            return { ...step, resultUnknown: true, status: 'done' };
          });
        }
      } else {
        const next = projectTool(run.steps, event);
        if (!next) continue;
        run.steps = next;
      }
      if (run.steps.length > 256) run.steps = run.steps.slice(-256);
      changed.add(runId);
    }
    return changed;
  }
}

const toolEvents = new Set(['prompt.tool.started', 'prompt.tool.updated', 'prompt.tool.completed',
  'prompt.tool.failed', 'prompt.tool.cancelled']);

function projectTool(previous: ExecutionStep[], event: CueMeshPromptEvent) {
  const { data, event_type: type } = event;
  if (!toolEvents.has(type) || typeof data.tool_id !== 'string' || !data.tool_id.trim() || data.tool_id.length > 256) return;
  const id = 'tool_' + data.tool_id;
  const index = previous.findIndex(step => step.id === id);
  const prior = previous[index];
  const command = commandSummary(event);
  const receipt = command && parseCommandReceipt(data.command_receipt);
  const outcome = receipt && classifyCommandReceipt(receipt);
  const cancelled = type === 'prompt.tool.cancelled' || data.status === 'cancelled' || outcome?.outcome === 'cancelled';
  const failed = type === 'prompt.tool.failed' || data.status === 'failed' || outcome?.isFailure;
  const terminal = type === 'prompt.tool.completed' || data.status === 'completed' || data.status === 'done' || outcome?.isTerminal;
  const unknown = !failed && !cancelled && (outcome?.outcome === 'unknown' || outcome?.outcome === 'unsupported');
  if (prior && prior.status !== 'running' && !(terminal || failed || cancelled)) return;
  const toolName = prior?.toolName ?? publicToolName(eventToolName(event));
  const label = typeof data.title === 'string' ? data.title : '';
  const isCommand = command || prior?.command || toolName === 'commandExecution';
  const title = isCommand
    ? publicCommandLabel(label) ?? publicCommandLabel(data.tool_name) ?? prior?.text
    : publicToolName(label) ?? prior?.text;
  const text = title || toolName || (isCommand ? 'Command' : 'Tool');
  const step: ExecutionStep = {
    id, toolName, text,
    status: failed || cancelled ? 'failed' : terminal ? 'done' : 'running',
    command: command ?? prior?.command, cancelled,
    ...(unknown ? { resultUnknown: true } : {}),
  };
  if (!isCommand && label && !/[{}]/.test(label)) {
    const sources = activitySources([{ ...step, text: label.slice(0, 2048) }]);
    if (sources.length) step.text = [text, ...sources.map(source => source.url)].join(' ');
  }
  const next = [...previous];
  next[index < 0 ? next.length : index] = step;
  return next;
}
