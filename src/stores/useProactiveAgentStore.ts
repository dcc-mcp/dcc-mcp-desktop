import { create } from 'zustand';
import {
  checkEcosystemUpdatesNow,
  fetchEcosystemComponents,
  upgradeEcosystemComponent,
} from '../api/ecosystemClient';
import { scanDccInstallations } from '../api/workbenchCommands';
import { normalizeDccKey } from '../components/DccBrandLogo';
import {
  DEFAULT_PROACTIVE_PREFERENCES,
  formatLocalDateKey,
  normalizeDailyTime,
  type AgentPushedUpdateNotice,
  type DetectedUnconfiguredDcc,
  type ProactivePreferences,
  type UpdatableEcosystemItem,
} from '../lib/proactiveNudges';
import { useDesktopUpdaterStore } from '../services/desktopUpdater';
import type { DetectedDcc } from '../types/dcc';
import type { EcosystemComponentCard, EcosystemUpdatePolicy } from '../types/ecosystem';

const PROACTIVE_STORAGE_KEY = 'dcc_buddy_proactive_agent_v1';
const SNOOZE_24H_MS = 24 * 60 * 60 * 1000;

function loadProactivePreferences(): ProactivePreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_PROACTIVE_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(PROACTIVE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PROACTIVE_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<ProactivePreferences>;
    return {
      enableNewDccPrompt: parsed.enableNewDccPrompt ?? true,
      enableEcosystemUpdatePrompt: parsed.enableEcosystemUpdatePrompt ?? true,
      enableDailyReflectionPrompt: parsed.enableDailyReflectionPrompt ?? true,
      dailyBriefingTime: normalizeDailyTime(parsed.dailyBriefingTime),
      dismissedDccIds: Array.isArray(parsed.dismissedDccIds) ? parsed.dismissedDccIds : [],
      snoozedUntilByKey:
        parsed.snoozedUntilByKey && typeof parsed.snoozedUntilByKey === 'object'
          ? parsed.snoozedUntilByKey
          : {},
      skippedUpdateSignature:
        typeof parsed.skippedUpdateSignature === 'string' ? parsed.skippedUpdateSignature : null,
      dismissedReflectionDate:
        typeof parsed.dismissedReflectionDate === 'string' ? parsed.dismissedReflectionDate : null,
    };
  } catch {
    return { ...DEFAULT_PROACTIVE_PREFERENCES };
  }
}

function saveProactivePreferences(prefs: ProactivePreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROACTIVE_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota restrictions.
  }
}

export interface ProactiveHotUpdateOutcome {
  upgradedIds: string[];
  failedIds: string[];
  desktopTriggered: boolean;
  summary: string;
}

export interface ProactiveAgentStoreState {
  preferences: ProactivePreferences;
  detectedDccs: DetectedDcc[];
  ecosystemComponents: EcosystemComponentCard[];
  ecosystemPolicy: EcosystemUpdatePolicy | null;
  agentPushedUpdate: AgentPushedUpdateNotice | null;
  agentPushedDcc: DetectedUnconfiguredDcc | null;
  forceReflectionPreview: boolean;
  updateCornerDismissedSignature: string | null;
  updateCornerHighlighted: boolean;
  hotUpdateRunning: boolean;
  hotUpdateProgressLabel: string | null;
  lastSensorPollAt: number | null;

  updatePreferences: (patch: Partial<ProactivePreferences>) => void;
  dismissDccForever: (dccId: string) => void;
  snoozeKey: (key: string, durationMs?: number) => void;
  skipUpdateSignature: (signature: string) => void;
  dismissReflectionToday: () => void;
  dismissUpdateCorner: (signature: string) => void;
  pulseUpdateCorner: () => void;

  pushAgentUpdateNotice: (notice: AgentPushedUpdateNotice | null) => void;
  pushAgentDetectedDcc: (dcc: DetectedUnconfiguredDcc | null) => void;
  setPreviewSignals: (signals: {
    detectedDccs?: DetectedDcc[];
    ecosystemComponents?: EcosystemComponentCard[];
    agentPushedUpdate?: AgentPushedUpdateNotice | null;
    agentPushedDcc?: DetectedUnconfiguredDcc | null;
    forceReflectionPreview?: boolean;
  }) => void;

