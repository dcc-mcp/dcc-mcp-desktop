import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { read, type Request } from './client';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const bridge = vi.mocked(invoke);
const connection = { baseUrl: 'https://gateway.invalid', token: 'fixture' };

describe('CueMesh workspace request boundary', () => {
  beforeEach(() => { bridge.mockReset(); });

  it('forwards the scoped output cursor and propagates a denied read without fallback', async () => {
    const output: Request = {
      kind: 'workspace', op: 'output', session_id: 'chat', artifact_id: 'log', read_token: 'output-fixture',
      start_line: 12, char_offset: 7,
    };
    bridge.mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
    await expect(read(connection, { ...output })).rejects.toThrow('403 Forbidden');
    expect(bridge.mock.calls).toEqual([['cuemesh_request', { ...connection, request: output }]]);
  });

  it('keeps a task file read bound to its exact remote instance and never retries a rejected read locally', async () => {
    const file: Request = {
      kind: 'workspace', op: 'node_file', node_id: 'ssh:builder', instance_id: 'linux-01', runtime_version: '0.17.0',
      run_id: 'node_0123456789abcdef0123456789abcdef', attempt: 1, cwd: '/task/checkout',
      base_commit: '01234567', path: 'reports/result.txt',
    };
    const submitted = structuredClone(file);
    bridge.mockRejectedValueOnce('CueMesh workspace returned HTTP 409 Conflict');
    await expect(read(connection, file)).rejects.toBe('CueMesh workspace returned HTTP 409 Conflict');
    expect(bridge.mock.calls).toStrictEqual([['cuemesh_request', { ...connection, request: submitted }]]);
  });
});
