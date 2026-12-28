import { afterEach, expect, it, vi } from 'vitest';
import { version as appVersion } from '../package.json';
import { STORAGE_LEDGER_KEY } from './lib/storageMigration';

const [major, minor, patch] = appVersion.split('.');
const nextVersion = `${major}.${minor}.${Number.parseInt(patch, 10) + 1}`;

const { invoke, emit, loadRenderer, loadWorkbench, render, recoveryRender } = vi.hoisted(() => ({
  invoke: vi.fn(),
  emit: vi.fn(),
  loadRenderer: vi.fn(),
  loadWorkbench: vi.fn(),
  render: vi.fn(),
  recoveryRender: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit }));
vi.mock('./styles/tokens.css', () => ({}));

afterEach(() => {
  vi.doUnmock('react-dom/client');
  vi.doUnmock('./windows/main/MainWorkbench');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

function stubDesktop(search = '', locale = 'en-US') {
  vi.doMock('./windows/main/MainWorkbench', async () => {
    const { resolveCueMeshOrigin } = await import('./platform/platformAdapter');
    loadWorkbench(resolveCueMeshOrigin());
    return { default: () => null };
  });
  vi.doMock('react-dom/client', () => {
    loadRenderer();
    return { createRoot: () => ({ render }) };
  });
  emit.mockResolvedValue(undefined);
  const label = { textContent: '' };
  const dots = { hidden: true };
  const status = { textContent: '' };
  const elements = { root: {}, 'desktop-startup': status, 'desktop-startup-label': label, 'desktop-startup-dots': dots };
  const events = new EventTarget();
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: () => locale });
  vi.stubGlobal('window', {
    __TAURI_INTERNALS__: {},
    location: { search, pathname: '/' },
    localStorage: {
      get length() { return saved.size; },
      key: (index: number) => Array.from(saved.keys())[index] ?? null,
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    },
  });
  vi.stubGlobal('document', {
    documentElement: { dataset: {} },
    hidden: true,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    getElementById: (id: string) => elements[id],
  });
  function setHidden(hidden: boolean) {
    Object.assign(document, { hidden });
    events.dispatchEvent(new Event('visibilitychange'));
  }
  return { label, dots, status, setHidden, saved };
}

function stubRecoveryRenderer() {
  vi.doMock('react-dom/client', () => ({
    createRoot: () => ({ render: (element: unknown) => recoveryRender(element) }),
  }));
}

it.each([
  ['{broken', 'storage access'],
  [JSON.stringify({ schemaVersion: 99, lastAppVersion: nextVersion }), 'newer version'],
])(
  'blocks hydration and shows recovery guidance for ledger %s',
  async (value, expected) => {
    const { saved } = stubDesktop();
    stubRecoveryRenderer();
    saved.set(STORAGE_LEDGER_KEY, value);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    invoke.mockResolvedValue(undefined);
    await import('./main');
    await vi.dynamicImportSettled();
    expect(loadWorkbench).not.toHaveBeenCalled();
    expect(loadRenderer).not.toHaveBeenCalled();
    expect(recoveryRender).toHaveBeenCalledOnce();
    const element = recoveryRender.mock.calls[0][0];
    expect(element.props.reason).toBe(expected === 'newer version' ? 'newerProfile' : 'storageFailure');
    expect(element.props.requiredVersion).toBe(expected === 'newer version' ? nextVersion : null);
    expect(element.props.preWriteFailure).toBe(expected === 'newer version');
    expect(typeof element.props.onRetry).toBe('function');
    expect(typeof element.props.onExit).toBe('function');
    expect(invoke).toHaveBeenCalledExactlyOnceWith('complete_startup', { failed: true });
    expect([...saved.entries()]).toEqual([[STORAGE_LEDGER_KEY, value]]);
  },
);

it('retries a blocked startup without changing the ledger or mounting the workspace', async () => {
  const { saved } = stubDesktop();
  const reload = vi.fn();
  Object.assign(window.location, { reload });
  saved.set(STORAGE_LEDGER_KEY, '{broken');
  stubRecoveryRenderer();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  invoke.mockResolvedValue(undefined);

  await import('./main');
  await vi.dynamicImportSettled();
  expect(reload).not.toHaveBeenCalled();
  recoveryRender.mock.calls[0][0].props.onRetry();
  expect(reload).toHaveBeenCalledOnce();
  expect([...saved]).toEqual([[STORAGE_LEDGER_KEY, '{broken']]);
  expect(loadWorkbench).not.toHaveBeenCalled();
});

