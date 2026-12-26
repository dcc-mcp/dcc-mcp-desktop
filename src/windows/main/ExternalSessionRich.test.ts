import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildProjectSessionTree } from '@auroraview/agent-ui/session-tree';
import { RichMarkdown } from '../../components/RichMarkdown';
import {
  buildExternalSessionInspectorData,
  extractGithubPrLinks,
  formatExternalTurnDuration,
  formatResumeReceiptBadges,
  isValidImageDataUrl,
  normalizeExternalImagePictures,
} from './ExternalSessionLiveView';
import type {
  LiveExternalMessage,
  LiveExternalSessionSummary,
} from '../../types/externalSessions';

function makeSession(
  overrides: Partial<LiveExternalSessionSummary>,
): LiveExternalSessionSummary {
  const id = overrides.external_id ?? 'sess-1';
  return {
    id: `ext:codex:${id}`,
    source: 'codex',
    external_id: id,
    title: 'Confirm project context',
    preview: 'preview',
    project_dir: 'F:/github/dcc-cua',
    space_name: 'dcc-cua',
    git_branch: 'task/guarded-dcc-workflows',
    updated_at: '2026-12-17T06:00:00.000Z',
    updated_epoch: 1797487200,
    message_count: 6,
    file_path: `/fake/${id}.jsonl`,
    resume_command: `codex resume ${id}`,
    ...overrides,
  };
}

