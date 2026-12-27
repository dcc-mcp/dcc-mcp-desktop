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

  it('redacts preview destinations in requests, error strings and nested metadata', () => {
    const path = 'C:/private/hero#2.mjs';
    const request = '/api/v1/files/stream?path=' + encodeURIComponent(path);
    expect(sanitizeUrl(request)).toBe('/api/v1/files/stream?path=%5BREDACTED%5D');
    expect(sanitizeUrl('http://[/invalid?path=' + encodeURIComponent(path))).not.toContain('private');
    expect(sanitizeMessage('Failed GET ' + request)).not.toContain('private');
    const log = sanitizeMeta({ path, file_path: path, requestedPath: path, resolved_path: path,
      nested: { normalizedPath: path, error: new Error(request) }, pathCount: 5 });
    expect(JSON.stringify(log)).not.toContain('private');
    expect(log).toMatchObject({ pathCount: 5, path: '[REDACTED]' });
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

  it('redacts the full Bearer credential behind a sensitive key before the generic pass', () => {
    // A sensitive key followed by `Bearer <token>` must lose the whole token;
    // otherwise the generic key/value rule stops at the first space and leaves
    // the credential for the later bearer rule to miss.
    expect(sanitizeMessage('authorization: Bearer review-secret')).toBe(
      'authorization=[REDACTED]',
    );
    expect(sanitizeMessage('token: Bearer abc123.def456')).toBe('token=[REDACTED]');
  });

  it('bounds pathological input before running the redaction regexes', () => {
    const huge = '-a'.repeat(16000);
    const started = Date.now();
    const cleaned = sanitizeMessage(huge);
    // Bounded synchronously in an error hook, so the work must stay cheap and
    // the result must never grow with the pathological input length.
    expect(Date.now() - started).toBeLessThan(200);
    expect(cleaned.length).toBeLessThanOrEqual(321);
    expect(cleaned).not.toContain('review-secret');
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
