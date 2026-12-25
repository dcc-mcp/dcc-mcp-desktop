import assert from 'node:assert/strict';
import test from 'node:test';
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
} from '../src/windows/main/cuemesh/permissionModes.ts';

const codebuddy = { id: 'codebuddy', name: 'CodeBuddy', type: 'workbuddy', capabilities: { acp: 'supported' } };
const approvalRuntime = {
  agent_id: 'codebuddy',
  entrypoints: { acp: { available: true } },
};
const modeOption = (currentValue, ...values) => ({
  id: 'mode',
  name: 'Permission Mode',
  category: 'mode',
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});

test('only recognizes selectable native mode options', () => {
  assert.equal(isPermissionAcpOption(modeOption('default', 'default', 'auto')), true);
  assert.equal(isPermissionAcpOption({
    id: 'mode', category: 'mode', type: 'select',
    currentValue: 'auto',
    options: [{ group: 'Modes', options: [{ value: 'default' }, { value: 'auto' }] }],
  }), true);
  assert.equal(isPermissionAcpOption({ id: 'model', category: 'model', options: [] }), false);
  assert.equal(isPermissionAcpOption({ id: 'mode', category: 'mode', type: 'toggle', options: [] }), false);
  assert.deepEqual(
    flattenPermissionOptionValues({
      id: 'mode',
      options: [{ group: 'Modes', options: [{ value: 'default' }, { value: 'auto' }] }],
    }),
    ['default', 'auto'],
  );
});

test('never selects unrestricted modes as an Auto candidate', () => {
  assert.deepEqual([...AUTO_PERMISSION_MODE_CANDIDATES], ['auto', 'acceptEdits', 'workspace-write']);
  assert.equal(isUnrestrictedPermissionMode('bypassPermissions'), true);
  assert.equal(isUnrestrictedPermissionMode('danger-full-access'), true);
  assert.equal(isUnrestrictedPermissionMode('acceptEdits'), false);
  assert.equal(selectNativePermissionMode(modeOption('default', 'default', 'bypassPermissions'), 'auto'), null);
  assert.equal(selectNativePermissionMode(modeOption('default', 'default', 'danger-full-access', 'acceptEdits'), 'auto'), 'acceptEdits');
  assert.equal(selectNativePermissionMode(modeOption('default', 'default', 'acceptEdits'), 'auto'), 'acceptEdits');
  assert.equal(selectNativePermissionMode(modeOption('default', 'default', 'plan'), 'auto'), null);
  assert.equal(effectiveModeMatchesDesired('bypassPermissions', 'auto'), false);
  assert.equal(effectiveModeMatchesDesired('bypassPermissions', 'approval'), false);
});

test('negotiates approval mode and preserves the current non-auto mode', () => {
  assert.equal(selectNativePermissionMode(modeOption('default', 'default', 'auto'), 'approval'), 'default');
  assert.equal(selectNativePermissionMode(modeOption('plan', 'plan', 'auto'), 'approval'), 'plan');
  assert.equal(selectNativePermissionMode(modeOption('default', 'auto', 'bypassPermissions'), 'approval'), null);
  assert.equal(selectNativePermissionMode(modeOption('bypassPermissions', 'default', 'auto', 'bypassPermissions'), 'approval'), 'default');
});

test('reports an effective fallback with an explanation when Auto is unavailable', () => {
  const result = resolvePermissionModeNegotiation({
    desired: 'auto',
    options: [modeOption('default', 'default', 'plan')],
  });
  assert.equal(result.targetMode, null);
  assert.equal(result.effectiveMode, 'default');
  assert.equal(result.fallback, true);
  assert.match(result.notice, /无法确认 Auto 已生效/);

  const degraded = resolvePermissionModeNegotiation({
    desired: 'auto',
    options: [modeOption('default', 'default', 'acceptEdits')],
    effectiveMode: 'default',
  });
  assert.equal(degraded.targetMode, 'acceptEdits');
  assert.equal(degraded.effectiveMode, 'default');
  assert.equal(degraded.fallback, true);
  assert.match(degraded.notice, /Auto 不可用/);
  assert.match(degraded.notice, /不会自动放行/);

  const stale = resolvePermissionModeNegotiation({
    desired: 'auto',
    options: [modeOption(null, 'default', 'auto')],
    effectiveMode: null,
  });
  assert.equal(stale.fallback, true);
  assert.match(stale.notice, /无法确认 Auto 已生效/);
  assert.equal(effectiveModeMatchesDesired('default', 'auto'), false);
  assert.equal(effectiveModeMatchesDesired('acceptEdits', 'auto'), false);
  assert.equal(effectiveModeMatchesDesired('workspace-write', 'auto'), false);
  assert.equal(effectiveModeMatchesDesired('auto', 'auto'), true);
  assert.equal(effectiveModeMatchesDesired('default', 'approval'), true);
  assert.match(describePermissionModeFallback('auto', 'acceptEdits', 'default'), /仅支持 acceptEdits（当前 default）/);
});

test('fallback explanation names the requested approval mode, never Auto', () => {
  const approval = resolvePermissionModeNegotiation({
    desired: 'approval',
    options: [modeOption('default', 'default', 'auto')],
    effectiveMode: 'auto',
  });
  assert.equal(approval.fallback, true);
  assert.match(approval.notice, /审批模式 未生效（当前 auto）/);
  assert.doesNotMatch(approval.notice, /Auto 不可用/);
  assert.match(approval.notice, /不会自动放行/);

  const unknown = describePermissionModeFallback('approval', null, null);
  assert.match(unknown, /无法确认 审批模式 已生效/);
  assert.doesNotMatch(unknown, /Auto/);
});

test('opts in only the local CodeBuddy ACP runtime', () => {
  assert.equal(supportsNativePermissionMode(codebuddy, approvalRuntime), true);
  assert.equal(supportsNativePermissionMode(codebuddy, {
    agent_id: 'codebuddy',
    entrypoints: { acp: { available: false } },
  }), false);
  assert.equal(supportsNativePermissionMode(codebuddy, {
    agent_id: 'codebuddy',
    entrypoints: { acp: { transport: 'workbuddy-http-acp', available: true } },
  }), false);
  assert.equal(supportsNativePermissionMode(codebuddy, {
    agent_id: 'codebuddy',
    entrypoints: { acp: { available: true } },
    runtime_provider: { availability: { login: 'required' } },
  }), false);
  assert.equal(supportsNativePermissionMode({ ...codebuddy, type: 'generic' }, approvalRuntime), false);
  assert.equal(supportsNativePermissionMode(codebuddy, undefined), false);
});
