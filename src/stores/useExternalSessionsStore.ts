import { create } from 'zustand';
import {
  fetchExternalProviders,
  fetchExternalSessionDigest,
  fetchLiveExternalSessionDetail,
  fetchLiveExternalSessions,
} from '../api/externalSessionsClient';
import { normalizeExternalSourceId } from '../components/ExternalSourceIcon';
import type {
  ExternalProviderDescriptor,
  ExternalResumeReceipt,
  LiveExternalMessage,
  LiveExternalSessionSummary,
  LiveExternalSource,
  PendingExternalSessionRef,
  UncertainContinuationAttempt,
} from '../types/externalSessions';

export type TimelineSourceFilter = 'all' | LiveExternalSource;

export interface LocalContinuationTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  mode: 'resume' | 'fork';
  targetBackend: string;
  cuemeshSessionId?: string;
  runId?: string;
  replayed?: boolean;
  status?: 'streaming' | 'completed' | 'failed' | 'cancelled' | 'uncertain';
  receipt?: ExternalResumeReceipt;
}

export const DEFAULT_EXTERNAL_REF_DRAFT_KEY = '__new__';
export const UNCERTAIN_CONTINUATIONS_STORAGE_KEY = 'dcc-mcp.external-sessions.uncertain-v1';

const MAX_UNCERTAIN_ERROR_CHARS = 240;

function readStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return (globalThis as { localStorage?: Storage }).localStorage ?? null;
    }
  } catch {
    // Ignore storage access errors in restricted webviews/tests
  }
  return null;
}

/**
 * Keep only minimal durable continuation identity; never persist raw prompt or transcript text.
 */
export function sanitizeUncertainContinuation(
  raw: unknown,
  opts?: { downgradeRecovering?: boolean },
): UncertainContinuationAttempt | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const idempotencyKey = typeof obj.idempotencyKey === 'string' ? obj.idempotencyKey.trim() : '';
  const targetBackend = typeof obj.targetBackend === 'string' ? obj.targetBackend.trim() : '';
  const createdAtIso = typeof obj.createdAtIso === 'string' ? obj.createdAtIso.trim() : '';
  const mode = obj.mode === 'resume' || obj.mode === 'fork' ? obj.mode : null;
  if (!idempotencyKey || idempotencyKey.length > 160 || !targetBackend || !createdAtIso || !mode) {
    return null;
  }
  const agentId =
    typeof obj.agentId === 'string' && obj.agentId.trim() && obj.agentId.trim().length <= 160
      ? obj.agentId.trim()
      : undefined;
  const cuemeshSessionId =
    typeof obj.cuemeshSessionId === 'string' && obj.cuemeshSessionId.trim()
      ? obj.cuemeshSessionId.trim()
      : undefined;
  const runId =
    typeof obj.runId === 'string' && obj.runId.trim() ? obj.runId.trim() : undefined;
  const rawStatus = obj.status === 'recovering' ? 'recovering' : 'unresolved';
  const status = opts?.downgradeRecovering && rawStatus === 'recovering' ? 'unresolved' : rawStatus;
  const rawError = typeof obj.error === 'string' ? obj.error.trim() : '';
  const error = (
    rawError ||
    (opts?.downgradeRecovering && rawStatus === 'recovering'
      ? 'Previous continuation outcome was not confirmed before restart; refusing automatic resend.'
      : 'Continuation outcome uncertain; refusing automatic resend.')
  ).slice(0, MAX_UNCERTAIN_ERROR_CHARS);

  const sanitized: UncertainContinuationAttempt = {
    idempotencyKey,
    mode,
    targetBackend,
    status,
    error,
    createdAtIso,
  };
  if (agentId) sanitized.agentId = agentId;
  if (cuemeshSessionId) sanitized.cuemeshSessionId = cuemeshSessionId;
  if (runId) sanitized.runId = runId;
  return sanitized;
}

