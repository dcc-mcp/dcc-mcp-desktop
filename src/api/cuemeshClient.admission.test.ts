import { afterEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn();

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: unknown[]) => mockFetch(...args),
}));

import { cuemeshClient } from './cuemeshClient';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('CueMeshClient admission, provenance, and warm-pool APIs', () => {
  afterEach(() => {
    mockFetch.mockReset();
  });

  it('preserves typed chat eligibility without inferring it from availability or strings', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ agents: [
      { id: 'voxy-lead', name: 'Voxy', can_chat: true, available: false, available_pending: true },
      { id: 'tools', available: true, can_chat: false, avatar: 'rig' },
      { id: 'legacy', name: 'My Assistant', can_chat: 'false' },
    ] }));
    const [lead, tools, legacy] = await cuemeshClient.listAgents();
    expect(lead).toMatchObject({ id: 'voxy-lead', name: 'DCC Buddy', can_chat: true, available: false, available_pending: true });
    expect(tools).toMatchObject({ id: 'tools', can_chat: false, available: true, avatar: 'rig' });
    expect(legacy.name).toBe('My Assistant');
    expect(legacy.can_chat).toBeUndefined();
    expect(legacy.available).toBeUndefined();
  });

  it('reads fresh discovery evidence and does not confuse service recommendation with a saved choice', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({
      runtimes: [], installed_commands: [{ id: 'workbuddy', command: 'codebuddy', name: 'WorkBuddy' }],
      local_discovery: { runtimes: [{ id: 'workbuddy', availability: 'needs_login' }] },
      default_agent_id: 'codex', discovery_pending: true,
    })).mockResolvedValueOnce(jsonResponse({ default_agent_id: null }));
    const result = await cuemeshClient.listRuntimes(true);
    expect(mockFetch.mock.calls[0][0]).toMatch(/runtimes\?refresh=true$/);
    expect(result.inventory).toEqual({
      probes: [{ id: 'workbuddy', availability: 'needs_login' }], pending: true,
      installed: ['workbuddy'], serviceDefault: 'codex',
    });
    expect(await cuemeshClient.preferredAssistant()).toBeNull();
  });

  it('fetches and normalizes session provenance snapshots', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        session_id: 'ses_demo_1',
        bound: true,
        provenance: {
          schema_version: 1,
          session_id: 'ses_demo_1',
          agent_id: 'lead-agent',
          harness_id: 'acp',
          model: 'provider-a/model-1',
          effort: 'medium',
          permission_mode: 'default',
          project_dir: '/workspace/demo',
          bound_at: '2026-12-11T00:00:00Z',
        },
      }),
    );

    const res = await cuemeshClient.getSessionProvenance('ses_demo_1');
    expect(res.bound).toBe(true);
    expect(res.provenance?.model).toBe('provider-a/model-1');
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/v1\/sessions\/ses_demo_1\/provenance$/);
    expect((init as RequestInit | undefined)?.method ?? 'GET').toBe('GET');
  });

  it('evaluates live and hypothetical turn admission via POST /admit', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        session_id: 'ses_demo_2',
        mode: 'live',
        surface: 'direct-busy',
        state: {
          agent_present: true,
          agent_busy: true,
          thread_busy: true,
          thread_running: true,
          at_capacity: false,
          group_turn: false,
          parks_behind_coordination: false,
          room_working: true,
          thread_working: true,
          session_fenced: false,
        },
        decision: { action: 'steer' },
      }),
    );

    const res = await cuemeshClient.evaluateSessionAdmission('ses_demo_2', {
      surface: 'direct',
      message: { engine_can_steer: true },
    });
    expect(res.mode).toBe('live');
    expect(res.surface).toBe('direct-busy');
    expect(res.decision).toEqual({ action: 'steer' });
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/v1\/sessions\/ses_demo_2\/admit$/);
    expect((init as RequestInit).method).toBe('POST');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      surface: 'direct',
      message: { engine_can_steer: true },
    });
  });

  it('reads account-scoped Codex warm-pool telemetry', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        enabled: true,
        active_warm_sessions: 2,
        max_warm_sessions: 8,
        idle_ttl_secs: 600,
        session_ids: ['ses_a', 'ses_b'],
      }),
    );

    const status = await cuemeshClient.getCodexWarmPoolStatus();
    expect(status).toEqual({
      enabled: true,
      active_warm_sessions: 2,
      max_warm_sessions: 8,
      idle_ttl_secs: 600,
      session_ids: ['ses_a', 'ses_b'],
    });
    const [url] = mockFetch.mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/v1\/codex\/warm-pool$/);
  });
});
