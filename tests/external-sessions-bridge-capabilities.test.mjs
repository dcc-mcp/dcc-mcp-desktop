import assert from 'node:assert/strict';
import test from 'node:test';

import {
  listExternalProviders,
  resolveContinuePlan,
} from '../scripts/externalSessionsBridge.mjs';

test('desktop bridge keeps native resume capability aligned with CueMesh', () => {
  const providers = new Map(listExternalProviders().providers.map((provider) => [provider.id, provider]));

  assert.equal(providers.get('codex').capabilities.can_native_resume, true);
  assert.equal(providers.get('claude-code').capabilities.can_native_resume, true);
  for (const source of ['codebuddy', 'workbuddy']) {
    assert.equal(providers.get(source).capabilities.can_native_resume, false, source);
    assert.equal(providers.get(source).capabilities.native_resume_mode, 'fork_only', source);
    assert.equal(providers.get(source).resume_command ?? null, null, source);
    const plan = resolveContinuePlan(source, source, { can_native_resume: false });
    assert.equal(plan.mode, 'fork', source);
    assert.equal(plan.bidirectional, false, source);
  }
});
