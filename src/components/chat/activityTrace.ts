import type { AgentActivity, AgentSourceItem, AgentStreamingStatus } from '@auroraview/agent-ui';
import { activitySources, publicActivities, publicActivityText } from '../../lib/chatActivity';
import { isPublicProgressStep } from '../../lib/publicProgress';
import type { ExecutionStep } from '../../types/workbench';
import { publicCommandLabel } from '../../lib/publicOperation.mjs';

export type TraceKind = 'command' | 'read' | 'tool' | 'delegate' | 'progress';
type TraceItem = Exclude<AgentActivity, { kind: 'diff' }> & { resultUnknown?: boolean };

export interface TraceGroup {
  key: string;
  kind: TraceKind;
  items: TraceItem[];
  sources: AgentSourceItem[];
}

const reads = new Set(['read', 'read_file', 'readfile', 'read_text_file', 'read_multiple_files']);
const commands = new Set(['exec_command', 'commandexecution', 'run_command', 'shell', 'bash', 'powershell']);
const assignments = new Set(['spawn_agent', 'spawn_subagent', 'assign_subagent', 'delegate_to_agent', 'subagent.assign']);

// Only a structured tool identifier or a receipt establishes the operation.
// A file field can describe an edit, and an assignment is not a child outcome.
function operation(item: AgentActivity, toolName?: string): TraceKind {
  if (item.kind === 'command') return 'command';
  const name = toolName?.trim().toLowerCase() ?? '';
  if (reads.has(name)) return 'read';
  if (commands.has(name)) return 'command';
  if (assignments.has(name)) return 'delegate';
  return 'tool';
}

// Labels can arrive as command lines or serialized arguments. Keep only short
// public operation names. Never pass arguments, paths, file objects or log bodies.
function operationName(label: string) {
  return /^[\p{L}_][\p{L}\p{N}_-]{0,79}$/u.test(label) ? label : '';
}

// Only accept bounded plain summaries from publicActivities. Never expose
// fragments of redacted lines, paths, structured data, or shell arguments.
export function publicReceiptText(value?: string) {
  const summary = typeof value === 'string' ? publicActivityText(value) : '';
  if (!summary || summary !== value?.trim()) return;
  if (/[^\p{L}\p{M}\p{N}\n\r\t .,;:!?%()+_-]/u.test(summary)) return;
  if (/--|\.\.|[\p{L}\p{N}]\.\p{L}|[\w-]{32,}/u.test(summary)) return;
  if (/\b(?:authorization|bearer|token|password|secret|credentials?|private|payload|api[_-]?key|reasoning|thoughts?)\b/i.test(summary)) return;
  return summary;
}

function detail(item: AgentActivity, kind: TraceKind, fallback: string): TraceItem {
  const name = item.kind === 'tool' ? item.name : item.kind === 'command' ? item.command : '';
  const label = kind === 'progress' ? name : operationName(name) || fallback;
  const { id, status } = item;
  if (kind === 'command') {
    const code = item.kind === 'command' ? item.exitCode : undefined;
    return { id, status, kind: 'command', command: publicCommandLabel(name) || label,
      output: item.kind === 'command' ? publicReceiptText(item.output) : undefined,
      exitCode: Number.isSafeInteger(code) ? code : undefined };
  }
  const duration = item.kind === 'tool' ? item.output : undefined;
  return { id, status, kind: 'tool', name: label,
    output: duration && /^\d{1,9}(?:\.\d{1,3})?\s*(?:ms|s)$/.test(duration) ? duration : undefined };
}

/** The caller supplies visibleActivitySteps for just one turn, in stream order. */
interface ProgressGroup {
  kind: 'summary';
  key: string;
  text: string;
  items: [];
  sources: [];
}

export function traceGroups(visible: readonly ExecutionStep[], active: boolean, labels: Record<TraceKind, string>,
  inline = false) {
  const groups: Array<TraceGroup | ProgressGroup> = [];
  const seen = new Set<string>();
  const activities = publicActivities(visible, active);
  let next = 0;
  visible.forEach((step, index) => {
    if (step.kind === 'summary') {
      if (inline) {
        const text = publicActivityText(step.text);
        if (text) groups.push({ key: JSON.stringify(['summary', step.id, index]), kind: 'summary', text, items: [], sources: [] });
      }
      return;
    }
    const item = activities[next++];
    const kind = isPublicProgressStep(step) ? 'progress' : operation(item, step.toolName);
    let group = groups.at(-1);
    if (!group || group.kind !== kind) {
      group = { key: JSON.stringify([kind, item.id, index]), kind, items: [], sources: [] };
      groups.push(group);
    }
    // If the projection removed any content, do not offer a partial copy.
    const projected = item.kind === 'command' && item.output !== step.command?.output?.trim()
      ? { ...item, output: undefined } : item;
    const row = detail(projected, kind, labels[kind]);
    if (step.resultUnknown) row.resultUnknown = true;
    group.items.push(row);
    if (seen.size < 12 && !/[{}]/.test(step.text)) {
      for (const source of activitySources([step])) {
        if (!source.url || seen.has(source.url)) continue;
        seen.add(source.url);
        group.sources.push(source);
        if (seen.size === 12) break;
      }
    }
  });
  return groups;
}

export function groupStatus(items: AgentActivity[]): AgentStreamingStatus {
  if (items.some(item => item.status === 'failed')) return 'error';
  if (items.some(item => item.status === 'running')) return 'running';
  if (items.some(item => item.status === 'cancelled' || item.status === 'pending')) return 'paused';
  return 'done';
}
