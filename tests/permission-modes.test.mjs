import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTO_PERMISSION_MODE_CANDIDATES,
  describePermissionModeFallback,
  effectiveModeMatchesDesired,
  flattenPermissionOptionValues,
  isPermissionAcpOption,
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

test('negotiates Auto against advertised native modes without granting unrestricted access', () => {
  const auto = modeOption('default', 'default', 'bypassPermissions');
  assert.equal(selectNativePermissionMode(auto, 'auto'), 'bypassPermissions');
  assert.equal(selectNativePermissionMode(modeOption('default', 'default', 'acceptEdits'), 'auto'), 'acceptEdits');
  assert.equal(selectNativePermissionMode(modeOption('default', 'default', 'plan'), 'auto'), null);
  assert.equal(AUTO_PERMISSION_MODE_CANDIDATES[0], 'auto');
});

test('negotiates approval mode and preserves the current non-auto mode', () => {
  assert.equal(selectNativePermissionMode(modeOption('default', 'default', 'auto'), 'approval'), 'default');
  assert.equal(selectNativePermissionMode(modeOption('plan', 'plan', 'auto'), 'approval'), 'plan');
  assert.equal(selectNativePermissionMode(modeOption('default', 'auto', 'bypassPermissions'), 'approval'), null);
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
  assert.equal(effectiveModeMatchesDesired('acceptEdits', 'auto'), true);
  assert.equal(effectiveModeMatchesDesired('default', 'approval'), true);
  assert.match(describePermissionModeFallback('acceptEdits', 'default'), /仅支持 acceptEdits（当前 default）/);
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
