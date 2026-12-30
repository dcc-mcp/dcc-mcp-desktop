import { getTelemetryLogs, subscribeTelemetry, type TelemetryEntry } from './telemetryLogger';

// Only closed categories and numeric fields may leave the in-memory buffer.
// No original URL, session identifier, stack, provider output or user text.
export const incidentKinds = [
  'render', 'uncaught', 'rejection', 'transport', 'credentials', 'request',
  'permission', 'models', 'delivery', 'agent', 'client',
] as const;
export type IncidentKind = typeof incidentKinds[number];
export type ClientIncident = { seq: number; at: number; kind: IncidentKind; status: number };

export function clientIncident(row: TelemetryEntry): ClientIncident | null {
  if (row.ok !== false && row.level !== 'error') return null;
  const status = row.status && Number.isInteger(row.status) && row.status >= 400 && row.status <= 599
    ? row.status : 0;
  const kind: IncidentKind = row.action === 'window.error' ? 'uncaught'
    : row.action === 'window.unhandledrejection' ? 'rejection'
    : row.action === 'render.failed' ? 'render'
    : row.action === 'agent.permission' || row.action === 'agent.restrict' || /\/policy\b/.test(row.action) ? 'permission'
    : row.action.startsWith('agent.models') || row.action === 'agent.select' || /\/(acp-options|engine-options)\b/.test(row.action) ? 'models'
    : row.action === 'agent.submit' || row.action === 'agent.observe' ? 'delivery'
    : row.action.startsWith('agent.') ? 'agent'
    : status === 401 || status === 403 ? 'credentials'
    : row.category === 'http' ? status ? 'request' : 'transport' : 'client';
  return { seq: row.seq, at: row.epochMs, kind, status };
}

export function readClientHealth(sinceSeq = 0) {
  const rows = getTelemetryLogs({ sinceSeq });
  const incidents = rows.map(clientIncident).filter((r): r is ClientIncident => !!r);
  return { cursor: rows.at(-1)?.seq ?? sinceSeq, failed: incidents.length, incidents: incidents.slice(-32) };
}

/** No write target is supplied by the renderer. A host without an opt-in log declines once. */
export function reportClientIncidents(publish: (issue: ClientIncident) => Promise<boolean>) {
  let enabled = true;
  const previous = new Map<IncidentKind, number>();
  return subscribeTelemetry(row => {
    if (!enabled) return;
    const incident = clientIncident(row);
    if (!incident || incident.at - (previous.get(incident.kind) ?? -Infinity) < 1000) return;
    previous.set(incident.kind, incident.at);
    void publish(incident).then(allowed => { if (!allowed) enabled = false; })
      .catch(() => { enabled = false; });
  });
}
