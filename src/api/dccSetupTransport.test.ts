import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { CueMeshClient } from './cuemeshClient';
import { setDesktopCueMeshOrigin } from '../platform/platformAdapter';

const ipc = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc }));
vi.mock('../lib/telemetryLogger', () => ({
  createTraceId: () => 'test', logTelemetry: vi.fn(),
  sanitizeMessage: () => '', sanitizeUrl: () => '',
}));

const origin = 'http://127.0.0.1:19324';
const local = {
  online: true, mode: 'inproc', bind: '127.0.0.1:19324', port: 19324, loopback_url: origin,
  lan_enabled: false, token_required: false, home_dir: 'synthetic-home',
};
const request = { dcc: 'blender', dccPath: 'C:/Synthetic Host/blender.exe', execute: true };

describe('packaged DCC setup over the loopback transport', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {}, location: { search: '' }, localStorage: { getItem: () => null },
    });
    vi.stubGlobal('fetch', vi.fn());
    setDesktopCueMeshOrigin(origin);
    ipc.mockReset();
  });

  afterEach(() => {
    setDesktopCueMeshOrigin('http://127.0.0.1:7474');
    vi.unstubAllGlobals();
  });

  it('requires an IPC-only proof at the registered dynamic port and never posts the install over HTTP', async () => {
    const receipt = { ok: true, dccId: 'blender', executed: true, command: 'synthetic' };
    ipc.mockImplementation(async command => {
      if (command === 'get_cuemesh_host_status') return local;
      if (command === 'verify_dcc_setup_host') return { origin, operation: 'install-adapter', verified: true };
      if (command === 'install_dcc_adapter') return receipt;
      throw new Error('Unexpected IPC operation');
    });

    await expect(new CueMeshClient().installDccAdapter(request)).resolves.toEqual(receipt);
    expect(ipc.mock.calls).toEqual([
      ['get_cuemesh_host_status'],
      ['verify_dcc_setup_host', { request: { origin, operation: 'install-adapter' } }],
      ['get_cuemesh_host_status'],
      ['install_dcc_adapter', { request }],
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { status: 204, native_dcc_setup: true, headers: {}, body: '' },
    { status: 404, headers: {}, body: '' },
    { status: 405, headers: {}, body: '' },
    { status: 204, headers: { 'x-dcc-buddy-setup-check': '1' }, body: '' },
    { status: 204, native_dcc_setup: false, headers: {}, body: '' },
    { status: 204, native_dcc_setup: 'true', headers: {}, body: '' },
    { status: 204, native_dcc_setup: true, headers: { location: '/other' }, body: '' },
    { status: 204, native_dcc_setup: true, headers: {}, body: 'unexpected' },
    { status: 204, native_dcc_setup: true, headers: {}, body: '', redirected: true },
    { status: 204, native_dcc_setup: true, headers: {}, body: '', url: 'https://other.invalid' },
    { status: 307, native_dcc_setup: true, headers: {}, body: '' },
    { status: 404, headers: { 'content-type': 'application/json' }, body: '{"error":"denied"}' },
    { status: 405, headers: { allow: 'GET, HEAD' }, body: '{"error":"denied"}' },
    { status: 405, headers: { 'content-type': 'application/json' }, body: '' },
    { status: 403, headers: {}, body: '' },
    { status: 401, headers: {}, body: '' },
  ])('does not treat an HTTP response as a host receipt ($status)', async response => {
    ipc.mockResolvedValueOnce(local).mockResolvedValueOnce(response);
    await expect(new CueMeshClient().installDccAdapter(request)).rejects.toThrow();
    expect(ipc.mock.calls.map(([command]) => command)).toEqual(['get_cuemesh_host_status', 'verify_dcc_setup_host']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    null, true, {}, { origin, operation: 'install-adapter', verified: 'true' },
    { origin, operation: 'install-adapter', verified: false },
    { origin: 'http://127.0.0.1:19325', operation: 'install-adapter', verified: true },
    { origin: 'https://other.invalid', operation: 'install-adapter', verified: true },
    { origin, operation: 'configure-app', verified: true },
    { origin, operation: 'setup-status', verified: true },
    { origin, operation: 'install-adapter', verified: true, redirected: true },
    { origin, operation: 'install-adapter', verified: true, headers: {} },
  ])('rejects incomplete, mismatched or extended receipts (%#)', async proof => {
    ipc.mockResolvedValueOnce(local).mockResolvedValueOnce(proof);
    await expect(new CueMeshClient().installDccAdapter(request)).rejects.toThrow(i18n.t('dccSetupTransport.unavailable'));
    expect(ipc.mock.calls.map(([name]) => name)).toEqual(['get_cuemesh_host_status', 'verify_dcc_setup_host']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed if the ownership check rejects without submitting any write', async () => {
    ipc.mockResolvedValueOnce(local).mockRejectedValueOnce('synthetic IPC transport error');
    await expect(new CueMeshClient().installDccAdapter(request)).rejects.toThrow(i18n.t('dccSetupTransport.unavailable'));
    expect(ipc).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not treat an HTTP header or JSON property as a local capability', async () => {
    const studio = 'http://127.0.0.1:17475';
    ipc.mockResolvedValueOnce({
      status: 405, headers: { 'x-dcc-buddy-setup-check': '1', 'content-type': 'application/json' },
      native_dcc_setup: true, body: '{"native_dcc_setup":true}',
    });
    await expect(new CueMeshClient(origin, studio).installDccAdapter(request)).rejects.toThrow(i18n.t('dccSetupTransport.unavailable'));
    expect(ipc).toHaveBeenCalledExactlyOnceWith('cuemesh_workbench_fetch', {
      url: studio + '/api/dcc/install-adapter', method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not repeat an external Studio write if the HTTP command times out', async () => {
    ipc.mockResolvedValueOnce({ ...local, mode: 'external' }).mockRejectedValueOnce('Loopback HTTP request failed: timed out');
    await expect(new CueMeshClient().configureDccApp({ dcc: 'blender', executablePath: '' }))
      .rejects.toThrow(i18n.t('dccSetupTransport.unconfirmed'));
    expect(ipc).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
  });
});