it.each([true, false])('falls back to window.close only if native exit fails (failure: %s)', async (fails) => {
  const { saved } = stubDesktop();
  const close = vi.fn();
  Object.assign(window, { close });
  saved.set(STORAGE_LEDGER_KEY, '{broken');
  stubRecoveryRenderer();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  invoke.mockResolvedValue(undefined);

  await import('./main');
  await vi.dynamicImportSettled();
  expect(invoke).toHaveBeenCalledExactlyOnceWith('complete_startup', { failed: true });
  if (fails) invoke.mockRejectedValueOnce(new Error('IPC unavailable'));
  recoveryRender.mock.calls[0][0].props.onExit();
  await vi.dynamicImportSettled();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith('quit_app');
  expect(close).toHaveBeenCalledTimes(fails ? 1 : 0);
  expect(emit).not.toHaveBeenCalledWith('startup-progress', expect.objectContaining({ stage: 'ready' }));
});

it('keeps recovery guidance visible when the renderer cannot mount a newer profile', async () => {
  const { saved, status } = stubDesktop();
  const ledger = JSON.stringify({ schemaVersion: 99, lastAppVersion: '1.0.0' });
  saved.set(STORAGE_LEDGER_KEY, ledger);
  vi.doMock('react-dom/client', () => ({ createRoot: undefined }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  invoke.mockResolvedValue(undefined);

  await import('./main');
  await vi.dynamicImportSettled();
  expect(status.textContent).toContain('newer version of DCC Buddy');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('complete_startup', { failed: true });
  expect([...saved]).toEqual([[STORAGE_LEDGER_KEY, ledger]]);
  expect(loadWorkbench).not.toHaveBeenCalled();
});

it('passes the newer ledger version to recovery as the minimum compatible version', async () => {
  const { saved } = stubDesktop();
  stubRecoveryRenderer();
  saved.set(STORAGE_LEDGER_KEY, JSON.stringify({
    schemaVersion: 3,
    lastAppVersion: appVersion,
    pendingAppVersion: nextVersion,
    firstInstalledVersion: '0.1.0',
    lastMigratedAtIso: '2026-12-24T00:00:00.000Z',
    appliedMigrations: [],
  }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  invoke.mockResolvedValue(undefined);
  await import('./main');
  await vi.dynamicImportSettled();
  expect(recoveryRender).toHaveBeenCalledOnce();
  const element = recoveryRender.mock.calls[0][0];
  expect(element.props.reason).toBe('newerProfile');
  expect(element.props.requiredVersion).toBe(nextVersion);
  expect(loadWorkbench).not.toHaveBeenCalled();
  expect(JSON.parse(saved.get(STORAGE_LEDGER_KEY)!)).toMatchObject({
    lastAppVersion: appVersion, pendingAppVersion: nextVersion,
  });
});

it('does not run storage migrations on the isolated monitor entry surface', async () => {
  const session = '0123456789abcdef0123456789abcdef';
  const { saved } = stubDesktop(`?window=monitor&session=${session}`);
  saved.set(STORAGE_LEDGER_KEY, '{broken');
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const monitor = vi.fn(() => null);
  vi.doMock('./components/viewport/PrivateDisplayMonitor', () => ({ PrivateDisplayMonitor: monitor }));
  try {
    await import('./main');
    await vi.dynamicImportSettled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(render).toHaveBeenCalledOnce();
    expect(render.mock.calls[0][0].props.surface).toBe('monitor');
    expect(saved.get(STORAGE_LEDGER_KEY)).toBe('{broken');
  } finally {
    vi.doUnmock('./components/viewport/PrivateDisplayMonitor');
  }
});

it('shows recovery steps in the saved language when storage is full', async () => {
  const { saved } = stubDesktop('', 'zh-CN');
  stubRecoveryRenderer();
  saved.set('dcc_desktop_workbench_mode', 'gateway');
  vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  invoke.mockResolvedValue(undefined);
  await import('./main');
  await vi.dynamicImportSettled();
  expect(recoveryRender).toHaveBeenCalledOnce();
  expect(saved.get('dcc_desktop_workbench_mode')).toBe('gateway');
  expect(loadWorkbench).not.toHaveBeenCalled();
});

it('marks migration-write failures as possibly partial for recovery guidance', async () => {
  const { saved } = stubDesktop('', 'zh-CN');
  stubRecoveryRenderer();
  saved.set('dcc_desktop_workbench_mode', 'gateway');
  vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  invoke.mockResolvedValue(undefined);
  await import('./main');
  await vi.dynamicImportSettled();
  expect(recoveryRender).toHaveBeenCalledOnce();
  expect(recoveryRender.mock.calls[0][0].props.preWriteFailure).toBe(false);
  expect(saved.get('dcc_desktop_workbench_mode')).toBe('gateway');
});

it('does not signal the main window when storage fails in the pet entry', async () => {
  const { saved } = stubDesktop('?window=pet');
  saved.set(STORAGE_LEDGER_KEY, '{broken');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await import('./main');
  expect(render).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it('loads the renderer during origin lookup, then reports only the actual workspace commit', async () => {
  const { label, dots, setHidden } = stubDesktop('', 'zh-CN');
  let resolveOrigin!: (origin: string) => void;
  const origin = new Promise<string>((resolve) => { resolveOrigin = resolve; });
  invoke.mockReturnValueOnce(origin).mockResolvedValue(undefined);

  await import('./main');
  await vi.dynamicImportSettled();
  expect(invoke).toHaveBeenCalledWith('get_local_cuemesh_origin');
  expect(loadRenderer).toHaveBeenCalledOnce();
  expect(label.textContent).toBe('正在等待本地 CueMesh 服务');
  expect(dots.hidden).toBe(true);
  setHidden(false);
  expect(dots.hidden).toBe(false);
  setHidden(true);
  expect(dots.hidden).toBe(true);
  expect(loadWorkbench).not.toHaveBeenCalled();
  expect(render).not.toHaveBeenCalled();

  resolveOrigin('http://127.0.0.1:19787');
  await vi.dynamicImportSettled();
  expect(label.textContent).toBe('正在打开工作区');
  expect(loadWorkbench).toHaveBeenCalledWith('http://127.0.0.1:19787');
  expect(render).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledTimes(1);
  const { onCommit } = render.mock.calls[0][0].props;
  let accept!: () => void;
  invoke.mockReturnValueOnce(new Promise<void>((resolve) => { accept = resolve; }));
  onCommit();
  onCommit();
  setHidden(false);
  expect(dots.hidden).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(2);
  const [command, { timing }] = invoke.mock.calls[1];
  expect(command).toBe('complete_startup');
  expect(timing.entryMs).toBeLessThanOrEqual(timing.originMs);
  expect(timing.originMs).toBeLessThanOrEqual(timing.renderMs);
  expect(timing.renderMs).toBeLessThanOrEqual(timing.commitMs);
  const ready = expect.objectContaining({ stage: 'ready' });
  expect(emit).not.toHaveBeenCalledWith('startup-progress', ready);
  accept();
  await Promise.resolve();
  expect(emit).toHaveBeenCalledWith('startup-progress', ready);
});

it('never signals main window readiness from the pet entry', async () => {
  stubDesktop('?window=pet');
  vi.doMock('./windows/pet/PetApp', () => ({ default: () => null }));
  try {
    await import('./main');
    await vi.dynamicImportSettled();
    expect(render).toHaveBeenCalledOnce();
    expect(invoke).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock('./windows/pet/PetApp');
  }
});

it('reveals a startup error without claiming that the workspace committed', async () => {
  stubDesktop('?workbench=gateway');
  stubRecoveryRenderer();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.doMock('./windows/main/DesktopApp', () => { throw new Error('module unavailable'); });
  invoke.mockResolvedValue('http://127.0.0.1:19787');
  try {
    await import('./main');
    await vi.dynamicImportSettled();
    expect(recoveryRender).toHaveBeenCalledOnce();
    expect(recoveryRender.mock.calls[0][0].props.preWriteFailure).toBe(false);
    expect(invoke).toHaveBeenCalledWith('complete_startup', { failed: true });
    expect(emit).not.toHaveBeenCalledWith('startup-progress', expect.objectContaining({ stage: 'ready' }));
  } finally {
    vi.doUnmock('./windows/main/DesktopApp');
  }
});

it('continues with the existing fallback after an origin timeout without reporting success', async () => {
  const { label } = stubDesktop('', 'zh-CN');
  invoke.mockReturnValueOnce(new Promise(() => {}));
  await import('./main');
  await vi.dynamicImportSettled();
  expect(label.textContent).toBe('正在等待本地 CueMesh 服务');
  expect(loadWorkbench).not.toHaveBeenCalled();
  expect(render).not.toHaveBeenCalled();
});

it('uses the default CueMesh origin when lookup fails without reporting success', async () => {
  const { label } = stubDesktop();
  invoke.mockRejectedValueOnce(new Error('timeout'));
  await import('./main');
  await vi.dynamicImportSettled();
  expect(label.textContent).toBe('Opening workspace');
  expect(loadWorkbench).toHaveBeenCalledWith('http://127.0.0.1:7474');
  expect(render).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('mounts only the isolated private display monitor without invoking main window commands', async () => {
  const session = '0123456789abcdef0123456789abcdef';
  stubDesktop(`?window=monitor&session=${session}`);
  const monitor = vi.fn(() => null);
  vi.doMock('./components/viewport/PrivateDisplayMonitor', () => ({ PrivateDisplayMonitor: monitor }));
  try {
    await import('./main');
    await vi.dynamicImportSettled();
    expect(loadWorkbench).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(render).toHaveBeenCalledOnce();
    const boundary = render.mock.calls[0][0];
    expect(boundary.props.surface).toBe('monitor');
    expect(boundary.props.children.props.children.props.scope).toEqual({
      account: 'local',
      workspace: 'isolated',
      session,
    });
  } finally {
    vi.doUnmock('./components/viewport/PrivateDisplayMonitor');
  }
});
