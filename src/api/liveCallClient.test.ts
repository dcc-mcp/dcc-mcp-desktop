import { afterEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn();
const { status, startService } = vi.hoisted(() => ({ status: vi.fn(), startService: vi.fn() }));
vi.mock('./workbenchCommands', async (load) => ({
  ...await load<typeof import('./workbenchCommands')>(),
  getCueMeshHostStatus: status,
  startEcosystemService: startService,
}));

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: unknown[]) => mockFetch(...args),
}));

import { setDesktopCueMeshOrigin } from '../platform/platformAdapter';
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
    status.mockReset();
    startService.mockReset();
    vi.unstubAllGlobals();
    setDesktopCueMeshOrigin('http://127.0.0.1:7474');
  });

  it('uses the Desktop listener when storage still contains the old loopback default', async () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search: '' },
      localStorage: { getItem: (key: string) => key === 'cuemesh_base_url' ? 'http://127.0.0.1:7474' : null },
    });
    setDesktopCueMeshOrigin('http://127.0.0.1:19787');
    mockFetch.mockResolvedValueOnce(jsonResponse({}));

    await getCueMeshLiveConfig();

    expect(mockFetch.mock.calls[0]?.[0]).toBe('http://127.0.0.1:19787/api/v1/live/config');
  });

  function desktopWindow(search = '') {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search },
      localStorage: { getItem: () => null },
    });
  }

  it('prepares an IPv6 loopback listener without falling back to the default address', async () => {
    desktopWindow();
    status.mockResolvedValueOnce({
      online: true, port: 19787, loopback_url: 'http://[::1]:19787',
    });
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'v6' }));
    await startCueMeshLiveSession({ sdp: 'offer' });
    expect(mockFetch.mock.calls[0]?.[0]).toBe('http://[::1]:19787/api/v1/live/sessions');
  });

  it('waits for a cold Desktop listener and sends one offer to its actual port', async () => {
    desktopWindow();
    status.mockResolvedValueOnce({ online: false }).mockResolvedValueOnce({
      online: true, port: 19787, loopback_url: 'http://127.0.0.1:19787',
    });
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'one' }));
    await startCueMeshLiveSession({ sdp: 'offer' });
    expect(startService).toHaveBeenCalledWith('cuemesh');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe('http://127.0.0.1:19787/api/v1/live/sessions');
    mockFetch.mockResolvedValueOnce(jsonResponse({}));
    await getCueMeshLiveConfig();
    expect(mockFetch.mock.calls[1]?.[0]).toBe('http://127.0.0.1:19787/api/v1/live/config');
  });

  it('shares a pending service start without sharing independent SDP offers', async () => {
    desktopWindow();
    status.mockResolvedValueOnce({ online: false }).mockResolvedValueOnce({
      online: true, port: 19787, loopback_url: 'http://127.0.0.1:19787',
    });
    let ready!: () => void;
    startService.mockReturnValueOnce(new Promise<void>((resolve) => { ready = resolve; }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'one' }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'two' }));
    const calls = ['offer-a', 'offer-b'].map((sdp) => startCueMeshLiveSession({ sdp }));
    await vi.waitFor(() => expect(startService).toHaveBeenCalledTimes(1));
    expect(mockFetch).not.toHaveBeenCalled();
    ready();
    await Promise.all(calls);
    expect(mockFetch.mock.calls.map(([, init]) => JSON.parse(init.body).sdp)).toEqual([
      'offer-a', 'offer-b',
    ]);
    expect(startService).toHaveBeenCalledTimes(1);
  });

  it('never replays a live session POST when the response is lost', async () => {
    desktopWindow();
    status.mockResolvedValue({ online: true, port: 7474, loopback_url: 'http://127.0.0.1:7474' });
    mockFetch.mockRejectedValueOnce(new Error('lost response'));
    await expect(startCueMeshLiveSession({ sdp: 'offer' })).rejects.toMatchObject({
      code: 'runtime_unreachable',
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(startService).not.toHaveBeenCalled();
  });

  it('does not send credentials or an offer to a changed or unready service', async () => {
    desktopWindow();
    for (const host of [
      { online: false, port: 7474, loopback_url: 'http://127.0.0.1:7474' },
      { online: true, port: 7474, loopback_url: 'http://elsewhere.invalid:7474' },
      { online: true, port: 99999, loopback_url: 'http://127.0.0.1:99999' },
    ]) {
      status.mockResolvedValue(host);
      await expect(startCueMeshLiveSession({ sdp: 'offer' })).rejects.toMatchObject({
        code: 'runtime_unreachable',
      });
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('preserves a deliberately selected remote voice service', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'remote' }));
    await startCueMeshLiveSession({ sdp: 'offer' });
    expect(status).not.toHaveBeenCalled();
    expect(mockFetch.mock.calls[0]?.[0]).toBe('https://voice.example.invalid/api/v1/live/sessions');
  });

  it('cancels local launch when the selected connection changes in flight', async () => {
    desktopWindow();
    status.mockImplementationOnce(async () => {
      desktopWindow('?cuemesh=https://other.example.invalid');
      return { online: true, port: 7474, loopback_url: 'http://127.0.0.1:7474' };
    });
    await expect(startCueMeshLiveSession({ sdp: 'offer' })).rejects.toMatchObject({
      code: 'runtime_changed',
    });
    expect(mockFetch).not.toHaveBeenCalled();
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
