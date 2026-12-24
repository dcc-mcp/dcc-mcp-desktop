import { describe, expect, it } from 'vitest';
import { DEFAULT_PR_ACTION_HOOKS, renderPrHookPrompt } from './prActionHooks';
import type { LivePrItem } from '../types/assay';

const samplePr: LivePrItem = {
  id: 'dcc-mcp/cuemesh#104',
  repo: 'dcc-mcp/cuemesh',
  org: 'dcc-mcp',
  number: 104,
  title: 'feat: disable built-in web UI by default',
  body: 'Summary text',
  url: 'https://github.com/dcc-mcp/cuemesh/pull/104',
  author: 'loonghao',
  head_ref: 'feat/configurable-web-ui',
  base_ref: 'main',
  state: 'open_ready',
  raw_state: 'OPEN',
  is_draft: false,
  checks_passed: 11,
  checks_total: 11,
  checks_failed: 0,
  checks_pending: 0,
  checks: [],
  reviewers: [],
  files: [],
  changed_files: 6,
  unresolved_threads: 0,
  mergeable: 'MERGEABLE',
  updated_at: '2026-12-15T13:00:00Z',
  merged_at: null,
  additions: 401,
  deletions: 12,
  ci_summary: '11/11 checks green',
};

describe('prActionHooks', () => {
  it('binds record-demo banner hook to official stagecut skill by default', () => {
    const demoHook = DEFAULT_PR_ACTION_HOOKS.find((h) => h.id === 'pr-record-demo');
    expect(demoHook).toBeDefined();
    expect(demoHook?.skillId).toBe('stagecut');
    expect(demoHook?.slot).toBe('banner_primary');
    expect(demoHook?.enabled).toBe(true);

    const rendered = renderPrHookPrompt(demoHook!, samplePr);
    expect(rendered).toContain('stagecut');
    expect(rendered).toContain('dcc-mcp/cuemesh#104');
    expect(rendered).toContain('feat/configurable-web-ui');
    expect(rendered).toContain('https://github.com/dcc-mcp/cuemesh/pull/104');
  });
});
