import { describe, expect, it } from 'vitest';
import type { Agent, AgentRuntime } from './client';
import {
  AUTO_PERMISSION_MODE_CANDIDATES,
  describePermissionModeFallback,
  effectiveModeMatchesDesired,
  flattenPermissionOptionValues,
  isPermissionAcpOption,
  isUnrestrictedPermissionMode,
  resolvePermissionModeNegotiation,
  selectNativePermissionMode,
  supportsNativePermissionMode,
  type PermissionAcpOption,
} from './permissionModes';

const codebuddy = {
  id: 'codebuddy',
  name: 'CodeBuddy',
  type: 'workbuddy',
  capabilities: { acp: 'supported' },
} as unknown as Agent;

const runtime = {
  agent_id: 'codebuddy',
  entrypoints: { acp: { available: true } },
} as unknown as AgentRuntime;

const modeOption = (currentValue: string | null, ...values: string[]): PermissionAcpOption => ({
  id: 'mode',
  name: 'Permission Mode',
  category: 'mode',
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});

describe('permissionModes', () => {
  it('recognizes selectable mode options and flattens grouped values', () => {
    expect(isPermissionAcpOption(modeOption('default', 'default', 'auto'))).toBe(true);
    expect(isPermissionAcpOption({
      id: 'mode',
      category: 'mode',
      type: 'select',
      currentValue: 'auto',
      options: [{ group: 'Modes', options: [{ value: 'default' }, { value: 'auto' }] }],
    })).toBe(true);
    expect(isPermissionAcpOption({ id: 'model', category: 'model', options: [] })).toBe(false);
    expect(isPermissionAcpOption({ id: 'mode', category: 'mode', type: 'toggle', options: [] })).toBe(false);
    expect(flattenPermissionOptionValues({
      id: 'mode',
      options: [{ group: 'Modes', options: [{ value: 'default' }, { value: 'auto' }] }],
    })).toEqual(['default', 'auto']);
    expect(flattenPermissionOptionValues({ id: 'mode', options: [] })).toEqual([]);
  });

  it('never selects unrestricted modes as Auto candidates', () => {
    expect([...AUTO_PERMISSION_MODE_CANDIDATES]).toEqual(['auto', 'acceptEdits', 'workspace-write']);
    expect(isUnrestrictedPermissionMode('bypassPermissions')).toBe(true);
    expect(isUnrestrictedPermissionMode('danger-full-access')).toBe(true);
    expect(isUnrestrictedPermissionMode('acceptEdits')).toBe(false);
    expect(isUnrestrictedPermissionMode(null)).toBe(false);
    expect(selectNativePermissionMode(modeOption('default', 'default', 'bypassPermissions'), 'auto')).toBeNull();
    expect(selectNativePermissionMode(modeOption('default', 'default', 'danger-full-access', 'acceptEdits'), 'auto')).toBe('acceptEdits');
    expect(selectNativePermissionMode(modeOption('default', 'default', 'plan'), 'auto')).toBeNull();
    expect(effectiveModeMatchesDesired('bypassPermissions', 'auto')).toBe(false);
    expect(effectiveModeMatchesDesired('bypassPermissions', 'approval')).toBe(false);
    expect(effectiveModeMatchesDesired('auto', 'auto')).toBe(true);
    expect(effectiveModeMatchesDesired('default', 'auto')).toBe(false);
    expect(effectiveModeMatchesDesired('default', 'approval')).toBe(true);
    expect(effectiveModeMatchesDesired(null, 'approval')).toBe(false);
  });

  it('negotiates approval mode while preserving current non-auto mode', () => {
    expect(selectNativePermissionMode(modeOption('default', 'default', 'auto'), 'approval')).toBe('default');
    expect(selectNativePermissionMode(modeOption('plan', 'plan', 'auto'), 'approval')).toBe('plan');
    expect(selectNativePermissionMode(modeOption('default', 'auto', 'bypassPermissions'), 'approval')).toBeNull();
    expect(selectNativePermissionMode(modeOption('bypassPermissions', 'default', 'auto', 'bypassPermissions'), 'approval')).toBe('default');
  });

  it('reports fallback explanations accurately for auto and approval modes', () => {
    const unavailable = resolvePermissionModeNegotiation({
      desired: 'auto',
      options: [modeOption('default', 'default', 'plan')],
    });
    expect(unavailable.fallback).toBe(true);
    expect(unavailable.targetMode).toBeNull();
    expect(unavailable.effectiveMode).toBe('default');
    expect(unavailable.notice).toMatch(/无法确认 Auto 已生效/);

    const degraded = resolvePermissionModeNegotiation({
      desired: 'auto',
      options: [modeOption('default', 'default', 'acceptEdits')],
      effectiveMode: 'default',
    });
    expect(degraded.fallback).toBe(true);
    expect(degraded.targetMode).toBe('acceptEdits');
    expect(degraded.notice).toMatch(/仅支持 acceptEdits（当前 default）/);

    const matched = resolvePermissionModeNegotiation({
      desired: 'auto',
      options: [modeOption('auto', 'default', 'auto')],
      effectiveMode: 'auto',
    });
    expect(matched.fallback).toBe(false);
    expect(matched.notice).toBeNull();

    const approvalFallback = resolvePermissionModeNegotiation({
      desired: 'approval',
      options: [modeOption('default', 'default', 'auto')],
      effectiveMode: 'auto',
    });
    expect(approvalFallback.fallback).toBe(true);
    expect(approvalFallback.notice).toMatch(/审批模式 未生效（当前 auto）/);
    expect(describePermissionModeFallback('approval', null, null)).toMatch(/无法确认 审批模式 已生效/);
    expect(describePermissionModeFallback('auto', null, 'default')).toMatch(/无法确认 Auto 已生效/);
  });

  it('opts in only the local CodeBuddy ACP runtime', () => {
    expect(supportsNativePermissionMode(codebuddy, runtime)).toBe(true);
    expect(supportsNativePermissionMode(codebuddy, {
      ...runtime,
      entrypoints: { acp: { available: false } },
    } as unknown as AgentRuntime)).toBe(false);
    expect(supportsNativePermissionMode(codebuddy, {
      ...runtime,
      entrypoints: { acp: { transport: 'workbuddy-http-acp', available: true } },
    } as unknown as AgentRuntime)).toBe(false);
    expect(supportsNativePermissionMode(codebuddy, {
      ...runtime,
      runtime_provider: { availability: { login: 'required' } },
    } as unknown as AgentRuntime)).toBe(false);
    expect(supportsNativePermissionMode({ ...codebuddy, type: 'generic' } as Agent, runtime)).toBe(false);
    expect(supportsNativePermissionMode(codebuddy, undefined)).toBe(false);
  });
});
