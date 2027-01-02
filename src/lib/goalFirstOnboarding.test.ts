import { describe, expect, it, vi } from 'vitest';
import {
  CREATIVE_GOALS,
  creativeGoalById,
  deriveDetectedApps,
  firstTaskPrompt,
  pickLocalized,
} from './goalFirstOnboarding';
import { FIRST_TASK_PROMPT_MARKER, isFirstTaskPrompt } from './firstUse';
import { executeGuidanceAction } from './guidanceActions';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';
import type { DetectedDcc } from '../types/dcc';

vi.mock('../i18n', async original => ({
  ...await original<typeof import('../i18n')>(),
  default: { language: 'en-US' },
}));

const detectedDcc = (id: string, patch: Partial<DetectedDcc> = {}): DetectedDcc => ({
  id,
  app_name: id.toUpperCase(),
  version: '1.0',
  protocol: 'local',
  installed: true,
  executable_path: '/opt/app',
  detected_from: [],
  bridge_installed: false,
  bridge_supported: true,
  software_install_supported: false,
  software_uninstall_supported: false,
  installer: null,
  ...patch,
});

const t = (key: string) => key;

describe('goal-first onboarding evidence', () => {
  it('offers goal-first copy and read-only first task prompts', () => {
    expect(CREATIVE_GOALS.length).toBeGreaterThanOrEqual(3);
    const goal = creativeGoalById('inspect');
    expect(goal).toBeTruthy();
    expect(pickLocalized(goal!.title, 'zh-CN')).toContain('场景');
    const prompt = firstTaskPrompt(goal, 'en-US');
    expect(prompt['en-US']).toMatch(/^\[dcc-buddy-first-task\] /);
    expect(isFirstTaskPrompt(prompt['en-US'])).toBe(true);
    expect(prompt['en-US']).toMatch(/read-only/i);
    expect(prompt['en-US']).toMatch(/scene name and object count/i);
    for (const goal of CREATIVE_GOALS) {
      const prompt = firstTaskPrompt(goal, 'en-US')['en-US'];
      expect(prompt).toMatch(/scene name and object count/i);
      expect(prompt).not.toMatch(/help me plan|suggest a material|could be animated/i);
    }
    expect(isFirstTaskPrompt('ordinary user message')).toBe(false);
    expect(FIRST_TASK_PROMPT_MARKER).toBeTruthy();
  });

  it('derives minimal actionable plugin states from real detection evidence', () => {
    const rows = deriveDetectedApps({
      detected: [
        detectedDcc('blender', { bridge_installed: true }),
        detectedDcc('maya'),
        detectedDcc('gaffer', { installed: false }),
      ],
      onlineInstances: ['blender'],
      offlineInstances: ['nuke'],
      t,
    });
    expect(rows.map(row => [row.id, row.state])).toEqual([
      ['blender', 'callable'],
      ['maya', 'detected'],
      ['nuke', 'offline'],
    ]);
    expect(rows[0].setupAvailable).toBe(false);
    expect(rows[0].label).toBe('guidance.wizard.pluginStateCallable');
    expect(rows[1].setupAvailable).toBe(true);
    expect(rows[1].label).toBe('guidance.wizard.pluginStateDetected');
    expect(rows[2].label).toBe('guidance.wizard.pluginStateOffline');
  });

  it('distinguishes connector installed, offline connector, and online-only instances', () => {
    const rows = deriveDetectedApps({
      detected: [
        detectedDcc('maya', { bridge_installed: true }),
        detectedDcc('houdini', { bridge_installed: true }),
        detectedDcc('unreal'),
      ],
      onlineInstances: ['BLENDER'],
      offlineInstances: ['houdini'],
      t,
    });
    expect(rows.map(row => [row.id, row.state])).toEqual([
      ['blender', 'callable'],
      ['maya', 'installed'],
      ['unreal', 'detected'],
      ['houdini', 'offline'],
    ]);
    expect(rows[1].label).toBe('guidance.wizard.pluginStateInstalled');
    expect(rows[2].label).toBe('guidance.wizard.pluginStateDetected');
    expect(rows[3].label).toBe('guidance.wizard.pluginStateOffline');
    expect(rows[3].name).toBe('Houdini');
  });

  it('names online-only and offline-only instances from the catalog', () => {
    const rows = deriveDetectedApps({
      detected: [],
      onlineInstances: ['MAYA'],
      offlineInstances: ['HOUDINI'],
      t,
    });
    expect(rows.map(row => [row.id, row.name, row.state])).toEqual([
      ['maya', 'Maya', 'callable'],
      ['houdini', 'Houdini', 'offline'],
    ]);
  });

  it('returns no rows when nothing is detected or online', () => {
    expect(deriveDetectedApps({
      detected: [detectedDcc('maya', { installed: false })],
      onlineInstances: [],
      offlineInstances: [],
      t,
    })).toEqual([]);
  });

  it('sends the exact marked prompt without double prefix or leftover draft', () => {
    const setRailView = vi.fn();
    const setComposerText = vi.fn();
    const sendPrompt = vi.fn();
    vi.spyOn(useWorkbenchStore, 'getState').mockReturnValue({
      ...useWorkbenchStore.getState(),
      preferredAssistantId: 'ready', activeAgentId: 'ready', activeThreadId: null, threads: [],
      cuemeshOnline: true, activeBoundDccId: null, activeDccBinding: undefined,
      cuemeshAgents: [{ id: 'ready', name: 'Ready', provider: null, avatar: null, description: '', instructions: '', model: null, available: true, can_chat: true }],
      cuemeshRuntimes: [{ agent_id: 'ready', entrypoints: { model: { available: true, configured: true, transport: 'model-api' } } }],
      instances: [{ id: 'fixture', name: 'Fixture', dccApp: 'maya', version: '2027', scene: '', protocol: 'gateway', port: '7474', pid: 42, online: true, nodes: [], loadedSkills: [] }],
      composerText: 'existing draft',
      setRailView,
      setComposerText,
      sendPrompt,
    });
    const prompt = firstTaskPrompt(creativeGoalById('inspect'), 'en-US');
    executeGuidanceAction({
      type: 'prefill_prompt',
      send: true,
      prompt,
    });
    expect(setRailView).toHaveBeenCalledWith('home');
    expect(setComposerText).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith(prompt['en-US'], undefined, { preservePendingInputs: true, queuedDccRun: { refs: [], target: { kind: 'instance', binding: { id: 'fixture', app: 'maya', pid: 42, launchId: undefined } } } });
    expect(sendPrompt.mock.calls[0][0].match(/\[dcc-buddy-first-task\]/g)).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('does not modify a generic send: true prompt', () => {
    const setComposerText = vi.fn();
    const sendPrompt = vi.fn();
    vi.spyOn(useWorkbenchStore, 'getState').mockReturnValue({
      ...useWorkbenchStore.getState(),
      composerText: '',
      setComposerText,
      sendPrompt,
    });
    executeGuidanceAction({
      type: 'prefill_prompt',
      send: true,
      prompt: { 'en-US': 'plain user request', 'zh-CN': '普通请求', 'ja-JP': '通常の依頼' },
    });
    expect(sendPrompt).toHaveBeenCalledWith('plain user request', undefined, { preservePendingInputs: true });
    vi.restoreAllMocks();
  });
});
