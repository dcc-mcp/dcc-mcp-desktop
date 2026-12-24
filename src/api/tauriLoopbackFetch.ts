import { invoke } from '@tauri-apps/api/core';

interface NativeLoopbackHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function isTauriWebview(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function isLoopbackHttpUrl(url: string): boolean {
  return /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(url.trim());
}

function flattenHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) {
      out[key] = String(value);
    }
  }
  return out;
}

export async function loopbackAwareFetch(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  if (isTauriWebview() && isLoopbackHttpUrl(url)) {
    const method = (init?.method || 'GET').toUpperCase();
    const headers = flattenHeaders(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : null;
    const nativeResp = await invoke<NativeLoopbackHttpResponse>('cuemesh_workbench_fetch', {
      url,
      method,
      headers,
      body,
    });
    const nullBodyStatus =
      nativeResp.status === 101 ||
      nativeResp.status === 204 ||
      nativeResp.status === 205 ||
      nativeResp.status === 304;
    return new Response(nullBodyStatus ? null : nativeResp.body, {
      status: nativeResp.status,
      headers: nativeResp.headers,
    });
  }
  return globalThis.fetch(url, init);
}
