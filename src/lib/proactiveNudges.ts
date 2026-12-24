import { DCC_ECOSYSTEM_CATALOG, normalizeDccKey } from '../components/DccBrandLogo';
import { isProactiveTurn } from './autonomy';
import {
  isNewerSemver,
  normalizeEcosystemComponentId,
  normalizeSemver,
  resolveHotUpdateTier,
} from '../api/ecosystemClient';
import type { DetectedDcc } from '../types/dcc';
import type { EcosystemComponentCard, EcosystemHotUpdateTier } from '../types/ecosystem';
import type {
  BuddyInstance,
  RunningDccWindow,
  StudioAutomationJob,
  WorkbenchThread,
} from '../types/workbench';

export interface ProactivePreferences {
  enableNewDccPrompt: boolean;
  enableEcosystemUpdatePrompt: boolean;
  enableDailyReflectionPrompt: boolean;
  dailyBriefingTime: string;
  dismissedDccIds: string[];
  snoozedUntilByKey: Record<string, number>;
  skippedUpdateSignature: string | null;
  dismissedReflectionDate: string | null;
}

export const DEFAULT_PROACTIVE_PREFERENCES: ProactivePreferences = {
  enableNewDccPrompt: true,
  enableEcosystemUpdatePrompt: true,
  enableDailyReflectionPrompt: true,
  dailyBriefingTime: '09:00',
  dismissedDccIds: [],
  snoozedUntilByKey: {},
  skippedUpdateSignature: null,
  dismissedReflectionDate: null,
};

export interface DetectedUnconfiguredDcc {
  dccId: string;
  displayName: string;
  version: string | null;
  executablePath: string | null;
  source: 'installed_scan' | 'running_window' | 'agent_push';
}

export interface UpdatableEcosystemItem {
  id: string;
  name: string;
  currentVersion: string | null;
  latestVersion: string;
  tier: EcosystemHotUpdateTier;
}

export interface TodayActivitySummary {
  dateKey: string;
  userTurnCount: number;
  activeThreadCount: number;
  topics: string[];
  dccsTouched: string[];
  hasDailyBriefingAutomation: boolean;
}

export interface AgentPushedUpdateNotice {
  components: UpdatableEcosystemItem[];
  summary?: string;
  pushedAt: number;
  /** Strictly set only by local dev/preview harnesses, never by live agent notices. */
  previewSimulated?: boolean;
}

export type ProactiveNudge =
  | {
      id: string;
      kind: 'new_dcc_detected';
      priority: number;
      primaryDcc: DetectedUnconfiguredDcc;
      additionalDccs: DetectedUnconfiguredDcc[];
    }
  | {
      id: string;
      kind: 'ecosystem_hot_update';
      priority: number;
      signature: string;
      items: UpdatableEcosystemItem[];
      hasZeroRestartSkills: boolean;
      hasAtomicSidecars: boolean;
      hasDesktopClientUpdate: boolean;
      desktopVersion: string | null;
      agentSummary?: string;
    }
  | {
      id: string;
      kind: 'daily_reflection_automation';
      priority: number;
      activity: TodayActivitySummary;
      preferredTime: string;
      cronExpr: string;
    };

export interface DesktopUpdaterSnapshot {
  phase: string;
  currentVersion: string;
  availableVersion: string | null;
  skippedVersion: string | null;
}

export interface EvaluateProactiveNudgesInput {
  preferences: ProactivePreferences;
  detectedDccs: DetectedDcc[];
  runningDccWindows: RunningDccWindow[];
  liveInstances: BuddyInstance[];
  ecosystemComponents: EcosystemComponentCard[];
  desktopUpdater: DesktopUpdaterSnapshot;
  agentPushedUpdate?: AgentPushedUpdateNotice | null;
  agentPushedDcc?: DetectedUnconfiguredDcc | null;
  threads: WorkbenchThread[];
  automations: StudioAutomationJob[];
  nowMs?: number;
  forceReflection?: boolean;
}

const KNOWN_DCC_DISPLAY_NAMES: Record<string, string> = Object.fromEntries(
  DCC_ECOSYSTEM_CATALOG.map((item) => [item.id, item.name]),
);

export function resolveFriendlyDccName(dccId: string, fallback?: string | null): string {
  const canonical = normalizeDccKey(dccId);
  if (fallback && fallback.trim().length > 0) return fallback.trim();
  return KNOWN_DCC_DISPLAY_NAMES[canonical] ?? dccId.toUpperCase();
}

