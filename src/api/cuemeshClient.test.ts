import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import { CueMeshClient } from './cuemeshClient';

describe('CueMeshClient DCC setup fallback', () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as Record<string, unknown>).window;

  beforeEach(() => {
    invokeMock.mockReset();
    (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).window = originalWindow;
  });

  it('falls back to the native command for a network fetch failure', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    invokeMock.mockResolvedValue({ ok: true, dccId: 'blender' });

    await expect(new CueMeshClient('http://gateway', 'http://bridge').getDccSetupStatus('blender'))
      .resolves.toMatchObject({ dccId: 'blender' });
    expect(invokeMock).toHaveBeenCalledWith('inspect_dcc_setup', { dcc: 'blender' });
  });

  it('keeps HTTP business errors on the HTTP path instead of invoking native fallback', async () => {
    globalThis.fetch = vi.fn(async () => (
      new Response('bridge rejected request', { status: 500 })
    )) as unknown as typeof fetch;

    await expect(new CueMeshClient('http://gateway', 'http://bridge').getDccSetupStatus('blender'))
      .rejects.toThrow('Setup status failed (500)');
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('falls back when the packaged loopback invoke rejects with a transport string', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw 'Loopback HTTP request failed: connection refused';
    }) as unknown as typeof fetch;
    invokeMock.mockResolvedValue({ ok: true, dccId: 'blender' });

    await expect(new CueMeshClient('http://gateway', 'http://bridge').getDccSetupStatus('blender'))
      .resolves.toMatchObject({ dccId: 'blender' });
    expect(invokeMock).toHaveBeenCalledWith('inspect_dcc_setup', { dcc: 'blender' });
  });
});
