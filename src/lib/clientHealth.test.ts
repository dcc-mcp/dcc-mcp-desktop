import { afterEach, describe, expect, it } from 'vitest';
import { clearTelemetryLogs, logTelemetry } from './telemetryLogger';
import { clientIncident, readClientHealth, reportClientIncidents, type ClientIncident } from './clientHealth';

afterEach(() => clearTelemetryLogs());

describe('client issue readback', () => {
  it('publishes categories rather than raw messages or URLs', () => {
    const report = logTelemetry({ category: 'http', action: 'GET /private/acp-options', ok: false,
      status: 503, meta: { message: 'secret-detail' } });
    const event = clientIncident(report)!;
    expect(event).toEqual({ seq: report.seq, at: report.epochMs, status: 503, kind: 'models' });
    expect(readClientHealth(event.seq).incidents).toHaveLength(0);
    expect(JSON.stringify(readClientHealth())).not.toContain('private');
    expect(JSON.stringify(readClientHealth())).not.toContain('secret-detail');
    for (const [action, kind] of [['window.error','uncaught'], ['render.failed','render'],
      ['window.unhandledrejection','rejection'], ['agent.permission','permission'],
      ['agent.observe','delivery'], ['agent.refresh','agent']]) expect(clientIncident({ ...report, action })?.kind).toBe(kind);
    expect(clientIncident({ ...report, status: 401, action: 'path' })?.kind).toBe('credentials');
    expect(clientIncident({ ...report, status: undefined, action: 'path' })?.kind).toBe('transport');
  });
  it('stops forwarding on a host decline and bounds duplicate reports', async () => {
    const sent: ClientIncident[] = [];
    const close = reportClientIncidents(async issue => { sent.push(issue); return false; });
    try {
      logTelemetry({ category: 'ui', action: 'normal', ok: true });
      for (let i = 0; i < 50; i++) logTelemetry({ category: 'ui', action: 'view', ok: false });
      await Promise.resolve();
      logTelemetry({ category: 'error', action: 'render.failed', ok: false });
      expect(sent).toHaveLength(1);
      expect(readClientHealth().incidents).toHaveLength(32);
    } finally { close(); }
  });
});
