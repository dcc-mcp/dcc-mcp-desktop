/**
 * Single-responsibility Platform & Transport Adapter.
 *
 * Isolates Tauri desktop capabilities from pure HTTP / Mobile Web / DCC AuroraView
 * surfaces and eliminates hardcoded `127.0.0.1` multi-port assumptions when the
 * workbench is accessed remotely or from a mobile browser over HTTP/HTTPS.
 */

import { linkedDcc } from './linkedDcc.ts';

export type WorkbenchPlatformSurface =
  | 'desktop-tauri'
  | 'dcc-auroraview'
  | 'mobile-web'
  | 'desktop-web';

export interface PlatformCapabilities {
  surface: WorkbenchPlatformSurface;
  isTauri: boolean;
  isAuroraDock: boolean;
  isMobileWeb: boolean;
  isRemoteOrigin: boolean;
  canManageNativeTrayAndPet: boolean;
  canEmbedNativeChildWebview: boolean;
  canProvisionLocalAgentFiles: boolean;
}

const DEV_PREVIEW_PORTS = new Set(['1420', '4173', '5173']);
const DEFAULT_CUEMESH_ORIGIN = 'http://127.0.0.1:7474';
// Both IPv4 and IPv6 loopback are valid local origins. A shared CueMesh
// service may publish a wildcard/IPv6 bind that is only reachable via [::1].
const LOOPBACK_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/;
let desktopCueMeshOrigin = DEFAULT_CUEMESH_ORIGIN;

export function parseLoopbackOriginPort(origin: string): number | null {
  const match = LOOPBACK_ORIGIN_RE.exec(origin);
  if (!match) return null;
  const port = Number(match[1]);
  return port >= 1 && port <= 65535 ? port : null;
}

export function setDesktopCueMeshOrigin(origin: string): boolean {
  if (parseLoopbackOriginPort(origin) === null) return false;
  desktopCueMeshOrigin = origin;
  return true;
}

/** Whether `origin` is a loopback CueMesh origin on exactly `port`. */
export function isLoopbackOriginForPort(origin: string, port: number): boolean {
  return parseLoopbackOriginPort(origin) === port;
}

export function usesManagedCueMeshOrigin(origin: string): boolean {
  if (!isTauriShell() || origin !== desktopCueMeshOrigin) return false;
  try {
    // A user-selected connection remains pinned even when the two ports happen to match.
    if (new URLSearchParams(window.location.search).get('cuemesh')) return false;
    const saved = window.localStorage.getItem('cuemesh_base_url')?.trim().replace(/\/+$/, '');
    return !saved || saved === DEFAULT_CUEMESH_ORIGIN;
  } catch {
    return true;
  }
}

