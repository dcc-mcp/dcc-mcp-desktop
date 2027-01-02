import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const bundlePromise = esbuild.build({
  stdin: {
    resolveDir: repoRoot,
    loader: 'ts',
    contents: `
      export { cuemeshClient } from './src/api/cuemeshClient';
      export { useSessionPolicyStore } from './src/stores/sessionPolicy';
    `,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  logLevel: 'silent',
  plugins: [{
    name: 'stub-i18n',
    setup(build) {
      build.onResolve({ filter: /(\.\.\/i18n|\.\.\/\.\.\/i18n)$|^react-i18next$/ }, () => ({
        path: 'stub', namespace: 'policy-test-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'policy-test-stub' }, () => ({
        contents: 'export default { language: "en-US", t: (key) => key };',
        loader: 'js',
      }));
      build.onLoad({ filter: /config[\\/]dccCatalog\.ts$/ }, () => ({
        contents: `
          export const DCC_CATALOG = { products: [] };
          export const DCC_ECOSYSTEM_CATALOG = [];
          export const DCC_OFFICIAL_LOGO_MAP = {};
          export const normalizeDccKey = (key) => String(key ?? '').toLowerCase();
          export const exactDccKey = normalizeDccKey;
          export const resolveDccCatalogEntry = () => undefined;
          export const getFeaturedBindingTargets = () => [];
          export const getOriginHostOptions = () => [];
          export default DCC_CATALOG;
        `,
        loader: 'js',
      }));
      build.onResolve({ filter: /\.(css|svg|png)$/ }, args => ({
        path: args.path, namespace: 'policy-test-asset',
      }));
      build.onLoad({ filter: /.*/, namespace: 'policy-test-asset' }, () => ({
        contents: 'export default {};', loader: 'js',
      }));
    },
  }],
}).then(result => import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`));

function policyPayload(sessionId, revision, accountId = 'account-1') {
  return {
    session_id: sessionId, account_id: accountId, provider: 'codex-app-server', revision,
    sync_state: 'effective', desired: null, configured: null,
    effective: { sandbox: 'read-only', permission_mode: 'read-only', approval_policy: 'on-request' },
    revoked: false, proven_callable: true, last_source: 'native_readback',
    capabilities: {
      provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
      can_apply_approval_policy: true, can_apply_sandbox: true,
      supported_permission_modes: ['read-only', 'workspace-write'],
      supported_sandboxes: ['read-only', 'workspace-write'],
      supported_approval_policies: ['on-request', 'never'],
    },
  };
}

test('a transient policy outage recovers on a real local service without leaking across sessions', async () => {
  const states = new Map([['session-a', 503], ['session-b', 200], ['session-legacy', 404]]);
  let activeAccount = 'account-1';
  let payloadAccountOverride = null;
  const requests = [];
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    requests.push([req.method, pathname]);
    if (req.method !== 'GET') {
      res.writeHead(405);
      res.end();
      return;
    }
    if (pathname === '/api/v1/accounts/me') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ account_id: activeAccount, subject_id: 'operator', roles: ['owner'] }));
      return;
    }
    if (pathname === '/api/v1/sessions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        sessions: [
          { id: 'session-a', agent_id: 'lead', status: 'open' },
          { id: 'session-b', agent_id: 'lead', status: 'open' },
          { id: 'session-legacy', agent_id: 'lead', status: 'open' },
        ],
      }));
      return;
    }
    const match = /^\/api\/v1\/sessions\/([^/]+)\/policy$/.exec(pathname);
    if (match) {
      const id = decodeURIComponent(match[1]);
      const status = states.get(id) ?? 200;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(status === 200
        ? JSON.stringify(policyPayload(id, id === 'session-a' ? 2 : 1, payloadAccountOverride ?? activeAccount))
        : '{}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const { cuemeshClient, useSessionPolicyStore } = await bundlePromise;
    cuemeshClient.setEndpoint(`http://127.0.0.1:${port}`);
    const revision = cuemeshClient.getConnectionRevision();
    const scopeA = { sessionId: 'session-a', agentId: 'lead', connectionRevision: revision };
    const scopeB = { sessionId: 'session-b', agentId: 'lead', connectionRevision: revision };
    const scopeLegacy = { sessionId: 'session-legacy', agentId: 'lead', connectionRevision: revision };

    // 503 is a transient outage (unavailable), distinct from a verified 404 legacy host.
    const outage = await useSessionPolicyStore.getState().load(scopeA);
    assert.equal(outage.status, 'unavailable');
    assert.equal(outage.error, 'unavailable');

    const legacy = await useSessionPolicyStore.getState().load(scopeLegacy);
    assert.equal(legacy.status, 'unsupported');
    assert.equal(legacy.error, 'legacy');
    assert.equal(legacy.policy, null);

    // Other sessions remain unaffected while session-a is unavailable.
    const other = await useSessionPolicyStore.getState().load(scopeB);
    assert.equal(other.status, 'ready');
    assert.equal(other.error, null);
    assert.equal(other.policy.session_id, 'session-b');

    // Once the local service recovers, session-a loads cleanly.
    states.set('session-a', 200);
    const recovered = await useSessionPolicyStore.getState().load(scopeA);
    assert.equal(recovered.status, 'ready');
    assert.equal(recovered.error, null);
    assert.equal(recovered.policy.session_id, 'session-a');
    assert.equal(recovered.policy.revision, 2);

    // Cross-account isolation: a policy payload for a different account must fail closed.
    activeAccount = 'account-2';
    payloadAccountOverride = 'account-1';
    const mismatched = await useSessionPolicyStore.getState().load(scopeB);
    assert.equal(mismatched.status, 'stale');
    assert.equal(mismatched.error, 'stale');
    assert.equal(mismatched.policy, null);

    // Once account-2 reads its own payload, it succeeds without leaking account-1 state.
    payloadAccountOverride = null;
    const secondAccount = await useSessionPolicyStore.getState().load(scopeB);
    assert.equal(secondAccount.status, 'ready');
    assert.equal(secondAccount.policy.account_id, 'account-2');

    assert.ok(requests.length > 0);
    assert.ok(requests.every(([method]) => method === 'GET'));
    assert.equal(requests.filter(([, p]) => p.includes('/policy')).length, 6);
    useSessionPolicyStore.getState().clear();
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
