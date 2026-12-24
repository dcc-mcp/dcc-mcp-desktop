import type { WorkbenchThread } from '../../types/workbench';
import type { CueMeshClient } from '../../api/cuemeshClient';
import type { OutputAssetRecord } from '../../api/cuemeshNextClient';
import { isProactiveThread, isProactiveTurn } from '../../lib/autonomy';

export type MaterialKind = 'text' | 'link' | 'file' | 'image';
export interface SentMaterial {
  kind: MaterialKind;
  label: string;
  threadId: string;
  messageId: string;
  sessionId: string;
  seq?: number;
}

type SessionHit = Awaited<ReturnType<CueMeshClient['searchSessions']>>[number];

export function materialThreads(threads: WorkbenchThread[], lead: string, ready: boolean) {
  if (!ready) return [];
  return threads.filter((thread) =>
    thread.agentId === lead && !thread.isDraft && !thread.sourceChannel && !thread.importSource &&
    thread.cuemeshSessionId && !isProactiveThread(thread));
}

export function materialProject(thread: WorkbenchThread) {
  return thread.worktreePath || thread.projectDir || '';
}

// Names and text only. Never resolve a path, fetch a URL or copy inline image data.
export function sentMaterials(threads: WorkbenchThread[], remote: SessionHit[] = []) {
  const result: SentMaterial[] = [];
  const sessions = new Map(threads.map((thread) => [thread.cuemeshSessionId, thread]));
  const loaded = new Set<string>();
  for (const thread of threads) {
    for (const turn of thread.turns) {
      if (turn.kind === 'fresh-start' || isProactiveTurn(turn) || !turn.id) continue;
      const sessionId = thread.cuemeshSessionId;
      loaded.add(JSON.stringify([sessionId, turn.id]));
      const seen = new Set<string>();
      const add = (kind: MaterialKind, raw?: string) => {
        const label = raw?.trim();
        if (!label || seen.has(kind + label)) return;
        seen.add(kind + label);
        result.push({kind, label, threadId: thread.id, messageId: turn.id, sessionId, seq: turn.seq});
      };
      add('text', turn.userText);
      for (const file of turn.fileRefs ?? []) add('file', file.name);
      for (const image of turn.imageRefs ?? []) add('image', image.name);
      for (const picture of turn.userPictures ?? []) add('image', picture.alt);
      for (const feed of turn.feedRefs ?? []) add('link', feed.linkUrl);
      for (const match of turn.userText?.matchAll(/https?:\/\/[^\s<>"'`，。！？、）)\]]+/gi) ?? []) add('link', match[0]);
    }
  }
  for (const hit of remote) {
    const thread = sessions.get(hit.session_id);
    if (!thread || hit.agent_id !== thread.agentId || (hit.project_dir || '') !== (thread.projectDir || '')) continue;
    for (const snippet of hit.matched_snippets) {
      if (snippet.role !== 'user' || !snippet.message_id || !snippet.snippet?.trim()) continue;
      const key = JSON.stringify([hit.session_id, snippet.message_id]);
      if (loaded.has(key)) continue;
      loaded.add(key);
      result.push({kind:'text', label:snippet.snippet, threadId:thread.id, messageId:snippet.message_id,
        sessionId:hit.session_id, seq:snippet.seq});
    }
  }
  return result;
}

export function scopedOutputs(items: OutputAssetRecord[], threads: WorkbenchThread[]) {
  const sessions = new Set(threads.map((thread) => thread.cuemeshSessionId));
  return items.filter((item) => (item.session_id && sessions.has(item.session_id)) ||
    (item.parent_session_id && sessions.has(item.parent_session_id)));
}

export function canSearchLocal(base: string, configured: string, native: boolean, origin?: string) {
  try {
    const url = new URL(base);
    return base === configured && (native || origin === url.origin) && url.pathname === '/' &&
      !url.username && !url.password && !url.search && !url.hash &&
      ['http:', 'https:'].includes(url.protocol) && ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  } catch { return false; }
}
