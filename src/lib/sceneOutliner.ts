import type { BuddyInstance, DccSceneObjectItem } from '../types/workbench';

function normalizeScopeToken(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '-');
}

function scopeCandidates(host: BuddyInstance): string[] {
  return [host.id, host.endpointUrl, host.name]
    .map(normalizeScopeToken)
    .filter(Boolean);
}

export function matchesSceneInstance(host: BuddyInstance, scope: string): boolean {
  const token = normalizeScopeToken(scope);
  if (!token) return false;
  const comparable = token.replace(/-/g, '_');
  return scopeCandidates(host).some((candidate) => {
    const normalized = candidate.replace(/-/g, '_');
    return (
      candidate === token ||
      normalized === comparable ||
      normalized.endsWith(`_${comparable}`) ||
      normalized.endsWith(`@${comparable}`)
    );
  });
}

export function sceneHosts(instances: BuddyInstance[], app: string) {
  return instances.filter((host) => host.online && host.dccApp.trim().toLowerCase() === app);
}

export function findSceneInstance(instances: BuddyInstance[], app: string, scope: string | null | undefined) {
  return sceneHosts(instances, app).find((host) => scope && matchesSceneInstance(host, scope)) ?? null;
}

export function uriInstanceScope(uri: string): string | null {
  try {
    const qs = new URL(uri.replace(/^dcc:\/\//i, 'https://dcc.local')).searchParams;
    return qs.get('instance') || qs.get('id');
  } catch {
    return null;
  }
}

export function sceneReadback(items: DccSceneObjectItem[], app: string) {
  const prefix = `dcc://${app}/`;
  return items.filter(
    (item) => typeof item?.uri === 'string' && item.uri.toLowerCase().startsWith(prefix),
  );
}

// A restarted host can keep its display name, address and even its registration ID.
// This key only lives for the duration of the request.
export function sceneSource(
  instances: BuddyInstance[],
  app: string,
  client: { getConnectionRevision(): number; getStudioBridgeUrl(): string },
) {
  const hosts = sceneHosts(instances, app);
  return JSON.stringify([
    client.getConnectionRevision(), client.getStudioBridgeUrl(),
    hosts.map((host) => [
      host.id, host.pid, host.hostPid, host.launchId, host.endpointUrl, host.port, host.scene,
    ]),
  ]);
}
