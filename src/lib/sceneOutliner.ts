import type { BuddyInstance, DccSceneObjectItem } from '../types/workbench';
import { blenderObjectLink, type BlenderObjectLink } from './blenderObjectLink.mjs';

export function sceneHosts(instances: BuddyInstance[], app: string) {
  return instances.filter((host) => host.online && host.dccApp.trim().toLowerCase() === app);
}

export function sceneReadback(items: DccSceneObjectItem[], app: string) {
  const prefix = `dcc://${app}/`;
  return items.filter(
    (item) => typeof item?.uri === 'string' && item.uri.toLowerCase().startsWith(prefix),
  );
}

export function matchesBlenderObject(uri: string, target: BlenderObjectLink) {
  const row = blenderObjectLink(uri);
  return row?.instanceId === target.instanceId && row.target === target.target &&
    (target.ref ? row.ref === target.ref : row.scope === target.scope);
}

// A restarted host can keep its display name, address and even its registration ID.
// This key only lives for the duration of the request.
export function sceneSource(
  instances: BuddyInstance[],
  app: string,
  client: { getConnectionRevision(): number; getStudioBridgeUrl(): string },
  instanceId?: string,
) {
  const hosts = sceneHosts(instances, app).filter(host => !instanceId || host.id === instanceId);
  if (instanceId && hosts.length !== 1) return null;
  return JSON.stringify([
    client.getConnectionRevision(), client.getStudioBridgeUrl(),
    hosts.map((host) => [
      host.id, host.pid, host.hostPid, host.launchId, host.endpointUrl, host.port, host.scene,
    ]),
  ]);
}
