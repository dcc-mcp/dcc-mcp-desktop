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
  desktopRequiresRestartConfirm: boolean;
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
              ? { ...signals.agentPushedUpdate, previewSimulated: true }
              : null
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
          desktopRequiresRestartConfirm: false,
          summary: 'Update already running',
        };
      }

      set({
        hotUpdateRunning: true,
        hotUpdateProgressLabel: '正在准备授权热更新…',
      });

      const upgradedIds: string[] = [];
      const failedIds: string[] = [];
      const desktopTriggered = false;
      let desktopRequiresRestartConfirm = false;

      try {
        const nonDesktopItems = items.filter((it) => it.tier !== 'desktop_client');
        const hasDesktop =
          Boolean(options?.includeDesktopClient) &&
          items.some((it) => it.tier === 'desktop_client');
        const previewNotice = get().agentPushedUpdate;
        const isSimulatedPreview = Boolean(previewNotice?.previewSimulated);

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
            if (Array.isArray(res.components) && res.components.length > 0) {
              set({
                ecosystemComponents: res.components,
                ecosystemPolicy: res.policy,
              });
            }
            if (res.upgraded === false) {
              failedIds.push(item.id);
            } else {
              upgradedIds.push(item.id);
            }
          } catch {
            // Only simulate completion in an explicitly flagged local preview harness;
            // real agent-pushed update failures must always remain recorded in failedIds.
            if (isSimulatedPreview && previewNotice?.components.some((c) => c.id === item.id)) {
              upgradedIds.push(item.id);
            } else {
              failedIds.push(item.id);
            }
          }
        }

        // Desktop client self-installation shuts down managed subsystems and active agent sessions
        // in `src-tauri/src/app_updater.rs`. Never run it silently as a non-disruptive hot-update;
        // instead pulse the Update Corner and open explicit restart confirmation when desktop-only.
        if (hasDesktop) {
          desktopRequiresRestartConfirm = true;
          get().pulseUpdateCorner();
          const updater = useDesktopUpdaterStore.getState();
          if (
            nonDesktopItems.length === 0 &&
            (updater.phase === 'available' || updater.phase === 'ready')
          ) {
            updater.openUpdateModal();
          }
        }

        // Clear confirmed upgraded items from local ecosystem state and pushed notice.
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
            ? `已完成 ${upgradedIds.length} 项热更新，${failedIds.length} 项更新未完成，请前往设置页查看`
            : desktopRequiresRestartConfirm
              ? nonDesktopItems.length > 0
                ? `已完成 ${upgradedIds.length} 项零中断生态热更新；DCC Buddy 客户端更新需要重启生效，请在左下角更新卡片确认安装`
                : 'DCC Buddy 客户端更新需要重启并结束当前会话，请在弹窗或左下角更新卡片确认安装'
              : `已完成 ${upgradedIds.length} 项零中断生态热更新`;

        return {
          upgradedIds,
          failedIds,
          desktopTriggered,
          desktopRequiresRestartConfirm,
          summary,
        };
      } finally {
        set({
          hotUpdateRunning: false,
          hotUpdateProgressLabel: null,
        });
      }
    },
  };
});