describe('ExternalSession rich rendering & project/sub-agent tree', () => {
  it('renders Mermaid flowcharts inside RichMarkdown using Studio SVG diagrams', () => {
    const md = [
      'Architecture overview:',
      '',
      '```mermaid',
      'flowchart LR',
      '  GK[GuideKit Engine] --> THIRD[Third-Party Apps]',
      '  GK --> BUDDY[DCC Buddy]',
      '  CUA[dcc-cua Engine] --> BUDDY',
      '```',
    ].join('\n');

    const html = renderToStaticMarkup(createElement(RichMarkdown, { content: md }));
    expect(html).toContain('av-diagram');
    expect(html).toContain('av-diagram-svg');
    expect(html).toContain('GuideKit Engine');
    expect(html).toContain('DCC Buddy');
  });

  it('renders spreadsheet/document file links as elevated AgentFileArtifactCard blocks', () => {
    const md = '[Willow-Benchmark.xlsx](file:///F:/bench/Willow-Benchmark.xlsx)';
    const html = renderToStaticMarkup(createElement(RichMarkdown, { content: md }));
    expect(html).toContain('av-artifact-card');
    expect(html).toContain('Willow-Benchmark.xlsx');
    expect(html).toContain('Excel');
  });

  it('normalizes local paths, file URIs, and data URLs into deduplicated gallery pictures', () => {
    const pics = normalizeExternalImagePictures([
      { src: 'file:///C:/Users/demo/render.png', alt: 'Viewport render' },
      { src: 'C:/Users/demo/render.png', alt: 'Duplicate path' },
      { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'Inline snapshot' },
      { src: 'https://example.com/shot.webp', alt: 'Remote shot' },
    ]);
    expect(pics).toHaveLength(3);
    expect(pics[0]?.src).toContain('/api/media?path=C%3A%2FUsers%2Fdemo%2Frender.png');
    expect(pics[0]?.alt).toBe('Viewport render');
    expect(pics[1]?.src).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(pics[2]?.src).toBe('https://example.com/shot.webp');
  });

  it('rejects malformed or spoofed data URL image bytes and formats accepted receipts', () => {
    expect(isValidImageDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isValidImageDataUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true);
    expect(isValidImageDataUrl('data:image/webp;base64,UklGRAAA')).toBe(true);
    expect(isValidImageDataUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isValidImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);

    const filtered = normalizeExternalImagePictures([
      { src: 'data:image/png;base64,AAAA', alt: 'Corrupt PNG' },
      { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'Valid PNG' },
    ]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.alt).toBe('Valid PNG');

    expect(
      formatResumeReceiptBadges({
        provider: 'claude-cli',
        model: 'claude-sonnet-4-5',
        cwd: 'P:/repo',
        permission_mode: 'default',
        session_id: 'claude-42',
        resumed: true,
      }),
    ).toEqual([
      'provider=claude-cli',
      'model=claude-sonnet-4-5',
      'cwd=P:/repo',
      'permission=default',
      'session=claude-42',
      'resumed=true',
    ]);
  });

  it('formats elapsed turn durations cleanly across seconds, minutes, and hours', () => {
    expect(
      formatExternalTurnDuration('2026-12-17T06:00:00.000Z', '2026-12-17T06:00:47.000Z'),
    ).toBe('47s');
    expect(
      formatExternalTurnDuration('2026-12-17T06:00:00.000Z', '2026-12-17T06:01:42.000Z'),
    ).toBe('1m 42s');
    expect(
      formatExternalTurnDuration('2026-12-17T00:00:00.000Z', '2026-12-17T07:11:34.000Z'),
    ).toBe('7h 11m 34s');
    expect(
      formatExternalTurnDuration('2026-12-17T06:05:00.000Z', '2026-12-17T06:00:00.000Z'),
    ).toBeUndefined();
  });

  it('extracts deduplicated PRs and links parent + child sub-agents for the session inspector', () => {
    const parent = makeSession({ external_id: 'root-1', title: 'Confirm project context' });
    const bacon = makeSession({
      external_id: 'sub-bacon',
      parent_session_id: 'root-1',
      agent_nickname: 'Bacon',
      agent_role: 'worker',
      is_subagent: true,
      updated_epoch: 1797487250,
    });
    const laplace = makeSession({
      external_id: 'sub-laplace',
      parent_session_id: 'root-1',
      agent_nickname: 'Laplace',
      agent_role: 'worker',
      is_subagent: true,
      git_branch: 'task/skydive-dcc-window',
      updated_epoch: 1797487290,
    });

    const messages: LiveExternalMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        text: [
          '- https://github.com/dcc-mcp/dcc-cua/pull/556 merged',
          '- https://github.com/dcc-mcp/dcc-mcp-core/pull/1106 open',
          '- https://github.com/dcc-mcp/dcc-cua/pull/556 duplicate',
        ].join('\n'),
        timestamp: '2026-12-17T06:05:00.000Z',
        model: 'gpt-5',
      },
    ];

    expect(extractGithubPrLinks(messages)).toEqual([
      {
        id: 'https://github.com/dcc-mcp/dcc-cua/pull/556',
        title: 'dcc-mcp/dcc-cua #556',
        status: 'merged',
        url: 'https://github.com/dcc-mcp/dcc-cua/pull/556',
      },
      {
        id: 'https://github.com/dcc-mcp/dcc-mcp-core/pull/1106',
        title: 'dcc-mcp/dcc-mcp-core #1106',
        status: 'open',
        url: 'https://github.com/dcc-mcp/dcc-mcp-core/pull/1106',
      },
    ]);

    const inspector = buildExternalSessionInspectorData({
      activeSession: laplace,
      activeMessages: messages,
      sessions: [parent, bacon, laplace],
      effectiveSpace: {
        spaceName: 'dcc-cua',
        projectDir: 'F:/github/dcc-cua',
        gitBranch: 'task/skydive-dcc-window',
      },
    });
    expect(inspector.parentSession?.external_id).toBe('root-1');
    expect(inspector.relatedSubagents.map((s) => s.agent_nickname)).toEqual(['Laplace', 'Bacon']);
    expect(inspector.changes).toHaveLength(2);
    expect(inspector.prs).toHaveLength(2);
  });

  it('folds project sessions and spawned sub-agents into an Orca-style project tree', () => {
    const groups = buildProjectSessionTree([
      {
        id: 'ext:codex:root-1',
        externalId: 'root-1',
        title: 'Confirm project context',
        provider: 'codex',
        projectDir: 'F:/github/dcc-cua',
        projectName: 'dcc-cua',
        branch: 'task/guarded-dcc-workflows',
        updatedEpoch: 200,
      },
      {
        id: 'ext:codex:sub-1',
        externalId: 'sub-1',
        parentId: 'root-1',
        title: 'Confirm project context',
        agentNickname: 'Bacon',
        isSubagent: true,
        provider: 'codex',
        projectDir: 'F:/github/dcc-cua',
        projectName: 'dcc-cua',
        branch: 'task/guarded-dcc-workflows',
        updatedEpoch: 199,
      },
      {
        id: 'ext:codex:sub-2',
        externalId: 'sub-2',
        parentId: 'root-1',
        title: 'Confirm project context',
        agentNickname: 'Nietzsche',
        isSubagent: true,
        provider: 'codex',
        projectDir: 'F:/github/dcc-cua',
        projectName: 'dcc-cua',
        branch: 'task/guarded-dcc-workflows',
        updatedEpoch: 198,
      },
      {
        id: 'ext:claude-code:c1',
        externalId: 'c1',
        title: 'sandlance',
        provider: 'claude-code',
        projectDir: 'F:/github/claude-test',
        projectName: 'claude-test',
        branch: 'sandlance',
        updatedEpoch: 180,
      },
      {
        id: 'ext:codex:c2',
        externalId: 'c2',
        title: 'cornetfish',
        provider: 'codex',
        projectDir: 'F:/github/claude-test',
        projectName: 'claude-test',
        branch: 'cornetfish',
        updatedEpoch: 170,
      },
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]?.name).toBe('dcc-cua');
    expect(groups[0]?.sessions).toHaveLength(1);
    expect(groups[0]?.sessions[0]?.children.map((c) => c.item.agentNickname)).toEqual([
      'Bacon',
      'Nietzsche',
    ]);
    expect(groups[1]?.name).toBe('claude-test');
    expect(groups[1]?.providers).toEqual(['claude-code', 'codex']);
  });
});
