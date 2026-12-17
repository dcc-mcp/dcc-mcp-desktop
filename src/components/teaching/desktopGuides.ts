import { version } from '../../../package.json';
import releases from '../../../config/guide-releases.json';
import i18n, { FALLBACK_LOCALE } from '../../i18n';
import type { Guide, Options, Step, Translator } from '../../vendor/guidekit/index.js';
import { getLastFrontendMigrationReport } from '../../lib/storageMigration';
import { fetchDesktopMigrationStatus, type DesktopMigrationStatus } from '../../services/desktopUpdater';

export type LaunchReport = Pick<DesktopMigrationStatus,
  'currentAppVersion' | 'previousAppVersion' | 'isFirstInstall' | 'downgradeDetected' | 'upgradedAcrossVersions'>;

export async function readLaunchReport(): Promise<LaunchReport | null> {
  const disk = await fetchDesktopMigrationStatus();
  if (disk?.error) return null;
  return disk ?? getLastFrontendMigrationReport();
}

type Release = { title: string; body: string; anchor: string };
const notes: Record<string, Release> = releases;
const message = (key: string) => ({ key: 'desktopGuide.' + key });

export const translateGuide: Translator = (key, params, locale) => {
  const text = i18n.t(key, { ...params, lng: locale, fallbackLng: false });
  return typeof text === 'string' && text !== key ? text : null;
};

function hasContent(release: Release | null): release is Release {
  return Boolean(release?.title?.trim() && release.body?.trim() &&
    translateGuide(message(release.title).key, {}, FALLBACK_LOCALE)?.trim() &&
    translateGuide(message(release.body).key, {}, FALLBACK_LOCALE)?.trim());
}

export const currentRelease = hasContent(notes[version]) ? notes[version] : null;

export function desktopGuides(
  report: LaunchReport | null,
  previouslySeen: boolean,
  release: Release | null = currentRelease,
  running = version,
): Pick<Options, 'guides' | 'previousVersion' | 'version'> {
  const previous = report?.previousAppVersion;
  const valid = report?.currentAppVersion === running && !report.downgradeDetected;
  const first = valid && report.isFirstInstall && !previous && !previouslySeen;
  // Pass only a native product transition, never the storage schema or a pending download.
  const previousVersion = valid && !report.isFirstInstall && report.upgradedAcrossVersions
    ? previous ?? undefined : undefined;
  const tip: Step = {
    kind: 'tooltip', anchor: 'guide', badge: message('tipBadge'), title: message('welcomeTitle'),
    body: message('welcomeBody'),
    actions: [{ id: 'connect', label: message('start') }], nextLabel: message('ack'),
  };
  const guides: Guide[] = [
    { id: 'welcome', trigger: first ? 'first' : 'manual', when: { ready: true }, steps: [tip] },
    { id: 'connect', trigger: 'manual', steps: [
      { kind: 'popover', anchor: 'guide', title: message('connection'), advanceOn: 'connection-verified' },
    ] },
    { id: 'disconnected', trigger: 'event', event: 'connection-lost', when: { ready: true, disconnected: true },
      priority: 20, steps: [{
        kind: 'tooltip', anchor: 'guide', badge: message('alertBadge'), title: message('alertTitle'),
        body: message('alertBody'),
        actions: [{ id: 'connect', label: message('check') }], nextLabel: message('ack'),
      }] },
  ];
  if (hasContent(release)) {
    guides.push({
      id: 'release', trigger: 'upgrade', priority: 30,
      steps: [{
        kind: 'tooltip', anchor: release.anchor, badge: { ...message('version'), params: { version: running } },
        title: message(release.title), body: message(release.body), nextLabel: message('ack'),
        actions: [{ id: 'connect', label: message('connectGuide') }],
      }],
    });
  }
  return { version: running, previousVersion, guides };
}