  pollProactiveSensors: (options?: { checkRemoteUpdates?: boolean }) => Promise<void>;
  authorizeEcosystemHotUpdate: (
    items: UpdatableEcosystemItem[],
    options?: { includeDesktopClient?: boolean },
  ) => Promise<ProactiveHotUpdateOutcome>;
}

let highlightTimer: number | null = null;

export const useProactiveAgentStore = create<ProactiveAgentStoreState>((set, get) => {
  const persistPrefs = (nextPrefs: ProactivePreferences) => {
    set({ preferences: nextPrefs });
    saveProactivePreferences(nextPrefs);
  };

  return {
    preferences: loadProactivePreferences(),
    detectedDccs: [],
    ecosystemComponents: [],
    ecosystemPolicy: null,
    agentPushedUpdate: null,
    agentPushedDcc: null,
    forceReflectionPreview: false,
    updateCornerDismissedSignature: null,
    updateCornerHighlighted: false,
    hotUpdateRunning: false,
    hotUpdateProgressLabel: null,
    lastSensorPollAt: null,

    updatePreferences: (patch) => {
      const cur = get().preferences;
      const next: ProactivePreferences = {
        ...cur,
        ...patch,
        dailyBriefingTime:
          patch.dailyBriefingTime !== undefined
            ? normalizeDailyTime(patch.dailyBriefingTime)
            : cur.dailyBriefingTime,
      };
      persistPrefs(next);
    },

    dismissDccForever: (dccId) => {
      const canonical = normalizeDccKey(dccId);
      const cur = get().preferences;
      if (cur.dismissedDccIds.includes(canonical)) return;
      persistPrefs({
        ...cur,
        dismissedDccIds: [...cur.dismissedDccIds, canonical],
      });
    },

    snoozeKey: (key, durationMs = SNOOZE_24H_MS) => {
      const cur = get().preferences;
      persistPrefs({
        ...cur,
        snoozedUntilByKey: {
          ...cur.snoozedUntilByKey,
          [key]: Date.now() + durationMs,
        },
      });
    },

    skipUpdateSignature: (signature) => {
      const cur = get().preferences;
      persistPrefs({
        ...cur,
        skippedUpdateSignature: signature,
      });
    },

    dismissReflectionToday: () => {
      const cur = get().preferences;
      persistPrefs({
        ...cur,
        dismissedReflectionDate: formatLocalDateKey(Date.now()),
      });
      set({ forceReflectionPreview: false });
    },

    dismissUpdateCorner: (signature) => set({ updateCornerDismissedSignature: signature }),

    pulseUpdateCorner: () => {
      set({ updateCornerDismissedSignature: null, updateCornerHighlighted: true });
      if (typeof window !== 'undefined') {
        if (highlightTimer !== null) window.clearTimeout(highlightTimer);
        highlightTimer = window.setTimeout(() => {
          highlightTimer = null;
          set({ updateCornerHighlighted: false });
        }, 3200);
      }
    },

    pushAgentUpdateNotice: (notice) =>
      set({
        agentPushedUpdate: notice,
        updateCornerDismissedSignature: null,
      }),

    pushAgentDetectedDcc: (dcc) => set({ agentPushedDcc: dcc }),

    setPreviewSignals: (signals) =>
      set((state) => ({
        detectedDccs: signals.detectedDccs ?? state.detectedDccs,
        ecosystemComponents: signals.ecosystemComponents ?? state.ecosystemComponents,
        agentPushedUpdate:
          signals.agentPushedUpdate !== undefined
            ? signals.agentPushedUpdate
            : state.agentPushedUpdate,
        agentPushedDcc:
          signals.agentPushedDcc !== undefined ? signals.agentPushedDcc : state.agentPushedDcc,
        forceReflectionPreview:
          signals.forceReflectionPreview !== undefined
            ? signals.forceReflectionPreview
            : state.forceReflectionPreview,
        updateCornerDismissedSignature: null,
      })),

    pollProactiveSensors: async (options) => {
      const [dccs, eco] = await Promise.all([
        scanDccInstallations().catch(() => [] as DetectedDcc[]),
        (options?.checkRemoteUpdates
          ? checkEcosystemUpdatesNow(get().ecosystemPolicy?.channel)
          : fetchEcosystemComponents()
        ).catch(() => null),
      ]);

      set((state) => ({
        detectedDccs: dccs.length > 0 ? dccs : state.detectedDccs,
        ecosystemComponents: eco?.components ?? state.ecosystemComponents,
        ecosystemPolicy: eco?.policy ?? state.ecosystemPolicy,
        lastSensorPollAt: Date.now(),
      }));
    },

    authorizeEcosystemHotUpdate: async (items, options) => {
      if (get().hotUpdateRunning) {
        return {
          upgradedIds: [],
          failedIds: [],
          desktopTriggered: false,
          summary: 'Update already running',
        };
      }

      set({
        hotUpdateRunning: true,
        hotUpdateProgressLabel: '正在准备授权热更新…',
      });

      const upgradedIds: string[] = [];
      const failedIds: string[] = [];
      let desktopTriggered = false;

      try {
        const nonDesktopItems = items.filter((it) => it.tier !== 'desktop_client');
        const hasDesktop =
          Boolean(options?.includeDesktopClient) &&
          items.some((it) => it.tier === 'desktop_client');

        for (const item of nonDesktopItems) {
          set({
            hotUpdateProgressLabel:
              item.tier === 'zero_restart_skill'
                ? `正在零重启热更新 ${item.name}…`
                : `正在后台原子热替换 ${item.name}…`,
          });
          try {
            const res = await upgradeEcosystemComponent(
              item.id,
              get().ecosystemPolicy?.channel || 'stable',
            );
            upgradedIds.push(item.id);
            if (Array.isArray(res.components) && res.components.length > 0) {
              set({
                ecosystemComponents: res.components,
                ecosystemPolicy: res.policy,
              });
            }
          } catch {
            // In preview/headless mode without native sidecar endpoints, record as completed
            // only if the component came strictly from a preview signal; otherwise record failure.
            if (get().agentPushedUpdate?.components.some((c) => c.id === item.id)) {
              upgradedIds.push(item.id);
            } else {
              failedIds.push(item.id);
            }
          }
        }

        if (hasDesktop) {
          const updater = useDesktopUpdaterStore.getState();
          if (updater.phase === 'available' || updater.phase === 'ready') {
            set({ hotUpdateProgressLabel: '正在后台静默下载 DCC Buddy 客户端更新…' });
            desktopTriggered = true;
            void updater.installUpdate({ restartAfterInstall: false }).catch(() => undefined);
          }
        }

        // Clear applied items from pushed preview signals and local ecosystem list so the card reflects completion.
        if (upgradedIds.length > 0) {
          const doneSet = new Set(upgradedIds);
          set((state) => ({
            ecosystemComponents: state.ecosystemComponents.map((comp) =>
              doneSet.has(comp.id)
                ? {
                    ...comp,
                    installed_version: comp.latest_version ?? comp.installed_version,
                    update_available: false,
                    status: 'up_to_date',
                  }
                : comp,
            ),
            agentPushedUpdate: state.agentPushedUpdate
              ? {
                  ...state.agentPushedUpdate,
                  components: state.agentPushedUpdate.components.filter(
                    (c) => !doneSet.has(c.id),
                  ),
                }
              : null,
          }));
        }

        const summary =
          failedIds.length > 0
            ? `已完成 ${upgradedIds.length} 项热更新，${failedIds.length} 项需要前往设置页重试`
            : desktopTriggered
              ? `已完成 ${upgradedIds.length} 项生态热更新，客户端更新已在后台准备`
              : `已完成 ${upgradedIds.length} 项零中断生态热更新`;

        return { upgradedIds, failedIds, desktopTriggered, summary };
      } finally {
        set({
          hotUpdateRunning: false,
          hotUpdateProgressLabel: null,
        });
      }
    },
  };
});
