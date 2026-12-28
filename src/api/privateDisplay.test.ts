import { invoke } from '@tauri-apps/api/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPrivateDisplayTransport, privateDisplay } from './privateDisplay';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const location = { protocol: 'http:', hostname: 'localhost', search: '?dcc_buddy_x11=1' };
const scope = { account: 'local', workspace: 'isolated', session: '0123456789abcdef0123456789abcdef' };
const instance = 'abcdef0123456789abcdef0123456789';
const native = vi.mocked(invoke);

afterEach(() => {
  native.mockReset();
  vi.unstubAllGlobals();
});

describe('private display transport', () => {
  it('keeps native calls bound to the requested session and instance even with the X11 flag', async () => {
    vi.stubGlobal('window', { location, __TAURI_INTERNALS__: {} });
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    const transport = createPrivateDisplayTransport();
    const channel = { instance, epoch: 3 };
    const frame = { ...channel, seq: 18 };
    native.mockResolvedValueOnce([scope]).mockResolvedValueOnce([channel])
      .mockResolvedValueOnce(frame).mockResolvedValueOnce('request-1');

    await expect(privateDisplay.scopes()).resolves.toEqual([scope]);
    await expect(transport.list(scope)).resolves.toEqual([channel]);
    await expect(transport.frame(scope, instance, 17)).resolves.toEqual(frame);
    await expect(transport.control(scope, instance, 3, 'pause')).resolves.toBe('request-1');
    expect(native.mock.calls).toEqual([
      ['private_display_scopes', {}],
      ['private_display_list', { scope }],
      ['private_display_frame', { scope, instance, after: 17 }],
      ['private_display_control', { scope, instance, epoch: 3, action: 'pause' }],
    ]);
    expect(request).not.toHaveBeenCalled();
  });

  it('fails closed when the native showcase probe is unavailable', async () => {
    vi.stubGlobal('window', { location, __TAURI_INTERNALS__: {} });
    native.mockRejectedValueOnce(new Error('unsupported'));
    await expect(privateDisplay.showcaseEnabled()).resolves.toBe(false);
    expect(native).toHaveBeenCalledWith('private_display_showcase');
  });

  it('uses uncached loopback requests for an opted-in browser and never retries failures via IPC', async () => {
    vi.stubGlobal('window', { location });
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json([scope]))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal('fetch', request);

    await expect(privateDisplay.showcaseEnabled()).resolves.toBe(true);
    await expect(privateDisplay.scopes()).resolves.toEqual([scope]);
    await expect(privateDisplay.control(scope, instance, 3, 'take')).rejects.toThrow('X11 private display HTTP 403');
    expect(request).toHaveBeenLastCalledWith('/__dcc_buddy_x11/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope, instance, epoch: 3, action: 'take' }),
      cache: 'no-store',
    });
    expect(native).not.toHaveBeenCalled();
  });
});
