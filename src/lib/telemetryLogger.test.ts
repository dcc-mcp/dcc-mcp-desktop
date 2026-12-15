import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearTelemetryLogs,
  endSpan,
  exportTelemetryJson,
  getTelemetryLogs,
  getTelemetryPerfSnapshot,
  getTelemetrySummary,
  getTraceWaterfall,
  logTelemetry,
  sanitizeMessage,
  sanitizeMeta,
  sanitizeUrl,
  startSpan,
} from './telemetryLogger';

describe('telemetryLogger', () => {
  beforeEach(() => {
    clearTelemetryLogs();
  });

  it('redacts sensitive query parameters and nested metadata keys', () => {
    expect(sanitizeUrl('http://127.0.0.1:4190/api/v1/live?token=secret123&mode=auto')).toBe(
      'http://127.0.0.1:4190/api/v1/live?token=%5BREDACTED%5D&mode=auto',
    );
    const cleaned = sanitizeMeta({
      authorization: 'Bearer xyz',
      apiKey: 'sk-1234',
      sdp: 'v=0 ...',
      nested: { cookie: 'sid=abc', safe: 'ok' },
    }) as Record<string, unknown>;
    expect(cleaned.authorization).toBe('[REDACTED]');
    expect(cleaned.apiKey).toBe('[REDACTED]');
    expect(cleaned.sdp).toBe('[REDACTED]');
    expect((cleaned.nested as Record<string, unknown>).cookie).toBe('[REDACTED]');
    expect((cleaned.nested as Record<string, unknown>).safe).toBe('ok');
  });

  it('redacts credentials embedded in free-form error messages', () => {
    expect(sanitizeMessage('Request failed: https://example.invalid/?token=review-secret')).toBe(
      'Request failed: https://example.invalid/?token=[REDACTED]',
    );
    expect(sanitizeMessage('Unauthorized: Bearer sk-abc123')).toBe(
      'Unauthorized: Bearer [REDACTED]',
    );
    expect(sanitizeMessage('apiKey=sk-1234 failed')).toBe('apiKey=[REDACTED] failed');
  });

  it('records structured entries, filters them, and computes accurate summaries', () => {
    logTelemetry({
      category: 'http',
      action: 'GET /api/v1/sessions',
      durationMs: 42.34,
      status: 200,
      ok: true,
    });
    logTelemetry({
      category: 'http',
      action: 'POST /api/v1/runs',
      durationMs: 2450,
      status: 500,
      ok: false,
      meta: { error: 'backend timeout' },
    });
    logTelemetry({
      category: 'live-call',
      action: 'live.environment.switched',
      meta: { railView: 'feed' },
    });

    const httpOnly = getTelemetryLogs({ category: 'http' });
    expect(httpOnly).toHaveLength(2);
    expect(httpOnly[0].durationMs).toBe(42.3);

    const summary = getTelemetrySummary();
    expect(summary.buffered).toBe(3);
    expect(summary.httpErrors).toBe(1);
    expect(summary.slowRequests).toBe(1);
    expect(summary.lastError?.action).toBe('POST /api/v1/runs');

    const exported = JSON.parse(exportTelemetryJson({ category: 'live-call' }));
    expect(exported.entries).toHaveLength(1);
    expect(exported.entries[0].action).toBe('live.environment.switched');
  });

  it('captures hierarchical conversation trace spans, TTFT, and performance metrics', () => {
    const root = startSpan({
      name: 'turn.submit',
      category: 'thread',
      threadId: 'th-maya-1',
      runId: 'run-hy4-001',
    });
    const child = startSpan({
      name: 'mcp.maya.list_objects',
      category: 'http',
      traceId: root.traceId,
      parentSpanId: root.spanId,
      meta: { token: 'secret-should-redact', dcc: 'maya' },
    });
    endSpan(child.spanId, { status: 'ok', meta: { objectCount: 37 } });
    endSpan(root.spanId, { status: 'ok', ttftMs: 185 });

    const waterfall = getTraceWaterfall(root.traceId);
    expect(waterfall).not.toBeNull();
    expect(waterfall!.spanCount).toBe(2);
    expect(waterfall!.errorCount).toBe(0);
    expect(waterfall!.spans[0].ttftMs).toBe(185);
    expect(waterfall!.spans[1].meta?.token).toBe('[REDACTED]');

    const perf = getTelemetryPerfSnapshot();
    expect(perf.activeSpans).toBe(0);
    expect(perf.p95SpanMs).toBeGreaterThanOrEqual(0);

    const bundle = JSON.parse(exportTelemetryJson());
    expect(bundle.spans).toHaveLength(2);
    expect(bundle.performance).toBeDefined();
  });
});
