import { afterEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn();

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: unknown[]) => mockFetch(...args),
}));

import { cuemeshClient } from './cuemeshClient';
import {
  getCueMeshLiveConfig,
  patchCueMeshLiveConfig,
  startCueMeshLiveSession,
} from './liveCallClient';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Live voice config and inline approval API clients', () => {
  afterEach(() => {
    mockFetch.mockReset();
  });

  it('reads and updates separate voice and execution models via /api/v1/live/config', async () => {
    const configPayload = {
      approval: { mode: 'voice' as const, voice_max_risk: 'write' as const, always_ui: ['delete'] },
      voice_model: 'gpt-realtime',
      voice: 'coral',
      execution_model: 'gpt-5.4',
      execution_effort: 'high',
    };

    mockFetch.mockResolvedValueOnce(jsonResponse(configPayload));
    const fetched = await getCueMeshLiveConfig();
    expect(fetched).toEqual(configPayload);
    expect(String(mockFetch.mock.calls[0]![0])).toMatch(/\/api\/v1\/live\/config$/);

    mockFetch.mockResolvedValueOnce(jsonResponse(configPayload));
    const saved = await patchCueMeshLiveConfig(configPayload);
    expect(saved.voice_model).toBe('gpt-realtime');
    expect(saved.execution_model).toBe('gpt-5.4');
    const [patchUrl, patchInit] = mockFetch.mock.calls[1]!;
    expect(String(patchUrl)).toMatch(/\/api\/v1\/live\/config$/);
    expect((patchInit as RequestInit).method).toBe('PATCH');
    expect(JSON.parse(String((patchInit as RequestInit).body))).toEqual(configPayload);
  });

  it('forwards voiceModel and execution model options on startCueMeshLiveSession', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        callId: 'call_1',
        sessionId: 'ses_1',
        agentId: 'voxy-lead',
        provider: 'codex',
        voice: 'juniper',
        voiceModel: 'gpt-realtime',
        model: 'gpt-5.4',
        effort: 'high',
        sdp: 'v=0\r\nanswer',
        eventsUrl: '/api/v1/live/sessions/call_1/events',
      }),
    );

    const started = await startCueMeshLiveSession({
      sdp: 'v=0\r\noffer',
      sessionId: 'ses_1',
      agentId: 'voxy-lead',
      voice: 'juniper',
      voiceModel: 'gpt-realtime',
      model: 'gpt-5.4',
      effort: 'high',
      permissionMode: 'approval',
    });

    expect(started.voiceModel).toBe('gpt-realtime');
    expect(started.model).toBe('gpt-5.4');
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/v1\/live\/sessions$/);
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
      voice: 'juniper',
      voiceModel: 'gpt-realtime',
      model: 'gpt-5.4',
      effort: 'high',
      permissionMode: 'approval',
    });
  });

  it('lists pending session approvals and submits approval decisions', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        session_id: 'ses_1',
        approvals: [
          {
            approval_id: 'appr_1',
            session_id: 'ses_1',
            run_id: 'run_1',
            title: 'Run command: ls -la',
            detail: 'Inspect workspace directory',
            options: [
              { id: 'accept', label: 'Allow once', kind: 'allow_once' },
              { id: 'decline', label: 'Decline', kind: 'reject_once' },
            ],
          },
        ],
      }),
    );

    const pending = await cuemeshClient.listSessionApprovals('ses_1');
    expect(pending).toHaveLength(1);
    expect(pending[0]?.approval_id).toBe('appr_1');
    expect(pending[0]?.options[0]?.id).toBe('accept');
    expect(String(mockFetch.mock.calls[0]![0])).toMatch(/\/api\/v1\/sessions\/ses_1\/approvals$/);

    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        run_id: 'run_1',
        approval_id: 'appr_1',
        option_id: 'accept',
        status: 'resolved',
      }),
    );

    const decision = await cuemeshClient.decideRunApproval('run_1', 'appr_1', 'accept');
    expect(decision.status).toBe('resolved');
    const [decideUrl, decideInit] = mockFetch.mock.calls[1]!;
    expect(String(decideUrl)).toMatch(/\/api\/v1\/runs\/run_1\/approvals\/appr_1$/);
    expect((decideInit as RequestInit).method).toBe('POST');
    expect(JSON.parse(String((decideInit as RequestInit).body))).toEqual({ option_id: 'accept' });
  });
});
