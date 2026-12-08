import { readAgentActivities, type AgentActivity } from '@auroraview/agent-ui';
import type { CueMeshPromptEvent } from '../../api/cuemeshClient';

export type ConversationMode = 'simple' | 'coding';
export const CONVERSATION_MODE_KEY = 'dcc-assistant:conversation-mode:v1';
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function saveConversationMode(mode: ConversationMode, storage?: StorageLike) {
  try { (storage ?? globalThis.localStorage).setItem(CONVERSATION_MODE_KEY, mode); } catch { /* Memory-only if storage is disabled. */ }
}
export function loadConversationMode(legacy: unknown, storage?: StorageLike): ConversationMode {
  try {
    const saved = (storage ?? globalThis.localStorage).getItem(CONVERSATION_MODE_KEY);
    if (saved !== null) return saved === 'coding' ? 'coding' : 'simple';
  } catch { /* A saved legacy preference may still have been supplied by the host. */ }
  if (legacy === 'expanded' || legacy === 'steps_only' || legacy === 'minimal') {
    const mode = legacy === 'minimal' ? 'simple' : 'coding';
    saveConversationMode(mode, storage);
    return mode;
  }
  return 'simple'; // Do not persist a synthetic default or touch other workbench preferences.
}

const providers = ['codex', 'claude', 'codebuddy', 'workbuddy', 'acp', 'gemini'] as const;
const programs = ['git', 'npm', 'pnpm', 'node', 'python', 'python3', 'pytest', 'cargo', 'just', 'vx', 'dccmcp'] as const;
export interface PublicActivity {
  /** Matching only; never displayed. */
  key: string;
  kind: 'provider' | 'tool' | 'command' | 'diff';
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'unconfirmed';
  provider?: typeof providers[number];
  program?: typeof programs[number];
  exitCode?: number;
  added?: number;
  removed?: number;
}
function allowed<T extends string>(list: readonly T[], value: unknown): T | undefined {
  return typeof value === 'string' && list.includes(value as T) ? value as T : undefined;
}
const integer = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined;

/** Revalidate deserialized public rows before rendering. Never spread an event or cached record into JSX. */
export function publicRows(input: unknown): PublicActivity[] {
  if (!Array.isArray(input)) return [];
  return input.slice(-32).flatMap(v => {
    if (!v || typeof v !== 'object' || typeof v.key !== 'string' || !v.key || v.key.length > 300) return [];
    const kind = allowed(['provider','tool','command','diff'] as const,v.kind);
    const status = allowed(['pending','running','done','failed','cancelled','unconfirmed'] as const,v.status);
    if (!kind || !status) return [];
    return [{key:v.key, kind, status, provider:kind === 'provider' ? allowed(providers,v.provider) : undefined,
      program:kind === 'command' ? allowed(programs,v.program) : undefined, exitCode:kind === 'command' ? integer(v.exitCode) : undefined,
      added:kind === 'diff' ? integer(v.added) : undefined, removed:kind === 'diff' ? integer(v.removed) : undefined}];
  });
}

/** Only typed public event categories are permitted. A title, thought, raw result or context is not public activity. */
export function applyPublicEvents(previous: PublicActivity[] | undefined, events: CueMeshPromptEvent[], runId?: string): PublicActivity[] {
  const rows = new Map(publicRows(previous).map(r => [r.key,r]));
  for (const {event_type: type, data, seq} of events) {
    if (!runId || !data || data.run_id !== runId) continue; // Session polling also returns uncorrelated events.
    if (type === 'prompt.options.accepted') {
      rows.set('provider', {key:'provider', kind:'provider', provider:allowed(providers,data.provider), status:'done'});
      continue;
    }
    if (!['prompt.tool.started','prompt.tool.updated','prompt.tool.completed'].includes(type)) continue;
    const key = typeof data.tool_id === 'string' && data.tool_id.length <= 256 && data.tool_id ? `tool:${data.tool_id}` : `event:${seq}`;
    const prior = rows.get(key);
    const kind = data.kind === 'execute' || data.kind === 'command' ? 'command' : data.kind === 'edit' || data.kind === 'diff' ? 'diff' : prior?.kind ?? 'tool';
    const status = data.status === 'failed' || data.status === 'error' ? 'failed'
      : data.status === 'cancelled' || data.status === 'canceled' ? 'cancelled'
      : type === 'prompt.tool.completed' ? 'done' : 'running';
    rows.set(key, {key,kind,status});
  }
  return [...rows.values()].slice(-32);
}
/** Provider diagnostics may contain request bodies, command lines or credentials. Present a recoverable category. */
export function publicFailure(error: string): 'errorAuth' | 'errorNetwork' | 'errorTimeout' | 'errorCancelled' | 'errorRun' {
  const message = error.slice(0, 1024);
  if (/\b(?:cancelled|canceled|abort(?:ed|error))\b/i.test(message)) return 'errorCancelled';
  if (/\b(?:401|403|unauthorized|forbidden|authentication)\b/i.test(message)) return 'errorAuth';
  if (/\b(?:timeout|timed out|etimedout)\b/i.test(message)) return 'errorTimeout';
  if (/\b(?:network|offline|disconnected|econnrefused|failed to fetch)\b/i.test(message)) return 'errorNetwork';
  return 'errorRun';
}

