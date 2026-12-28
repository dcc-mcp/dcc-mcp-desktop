import { describe, expect, it } from 'vitest';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry } from '../types/workbench';
import type { DetectedAgent } from '../types/agent';
import {
  BUILT_IN_RUNTIME_OPTIONS,
  planRuntimeSwitch,
  resolveRuntimeStatus,
} from './runtimeCatalog';

const agent = (id: string, patch: Partial<CueMeshAgentProfile> = {}): CueMeshAgentProfile => ({
  id,
  name: id,
  provider: null,
  avatar: null,
  model: null,
  description: '',
  instructions: '',
  ...patch,
});

describe('DCC Buddy runtime catalog', () => {
  it('keeps the six built-in runtime routes independent', () => {
    const plans = BUILT_IN_RUNTIME_OPTIONS.map((option) => planRuntimeSwitch(option.id, 'keep this draft'));
    expect(new Set(plans.map((plan) => plan.agentId)).size).toBe(6);
    expect(plans.every((plan) => plan.carryHistory === false)).toBe(true);
    expect(plans.every((plan) => plan.preserveDraft)).toBe(true);
  });

  it('does not mark an installed but unconfigured runtime as available', () => {
    const option = BUILT_IN_RUNTIME_OPTIONS.find((item) => item.id === 'codebuddy')!;
    const detected: DetectedAgent = {
      id: 'codebuddy',
      display_name: 'CodeBuddy',
      version: 'installed',
      installed: true,
      connected: false,
      config_path: null,
      supported_ingress: ['dual'],
    };
    const status = resolveRuntimeStatus(option, { detected });
    expect(status.status).toBe('needs_configuration');
    expect(status.selectable).toBe(false);
  });

  it('distinguishes a local install from a missing runtime on the active service', () => {
    const option = BUILT_IN_RUNTIME_OPTIONS.find(item => item.id === 'codex')!;
    const detected: DetectedAgent = { id: 'codex', installed: false, display_name: 'Codex', version: '',
      config_path: null, connected: false, supported_ingress: [], detected_from: ['local executable'] };
    for (const discovery of [undefined, { id: 'codex', installed: false }]) {
      expect(resolveRuntimeStatus(option, { detected, discovery })).toMatchObject({
        status: 'needs_verification', selectable: false,
      });
    }
    detected.detected_from = ['limited search'];
    expect(resolveRuntimeStatus(option, { detected }).status).toBe('unknown');
    detected.detected_from = ['not_executable'];
    expect(resolveRuntimeStatus(option, { detected }).status).toBe('unavailable');
  });

  it('honours CueMesh authentication and verification results over shell detection', () => {
    const option = BUILT_IN_RUNTIME_OPTIONS.find((item) => item.id === 'cursor')!;
    const runtime: CueMeshRuntimeEntry = {
      agent_id: option.agentId,
      entrypoints: { acp: { available: true } },
    };
    const loginRequired = resolveRuntimeStatus(option, {
      runtime,
      discovery: { id: 'cursor', availability: 'needs_login', installed: true },
      agent: agent(option.agentId, { available: true, can_chat: true }),
    });
    expect(loginRequired.status).toBe('needs_login');
    expect(loginRequired.selectable).toBe(false);
  });

  it('does not offer a runtime when CueMesh denies chat admission', () => {
    const option = BUILT_IN_RUNTIME_OPTIONS.find((item) => item.id === 'codex')!;
    const status = resolveRuntimeStatus(option, {
      runtime: { agent_id: option.agentId, entrypoints: { acp: { available: true } } },
      agent: agent(option.agentId, { available: true, can_chat: false }),
    });
    expect(status.status).toBe('unavailable');
    expect(status.selectable).toBe(false);
  });

  it('only detects Google Antigravity via its own agy route', () => {
    const option = BUILT_IN_RUNTIME_OPTIONS.find((item) => item.id === 'antigravity')!;
    expect(option.detectionIds).toEqual(['antigravity']);
    const status = resolveRuntimeStatus(option, {
      agent: agent(option.agentId, { available_pending: true }),
    });
    expect(status.status).not.toBe('available');
    expect(status.selectable).toBe(false);
  });

  it('keeps draft text associated with the old session while switching routes', () => {
    const plan = planRuntimeSwitch('antigravity', 'finish the current DCC check');
    expect(plan.agentId).toBe('antigravity');
    expect(plan.preserveDraft).toBe(true);
    expect(plan.carryHistory).toBe(false);
  });
});
