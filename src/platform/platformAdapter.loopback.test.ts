import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isLoopbackOriginForPort,
  parseLoopbackOriginPort,
  resolveCueMeshOrigin,
  normalizeWorkspaceMediaUrl,
  setDesktopCueMeshOrigin,
  usesManagedCueMeshOrigin,
} from './platformAdapter';

describe('managed CueMesh loopback origins', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setDesktopCueMeshOrigin('http://127.0.0.1:7474');
  });

  it('accepts both IPv4 and IPv6 loopback on a valid port', () => {
    expect(parseLoopbackOriginPort('http://127.0.0.1:19787')).toBe(19787);
    expect(parseLoopbackOriginPort('http://[::1]:19787')).toBe(19787);
    expect(setDesktopCueMeshOrigin('http://[::1]:19787')).toBe(true);
    expect(isLoopbackOriginForPort('http://[::1]:19787', 19787)).toBe(true);
    expect(isLoopbackOriginForPort('http://127.0.0.1:19787', 19787)).toBe(true);
  });

  it('rejects wildcard, LAN, port-0 and malformed origins', () => {
    for (const origin of [
      'http://0.0.0.0:7474',
      'http://192.168.1.10:7474',
      'http://127.0.0.1:0',
      'http://127.0.0.1:65536',
      'http://127.0.0.1:7474/path',
      'https://127.0.0.1:7474',
      'http://localhost:7474',
      'http://elsewhere.invalid:7474',
    ]) {
      expect(parseLoopbackOriginPort(origin), origin).toBeNull();
      expect(setDesktopCueMeshOrigin(origin), origin).toBe(false);
    }
  });

  it('resolves the managed origin and keeps it distinct from a user selection', () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420' },
      localStorage: { getItem: () => null },
    });
    expect(setDesktopCueMeshOrigin('http://[::1]:19787')).toBe(true);
    expect(resolveCueMeshOrigin()).toBe('http://[::1]:19787');
    expect(usesManagedCueMeshOrigin('http://[::1]:19787')).toBe(true);
    expect(usesManagedCueMeshOrigin('http://127.0.0.1:19787')).toBe(false);
  });

  it('rebases legacy media bridge URLs to the authenticated Range endpoint', () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420' },
      localStorage: { getItem: () => null },
    });
    expect(normalizeWorkspaceMediaUrl(
      'http://127.0.0.1:17475/api/media?path=C%3A%2Fexports%2Fclip.mp4&v=2',
    )).toBe('http://127.0.0.1:7474/api/v1/files/stream?path=C%3A%2Fexports%2Fclip.mp4');
  });
});
