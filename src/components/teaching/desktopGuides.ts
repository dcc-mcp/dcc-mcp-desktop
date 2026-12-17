import { version } from '../../../package.json';
import releases from '../../../config/guide-releases.json';
import type { Guide, Options, Step } from '../../vendor/guidekit/index.js';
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
export const currentRelease = notes[version];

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
    kind: 'tooltip', anchor: 'guide', badge: '新功能', title: '连接你的创作软件',
    body: '选择本机运行的创作软件，检查连接。验证过程不会修改场景。',
    actions: [{ id: 'connect', label: '开始引导' }], nextLabel: '知道了',
  };
  const guides: Guide[] = [
    { id: 'welcome', trigger: first ? 'first' : 'manual', when: { ready: true }, steps: [tip] },
    { id: 'connect', trigger: 'manual', steps: [
      { kind: 'popover', anchor: 'guide', title: '连接创作软件', advanceOn: 'connection-verified' },
    ] },
    { id: 'disconnected', trigger: 'event', event: 'connection-lost', when: { ready: true, disconnected: true },
      priority: 20, steps: [{
        kind: 'tooltip', anchor: 'guide', badge: '连接提醒', title: '创作软件已断开',
        body: '之前绑定的实例已离线。打开引导，重新连接或选择其他运行中的实例。',
        actions: [{ id: 'connect', label: '检查连接' }], nextLabel: '知道了',
      }] },
  ];
  if (release?.title?.trim() && release.body?.trim()) {
    guides.push({
      id: 'release', trigger: 'upgrade', priority: 30,
      steps: [{
        kind: 'tooltip', anchor: release.anchor, badge: '新版 ' + running,
        title: release.title, body: release.body, nextLabel: '知道了',
        actions: [{ id: 'connect', label: '连接引导' }],
      }],
    });
  }
  return { version: running, previousVersion, guides };
}
