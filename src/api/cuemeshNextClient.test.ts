import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createIssue,
  deleteIssue,
  handshakeCustomRuntime,
  listIssuePrs,
  listIssues,
} from './cuemeshNextClient';

describe('cuemeshNextClient PR #107 Super Agent APIs', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forwards project, kind, parent_id, and structured q query parameters to listIssues', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          count: 0,
          items: [],
          sources: ['local'],
          projects: [{ name: 'SHOT', count: 3, open: 2, done: 1 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await listIssues({
      project: 'SHOT',
      kind: 'task',
      parent_id: 'iss_parent_1',
      q: 'is:open type:task',
    });

    expect(res.projects).toHaveLength(1);
    const url = String(fetchSpy.mock.calls[0]?.[0] ?? '');
    expect(url).toContain('/api/v1/issues?');
    expect(url).toContain('project=SHOT');
    expect(url).toContain('kind=task');
    expect(url).toContain('parent_id=iss_parent_1');
    expect(url).toContain('q=is%3Aopen+type%3Atask');
  });

  it('queries GET /api/v1/issues/prs for Orca PR inbox rows', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          count: 1,
          items: [
            {
              issue_id: 'iss_1',
              issue_key: 'CM-107',
              issue_title: 'Super Agent facade',
              issue_status: 'in_review',
              issue_kind: 'task',
              issue_priority: 'high',
              repo: 'dcc-mcp/cuemesh',
              number: 107,
              title: 'feat(super-agent): unified MCP facade',
              url: 'https://github.com/dcc-mcp/cuemesh/pull/107',
              status: 'open',
              ci_status: 'passing',
              linked_at: '2026-12-16T09:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await listIssuePrs({ status: 'open', ci_status: 'passing' });
    expect(res.count).toBe(1);
    expect(res.items[0]?.number).toBe(107);
    const url = String(fetchSpy.mock.calls[0]?.[0] ?? '');
    expect(url).toContain('/api/v1/issues/prs?');
    expect(url).toContain('status=open');
    expect(url).toContain('ci_status=passing');
  });

  it('sends Jira/Linear WorkItemKind, raw_type, and parent_id on createIssue', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          issue: {
            id: 'iss_sub_1',
            key: 'CM-108',
            title: 'Verify Maya playblast',
            kind: 'subtask',
            raw_type: 'Sub-task',
            parent_id: 'iss_parent_1',
            status: 'todo',
            priority: 'high',
            source: 'local',
            labels: [],
            bound_sessions: [],
            linked_prs: [],
            linked_artifacts: [],
            comments: [],
            metadata: { project: 'SHOT' },
            created_at: '2026-12-16T10:00:00Z',
            updated_at: '2026-12-16T10:00:00Z',
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const { issue: created } = await createIssue({
      title: 'Verify Maya playblast',
      kind: 'subtask',
      raw_type: 'Sub-task',
      parent_id: 'iss_parent_1',
      metadata: { project: 'SHOT' },
    });

    expect(created.kind).toBe('subtask');
    expect(created.parent_id).toBe('iss_parent_1');
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body ?? '{}'));
    expect(body).toMatchObject({
      title: 'Verify Maya playblast',
      kind: 'subtask',
      raw_type: 'Sub-task',
      parent_id: 'iss_parent_1',
      metadata: { project: 'SHOT' },
    });
  });

  it('defaults handshakeCustomRuntime to super-agent MCP facade mode', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          runtime_id: 'local-codex',
          format: 'codex_toml',
          mode: 'super-agent',
          server_name: 'cuemesh_super_agent',
          cuemesh_mcp_url: 'http://127.0.0.1:4200/mcp/super-agent',
          snippet: '[mcp_servers.cuemesh_super_agent]\nurl = "http://127.0.0.1:4200/mcp/super-agent"',
          applied: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await handshakeCustomRuntime('local-codex', { format: 'codex_toml' });
    expect(res.mode).toBe('super-agent');
    expect(res.cuemesh_mcp_url).toContain('/mcp/super-agent');
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body ?? '{}'));
    expect(body).toEqual({
      format: 'codex_toml',
      mode: 'super-agent',
      apply: false,
      target_path: undefined,
    });
  });

  it('deletes a local issue through the CueMesh issue contract', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ deleted: true, id: 'iss_1', count: 2 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(deleteIssue('iss_1')).resolves.toEqual({ deleted: true, id: 'iss_1', count: 2 });
    expect(fetchSpy.mock.calls[0]?.[1]?.method).toBe('DELETE');
    expect(String(fetchSpy.mock.calls[0]?.[0] ?? '')).toContain('/api/v1/issues/iss_1');
  });
});
