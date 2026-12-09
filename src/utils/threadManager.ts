import type { WorkbenchThread } from '../types/workbench';
import { CANONICAL_LEAD_AGENT_ID } from './buddyIdentity';

export interface PersistedThreadMeta {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  isDefaultInbox?: boolean;
  parentThreadId?: string;
  deleted?: boolean;
  updatedAt?: string;
}

export type ThreadMetaMap = Record<string, PersistedThreadMeta>;

export interface UnifiedThreadBucket {
  key: 'pinned' | 'today' | 'yesterday' | 'week' | 'earlier';
  label: string;
  threads: WorkbenchThread[];
}

const THREAD_META_STORAGE_KEY = 'dcc_buddy_thread_meta_v1';

export function readLocalThreadMeta(): ThreadMetaMap {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(THREAD_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as ThreadMetaMap) : {};
  } catch {
    return {};
  }
}

export function writeLocalThreadMeta(meta: ThreadMetaMap): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(THREAD_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage quota errors
  }
}

export function updateLocalThreadMeta(
  threadId: string,
  patch: Partial<PersistedThreadMeta>,
): ThreadMetaMap {
  const map = readLocalThreadMeta();
  const next: ThreadMetaMap = {
    ...map,
    [threadId]: {
      ...(map[threadId] ?? {}),
      ...patch,
      updatedAt: new Date().toISOString(),
    },
  };
  writeLocalThreadMeta(next);
  return next;
}

export function applyThreadMetaOverlay(
  threads: WorkbenchThread[],
  metaMap: ThreadMetaMap,
): WorkbenchThread[] {
  return threads
    .filter((th) => !metaMap[th.id]?.deleted)
    .map((th) => {
      const meta = metaMap[th.id];
      if (!meta) return th;
      return {
        ...th,
        title: meta.title && meta.title.trim() ? meta.title.trim() : th.title,
        pinned: meta.pinned !== undefined ? meta.pinned : th.pinned,
        archived: meta.archived !== undefined ? meta.archived : th.archived,
        isDefaultInbox:
          meta.isDefaultInbox !== undefined ? meta.isDefaultInbox : th.isDefaultInbox,
        parentThreadId: meta.parentThreadId || th.parentThreadId,
      };
    });
}

/**
 * Guarantees that every agent with at least one non-archived thread has exactly ONE
 * thread designated as its default inbox (`isDefaultInbox: true`) for quick chat,
 * IM, Pet, and Automation routing.
 */
export function ensureDefaultInboxInvariant(
  threads: WorkbenchThread[],
  preferredAgentId = CANONICAL_LEAD_AGENT_ID,
): WorkbenchThread[] {
  const byAgent = new Map<string, WorkbenchThread[]>();
  for (const th of threads) {
    const key = th.agentId || preferredAgentId;
    const bucket = byAgent.get(key) ?? [];
    bucket.push(th);
    byAgent.set(key, bucket);
  }

  const chosenDefaultByAgent = new Map<string, string>();
  for (const [agentId, list] of byAgent.entries()) {
    const active = list.filter((th) => !th.archived);
    if (active.length === 0) continue;
    const explicit = active.find((th) => th.isDefaultInbox);
    if (explicit) {
      chosenDefaultByAgent.set(agentId, explicit.id);
      continue;
    }
    const sorted = [...active].sort(
      (a, b) =>
        Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
        new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
    );
    chosenDefaultByAgent.set(agentId, sorted[0]!.id);
  }

  return threads.map((th) => {
    const agentId = th.agentId || preferredAgentId;
    const chosenId = chosenDefaultByAgent.get(agentId);
    const shouldBeDefault = !th.archived && chosenId === th.id;
    if (Boolean(th.isDefaultInbox) === shouldBeDefault) return th;
    return { ...th, isDefaultInbox: shouldBeDefault };
  });
}

export function resolveDefaultInboxThread(
  threads: ReadonlyArray<WorkbenchThread>,
  agentId = CANONICAL_LEAD_AGENT_ID,
): WorkbenchThread | null {
  const active = threads.filter((t) => !t.archived && t.agentId === agentId);
  return (
    active.find((t) => t.isDefaultInbox) ??
    active[0] ??
    threads.find((t) => !t.archived && t.isDefaultInbox) ??
    threads.find((t) => !t.archived) ??
    null
  );
}

/**
 * Promotes a specific thread to be the agent's default inbox thread (automatically
 * unarchiving it and clearing `isDefaultInbox` on sibling threads of the same agent).
 */
