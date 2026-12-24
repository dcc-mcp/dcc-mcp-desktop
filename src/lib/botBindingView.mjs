// Both the optional Studio API and older/native clients can supply raw
// bindings. Only this display contract may cross into UI state or its cache.
function callbackForDisplay(row) {
  if (typeof row.callbackUrl !== 'string' || row.callbackUrl === row.webhookUrl) return '';
  try {
    const url = new URL(row.callbackUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash) return '';
    const id = encodeURIComponent(row.id);
    const channel = encodeURIComponent(row.cuemeshChannelId || row.id);
    const paths = [
      '/api/bot-bindings/' + id + '/' + row.platform + '/webhook',
      '/api/v1/channels/' + channel + '/ingress',
    ];
    return paths.includes(url.pathname) ? url.href : '';
  } catch {
    return '';
  }
}

const stringOrNull = value => typeof value === 'string' ? value : null;

// Legacy delivery failures could include the entire destination in lastStatus.
const publicStatuses = new Set([
  'ready', 'unconfigured', 'local_only', 'feed_dispatched', 'dispatch_failed',
  'queued', 'running', 'retry_wait', 'cancel_requested', 'cancelled', 'completed', 'failed',
]);

export function publicBotBinding(row) {
  return {
    id: stringOrNull(row.id) ?? '',
    agentId: stringOrNull(row.agentId) ?? 'voxy-lead',
    platform: stringOrNull(row.platform) ?? '',
    botName: stringOrNull(row.botName) ?? '',
    cuemeshChannelId: stringOrNull(row.cuemeshChannelId),
    enabled: row.enabled === true,
    autoReply: row.autoReply === true,
    callbackUrl: callbackForDisplay(row),
    sessionId: stringOrNull(row.sessionId),
    lastRunId: stringOrNull(row.lastRunId),
    lastStatus: publicStatuses.has(row.lastStatus) ? row.lastStatus : null,
    lastTriggeredAt: stringOrNull(row.lastTriggeredAt),
  };
}

export function publicBotBindings(rows) {
  return Array.isArray(rows)
    ? rows.filter(row => typeof row?.id === 'string' && row.id.trim()).map(publicBotBinding)
    : [];
}
