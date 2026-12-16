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

interface ExternalSessionsState {
  providers: ExternalProviderDescriptor[];
  sessions: LiveExternalSessionSummary[];
  counts: Record<string, number>;
  loading: boolean;
  sourceFilter: TimelineSourceFilter;
  activeSession: LiveExternalSessionSummary | null;
  activeMessages: LiveExternalMessage[];
  detailLoading: boolean;
  localContinuations: Record<string, LocalContinuationTurn[]>;
  customSpaces: Record<string, { spaceName: string; projectDir: string; gitBranch?: string }>;
  pendingExternalRefs: PendingExternalSessionRef[];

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
  attachExternalRef: (session: LiveExternalSessionSummary) => Promise<void>;
  removeExternalRef: (key: string) => void;
  clearExternalRefs: () => void;
}

export const useExternalSessionsStore = create<ExternalSessionsState>((set, get) => ({
  providers: [],
  sessions: [],
  counts: {},
  loading: false,
  sourceFilter: 'all',
  activeSession: null,
  activeMessages: [],
  detailLoading: false,
  localContinuations: {},
  customSpaces: {},
  pendingExternalRefs: [],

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
    set({ activeSession: session, detailLoading: true });
    try {
      const detail = await fetchLiveExternalSessionDetail({
        source: session.source,
        externalId: session.external_id,
        filePath: session.file_path,
      });
      set({
        activeSession: detail.session,
        activeMessages: detail.messages ?? [],
        detailLoading: false,
      });
    } catch {
      set({ detailLoading: false });
    }
  },

  refreshActiveSession: async () => {
    const cur = get().activeSession;
    if (!cur) return;
    try {
      const detail = await fetchLiveExternalSessionDetail({
        source: cur.source,
        externalId: cur.external_id,
        filePath: cur.file_path,
      });
      if (get().activeSession?.id === cur.id) {
        set({
          activeSession: detail.session,
          activeMessages: detail.messages ?? [],
        });
      }
    } catch {
      // Ignore transient polling errors
    }
  },

  closeExternalSession: () =>
    set({ activeSession: null, activeMessages: [], detailLoading: false }),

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

  attachExternalRef: async (session) => {
    const key = `${normalizeExternalSourceId(session.source)}:${session.external_id}`;
    if (get().pendingExternalRefs.some((r) => r.key === key)) return;
    const placeholder: PendingExternalSessionRef = {
      key,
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
    };
    set((s) => ({ pendingExternalRefs: [...s.pendingExternalRefs, placeholder] }));
    try {
      const digest = await fetchExternalSessionDigest(session, 4200);
      set((s) => ({
        pendingExternalRefs: s.pendingExternalRefs.map((r) =>
          r.key === key
            ? {
                ...r,
                summary: digest.summary,
                promptContext: digest.prompt_context,
                estimatedTokens: digest.estimated_tokens,
                loading: false,
              }
            : r,
        ),
      }));
    } catch {
      set((s) => ({
        pendingExternalRefs: s.pendingExternalRefs.map((r) =>
          r.key === key ? { ...r, loading: false } : r,
        ),
      }));
    }
  },

  removeExternalRef: (key) =>
    set((s) => ({
      pendingExternalRefs: s.pendingExternalRefs.filter((r) => r.key !== key),
    })),

  clearExternalRefs: () => set({ pendingExternalRefs: [] }),
}));
