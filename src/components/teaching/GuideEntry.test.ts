import { describe, expect, it, vi } from 'vitest';
import { createController, type Options, type View } from '../../vendor/guidekit/index.js';
import { desktopGuides, translateGuide, type LaunchReport } from './desktopGuides';

const version = '0.1.10';
const release = { title: 'releases.crossAppChats.title', body: 'releases.crossAppChats.body', anchor: 'external-sessions' };
const upgrade: LaunchReport = {
  currentAppVersion: version, previousAppVersion: '0.1.9', isFirstInstall: false,
  upgradedAcrossVersions: true, downgradeDetected: false,
};
const fresh: LaunchReport = {
  ...upgrade, previousAppVersion: null, isFirstInstall: true, upgradedAcrossVersions: false,
};

function create(report: LaunchReport | null, {
  seen = false, notes = release, storage = new Map<string, string>(),
}: { seen?: boolean; notes?: typeof release | null; storage?: Map<string, string> } = {}) {
  const options: Options = {
    product: 'dcc-buddy', user: 'test', locale: 'zh-CN', fallbackLocale: 'en-US', translate: translateGuide,
    ...desktopGuides(report, seen, notes, version),
    storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  };
  const view: View = { available: () => true, show: vi.fn(), clear: vi.fn(), refresh: () => true };
  const kit = createController(options, view);
  kit.start({ ready: true, disconnected: false });
  return kit;
}

describe('GuideKit desktop delivery with real SDK history', () => {
  it('shows onboarding only on a first install and respects the previous client acknowledgement', () => {
    expect(create(fresh).current()?.id).toBe('welcome');
    expect(create(fresh, { seen: true }).current()).toBeNull();
    expect(create(null).current()).toBeNull();
  });

  it.each(['0.1.9', '0.1.3'])('shows one release after %s, including skipped versions', async (previousAppVersion) => {
    const storage = new Map<string, string>();
    const launch = { ...upgrade, previousAppVersion };
    const kit = create(launch, { storage });
    expect(kit.current()?.id).toBe('release');
    expect(kit.t(kit.current().step.badge)).toBe('新版 ' + version);
    expect(kit.t(kit.current().step.body)).toContain('跨端对话');
    await Promise.resolve();
    kit.destroy();
    const again = create(launch, { storage });
    expect(again.current()).toBeNull();
    expect(again.replay('release')).toBe(true);
    again.dismiss();
    expect(again.current()).toBeNull();
  });

  it.each([
    { previousAppVersion: '0.1.10' },
    { previousAppVersion: '0.1.11' },
    { previousAppVersion: '0.1.0-legacy' },
    { previousAppVersion: 'unknown' },
    { previousAppVersion: '0.1.4-nightly' },
    { previousAppVersion: null },
    { downgradeDetected: true },
    { currentAppVersion: '0.1.11' },
    { upgradedAcrossVersions: false },
  ])('does not confuse missing, same, schema-only or rollback state with an app upgrade: %o', (override) => {
    const kit = create({ ...upgrade, ...override });
    expect(kit.current()).toBeNull();
    expect(kit.replay('release')).toBe(true);
  });

  it('uses the host language, interpolates versions and keeps history across language changes', async () => {
    const storage = new Map<string, string>();
    const kit = create(upgrade, { storage });
    const step = kit.current().step;
    await Promise.resolve();
    const history = [...storage];
    kit.setLocale('en-US');
    expect(kit.t(step.badge)).toBe('New in 0.1.10');
    expect(kit.t(step.title)).toBe('Refer to chats from other apps');
    kit.setLocale('ja-JP');
    expect(kit.t(step.title)).toBe('他のアプリの会話を参照');
    expect(kit.current().step).toBe(step);
    kit.setLocale('fr-FR');
    expect(kit.t(step.title)).toBe('Refer to chats from other apps');
    expect(kit.t({ key: 'missing-key', defaultText: 'Fallback' })).toBe('Fallback');
    expect([...storage]).toEqual(history);
    kit.dismiss();
    expect(create(upgrade, { storage }).current()).toBeNull();
  });

  it('skips an empty or absent release, including manual replay', () => {
    for (const notes of [null, { ...release, body: 'missing' }, { ...release, body: '  ' }, { ...release, title: '' }]) {
      const kit = create(upgrade, { notes });
      expect(kit.current()).toBeNull();
      expect(kit.replay('release')).toBe(false);
    }
  });

  it('never lets an acknowledgement replace the host-confirmed connection event', () => {
    const kit = create(fresh);
    kit.next();
    expect(kit.current()).toBeNull();
    kit.replay('connect');
    expect(kit.next()).toBe(false);
    kit.emit('connection-lost', { disconnected: true });
    expect(kit.current()?.id).toBe('connect');
    kit.emit('connection-verified', { disconnected: false });
    expect(kit.current()).toBeNull();
    kit.emit('connection-lost', { disconnected: true });
    expect(kit.current()?.id).toBe('disconnected');
    kit.dismiss();
    kit.emit('connection-lost', { disconnected: true });
    expect(kit.current()).toBeNull();
  });

  it('drains a real disconnect event after the startup budget and drops stale events on reconnect', async () => {
    const kit = create(upgrade);
    kit.emit('connection-lost', { disconnected: true });
    expect(kit.current()?.id).toBe('release');
    kit.dismiss();
    await Promise.resolve();
    expect(kit.current()?.id).toBe('disconnected');
    kit.update({ disconnected: false });
    expect(kit.current()).toBeNull();

    const restored = create(upgrade);
    restored.emit('connection-lost', { disconnected: true });
    restored.update({ disconnected: false });
    restored.dismiss();
    await Promise.resolve();
    expect(restored.current()).toBeNull();
  });

  it('keeps real connection facts mutually exclusive with a release and supports manual replay', () => {
    const kit = create(upgrade);
    kit.emit('connection-lost', { disconnected: true });
    expect(kit.current()?.id).toBe('release');
    kit.replay('connect');
    expect(kit.current()?.id).toBe('connect');
    kit.dismiss();
    expect(kit.replay('release')).toBe(true);
  });
});
