import { describe, expect, it } from 'vitest';
import {
  analyzeTodayActivity,
  buildDailyCronFromTime,
  buildDailyReflectionPrompt,
  DEFAULT_PROACTIVE_PREFERENCES,
  evaluateProactiveNudges,
  evaluateUpdateNotice,
  normalizeDailyTime,
} from './proactiveNudges';
import type { DetectedDcc } from '../types/dcc';
import type { EcosystemComponentCard } from '../types/ecosystem';
import type { BuddyInstance, ChatTurn, WorkbenchThread } from '../types/workbench';

const NOW = Date.parse('2026-12-17T14:30:00Z');

function makeTurn(overrides: Partial<ChatTurn>): ChatTurn {
  return {
    id: 't-1',
    agentId: 'voxy-lead',
    userText: '',
    fileRefs: [],
    imageRefs: [],
    dccRefs: [],
    skillChips: [],
    thoughtText: '',
    thoughtDurationSec: '0s',
    steps: [],
    steeredNotes: [],
    replyMarkdown: '',
    streaming: false,
    timestamp: '12:00',
    ...overrides,
  };
}

function makeThread(overrides: Partial<WorkbenchThread> = {}): WorkbenchThread {
  return {
    id: 'th-1',
    cuemeshSessionId: 'personal_voxy-lead',
    agentId: 'voxy-lead',
    title: 'Maya Lighting Review',
    updatedAt: '2026-12-17T12:00:00Z',
    running: false,
    eventCursor: 2,
    turns: [
      makeTurn({
        id: 't-1',
        userText: 'Inspect Arnold lights in Maya shot_010',
        replyMarkdown: 'Found 4 area lights.',
        dccRefs: ['dcc-target:maya'],
        timestamp: '12:00',
      }),
      makeTurn({
        id: 't-2',
        userText: 'Match exposure to reference turntable',
        replyMarkdown: 'Exposure matched.',
        dccRefs: ['maya'],
        timestamp: '12:05',
      }),
    ],
    ...overrides,
  };
}

