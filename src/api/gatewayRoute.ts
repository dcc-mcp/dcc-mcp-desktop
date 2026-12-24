export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:9765';
export const GATEWAY_URL_STORAGE_KEY = 'dcc-mcp.gateway-url';
const LOCAL_ROUTE = '@local';

interface GatewayRouteResolution { url: string; explicit: boolean; error: string | null }

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function normalizeGatewayUrl(value: string): string {
  const candidate = value.trim().replace(/\/$/, '');
  if (!candidate) throw new Error('Gateway URL cannot be empty');

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error('Gateway URL must be an absolute http(s) URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Gateway URL must use http or https');
  }
  if (url.username || url.password) {
    throw new Error('Gateway URL must not embed credentials');
  }
  if (!isLoopback(url.hostname) && url.protocol !== 'https:') {
    throw new Error('Remote gateway URLs must use HTTPS');
  }
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/$/, '');
}

function resolveGatewayRoute(): GatewayRouteResolution {
  if (typeof window === 'undefined') return { url: DEFAULT_GATEWAY_URL, explicit: false, error: null };
  const fromQuery = new URLSearchParams(window.location.search).get('gateway');
  const stored = window.localStorage.getItem(GATEWAY_URL_STORAGE_KEY);
  if (!fromQuery && stored === LOCAL_ROUTE) return { url: DEFAULT_GATEWAY_URL, explicit: false, error: null };
  const configured = fromQuery || stored || import.meta.env.VITE_DCC_MCP_GATEWAY_URL;
  if (!configured) return { url: DEFAULT_GATEWAY_URL, explicit: false, error: null };
  try {
    return { url: normalizeGatewayUrl(configured), explicit: true, error: null };
  } catch {
    return { url: DEFAULT_GATEWAY_URL, explicit: true, error: '已配置的网关地址无效，请重新输入地址或恢复本地。' };
  }
}

export function getConfiguredGatewayUrl(): string {
  return resolveGatewayRoute().url;
}

export function hasExplicitGatewayUrl(): boolean {
  return resolveGatewayRoute().explicit;
}

export function getGatewayConfigurationError(): string | null {
  return resolveGatewayRoute().error;
}

function clearGatewayQuery(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('gateway')) return;
  url.searchParams.delete('gateway');
  window.history.replaceState(window.history.state, '', url.toString());
}

export function saveGatewayUrl(value: string): string {
  const normalized = normalizeGatewayUrl(value);
  if (typeof window !== 'undefined') {
    clearGatewayQuery();
    window.localStorage.setItem(GATEWAY_URL_STORAGE_KEY, normalized);
  }
  return normalized;
}

export function resetGatewayUrl(): string {
  if (typeof window !== 'undefined') {
    clearGatewayQuery();
    window.localStorage.setItem(GATEWAY_URL_STORAGE_KEY, LOCAL_ROUTE);
  }
  return DEFAULT_GATEWAY_URL;
}

export function gatewayUrlMatchesLocalSidecar(
  gatewayUrl: string,
  sidecar: { host: string; port: number },
): boolean {
  try {
    const url = new URL(gatewayUrl);
    const rootPath = url.pathname === '' || url.pathname === '/';
    return rootPath
      && url.protocol === 'http:'
      && url.hostname.toLowerCase() === sidecar.host.toLowerCase()
      && Number(url.port || '80') === sidecar.port;
  } catch {
    return false;
  }
}
