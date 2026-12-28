import type { ApprovalDescriptionInput, ApprovalToolUpdate } from './approvalDescription.ts';

const WRAPPER = /^(?:mcp__)?dcc[-_]mcp[-_]gateway(?:[._]|__|\s*·\s*)call(?:_tools?)?$/iu;
const TRANSPORT = /^Approve MCP action \(dcc[-_]mcp[-_]gateway\)$/iu;
const UNIDENTIFIED = /^(?:Unidentified DCC operation|Approve unidentified MCP action \(dcc[-_]mcp[-_]gateway\))$/iu;
const ACTION = /^[A-Za-z][\w-]{0,23}\.[A-Za-z0-9][\w.-]{0,63}\.[A-Za-z][\w-]*__[A-Za-z][\w-]*$/u;
const PERMITTED_KEYS = ['object_type', 'type', 'mode', 'dag', 'selected', 'recursive', 'limit', 'count'] as const;

export function isGatewayApprovalTitle(title: string) {
  const value = typeof title === 'string' ? title.trim() : '';
  return TRANSPORT.test(value) || WRAPPER.test(value) || UNIDENTIFIED.test(value);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function argumentValue(key: typeof PERMITTED_KEYS[number], value: unknown): string | null {
  if (key === 'dag' || key === 'selected' || key === 'recursive') return typeof value === 'boolean' ? String(value) : null;
  if (key === 'limit' || key === 'count') return Number.isSafeInteger(value) ? String(value) : null;
  if (typeof value !== 'string') return null;
  if (key === 'mode') return /^(?:read|write|query|edit|create|delete|list)$/u.test(value) ? value : null;
  return /^(?:mesh|camera|light|joint|transform|locator|curve|object|material|node|group|selection)$/u.test(value) ? value : null;
}

function exactEvent(event: ApprovalToolUpdate, runId: string, callId: string) {
  if (!['prompt.tool.started', 'prompt.tool.updated', 'prompt.tool.completed'].includes(event.event_type ?? '')) return false;
  const data = event.data;
  return data?.run_id === runId && (data.tool_call_id === callId || data.call_id === callId);
}

/** Legacy Codex only named the transport. Never promote a message, title, or neighboring event into evidence. */
export function linkedGatewayOperation(input: ApprovalDescriptionInput) {
  const { callId, runId, sessionId } = input;
  if (typeof callId !== 'string' || !callId.trim() || typeof runId !== 'string' || !runId.trim() ||
      input.identified === false || UNIDENTIFIED.test(input.title ?? '')) return null;
  const rows = input.events?.filter(event => exactEvent(event, runId, callId));
  if (!rows?.length || rows.filter(row => row.event_type === 'prompt.tool.started').length !== 1 ||
      rows.some(row => row.event_type === 'prompt.tool.completed')) return null;
  const args = new Map<string, string>();
  let slug: string | undefined;
  let wrapper = false;
  let boundSession = sessionId;
  for (const event of rows) {
    const data = event.data!;
    if ((data.call_id != null && data.call_id !== callId) ||
        (data.tool_call_id != null && data.tool_call_id !== callId)) return null;
    if (data.session_id != null) {
      if (boundSession && data.session_id !== boundSession) return null;
      boundSession = data.session_id;
    }
    if (data.tool_name) {
      // A batch requires a full server projection, never a single item preview.
      if (!WRAPPER.test(data.tool_name) || /call_tools$/iu.test(data.tool_name)) return null;
      wrapper = true;
    }
    for (const envelope of [record(data.arguments), record(data.input)]) {
      if (!envelope) continue;
      const id = envelope.tool_slug;
      if (id != null) {
        if (typeof id !== 'string' || id.length > 120 || !ACTION.test(id) || (slug && slug !== id)) return null;
        slug = id;
      }
      const values = record(envelope.arguments);
      if (!values) continue;
      for (const key of PERMITTED_KEYS) {
        const value = argumentValue(key, values[key]);
        if (value == null) continue;
        if (args.has(key) && args.get(key) !== value) return null;
        args.set(key, value);
      }
    }
  }
  if (!wrapper || !slug) return null;
  const target = slug.slice(0, slug.lastIndexOf('.'));
  const summary = Array.from(args, ([key, value]) => key + '=' + value).slice(0, 4);
  return { title: slug, detail: [target, ...summary].join(' · ') };
}
