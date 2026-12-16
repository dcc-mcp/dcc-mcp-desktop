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
  LiveExternalMessage,
  LiveExternalSessionSummary,
  LiveExternalSource,
  PendingExternalSessionRef,
} from '../types/externalSessions';

export type TimelineSourceFilter = 'all' | LiveExternalSource;

export interface LocalContinuationTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  mode: 'resume' | 'fork';
  targetBackend: string;
}

export const DEFAULT_EXTERNAL_REF_DRAFT_KEY = '__new__';

export function resolveExternalRefDraftKey(threadId?: string | null): string {
  const clean = threadId?.trim();
  return clean || DEFAULT_EXTERNAL_REF_DRAFT_KEY;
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
  customSpaces: Record<string, { spaceName: string; projectDir: string; gitBranch?: string }>;
  pendingExternalRefsByDraft: Record<string, PendingExternalSessionRef[]>;

  refreshProviders: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  setSourceFilter: (filter: TimelineSourceFilter) => void;
  openExternalSession: (session: LiveExternalSessionSummary) => Promise<void>;
  refreshActiveSession: () => Promise<void>;
  closeExternalSession: () => void;
  appendLocalContinuation: (sessionId: string, turn: LocalContinuationTurn) => void;
  updateSessionSpace: (
    sessionId: string,
    patch: { spaceName: string; projectDir: string; gitBranch?: string },
  ) => void;
  getExternalRefsForDraft: (draftKey?: string | null) => PendingExternalSessionRef[];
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
  customSpaces: {},
  pendingExternalRefsByDraft: {},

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
        fetchLiveExternalSessions(48),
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

  updateSessionSpace: (sessionId, patch) =>
    set((state) => ({
      customSpaces: {
        ...state.customSpaces,
        [sessionId]: patch,
      },
    })),

  getExternalRefsForDraft: (draftKey) => {
    const scopeKey = resolveExternalRefDraftKey(draftKey);
    return get().pendingExternalRefsByDraft[scopeKey] ?? [];
  },

  attachExternalRef: async (session, draftKey) => {
    const scopeKey = resolveExternalRefDraftKey(draftKey);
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

    try {
      const digest = await fetchExternalSessionDigest(session, 4200);
      set((s) => {
        const curList = s.pendingExternalRefsByDraft[scopeKey];
        if (!curList) return s;
        return {
          pendingExternalRefsByDraft: {
            ...s.pendingExternalRefsByDraft,
            [scopeKey]: curList.map((r) =>
              r.key === key && r.requestId === requestId
                ? {
                    ...r,
                    summary: digest.summary,
                    promptContext: digest.prompt_context,
                    estimatedTokens: digest.estimated_tokens,
                    loading: false,
                    failed: false,
                    error: undefined,
                  }
                : r,
            ),
          },
        };
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      set((s) => {
        const curList = s.pendingExternalRefsByDraft[scopeKey];
        if (!curList) return s;
        return {
          pendingExternalRefsByDraft: {
            ...s.pendingExternalRefsByDraft,
            [scopeKey]: curList.map((r) =>
              r.key === key && r.requestId === requestId
                ? {
                    ...r,
                    loading: false,
                    failed: true,
                    error: errMsg,
                  }
                : r,
            ),
          },
        };
      });
    }
  },

  retryExternalRef: async (key, draftKey) => {
    const scopeKey = resolveExternalRefDraftKey(draftKey);
    const existing = (get().pendingExternalRefsByDraft[scopeKey] ?? []).find((r) => r.key === key);
    if (!existing?.sourceSession) return;
    await get().attachExternalRef(existing.sourceSession, scopeKey);
  },

  removeExternalRef: (key, draftKey) => {
    const scopeKey = resolveExternalRefDraftKey(draftKey);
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
    const scopeKey = resolveExternalRefDraftKey(draftKey);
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
    const scopeKey = resolveExternalRefDraftKey(draftKey);
    set((s) => {
      if (!(scopeKey in s.pendingExternalRefsByDraft)) return s;
      const nextMap = { ...s.pendingExternalRefsByDraft };
      delete nextMap[scopeKey];
      return { pendingExternalRefsByDraft: nextMap };
    });
  },
}));