export function isTauriShell(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

/**
 * Extract `/r/<node_id>` when the SPA is served through a multi-tenant CueMesh
 * Cloud Relay reverse WebSocket tunnel (`https://relay.example/r/<node_id>/...`).
 */
export function extractCloudRelayNodePrefix(pathname: string): string | null {
  const match = (pathname || '').match(/^\/r\/([A-Za-z0-9_-]{1,80})(?:\/|$)/);
  return match ? `/r/${match[1]}` : null;
}

/**
 * Resolve the authoritative CueMesh HTTP origin without hardcoding `127.0.0.1:7474`
 * on mobile or LAN/Tailscale browsers:
 * 1. Explicit `?cuemesh=` URL parameter or `localStorage.cuemesh_base_url`.
 * 2. When served directly by `cuemesh` over HTTP/HTTPS (any non-Vite port, or any
 *    non-loopback host whose port is not a local Vite dev server), return same-origin
 *    `window.location.origin` so single-port routing & `HttpOnly` session cookies work.
 * 3. When previewing via Vite dev/preview (`:1420` / `:4173`) over a LAN IP
 *    (e.g. `http://192.168.1.20:4173`), target `http://192.168.1.20:7474`.
 * 4. Desktop uses its configured native listener. Local development defaults to port 7474.
 */
export function resolveCueMeshOrigin(): string {
  if (typeof window === 'undefined') {
    return DEFAULT_CUEMESH_ORIGIN;
  }
  // A linked frame always uses the Desktop origin which supplied this page.
  // Saved remote endpoints and dev query options cannot redirect an editor session.
  if (linkedDcc() !== undefined) return window.location.origin;

  try {
    const qs = new URLSearchParams(window.location.search);
    const fromQuery = qs.get('cuemesh');
    if (fromQuery && /^https?:\/\//i.test(fromQuery)) {
      return fromQuery.trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore malformed query string
  }

  try {
    const saved = window.localStorage.getItem('cuemesh_base_url');
    if (saved && /^https?:\/\//i.test(saved)) {
      const origin = saved.trim().replace(/\/+$/, '');
      return isTauriShell() && origin === DEFAULT_CUEMESH_ORIGIN ? desktopCueMeshOrigin : origin;
    }
  } catch {
    // Storage unavailable in private sandbox
  }

  if (!isTauriShell() && /^https?:$/i.test(window.location.protocol)) {
    const { protocol, hostname, port, origin, pathname } = window.location;
    const relayPrefix = extractCloudRelayNodePrefix(pathname || '');
    if (relayPrefix) {
      return `${origin.replace(/\/+$/, '')}${relayPrefix}`;
    }
    if (!DEV_PREVIEW_PORTS.has(port)) {
      return origin.replace(/\/+$/, '');
    }
    if (!isLoopbackHostname(hostname)) {
      return `${protocol}//${hostname}:7474`;
    }
  }

  return isTauriShell() ? desktopCueMeshOrigin : DEFAULT_CUEMESH_ORIGIN;
}

/**
 * Resolve the optional desktop Studio Companion Bridge URL.
 * Returns `null` when accessed from a remote/mobile non-loopback host so callers
 * route exclusively through CueMesh's single-port HTTP endpoints (`/api/v1/...`).
 */
export function resolveLocalStudioBridgeOrigin(): string | null {
  if (linkedDcc() !== undefined) return linkedDcc()?.origin ?? null;
  // The packaged desktop now owns the single authenticated CueMesh origin.
  // The historical 17475 bridge is optional and may be absent after a restart.
  // Keeping it as the default made workspace previews route into a dead port.
  if (isTauriShell()) {
    return resolveCueMeshOrigin();
  }
  if (typeof window !== 'undefined' && !isTauriShell()) {
    if (!isLoopbackHostname(window.location.hostname)) {
      return null;
    }
    if (extractCloudRelayNodePrefix(window.location.pathname || '')) {
      return null;
    }
    const qs = new URLSearchParams(window.location.search);
    if (qs.get('mobile') === '1') {
      return null;
    }
    const explicitBridge = qs.get('bridge');
    if (explicitBridge && /^https?:\/\//i.test(explicitBridge)) {
      return explicitBridge.trim().replace(/\/+$/, '');
    }
    const explicitCuemesh = qs.get('cuemesh');
    if (explicitCuemesh && /^https?:\/\//i.test(explicitCuemesh)) {
      return explicitCuemesh.trim().replace(/\/+$/, '');
    }
  }
  return 'http://127.0.0.1:17475';
}

/**
 * Rebase legacy local media URLs onto CueMesh's authenticated Range endpoint.
 * HTML image/video elements cannot use the native Tauri loopback fetch shim,
 * so they must receive a URL served by the active single-port runtime.
 */
export function normalizeWorkspaceMediaUrl(rawUrl: string): string {
  const clean = rawUrl.trim();
  if (!clean) return clean;
  try {
    const parsed = new URL(clean, resolveCueMeshOrigin());
    const isLoopback = isLoopbackHostname(parsed.hostname);
    if (isLoopback && /^\/api\/(?:media|image-preview)\/?$/i.test(parsed.pathname)) {
      const path = parsed.searchParams.get('path');
      if (path) return resolveWorkspaceStreamUrl(path);
    }
  } catch {
    // Keep the original URL when it is not a valid local media reference.
  }
  return clean;
}

/**
 * Build a single-port streamable asset URL (`/api/v1/files/stream?path=...`)
 * playable on both Mobile Safari/Chrome (HTTP Range) and Desktop WebGL/Video.
 */
export function resolveWorkspaceStreamUrl(filePath: string): string {
  const clean = filePath.trim();
  if (/^(https?:|blob:|data:)/i.test(clean)) {
    return clean;
  }
  const cuemesh = resolveCueMeshOrigin();
  return `${cuemesh}/api/v1/files/stream?path=${encodeURIComponent(clean)}`;
}

/**
 * Detect current platform surface & UI capabilities given `viewportWidth`.
 */
export function detectPlatformCapabilities(viewportWidth?: number): PlatformCapabilities {
  const isTauri = isTauriShell();
  let isAuroraDock = false;
  let forcedMobile = false;
  let isRemoteOrigin = false;
  let mobileUa = false;

  if (typeof window !== 'undefined') {
    const qs = new URLSearchParams(window.location.search);
    const surface = (qs.get('surface') || '').trim().toLowerCase();
    isAuroraDock =
      Boolean((qs.get('dccHost') || '').trim()) ||
      surface === 'auroraview' ||
      surface === 'dcc-dock';
    forcedMobile = qs.get('mobile') === '1' || surface === 'mobile';
    isRemoteOrigin =
      !isTauri &&
      (!isLoopbackHostname(window.location.hostname) ||
        extractCloudRelayNodePrefix(window.location.pathname || '') !== null);
    mobileUa = /iphone|ipad|ipod|android|mobile/i.test(window.navigator.userAgent || '');
  }

  const width =
    typeof viewportWidth === 'number'
      ? viewportWidth
      : typeof window !== 'undefined'
        ? window.innerWidth
        : 1440;

  const isMobileWeb = !isTauri && !isAuroraDock && (forcedMobile || width < 768 || (mobileUa && width < 960));

  const surface: WorkbenchPlatformSurface = isAuroraDock
    ? 'dcc-auroraview'
    : isTauri
      ? 'desktop-tauri'
      : isMobileWeb
        ? 'mobile-web'
        : 'desktop-web';

  return {
    surface,
    isTauri,
    isAuroraDock,
    isMobileWeb,
    isRemoteOrigin,
    canManageNativeTrayAndPet: isTauri,
    canEmbedNativeChildWebview: isTauri,
    canProvisionLocalAgentFiles: isTauri || !isRemoteOrigin,
  };
}

export type WorkbenchEntrySurface = 'pet' | 'monitor' | 'personal' | 'gateway';
export type SavedWorkbenchMode = 'personal' | 'gateway';

const WORKBENCH_MODE_STORAGE_KEY = 'dcc_buddy_workbench_mode_v2';

export function readSavedWorkbenchMode(): SavedWorkbenchMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(WORKBENCH_MODE_STORAGE_KEY);
    if (raw === 'personal' || raw === 'gateway') return raw;
  } catch {
    // Ignore restricted sandbox storage
  }
  return null;
}

