import { expect, it } from 'vitest';
import { nativePermission, inheritedChoice } from './nativePermission';
import type { SessionPolicy } from './sessionPolicy';

it('distinguishes bounded Codex policies from a confirmed full-access preference', () => {
  const read = (sandbox: string, approval_policy: string) =>
    nativePermission('codex-app-server', { state: 'configured', values: { sandbox, approval_policy } });
  expect(read('read-only', 'never')).toBe('scoped-read');
  expect(read('read-only', 'on-request')).toBe('plan');
  expect(read('workspace-write', 'never')).toBe('scoped');
  expect(read('workspace-write', 'on-request')).toBe('approval');
  for (const sandbox of ['read-only', 'workspace-write']) {
    for (const approval_policy of ['untrusted', 'on-failure']) {
      expect(read(sandbox, approval_policy)).toEqual({ sandbox, approval_policy });
    }
  }
  expect(read('danger-full-access', 'never')).toBe('full');
  expect(nativePermission('codex-app-server', { state: 'configured', values: { sandbox: 'danger-full-access' } })).toBe('full');
  expect(read('danger-full-access', 'on-request')).toBe('unavailable');
  expect(read('wrong', 'never')).toBe('unavailable');
  expect(read('workspace-write', 'unknown')).toBe('unavailable');
});

it('projects only native Claude modes and never treats auto as a bypass', () => {
  const read = (permission_mode: string) =>
    nativePermission('claude-cli', { state: 'configured', values: { permission_mode } });
  expect(read('default')).toBe('approval');
  expect(read('plan')).toBe('plan');
  expect(read('acceptEdits')).toBe('workspace-write');
  expect(read('bypassPermissions')).toBe('full');
  expect(read('auto')).toBe('unavailable');
  expect(nativePermission('generic-acp', { state: 'configured', values: { permission_mode: 'auto' } })).toBe('unavailable');
  expect(nativePermission('claude-cli', {})).toBe('unavailable');
  expect(nativePermission('claude-cli', 'invalid')).toBe('unavailable');
  expect(nativePermission('claude-cli', null)).toBeUndefined();
  expect(nativePermission('claude-cli', { state: 'unset' })).toBe('unset');
});

it.each([
  ['antigravity-acp', 'accept-edits', 'workspace-write'],
  ['antigravity-acp', 'auto', 'native-auto'],
  ['antigravity-acp', 'default', 'approval'],
  ['antigravity-acp', 'acceptEdits', 'unavailable'],
  ['antigravity-acp', 'bypassPermissions', 'unavailable'],
  ['workbuddy-code', 'acceptEdits', 'workspace-write'],
  ['workbuddy-code', 'accept-edits', 'unavailable'],
  ['workbuddy-code', 'fullAccess', 'full'],
  ['workbuddy-code', 'bypassPermissions', 'unavailable'],
  ['workbuddy-code', 'auto', 'native-auto'],
  ['workbuddy-code', 'plan', 'plan'],
  ['workbuddy-code', 'dontAsk', 'preapproved'],
] as const)('maps %s native mode %s to the correct session setting', (provider, permission_mode, expected) => {
  expect(nativePermission(provider, { state: 'configured', values: { permission_mode } })).toBe(expected);
});

it('only falls back to an advertised workspace mode when there is no explicit preference', () => {
  const policy = { provider: 'claude-cli', capabilities: { supported_permission_modes: ['acceptEdits'] } } as SessionPolicy;
  expect(inheritedChoice(policy)).toBe('workspace-write');
  expect(inheritedChoice({ ...policy, native_default: 'approval' })).toBe('approval');
  expect(inheritedChoice({ ...policy, native_default: 'unavailable' })).toBe('unavailable');
  expect(inheritedChoice({ ...policy, provider: 'model-api' })).toBe('unavailable');
  expect(inheritedChoice({ ...policy, provider: 'codex-app-server', capabilities: { ...policy.capabilities,
    can_apply_scoped_non_interactive: true, supported_scoped_non_interactive_sandboxes: ['workspace-write'] } })).toBe('scoped');
});