export function setAgentDefaultInboxThread(
  threads: WorkbenchThread[],
  threadId: string,
): WorkbenchThread[] {
  const target = threads.find((t) => t.id === threadId);
  if (!target) return threads;
  return threads.map((th) => {
    if (th.agentId !== target.agentId) return th;
    if (th.id === threadId) {
      return { ...th, isDefaultInbox: true, archived: false };
    }
    return th.isDefaultInbox ? { ...th, isDefaultInbox: false } : th;
  });
}

/**
 * Builds a clean forked thread draft inheriting the source thread's conversation turns
 * while pointing at a brand-new CueMesh session ID so future turns diverge cleanly.
 */
export function buildForkedThread(
  source: WorkbenchThread,
  newSessionId: string,
  customTitle?: string,
): WorkbenchThread {
  const nowIso = new Date().toISOString();
  const baseTitle = source.title.trim() || '新对话';
  const title =
    customTitle && customTitle.trim()
      ? customTitle.trim()
      : baseTitle.endsWith(' (分支)')
        ? baseTitle
        : `${baseTitle} (分支)`;
  return {
    id: newSessionId,
    cuemeshSessionId: newSessionId,
    agentId: source.agentId,
    boundDccId: source.boundDccId,
    title,
    pinned: false,
    archived: false,
    isDefaultInbox: false,
    parentThreadId: source.id,
    forkedFrom: source.id,
    running: false,
    eventCursor: -1,
    createdAt: nowIso,
    updatedAt: nowIso,
    turns: source.turns.map((turn) => ({
      ...turn,
      streaming: false,
    })),
  };
}

/**
 * Groups ALL active threads equally (Mode 2 Claude-Bot style) — Default Inbox, Pinned,
 * and Running threads surface cleanly in the top priority section; remaining active
 * threads are grouped by recency (`今天` / `昨天` / `本周` / `更早`).
 */
export function bucketUnifiedThreads(
  threads: ReadonlyArray<WorkbenchThread>,
  options?: {
    now?: Date;
    query?: string;
    priorityOnly?: boolean;
    agentId?: string;
  },
): { activeBuckets: UnifiedThreadBucket[]; archivedThreads: WorkbenchThread[] } {
  const now = options?.now ?? new Date();
  const q = (options?.query ?? '').trim().toLowerCase();
  const priorityOnly = Boolean(options?.priorityOnly);
  const agentId = options?.agentId;

  const scoped = threads.filter((t) => {
    if (agentId && t.agentId !== agentId) return false;
    if (q && !t.title.toLowerCase().includes(q)) return false;
    return true;
  });

  const archivedThreads = scoped
    .filter((t) => Boolean(t.archived))
    .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime());

  const active = scoped
    .filter((t) => !t.archived)
    .filter((t) => (!priorityOnly ? true : Boolean(t.isDefaultInbox || t.pinned || t.running)));

  const pinned: WorkbenchThread[] = [];
  const today: WorkbenchThread[] = [];
  const yesterday: WorkbenchThread[] = [];
  const week: WorkbenchThread[] = [];
  const earlier: WorkbenchThread[] = [];

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;

  const sorted = [...active].sort(
    (a, b) =>
      Number(Boolean(b.isDefaultInbox)) - Number(Boolean(a.isDefaultInbox)) ||
      Number(Boolean(b.running)) - Number(Boolean(a.running)) ||
      Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
  );

  for (const th of sorted) {
    if (th.isDefaultInbox || th.pinned || th.running) {
      pinned.push(th);
      continue;
    }
    const ts = new Date(th.updatedAt || 0).getTime();
    if (!Number.isFinite(ts) || ts >= startOfToday) {
      today.push(th);
    } else if (ts >= startOfYesterday) {
      yesterday.push(th);
    } else if (ts >= startOfWeek) {
      week.push(th);
    } else {
      earlier.push(th);
    }
  }

  const activeBuckets: UnifiedThreadBucket[] = [];
  if (pinned.length > 0) activeBuckets.push({ key: 'pinned', label: '置顶与默认', threads: pinned });
  if (today.length > 0) activeBuckets.push({ key: 'today', label: '今天', threads: today });
  if (yesterday.length > 0) activeBuckets.push({ key: 'yesterday', label: '昨天', threads: yesterday });
  if (week.length > 0) activeBuckets.push({ key: 'week', label: '本周', threads: week });
  if (earlier.length > 0) activeBuckets.push({ key: 'earlier', label: '更早', threads: earlier });

  return { activeBuckets, archivedThreads };
}

export function deriveThreadTitleFromPrompt(prompt: string, fallback = '新对话'): string {
  const clean = prompt.replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  return clean.length > 36 ? `${clean.slice(0, 36)}…` : clean;
}
