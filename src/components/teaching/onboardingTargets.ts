import type { TFunction } from 'i18next';
import type { DccObservation } from '../../api/tauriCommands';
import { normalizeDccKey, resolveDccCatalogEntry } from '../../config/dccCatalog';
import type { DetectedDcc } from '../../types/dcc';
import type { BuddyInstance, RunningDccWindow } from '../../types/workbench';

export interface Choice {
  key: string;
  app: string;
  label: string;
  target: DccObservation['target'];
}

export function onboardingChoices(
  installations: DetectedDcc[],
  windows: RunningDccWindow[],
  instances: BuddyInstance[],
  t: TFunction,
): Choice[] {
  const choices: Choice[] = [];
  const apps = new Set<string>();
  for (const item of instances) {
    const port = Number(item.port);
    if (!item.online || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    const app = normalizeDccKey(item.dccApp);
    apps.add(app);
    const { id, dccApp, pid, hostPid, launchId } = item;
    const process = hostPid || pid;
    choices.push({
      key: 'instance:' + id,
      app,
      label: [item.name, process && 'PID ' + process, t('desktopGuide.port', { port })].filter(Boolean).join(' · '),
      target: { id, dccApp, port, pid, hostPid, launchId },
    });
  }
  function addApp(id: string, name: string, status: string) {
    const app = normalizeDccKey(id);
    if (apps.has(app)) return;
    apps.add(app);
    choices.push({ key: 'app:' + app, app, label: name + ' · ' + status, target: null });
  }
  for (const win of windows) {
    addApp(win.dccApp, resolveDccCatalogEntry(win.dccApp)?.name || win.dccApp, t('desktopGuide.running'));
  }
  for (const item of installations) {
    if (item.installed) addApp(item.id, item.app_name, t('desktopGuide.installed'));
  }
  return choices;
}

// Keep a lost instance pinned. The workbench may automatically bind another host on disconnect.
export function resolveChoice(choices: Choice[], chosen: Choice | null): Choice | null {
  if (!chosen) return null;
  const exact = choices.find((choice) => choice.key === chosen.key);
  if (exact) return exact;
  if (chosen.target) return null;
  const connected = choices.filter((choice) => choice.app === chosen.app && choice.target);
  return connected.length === 1 ? connected[0] : null;
}
