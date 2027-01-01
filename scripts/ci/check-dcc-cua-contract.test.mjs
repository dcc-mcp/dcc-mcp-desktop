import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDccCuaContract } from './check-dcc-cua-contract.mjs';

function fixture(overrides = {}) {
  return {
    sidecars: { binaries: [{ name: 'dcc-cua', releaseTag: 'v1.36.1' }] },
    cliVersion: 'dcc-cua 1.36.1',
    ping: { host_version: '1.36.1', protocol_version: 1 },
    manifest: {
      version: '1.36.1',
      protocol_version: 1,
      host: {
        capabilities: ['exact_window_state', 'session_health', 'scoped_raw_input', 'background_first_input_delivery'],
        session_health: {
          components: ['interactive_input', 'exact_target_window', 'action_evidence_epoch', 'transition_sequence'],
          fresh_observation_required: true,
          safe_to_input_authority: 'preflight_only',
          state_changed_during_probe_blocker: 'state_changed_during_probe',
        },
        task_authorization: {
          exact_window_identity: true,
          expiry_and_revocation_checked_per_action: true,
        },
      },
    },
    ...overrides,
  };
}

test('dcc-cua contract accepts aligned versions and fail-closed input guards', () => {
  const result = validateDccCuaContract(fixture());
  assert.equal(result.ok, true);
  assert.deepEqual(result.versions, {
    pinned: '1.36.1', cli: '1.36.1', host: '1.36.1', manifest: '1.36.1',
  });
});

test('dcc-cua contract rejects CLI/Host drift', () => {
  const result = validateDccCuaContract(fixture({ ping: { host_version: '1.36.1', protocol_version: 1 }, cliVersion: 'dcc-cua 1.37.1' }));
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /version mismatch/);
});

test('dcc-cua contract rejects runtimes that cannot fail closed on target changes', () => {
  const data = fixture();
  data.manifest.host.session_health.state_changed_during_probe_blocker = 'ignored';
  const result = validateDccCuaContract(data);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.includes('must block input')));
});