describe('proactiveNudges evaluator', () => {
  it('does not offer a duplicate installation from an old push while a restart is pending', () => {
    expect(evaluateUpdateNotice({
      preferences: DEFAULT_PROACTIVE_PREFERENCES,
      desktopUpdater: { phase: 'idle', currentVersion: '0.1.14', skippedVersion: null, availableVersion: null },
      ecosystemComponents: [{
        id: 'dcc-cua', name: 'DCC-CUA', installed_version: '1.32.0', restart_required: true,
        update_available: false, status: 'verified', role_desc: '', repo: '', managed_by: '',
        auto_upgrade: true, upgrade_method: '',
      }],
      agentPushedUpdate: { pushedAt: NOW, components: [{
        id: 'cua', name: 'DCC-CUA', tier: 'atomic_sidecar', currentVersion: '1.29.0', latestVersion: 'v1.32.0',
      }] },
    })).toBeNull();
  });

  it('surfaces newly installed local DCC without MCP bridge and skips connected or dismissed apps', () => {
    const detectedDccs: DetectedDcc[] = [
      {
        id: 'maya',
        app_name: 'Autodesk Maya',
        version: '2025',
        protocol: 'mcp',
        installed: true,
        executable_path: 'C:/Program Files/Autodesk/Maya2025/bin/maya.exe',
        detected_from: ['registry'],
        bridge_installed: false,
        bridge_supported: true,
        software_install_supported: false,
        software_uninstall_supported: false,
        installer: null,
      },
      {
        id: 'blender',
        app_name: 'Blender',
        version: '4.4',
        protocol: 'mcp',
        installed: true,
        executable_path: 'C:/Program Files/Blender Foundation/Blender 4.4/blender.exe',
        detected_from: ['standard_path'],
        bridge_installed: false,
        bridge_supported: true,
        software_install_supported: false,
        software_uninstall_supported: false,
        installer: null,
      },
      {
        id: 'houdini',
        app_name: 'SideFX Houdini',
        version: '20.5',
        protocol: 'mcp',
        installed: true,
        executable_path: 'C:/Program Files/Side Effects Software/Houdini 20.5/bin/houdini.exe',
        detected_from: ['standard_path'],
        bridge_installed: false,
        bridge_supported: true,
        software_install_supported: false,
        software_uninstall_supported: false,
        installer: null,
      },
    ];

    const liveInstances: BuddyInstance[] = [
      {
        id: 'inst-maya',
        dccApp: 'maya',
        name: 'Maya 2025',
        version: '2025',
        scene: 'shot_010.ma',
        protocol: 'mcp',
        online: true,
        port: '18812',
        nodes: [],
        loadedSkills: [],
      },
    ];

    const nudges = evaluateProactiveNudges({
      preferences: {
        ...DEFAULT_PROACTIVE_PREFERENCES,
        dismissedDccIds: ['houdini'],
      },
      detectedDccs,
      runningDccWindows: [],
      liveInstances,
      ecosystemComponents: [],
      desktopUpdater: {
        phase: 'idle',
        currentVersion: '0.1.11',
        availableVersion: null,
        skippedVersion: null,
      },
      threads: [],
      automations: [],
      nowMs: NOW,
    });

    expect(nudges).toHaveLength(1);
    expect(nudges[0].kind).toBe('new_dcc_detected');
    if (nudges[0].kind === 'new_dcc_detected') {
      expect(nudges[0].primaryDcc.dccId).toBe('blender');
      expect(nudges[0].primaryDcc.version).toBe('4.4');
      expect(nudges[0].additionalDccs).toHaveLength(0);
    }
  });

  it('rejects stale agent versions when no native update is confirmed', () => {
    const nudges = evaluateProactiveNudges({
      preferences: DEFAULT_PROACTIVE_PREFERENCES,
      detectedDccs: [], runningDccWindows: [], liveInstances: [],
      ecosystemComponents: [{
        id: 'dcc-mcp', name: 'DCC-MCP', role_desc: '', repo: '', installed_version: '2.0.0',
        latest_version: null, managed_by: '', status: 'current', update_available: false,
        auto_upgrade: false, upgrade_method: '', hot_update_tier: 'atomic_sidecar',
      }],
      desktopUpdater: { phase: 'current', currentVersion: '0.1.14', availableVersion: null, skippedVersion: null },
      agentPushedUpdate: {
        components: [{ id: 'dcc-mcp', name: 'DCC-MCP', currentVersion: '2.0.0', latestVersion: '1.9.0', tier: 'atomic_sidecar' }],
        pushedAt: NOW,
      },
      threads: [], automations: [], nowMs: NOW,
    });
    expect(nudges).toHaveLength(0);
  });

  it('aggregates 3-tier ecosystem updates (zero-restart skills, atomic sidecars, desktop client) and honors skipped signature', () => {
    const components: EcosystemComponentCard[] = [
      {
        id: 'cuemesh',
        name: 'CueMesh Kernel',
        role_desc: 'Kernel',
        repo: 'dcc-mcp/cuemesh',
        installed_version: '0.8.4',
        latest_version: '0.9.1',
        managed_by: 'CueMesh runtime updater',
        status: 'update_available',
        update_available: true,
        auto_upgrade: true,
        upgrade_method: 'SHA-256 atomic swap',
        hot_update_tier: 'atomic_sidecar',
      },
      {
        id: 'stagecut-skills',
        name: 'StageCut & Skills Pack',
        role_desc: 'Skills',
        repo: 'dcc-mcp/stagecut',
        installed_version: '0.5.0',
        latest_version: '0.6.0',
        managed_by: 'Skills registry',
        status: 'update_available',
        update_available: true,
        auto_upgrade: true,
        upgrade_method: 'zero-restart hot-reload',
        hot_update_tier: 'zero_restart_skill',
      },
    ];

    const nudges = evaluateProactiveNudges({
      preferences: DEFAULT_PROACTIVE_PREFERENCES,
      detectedDccs: [],
      runningDccWindows: [],
      liveInstances: [],
      ecosystemComponents: components,
      desktopUpdater: {
        phase: 'available',
        currentVersion: '0.1.11',
        availableVersion: '0.1.12',
        skippedVersion: null,
      },
      threads: [],
      automations: [],
      nowMs: NOW,
    });

    expect(nudges).toHaveLength(1);
    const updateNudge = nudges[0];
    expect(updateNudge.kind).toBe('ecosystem_hot_update');
    if (updateNudge.kind === 'ecosystem_hot_update') {
      expect(updateNudge.items).toHaveLength(3);
      expect(updateNudge.hasZeroRestartSkills).toBe(true);
      expect(updateNudge.hasAtomicSidecars).toBe(true);
      expect(updateNudge.hasDesktopClientUpdate).toBe(true);
      expect(updateNudge.desktopVersion).toBe('0.1.12');

      const skipped = evaluateProactiveNudges({
        preferences: {
          ...DEFAULT_PROACTIVE_PREFERENCES,
          skippedUpdateSignature: updateNudge.signature,
        },
        detectedDccs: [],
        runningDccWindows: [],
        liveInstances: [],
        ecosystemComponents: components,
        desktopUpdater: {
          phase: 'available',
          currentVersion: '0.1.11',
          availableVersion: '0.1.12',
          skippedVersion: null,
        },
        threads: [],
        automations: [],
        nowMs: NOW,
      });
      expect(skipped).toHaveLength(0);
    }
  });

  it('proposes daily reflection and 09:00 automation from today activity and stops once dismissed today', () => {
    const threads = [makeThread()];
    const activity = analyzeTodayActivity(threads, [], NOW);
    expect(activity.userTurnCount).toBe(2);
    expect(activity.topics).toContain('Maya Lighting Review');
    expect(activity.dccsTouched).toContain('maya');

    const nudges = evaluateProactiveNudges({
      preferences: {
        ...DEFAULT_PROACTIVE_PREFERENCES,
        dailyBriefingTime: '09:30',
      },
      detectedDccs: [],
      runningDccWindows: [],
      liveInstances: [],
      ecosystemComponents: [],
      desktopUpdater: {
        phase: 'idle',
        currentVersion: '0.1.11',
        availableVersion: null,
        skippedVersion: null,
      },
      threads,
      automations: [],
      nowMs: NOW,
    });

    expect(nudges).toHaveLength(1);
    expect(nudges[0].kind).toBe('daily_reflection_automation');
    if (nudges[0].kind === 'daily_reflection_automation') {
      expect(nudges[0].cronExpr).toBe('30 9 * * *');
      expect(buildDailyReflectionPrompt(nudges[0].activity, 'zh-CN')).toContain('Maya Lighting Review');
    }

    const dismissed = evaluateProactiveNudges({
      preferences: {
        ...DEFAULT_PROACTIVE_PREFERENCES,
        dismissedReflectionDate: activity.dateKey,
      },
      detectedDccs: [],
      runningDccWindows: [],
      liveInstances: [],
      ecosystemComponents: [],
      desktopUpdater: {
        phase: 'idle',
        currentVersion: '0.1.11',
        availableVersion: null,
        skippedVersion: null,
      },
      threads,
      automations: [],
      nowMs: NOW,
    });
    expect(dismissed).toHaveLength(0);
  });

  it('normalizes daily reminder times and builds valid 5-field cron expressions', () => {
    expect(normalizeDailyTime('9:05')).toBe('09:05');
    expect(normalizeDailyTime('invalid')).toBe('09:00');
    expect(buildDailyCronFromTime('09:00')).toBe('0 9 * * *');
    expect(buildDailyCronFromTime('21:30')).toBe('30 21 * * *');
  });
});