function projectRecord(activity: AgentActivity, index: number): PublicActivity {
  const kind = activity.kind;
  const row: PublicActivity = { key:activity.id ? `tool:${activity.id}` : `fence:${index}`,kind,status:activity.status === 'completed' ? 'done' : activity.status };
  if (activity.kind === 'command') {
    row.program = allowed(programs, activity.command.trimStart().split(/\s+/,1)[0]);
    row.exitCode = integer(activity.exitCode);
  } else if (activity.kind === 'diff') {
    row.added = 0; row.removed = 0;
    for (const line of activity.patch.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) row.added++;
      if (line.startsWith('-') && !line.startsWith('---')) row.removed++;
    }
  }
  return row;
}

/** Some old proxy transcripts put private channels in tagged blocks inside the reply.
 * Match explicit wrappers only; Markdown code (including instructions about those literal markers) is content. */
function stripPrivateChannels(raw: string): string {
  if (!/<(?:think(?:ing)?|analysis|reasoning|tool_calls?)(?:[\s>:]|$)/i.test(raw)) return raw;
  const lines: string[] = [];
  let fence = '', channel = '', inlineTicks = '';
  for (const line of raw.split(/\r?\n/)) {
    const block = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      lines.push(line);
      if (block && block[1][0] === fence[0] && block[1].length >= fence.length && !block[2].trim()) fence = '';
      continue;
    }
    if (!channel && !inlineTicks && block) { fence = block[1]; lines.push(line); continue; }
    if (!channel && !inlineTicks && /^(?: {4}|\t)/.test(line)) { lines.push(line); continue; }
    let visible = '', last = 0;
    const tokens = /(`+)|<(\/?)(think(?:ing)?|analysis|reasoning|tool_calls?)(?::[\w-]+)?(?:\s+[^>\n]*)?>/gi;
    for (const match of line.matchAll(tokens)) {
      if (!channel) visible += line.slice(last, match.index);
      last = match.index! + match[0].length;
      if (match[1]) {
        if (channel) continue;
        if (inlineTicks === match[1]) inlineTicks = '';
        else if (!inlineTicks && line.indexOf(match[1], last) !== -1) inlineTicks = match[1];
        visible += match[0];
      } else if (inlineTicks || (!channel && match[2])) {
        visible += match[0];
      } else if (!channel) {
        channel = match[3].toLowerCase();
      } else if (match[2] && match[3].toLowerCase() === channel) {
        channel = '';
      }
    }
    if (!channel) visible += line.slice(last);
    if (visible || !channel) lines.push(visible);
    inlineTicks = ''; // An unmatched backtick must never switch off channel filtering on later lines.
  }
  return lines.join('\n');
}

/** Hide reserved activity envelopes in both modes, including partial or malformed streamed JSON.
 * Ordinary code blocks and approval/choice fences remain untouched. Only numeric/enum summaries leave this function. */
export function projectReply(input: string): {text:string; activity:PublicActivity[]} {
  const raw = stripPrivateChannels(input);
  if (!/auroraview-(?:tool|command|diff|activity)\b/i.test(raw)) return {text:raw,activity:[]};
  const kept:string[] = [], activity:PublicActivity[] = [];
  const lines = raw.split(/\r?\n/);
  let outer = '';
  for (let i=0; i<lines.length; i++) {
    const line = lines[i], opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (outer) {
      kept.push(line);
      if (opening && opening[1][0] === outer[0] && opening[1].length >= outer.length && !opening[2].trim()) outer = '';
      continue;
    }
    if (!opening) {kept.push(line); continue;}
    const language = opening[2].trim().toLowerCase();
    const [lang] = language.split(/\s+/,1);
    const known = ['auroraview-tool','auroraview-command','auroraview-diff','auroraview-activity'].includes(lang);
    if (!known) {outer=opening[1]; kept.push(line); continue;}
    let j=i+1;
    for (;j<lines.length;j++) {
      const end = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[j]);
      if (end && end[1][0] === opening[1][0] && end[1].length >= opening[1].length) break;
    }
    if (j<lines.length && activity.length<32) {
      const payload=lines.slice(i+1,j).join('\n');
      if (payload.length<=1_081_344) {
        try {
          const [row]=readAgentActivities([JSON.parse(payload)]);
          if (row && (lang==='auroraview-activity' || lang===`auroraview-${row.kind}`)) activity.push(projectRecord(row,activity.length));
        } catch { /* A malformed reserved fence is not user-visible JSON. */ }
      }
    }
    i=j;
  }
  return {text:kept.join('\n'),activity};
}
