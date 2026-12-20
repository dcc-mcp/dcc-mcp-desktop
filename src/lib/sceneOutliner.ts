import type { BuddyInstance, DccSceneObjectItem } from '../types/workbench';

export function sceneHosts(instances: BuddyInstance[], app: string) {
  return instances.filter((host) => host.online && host.dccApp.trim().toLowerCase() === app);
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
