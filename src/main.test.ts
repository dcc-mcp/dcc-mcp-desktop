import { afterEach, expect, it, vi } from 'vitest';

const { invoke, emit, loadRenderer, loadWorkbench, render } = vi.hoisted(() => ({
  invoke: vi.fn(),
  emit: vi.fn(),
  loadRenderer: vi.fn(),
  loadWorkbench: vi.fn(),
  render: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit }));
vi.mock('./styles/tokens.css', () => ({}));
vi.mock('./i18n', () => ({}));
vi.mock('./windows/main/MainWorkbench', async () => {
  const { resolveCueMeshOrigin } = await import('./platform/platformAdapter');
  loadWorkbench(resolveCueMeshOrigin());
  return { default: () => null };
});

afterEach(() => {
  vi.doUnmock('react-dom/client');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

function stubDesktop(search = '') {
  vi.doMock('react-dom/client', () => {
    loadRenderer();
    return { createRoot: () => ({ render }) };
  });
  emit.mockResolvedValue(undefined);
  const root = {};
  const status = { textContent: '' };
  vi.stubGlobal('window', {
    __TAURI_INTERNALS__: {},
    location: { search, pathname: '/' },
    localStorage: { getItem: () => null },
  });
  vi.stubGlobal('document', {
    documentElement: { dataset: {} },
    getElementById: (id: string) => id === 'root' ? root : status,
  });
  return status;
}

it('loads the renderer during origin lookup, then reports only the actual workspace commit', async () => {
  stubDesktop();
  let resolveOrigin!: (origin: string) => void;
  const origin = new Promise<string>((resolve) => { resolveOrigin = resolve; });
  invoke.mockReturnValueOnce(origin).mockResolvedValue(undefined);

  await import('./main');
  await vi.dynamicImportSettled();
  expect(invoke).toHaveBeenCalledWith('get_local_cuemesh_origin');
  expect(loadRenderer).toHaveBeenCalledOnce();
  expect(loadWorkbench).not.toHaveBeenCalled();
  expect(render).not.toHaveBeenCalled();

  resolveOrigin('http://127.0.0.1:19787');
  await vi.dynamicImportSettled();
  expect(loadWorkbench).toHaveBeenCalledWith('http://127.0.0.1:19787');
  expect(render).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledTimes(1);
  const { onCommit } = render.mock.calls[0][0].props;
  let accept!: () => void;
  invoke.mockReturnValueOnce(new Promise<void>((resolve) => { accept = resolve; }));
  onCommit();
  onCommit();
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
  const status = stubDesktop('?workbench=gateway');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.doMock('./windows/main/DesktopApp', () => { throw new Error('module unavailable'); });
  invoke.mockResolvedValue('http://127.0.0.1:19787');
  try {
    await import('./main');
    await vi.dynamicImportSettled();
    expect(status.textContent).toContain('Startup failed');
    expect(invoke).toHaveBeenCalledWith('complete_startup', { failed: true });
    expect(emit).not.toHaveBeenCalledWith('startup-progress', expect.objectContaining({ stage: 'ready' }));
  } finally {
    vi.doUnmock('./windows/main/DesktopApp');
  }
});
