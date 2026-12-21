import type { BuddyInstance, RightTab } from '../../types/workbench';

export type ScreenSource = 'virtual' | 'local' | 'remote';

export function resolveScreenSource(instance?: Pick<BuddyInstance, 'source' | 'transport'>): Exclude<ScreenSource, 'virtual'> {
  const metadata = `${instance?.source ?? ''} ${instance?.transport ?? ''}`.toLowerCase();
  return /remote|lan|gateway/.test(metadata) ? 'remote' : 'local';
}

export function parseInstancePid(name?: string): number | undefined {
  const match = name?.match(/\bpid\s+(\d+)\b/i);
  if (!match) return undefined;
  const pid = Number(match[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

export function selectScreenInstance<
  T extends Pick<BuddyInstance, 'dccApp' | 'name' | 'online' | 'source' | 'transport'>,
>(instances: T[], tab: Pick<RightTab, 'dccApp' | 'dccPid'>): T | undefined {
  const targetApp = tab.dccApp?.trim().toLowerCase();
  if (targetApp) {
    const appMatches = instances.filter((item) => item.dccApp.toLowerCase() === targetApp);
    if (tab.dccPid) {
      const pidMatch =
        appMatches.find((item) => item.online && parseInstancePid(item.name) === tab.dccPid) ??
        appMatches.find((item) => parseInstancePid(item.name) === tab.dccPid);
      if (pidMatch) return pidMatch;
    }
    const onlineAppMatch = appMatches.find((item) => item.online) ?? appMatches[0];
    if (onlineAppMatch) return onlineAppMatch;
  }
  return instances.find((item) => item.online) ?? instances[0];
}