export function loadUncertainContinuations(): Record<string, UncertainContinuationAttempt> {
  const storage = readStorage();
  if (!storage) return {};
  try {
    const rawText = storage.getItem(UNCERTAIN_CONTINUATIONS_STORAGE_KEY);
    if (!rawText) return {};
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, UncertainContinuationAttempt> = {};
    let needsRewrite = false;
    for (const [sessionId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (entry && typeof entry === 'object' && 'prompt' in entry) {
        needsRewrite = true;
      }
      const clean = sanitizeUncertainContinuation(entry, { downgradeRecovering: true });
      if (clean && sessionId.trim()) {
        out[sessionId] = clean;
      } else {
        needsRewrite = true;
      }
    }
    if (needsRewrite) {
      saveUncertainContinuations(out);
    }
    return out;
  } catch {
    return {};
  }
}

function saveUncertainContinuations(
  map: Record<string, UncertainContinuationAttempt | undefined>,
): void {
  const storage = readStorage();
  if (!storage) return;
  try {
    const clean: Record<string, UncertainContinuationAttempt> = {};
    for (const [sessionId, entry] of Object.entries(map)) {
      const sanitized = sanitizeUncertainContinuation(entry);
      if (sanitized && sessionId.trim()) {
        clean[sessionId] = sanitized;
      }
    }
    if (Object.keys(clean).length === 0) {
      storage.removeItem(UNCERTAIN_CONTINUATIONS_STORAGE_KEY);
    } else {
      storage.setItem(UNCERTAIN_CONTINUATIONS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function resolveExternalRefDraftKey(threadId?: string | null): string {
  const clean = threadId?.trim();
  return clean || DEFAULT_EXTERNAL_REF_DRAFT_KEY;
}

/**
 * Follow draft-key aliases so refs survive a draft being materialized into a
 * real session. An alias redirects both reads and (more importantly) late
 * digest/error writes that captured the old draft key while in flight.
 */
function effectiveRefKey(key: string, aliases: Record<string, string>): string {
  let current = key;
  const seen = new Set<string>();
  while (aliases[current] && !seen.has(current)) {
    seen.add(current);
    current = aliases[current];
  }
  return current;
}

interface ExternalSessionsState {
  providers: ExternalProviderDescriptor[];
  sessions: LiveExternalSessionSummary[];
  counts: Record<string, number>;
  loading: boolean;
  sourceFilter: TimelineSourceFilter;
  activeSession: LiveExternalSessionSummary | null;
  activeMessages: LiveExternalMessage[];
  detailLoading: boolean;
  detailLoaded: boolean;
  detailRefreshing: boolean;
  detailError: string | null;
  localContinuations: Record<string, LocalContinuationTurn[]>;
  uncertainContinuationsBySession: Record<string, UncertainContinuationAttempt | undefined>;
  customSpaces: Record<string, { spaceName: string; projectDir: string; gitBranch?: string }>;
  pendingExternalRefsByDraft: Record<string, PendingExternalSessionRef[]>;
  draftKeyAliases: Record<string, string>;

  refreshProviders: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  setSourceFilter: (filter: TimelineSourceFilter) => void;
  openExternalSession: (session: LiveExternalSessionSummary) => Promise<void>;
  refreshActiveSession: () => Promise<void>;
  closeExternalSession: () => void;
  appendLocalContinuation: (sessionId: string, turn: LocalContinuationTurn) => void;
  updateLocalContinuation: (
    sessionId: string,
    turnId: string,
    updater: (turn: LocalContinuationTurn) => LocalContinuationTurn,
  ) => void;
  setUncertainContinuation: (
    sessionId: string,
    attempt: UncertainContinuationAttempt | undefined,
  ) => void;
  updateSessionSpace: (
    sessionId: string,
    patch: { spaceName: string; projectDir: string; gitBranch?: string },
  ) => void;
  getExternalRefsForDraft: (draftKey?: string | null) => PendingExternalSessionRef[];
  migrateExternalRefDraftKey: (fromDraftKey?: string | null, toDraftKey?: string | null) => void;
  attachExternalRef: (session: LiveExternalSessionSummary, draftKey?: string | null) => Promise<void>;
  retryExternalRef: (key: string, draftKey?: string | null) => Promise<void>;
  removeExternalRef: (key: string, draftKey?: string | null) => void;
  restoreExternalRefs: (refs: PendingExternalSessionRef[], draftKey?: string | null) => void;
  clearExternalRefs: (draftKey?: string | null) => void;
}

// Monotonic request generation token rejecting superseded open/refresh/error writes.
let detailRequestToken = 0;
// Monotonic attachment request token preventing stale digest completions from clobbering re-attachments.
let nextExternalRefRequestId = 0;

export const useExternalSessionsStore = create<ExternalSessionsState>((set, get) => ({
  providers: [],
  sessions: [],
  counts: {},
  loading: false,
  sourceFilter: 'all',
  activeSession: null,
  activeMessages: [],
  detailLoading: false,
  detailLoaded: false,
  detailRefreshing: false,
  detailError: null,
  localContinuations: {},
  uncertainContinuationsBySession: loadUncertainContinuations(),
  customSpaces: {},
  pendingExternalRefsByDraft: {},
  draftKeyAliases: {},

  refreshProviders: async () => {
    try {
      const list = await fetchExternalProviders();
      set({ providers: list });
    } catch {
      // Keep previous providers list
    }
  },

  refreshSessions: async () => {
    set({ loading: true });
    try {
      const [resp, providers] = await Promise.all([
        fetchLiveExternalSessions(96),
        get().providers.length > 0 ? Promise.resolve(get().providers) : fetchExternalProviders(),
      ]);
      set({
        sessions: resp.sessions ?? [],
        counts: resp.counts ?? {},
        providers,
        loading: false,
      });
    } catch {
      set({ loading: false });
    }
  },

  setSourceFilter: (sourceFilter) => set({ sourceFilter }),

  openExternalSession: async (session) => {
    const reqToken = ++detailRequestToken;
    set({
      activeSession: session,
      activeMessages: [],
      detailLoading: true,
      detailLoaded: false,
      detailRefreshing: false,
      detailError: null,
    });
    try {
      const detail = await fetchLiveExternalSessionDetail({
        source: session.source,
        externalId: session.external_id,
        filePath: session.file_path,
      });
      if (detailRequestToken !== reqToken) return;
      set({
        activeSession: detail.session,
        activeMessages: detail.messages ?? [],
        detailLoading: false,
        detailLoaded: true,
        detailRefreshing: false,
        detailError: null,
      });
    } catch (err) {
      if (detailRequestToken !== reqToken) return;
      set({
        activeMessages: [],
        detailLoading: false,
        detailLoaded: false,
        detailRefreshing: false,
        detailError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  refreshActiveSession: async () => {
    const cur = get().activeSession;
    // Single-flight guard: do not let a periodic poll cancel an already in-flight detail read.
    if (!cur || get().detailLoading || get().detailRefreshing) return;
    const reqToken = ++detailRequestToken;
    set({ detailRefreshing: true });
    try {
      const detail = await fetchLiveExternalSessionDetail({
        source: cur.source,
        externalId: cur.external_id,
        filePath: cur.file_path,
      });
      if (detailRequestToken !== reqToken || get().activeSession?.id !== cur.id) {
        return;
      }
      set({
        activeSession: detail.session,
        activeMessages: detail.messages ?? [],
        detailLoaded: true,
        detailRefreshing: false,
        detailError: null,
      });
    } catch {
      if (detailRequestToken !== reqToken) return;
      set({ detailRefreshing: false });
    }
  },

  closeExternalSession: () => {
    detailRequestToken += 1;
    set({
      activeSession: null,
      activeMessages: [],
      detailLoading: false,
      detailLoaded: false,
      detailRefreshing: false,
      detailError: null,
    });
  },

  appendLocalContinuation: (sessionId, turn) =>
    set((state) => ({
      localContinuations: {
        ...state.localContinuations,
        [sessionId]: [...(state.localContinuations[sessionId] ?? []), turn],
      },
    })),

  updateLocalContinuation: (sessionId, turnId, updater) =>
    set((state) => {
      const list = state.localContinuations[sessionId];
      if (!list?.length) return state;
      return {
        localContinuations: {
          ...state.localContinuations,
          [sessionId]: list.map((turn) => (turn.id === turnId ? updater(turn) : turn)),
        },
      };
    }),

  setUncertainContinuation: (sessionId, attempt) =>
    set((state) => {
      const next = { ...state.uncertainContinuationsBySession };
      const clean = attempt ? sanitizeUncertainContinuation(attempt) : null;
      if (clean) next[sessionId] = clean;
      else delete next[sessionId];
      saveUncertainContinuations(next);
      return { uncertainContinuationsBySession: next };
    }),

  updateSessionSpace: (sessionId, patch) =>
    set((state) => ({
      customSpaces: {
        ...state.customSpaces,
        [sessionId]: patch,
      },
    })),

  getExternalRefsForDraft: (draftKey) => {
    const scopeKey = effectiveRefKey(
      resolveExternalRefDraftKey(draftKey),
      get().draftKeyAliases,
    );
    return get().pendingExternalRefsByDraft[scopeKey] ?? [];
  },

  migrateExternalRefDraftKey: (fromDraftKey, toDraftKey) => {
    const from = resolveExternalRefDraftKey(fromDraftKey);
    const to = resolveExternalRefDraftKey(toDraftKey);
    if (from === to) return;
    set((s) => {
      const originalAliases = s.draftKeyAliases;
      const target = effectiveRefKey(to, originalAliases);
      if (from === target) return s;
      const aliases = { ...originalAliases };
      // Redirect any alias that resolves to the old draft so late in-flight
      // digest/error writes follow the migration to the real session key.
      for (const key of Object.keys(aliases)) {
        if (effectiveRefKey(key, originalAliases) === from) aliases[key] = target;
      }
      aliases[from] = target;
      const refs = s.pendingExternalRefsByDraft[from] ?? [];
      const nextMap = { ...s.pendingExternalRefsByDraft };
      if (refs.length) {
        const existing = nextMap[target] ?? [];
        const existingKeys = new Set(existing.map((r) => r.key));
        nextMap[target] = [...existing, ...refs.filter((r) => !existingKeys.has(r.key))];
      }
      delete nextMap[from];
      return { pendingExternalRefsByDraft: nextMap, draftKeyAliases: aliases };
    });
  },

  attachExternalRef: async (session, draftKey) => {
    const scopeKey = effectiveRefKey(
      resolveExternalRefDraftKey(draftKey),
      get().draftKeyAliases,
    );
    const key = `${normalizeExternalSourceId(session.source)}:${session.external_id}`;
    const existingList = get().pendingExternalRefsByDraft[scopeKey] ?? [];
    const existing = existingList.find((r) => r.key === key);
    if (existing && !existing.failed) return;

    const requestId = ++nextExternalRefRequestId;
    const placeholder: PendingExternalSessionRef = {
      key,
      requestId,
      source: session.source,
      iconId: session.icon_id || 'Codex',
      externalId: session.external_id,
      title: session.title,
      spaceName: session.space_name,
      gitBranch: session.git_branch,
      summary: session.preview || session.title,
      promptContext: `[跨端会话 · ${session.source}: ${session.title}]`,
      estimatedTokens: 60,
      loading: true,
      failed: false,
      error: undefined,
      sourceSession: session,
    };

    set((s) => {
      const curList = s.pendingExternalRefsByDraft[scopeKey] ?? [];
      const nextList = existing
        ? curList.map((r) => (r.key === key ? placeholder : r))
        : [...curList, placeholder];
      return {
        pendingExternalRefsByDraft: {
          ...s.pendingExternalRefsByDraft,
          [scopeKey]: nextList,
        },
      };
    });

    // Resolve the alias again at write time: the draft may have been
    // materialized into a real session while the digest was in flight.
    const applyDigestResult = (patch: (ref: PendingExternalSessionRef) => PendingExternalSessionRef) => {
      set((s) => {
        const writeKey = effectiveRefKey(scopeKey, s.draftKeyAliases);
        const curList = s.pendingExternalRefsByDraft[writeKey];
        if (!curList) return s;
        return {
          pendingExternalRefsByDraft: {
            ...s.pendingExternalRefsByDraft,
            [writeKey]: curList.map((r) =>
              r.key === key && r.requestId === requestId ? patch(r) : r,
            ),
          },
        };
      });
    };

    try {
      const digest = await fetchExternalSessionDigest(session, 4200);
      applyDigestResult((r) => ({
        ...r,
        summary: digest.summary,
        promptContext: digest.prompt_context,
        estimatedTokens: digest.estimated_tokens,
        loading: false,
        failed: false,
        error: undefined,
      }));
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      applyDigestResult((r) => ({ ...r, loading: false, failed: true, error: errMsg }));
    }
  },

  retryExternalRef: async (key, draftKey) => {
    const scopeKey = effectiveRefKey(
      resolveExternalRefDraftKey(draftKey),
      get().draftKeyAliases,
    );
    const existing = (get().pendingExternalRefsByDraft[scopeKey] ?? []).find((r) => r.key === key);
    if (!existing?.sourceSession) return;
    await get().attachExternalRef(existing.sourceSession, scopeKey);
  },

  removeExternalRef: (key, draftKey) => {
    const scopeKey = effectiveRefKey(
      resolveExternalRefDraftKey(draftKey),
      get().draftKeyAliases,
    );
    set((s) => {
      const curList = s.pendingExternalRefsByDraft[scopeKey];
      if (!curList) return s;
      const nextList = curList.filter((r) => r.key !== key);
      const nextMap = { ...s.pendingExternalRefsByDraft };
      if (nextList.length > 0) nextMap[scopeKey] = nextList;
      else delete nextMap[scopeKey];
      return { pendingExternalRefsByDraft: nextMap };
    });
  },

  restoreExternalRefs: (refs, draftKey) => {
    if (!refs.length) return;
    const scopeKey = effectiveRefKey(
      resolveExternalRefDraftKey(draftKey),
      get().draftKeyAliases,
    );
    set((s) => {
      const existing = s.pendingExternalRefsByDraft[scopeKey] ?? [];
      const existingKeys = new Set(existing.map((r) => r.key));
      const merged = [...refs.filter((r) => !existingKeys.has(r.key)), ...existing];
      return {
        pendingExternalRefsByDraft: {
          ...s.pendingExternalRefsByDraft,
          [scopeKey]: merged,
        },
      };
    });
  },

  clearExternalRefs: (draftKey) => {
    const scopeKey = effectiveRefKey(
      resolveExternalRefDraftKey(draftKey),
      get().draftKeyAliases,
    );
    set((s) => {
      if (!(scopeKey in s.pendingExternalRefsByDraft)) return s;
      const nextMap = { ...s.pendingExternalRefsByDraft };
      delete nextMap[scopeKey];
      return { pendingExternalRefsByDraft: nextMap };
    });
  },
}));
