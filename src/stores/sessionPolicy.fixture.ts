/** Offline send fixtures expose only the signed account, open owner index and policy GETs. */
import { cuemeshClient } from '../api/cuemeshClient';
import { useWorkbenchStore } from './useWorkbenchStore';

export function policyFixtureResponse(url: string, init?: RequestInit): Response | undefined {
  if (init?.method !== 'GET') return;
  const api = cuemeshClient.getBaseUrl() + '/api/v1';
  const { threads, cuemeshRuntimes } = useWorkbenchStore.getState();
  if (url === api + '/accounts/me') {
    return Response.json({ account_id: 'fixture', subject_id: 'operator', roles: ['owner'] });
  }
  if (url === api + '/sessions') {
    return Response.json({ sessions: threads.map(t => ({ id: t.cuemeshSessionId, agent_id: t.agentId, status: 'open' })) });
  }
  const owner = threads.find(t => url === api + '/sessions/' + encodeURIComponent(t.cuemeshSessionId) + '/policy');
  if (!owner) return;
  const provider = cuemeshRuntimes.find(r => r.agent_id === owner.agentId)?.entrypoints?.acp?.protocol;
  if (!provider) return new Response(null, { status: 404 });
  const codex = provider === 'codex-app-server';
  return Response.json({
    session_id: owner.cuemeshSessionId, account_id: 'fixture', provider, revision: 0,
    sync_state: 'declared', desired: null, configured: null, effective: null, proven_callable: false, revoked: false,
    capabilities: { provider, can_apply_permission_mode: true, can_readback_native: true,
      can_apply_sandbox: codex, can_apply_approval_policy: codex,
      supported_sandboxes: codex ? ['read-only', 'workspace-write'] : [],
      supported_approval_policies: codex ? ['on-request'] : [],
      supported_permission_modes: codex ? ['read-only', 'workspace-write'] : ['default', 'plan', 'acceptEdits'] },
  });
}

export async function policyOnlyFetch(url: string, init?: RequestInit): Promise<Response> {
  const response = policyFixtureResponse(url, init);
  if (!response) throw new TypeError('Unexpected offline request');
  return response;
}