export function formatLocalDateKey(nowMs: number): string {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function normalizeDailyTime(raw: string | undefined): string {
  const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(raw ?? '');
  if (!match) return '09:00';
  const hour = Math.max(0, Math.min(23, Number(match[1])));
  const minute = Math.max(0, Math.min(59, Number(match[2])));
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function buildDailyCronFromTime(hhmm: string): string {
  const normalized = normalizeDailyTime(hhmm);
  const [hh, mm] = normalized.split(':');
  return `${Number(mm)} ${Number(hh)} * * *`;
}

export function isSnoozed(snoozedUntilByKey: Record<string, number>, key: string, nowMs: number): boolean {
  const until = snoozedUntilByKey[key];
  return typeof until === 'number' && Number.isFinite(until) && until > nowMs;
}

/**
 * Inspect today's user-driven conversations to power warm, non-intrusive
 * Personal Agent daily reflection and automation suggestions.
 */
export function analyzeTodayActivity(
  threads: WorkbenchThread[],
  automations: StudioAutomationJob[],
  nowMs: number,
): TodayActivitySummary {
  const dateKey = formatLocalDateKey(nowMs);
  let userTurnCount = 0;
  let activeThreadCount = 0;
  const topics: string[] = [];
  const dccSet = new Set<string>();

  for (const thread of threads) {
    if (thread.isDraft) continue;
    const parsedUpdated = thread.updatedAt ? Date.parse(thread.updatedAt) : NaN;
    const updatedToday = Number.isFinite(parsedUpdated)
      ? formatLocalDateKey(parsedUpdated) === dateKey
      : false;
    let threadTurnsToday = 0;

    if (thread.boundDccId) {
      dccSet.add(normalizeDccKey(thread.boundDccId));
    }

    for (const turn of thread.turns) {
      if (turn.kind === 'fresh-start' || isProactiveTurn(turn)) continue;
      const turnText = (turn.userText ?? '').trim();
      if (!turnText) continue;
      if (updatedToday || thread.turns.length > 0) {
        threadTurnsToday += 1;
      }
      for (const ref of turn.dccRefs ?? []) {
        const cleaned = ref.replace(/^dcc-target:/i, '');
        if (cleaned) dccSet.add(normalizeDccKey(cleaned));
      }
    }

    if (threadTurnsToday > 0 && (updatedToday || thread.turns.length >= 2)) {
      userTurnCount += threadTurnsToday;
      activeThreadCount += 1;
      const cleanTitle = (thread.title ?? '').trim();
      if (
        cleanTitle.length > 0 &&
        cleanTitle.length <= 48 &&
        !/^(personal_|session_|thread_)/i.test(cleanTitle) &&
        !topics.includes(cleanTitle)
      ) {
        topics.push(cleanTitle);
      }
    }
  }

  const hasDailyBriefingAutomation = automations.some(
    (job) =>
      job.enabled &&
      (/0\s+\d+\s+\*\s+\*\s+\*/.test(job.scheduleExpr) ||
        /每日|daily|summary|总结|晨报|briefing/i.test(`${job.name} ${job.prompt}`)),
  );

  return {
    dateKey,
    userTurnCount,
    activeThreadCount,
    topics: topics.slice(0, 3),
    dccsTouched: [...dccSet].slice(0, 4),
    hasDailyBriefingAutomation,
  };
}

export function buildDailyReflectionPrompt(activity: TodayActivitySummary, locale: string): string {
  const isZh = locale.toLowerCase().startsWith('zh');
  const isJa = locale.toLowerCase().startsWith('ja');
  const topicText =
    activity.topics.length > 0 ? activity.topics.join(' / ') : isZh ? '今日主要工作对话' : 'today\'s active threads';

  if (isJa) {
    return `今日の会話（${activity.activeThreadCount} 件のスレッド・${activity.userTurnCount} 回のやり取り、テーマ：${topicText}）を整理して、要点・決定事項・明日のフォローアップをまとめ、必要に応じて MEMORY.md へ記録してください。`;
  }
  if (!isZh) {
    return `Please summarize today's conversations (${activity.activeThreadCount} active threads, ${activity.userTurnCount} turns; topics: ${topicText}) into key takeaways, decisions, and next-step follow-ups, and distill durable preferences into MEMORY.md.`;
  }
  return `请帮我整理今天我们聊过的内容（共 ${activity.activeThreadCount} 个活跃主题、${activity.userTurnCount} 轮交互；涉及：${topicText}），输出「今日核心结论 / 待跟进事项」，并将值得长期记住的偏好沉淀到 MEMORY.md。`;
}

export function buildDailyAutomationPrompt(dailyTime: string, locale: string): string {
  const isZh = locale.toLowerCase().startsWith('zh');
  const isJa = locale.toLowerCase().startsWith('ja');
  if (isJa) {
    return `毎朝 ${dailyTime} に昨日の会話と DCC 制作タスクを自動要約し、今日の優先アクションと更新状況を通知してください。`;
  }
  if (!isZh) {
    return `Every day at ${dailyTime}, summarize recent conversations, pending DCC tasks, and upstream ecosystem updates into a concise morning briefing notification.`;
  }
  return `每天 ${dailyTime} 自动回顾前一日对话与 DCC 制作进展，整理待跟进事项与生态更新状态，并推送简明晨报通知。`;
}

/** Merge sensor and agent notices while preserving the original upgrade IDs. */
export function evaluateUpdateNotice(
  input: Pick<EvaluateProactiveNudgesInput, 'preferences' | 'ecosystemComponents' | 'desktopUpdater' | 'agentPushedUpdate' | 'nowMs'>,
): Extract<ProactiveNudge, { kind: 'ecosystem_hot_update' }> | null {
  const { preferences } = input;
  const nowMs = input.nowMs ?? Date.now();
  if (!preferences.enableEcosystemUpdatePrompt) return null;
  const itemMap = new Map<string, UpdatableEcosystemItem>();

  const checked = new Set<string>();
  for (const comp of input.ecosystemComponents) {
    const id = normalizeEcosystemComponentId(comp.id);
    if (id === 'dcc-mcp-desktop') continue;
    if (comp.latest_version || comp.check_error) checked.add(id);
    if (comp.check_error || !comp.update_available || !comp.latest_version) continue;
    if (comp.installed_version && !isNewerSemver(comp.installed_version, comp.latest_version)) continue;
    itemMap.set(id, {
      id: comp.id,
      name: comp.name || comp.id,
      currentVersion: comp.installed_version ?? null,
      latestVersion: comp.latest_version,
      tier: comp.hot_update_tier ?? resolveHotUpdateTier(comp.id),
    });
  }

  const desktopPhaseUpdatable =
    input.desktopUpdater.phase === 'available' || input.desktopUpdater.phase === 'ready';
  const desktopAvailableVersion = desktopPhaseUpdatable ? input.desktopUpdater.availableVersion : null;
  if (
    desktopAvailableVersion &&
    input.desktopUpdater.skippedVersion !== desktopAvailableVersion &&
    (!input.desktopUpdater.currentVersion || isNewerSemver(input.desktopUpdater.currentVersion, desktopAvailableVersion))
  ) {
    itemMap.set('dcc-mcp-desktop', {
      id: 'dcc-mcp-desktop',
      name: 'DCC Buddy',
      currentVersion: input.desktopUpdater.currentVersion || null,
      latestVersion: desktopAvailableVersion,
      tier: 'desktop_client',
    });
  }

  if (input.agentPushedUpdate?.components.length) {
    for (const pushed of input.agentPushedUpdate.components) {
      const id = normalizeEcosystemComponentId(pushed.id);
      // Only the native updater can confirm a release for this platform.
      if (id === 'dcc-mcp-desktop' || pushed.tier === 'desktop_client' || checked.has(id) || itemMap.has(id)) continue;
      const local = input.ecosystemComponents.find((entry) => normalizeEcosystemComponentId(entry.id) === id);
      if (local?.check_error || (local?.restart_required &&
          local.installed_version === normalizeSemver(pushed.latestVersion))) continue;
      const currentVersion = local?.installed_version || pushed.currentVersion;
      if (!pushed.latestVersion || pushed.latestVersion === currentVersion) continue;
      if (currentVersion && !isNewerSemver(currentVersion, pushed.latestVersion)) continue;
      itemMap.set(id, { ...pushed, currentVersion, tier: pushed.tier ?? resolveHotUpdateTier(id) });
    }
  }

  const items = [...itemMap.values()];
  if (items.length > 0) {
    const signature = items
      .map((it) => `${normalizeEcosystemComponentId(it.id)}@${it.latestVersion}`)
      .sort()
      .join('|');
    const snoozed = isSnoozed(preferences.snoozedUntilByKey, 'ecosystem_updates', nowMs);
    if (preferences.skippedUpdateSignature !== signature && !snoozed) {
      const desktopEntry = items.find((it) => it.tier === 'desktop_client') ?? null;
      return {
        id: `ecosystem_hot_update:${signature}`,
        kind: 'ecosystem_hot_update',
        priority: 90,
        signature,
        items,
        hasZeroRestartSkills: items.some((it) => it.tier === 'zero_restart_skill'),
        hasAtomicSidecars: items.some((it) => it.tier === 'atomic_sidecar'),
        hasDesktopClientUpdate: Boolean(desktopEntry),
        desktopVersion: desktopEntry?.latestVersion ?? null,
        agentSummary: input.agentPushedUpdate?.components.every((component) =>
          itemMap.get(normalizeEcosystemComponentId(component.id))?.latestVersion === component.latestVersion
        ) ? input.agentPushedUpdate.summary : undefined,
      };
    }
  }
  return null;
}

export function evaluateProactiveNudges(input: EvaluateProactiveNudgesInput): ProactiveNudge[] {
  const nudges: ProactiveNudge[] = evaluateConversationNudges(input);
  const update = evaluateUpdateNotice(input);
  if (update) nudges.push(update);
  return nudges.sort((a, b) => b.priority - a.priority);
}

export function evaluateConversationNudges(
  input: Omit<EvaluateProactiveNudgesInput, 'ecosystemComponents' | 'desktopUpdater' | 'agentPushedUpdate'>,
) {
  const nowMs = input.nowMs ?? Date.now();
  const { preferences } = input;
  const nudges: Exclude<ProactiveNudge, { kind: 'ecosystem_hot_update' }>[] = [];

  // 1. Newly installed or running local DCC apps without active MCP bridge
  if (preferences.enableNewDccPrompt) {
    const dismissedSet = new Set(preferences.dismissedDccIds.map((id) => normalizeDccKey(id)));
    const connectedSet = new Set(
      input.liveInstances
        .filter((inst) => inst.online || Boolean(inst.endpointUrl) || Boolean(inst.port))
        .map((inst) => normalizeDccKey(inst.dccApp)),
    );

    const candidates = new Map<string, DetectedUnconfiguredDcc>();

    if (input.agentPushedDcc) {
      const key = normalizeDccKey(input.agentPushedDcc.dccId);
      if (!dismissedSet.has(key) && !connectedSet.has(key) && !isSnoozed(preferences.snoozedUntilByKey, `dcc:${key}`, nowMs)) {
        candidates.set(key, {
          ...input.agentPushedDcc,
          dccId: key,
          displayName: resolveFriendlyDccName(key, input.agentPushedDcc.displayName),
        });
      }
    }

    for (const dcc of input.detectedDccs) {
      if (!dcc.installed || dcc.bridge_installed) continue;
      const key = normalizeDccKey(dcc.id || dcc.app_name);
      if (!key || dismissedSet.has(key) || connectedSet.has(key)) continue;
      if (isSnoozed(preferences.snoozedUntilByKey, `dcc:${key}`, nowMs)) continue;
      if (!candidates.has(key)) {
        candidates.set(key, {
          dccId: key,
          displayName: resolveFriendlyDccName(key, dcc.app_name),
          version: dcc.version?.trim() || null,
          executablePath: dcc.executable_path ?? null,
          source: 'installed_scan',
        });
      }
    }

    for (const win of input.runningDccWindows) {
      const key = normalizeDccKey(win.dccApp);
      if (!key || dismissedSet.has(key) || connectedSet.has(key)) continue;
      if (isSnoozed(preferences.snoozedUntilByKey, `dcc:${key}`, nowMs)) continue;
      if (!candidates.has(key)) {
        candidates.set(key, {
          dccId: key,
          displayName: resolveFriendlyDccName(key),
          version: null,
          executablePath: null,
          source: 'running_window',
        });
      }
    }

    const detectedList = [...candidates.values()];
    if (detectedList.length > 0) {
      const [primaryDcc, ...additionalDccs] = detectedList;
      nudges.push({
        id: `new_dcc:${primaryDcc.dccId}`,
        kind: 'new_dcc_detected',
        priority: 100,
        primaryDcc,
        additionalDccs,
      });
    }
  }

  // Proactive Personal Agent daily reflection & scheduled automation proposal
  if (preferences.enableDailyReflectionPrompt) {
    const activity = analyzeTodayActivity(input.threads, input.automations, nowMs);
    const notDismissedToday = preferences.dismissedReflectionDate !== activity.dateKey;
    const snoozed = isSnoozed(preferences.snoozedUntilByKey, 'daily_reflection', nowMs);
    const hasEnoughActivity =
      Boolean(input.forceReflection) ||
      activity.userTurnCount >= 2 ||
      activity.activeThreadCount >= 2;

    if (notDismissedToday && !snoozed && hasEnoughActivity) {
      const preferredTime = normalizeDailyTime(preferences.dailyBriefingTime);
      nudges.push({
        id: `daily_reflection:${activity.dateKey}`,
        kind: 'daily_reflection_automation',
        priority: 70,
        activity,
        preferredTime,
        cronExpr: buildDailyCronFromTime(preferredTime),
      });
    }
  }

  return nudges.sort((a, b) => b.priority - a.priority);
}
