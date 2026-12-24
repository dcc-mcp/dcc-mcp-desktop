import { afterEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn();

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: unknown[]) => mockFetch(...args),
}));

import { cuemeshClient } from './cuemeshClient';
import type { BotChannelBinding, FeedCuratedItem } from '../types/workbench';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const item: FeedCuratedItem = {
  id: 'gh_1',
  sourceKind: 'github',
  topicTag: 'MCP',
  title: 'Release',
  summaryBeforeLink: 'dcc-mcp/',
  linkText: 'dcc-mcp-desktop',
  linkUrl: 'https://example.test/release',
  summaryAfterLink: ' shipped',
  publishedAt: '2026-12-21T00:00:00Z',
  coverImageUrl: null,
  packageCard: null,
  metrics: {},
  actionKind: 'discuss',
  actionLabel: 'Discuss',
  chatPrompt: 'Analyze',
  liked: false,
};

function binding(overrides: Partial<BotChannelBinding>): BotChannelBinding {
  return {
    id: 'ch_wecom',
    agentId: 'voxy-lead',
    platform: 'wecom',
    botName: 'WeCom bot',
    enabled: true,
    autoReply: true,
    callbackUrl: 'http://127.0.0.1:7474/api/v1/channels/ch_wecom/ingress',
    ...overrides,
  };
}

describe('dispatchFeedDigestViaCueMeshChannels session handling', () => {
  afterEach(() => {
    mockFetch.mockReset();
  });

  it('fails fast for a WeCom channel without an active session', async () => {
    const report = await cuemeshClient.dispatchFeedDigestViaCueMeshChannels(
      [item],
      [binding({})],
    );
    expect(report.ok).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      delivered: false,
      httpStatus: null,
      transport: 'cuemesh-channel',
    });
    expect(report.results[0].error).toContain('session_id');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('sends a configured active session for a WeCom channel', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ status: 'sent' }));
    const report = await cuemeshClient.dispatchFeedDigestViaCueMeshChannels(
      [item],
      [binding({ sessionId: 'ses_live_1' })],
    );
    expect(report.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(mockFetch.mock.calls[0][1]?.body));
    expect(body.session_id).toBe('ses_live_1');
  });

  it('still uses the direct webhook-independent path for non-WeCom channels', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ status: 'sent' }));
    const report = await cuemeshClient.dispatchFeedDigestViaCueMeshChannels(
      [item],
      [binding({ id: 'ch_feishu', platform: 'feishu' })],
    );
    expect(report.ok).toBe(true);
    const body = JSON.parse(String(mockFetch.mock.calls[0][1]?.body));
    expect(body.session_id).toBeNull();
  });
});