export function resolveWorkbenchEntrySurface(options?: {
  search?: string;
  pathname?: string;
  isTauri?: boolean;
  savedMode?: SavedWorkbenchMode | null;
}): WorkbenchEntrySurface {
  const search =
    options?.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const pathname =
    options?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
  const isTauri = options?.isTauri ?? isTauriShell();
  const savedMode =
    options?.savedMode !== undefined ? options.savedMode : readSavedWorkbenchMode();

  const qs = new URLSearchParams(search);
  if (qs.get('window') === 'pet') {
    return 'pet';
  }
  if (qs.get('window') === 'monitor') {
    return 'monitor';
  }
  const explicitWorkbench = (qs.get('workbench') || '').trim().toLowerCase();
  if (explicitWorkbench === 'gateway') {
    return 'gateway';
  }
  if (explicitWorkbench === 'personal') {
    return 'personal';
  }

  // Gateway Center is now unified inside MainWorkbench -> Plugins (Plugins > Gateway Center).
  // Always boot into DCC Buddy MainWorkbench (`'personal'`) even if older localStorage cached `'gateway'`.
  void isTauri;
  void pathname;
  void savedMode;
  return 'personal';
}

export function switchWorkbenchMode(mode: SavedWorkbenchMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WORKBENCH_MODE_STORAGE_KEY, mode);
  } catch {
    // Fall back to query parameter navigation if storage is unavailable
  }
  const url = new URL(window.location.href);
  url.searchParams.delete('workbench');
  window.location.assign(url.toString());
}
