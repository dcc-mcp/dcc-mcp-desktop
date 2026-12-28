import { createParser } from 'eventsource-parser';

interface ReplyFrame {
  text?: string;
  snapshot?: boolean;
  done?: boolean;
  failed?: boolean;
}

const failures = new Set(['error', 'failed', 'cancelled', 'incomplete', 'response.failed', 'response.incomplete']);
const publicTypes = new Set(['message', 'delta', 'text', 'content', 'output_text', 'chat.completion.chunk']);

/** Project only published assistant text. Never fall back to displaying a provider envelope. */
function parseFrame(data: string, event?: string): ReplyFrame {
  if (event && failures.has(event)) return { failed: true };
  if (event && !publicTypes.has(event)) return {};
  if (data.trim() === '[DONE]') return { done: true };
  if (!data.trim()) return {};

  try {
    const payload = JSON.parse(data);
    const choice = payload?.choices?.[0];
    const part = choice?.message ?? choice?.delta ?? (payload?.choices == null ? payload : null);
    for (const item of [payload, choice, part]) {
      if (!item) continue;
      if (item.error != null || failures.has(item.status) || failures.has(item.type) || failures.has(item.event)) {
        return { failed: true };
      }
      if ((item.type && !publicTypes.has(item.type)) || (item.event && !publicTypes.has(item.event)) ||
          (item.role && item.role !== 'assistant') || (item.channel && item.channel !== 'final')) return {};
    }
    const finish = choice?.finish_reason;
    if (finish === 'error') return { failed: true };
    return {
      text: typeof part?.content === 'string' ? part.content : undefined,
      snapshot: choice?.message != null,
      done: finish === 'stop',
      failed: finish != null && finish !== 'stop',
    };
  } catch {
    return { failed: true };
  }
}

/** Check the accumulated text so a private block cannot leak across chunk boundaries. */
export function publicAgentText(text: string): string {
  if (typeof text !== 'string') return '';
  if (!text.includes('<')) return text;
  const parts: string[] = [];
  const hidden: string[] = [];
  let offset = 0;
  for (const tag of text.matchAll(/<(\/?)(think|thinking|analysis|reasoning)\b[^<>]*(?:>|$)/gi)) {
    if (!hidden.length) parts.push(text.slice(offset, tag.index));
    const name = tag[2].toLowerCase();
    if (!tag[1]) hidden.push(name);
    else if (hidden.at(-1) === name) hidden.pop();
    offset = tag.index + tag[0].length;
  }
  if (!hidden.length) parts.push(text.slice(offset));
  return parts.join('');
}

function requireReply(text: string, complete: boolean) {
  if (!complete || !text.trim()) throw new Error('Incomplete agent reply');
  return text;
}

async function* decodeStream(body: ReadableStream<Uint8Array> | null) {
  if (!body) throw new Error('Missing agent stream');
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    while (true) {
      const chunk = await reader.read();
      yield decoder.decode(chunk.value, { stream: !chunk.done });
      if (chunk.done) return;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export type ReplyPreview = (text: string, snapshot: boolean) => void;

export async function readLocalAgentReply(response: Response, onText?: ReplyPreview) {
  if (!response.ok) throw new Error('Agent request failed');
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const body = mime === 'text/event-stream' ? null : await response.text();
  if (body != null && !/^\s*(?:data|event|id|retry)?:/.test(body)) {
    const plain = !mime || mime === 'text/plain';
    const envelope = /^\s*(?:\{|\[\s*(?:\{|\[|")|\[DONE\])/.test(body);
    if (plain && !envelope) {
      const failure = /^\s*(?:\[error\]|(?:\w+\s+)?error\s*:|HTTP(?:\/[\d.]+)?\s+[45]\d\d\b|Traceback \(most recent call last\):)/i;
      if (failure.test(body)) throw new Error('Agent request failed');
      return requireReply(publicAgentText(body), true);
    }
    const frame = parseFrame(body);
    const text = publicAgentText(frame.text ?? '');
    if (frame.failed && text) onText?.(text, true);
    return requireReply(text, !frame.failed);
  }

  const seen = new Set<string>();
  const encoder = new TextEncoder();
  let idBytes = 0;
  let text = '';
  let snapshot = false;
  let done = false;
  let failed = false;
  let changed = false;
  const parser = createParser({
    maxBufferSize: 4 * 1024 * 1024,
    onEvent({ data, event, id }) {
      // Only the transport id identifies a replay. A JSON response id can span many deltas.
      if (done || failed || (id && seen.has(id))) return;
      const frame = parseFrame(data, event);
      if (id && frame.text !== undefined) {
        // Local providers have no history cursor. Fail closed if the per-turn
        // transport identities no longer fit, instead of replaying evicted text.
        idBytes += encoder.encode(id).byteLength;
        if (idBytes > 4 * 1024 * 1024 || seen.size >= 65_536) throw new Error('Stream identity limit reached');
        seen.add(id);
      }
      // A full assistant message supersedes the delta stream, including delayed chunks.
      if (frame.text !== undefined && (!snapshot || frame.snapshot)) {
        snapshot = !!frame.snapshot;
        text = snapshot ? frame.text : text + frame.text;
        changed = true;
      }
      done = !!frame.done;
      failed = !!frame.failed;
    },
  });

  for await (const chunk of body == null ? decodeStream(response.body) : [body]) {
    parser.feed(chunk);
    if (changed) {
      onText?.(publicAgentText(text), snapshot);
      changed = false;
    }
    if (done || failed) break;
  }
  return requireReply(publicAgentText(text), !failed && (done || snapshot));
}
