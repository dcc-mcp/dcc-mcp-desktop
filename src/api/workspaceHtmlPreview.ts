import { invoke } from '@tauri-apps/api/core';
import { MAX_LOCAL_HTML_BYTES } from '../lib/localHtmlPreview';
import { isTauriShell, resolveCueMeshOrigin, usesManagedCueMeshOrigin } from '../platform/platformAdapter';
import type { LoadedWorkspaceFile } from '../types/workbench';
import { isLocalSessionReview } from './runReview';
import { getCueMeshHostStatus } from './workbenchCommands';

interface HtmlRequest {
  base: string;
  path: string;
  current: () => boolean;
  normalize: (file: LoadedWorkspaceFile) => LoadedWorkspaceFile;
}

interface NativeReply {
  status: number;
  headers: Record<string, string>;
  body: string;
  redirected?: boolean;
  url?: string;
}

export interface HtmlReader {
  base: string;
  current: () => boolean;
  readonly pending: boolean;
  read: (signal: AbortSignal) => Promise<string>;
}

// Only the exact file issued by an explicit open can read. No body, promise or URL is
// attached to a workspace file, persisted snapshot, tab or serialized copy.
const readers = new WeakMap<LoadedWorkspaceFile, HtmlReader>();

export function workspaceHtmlReader(file: LoadedWorkspaceFile, origin: string) {
  const reader = readers.get(file);
  return reader && reader.base === origin && reader.current() ? reader : undefined;
}

const HTML_PREVIEW_HEADER = { 'x-dcc-html-preview': '1' };

export const WORKSPACE_HTML_CHANGED = 'workspace-html-changed';

function unavailable(): never {
  throw new Error('HTML preview unavailable');
}

export function isDesktopHtmlOrigin(base: string) {
  return isTauriShell() && usesManagedCueMeshOrigin(base) && resolveCueMeshOrigin() === base;
}

// Validate the original input, before any URI, line-number or workspace suffix resolution.
// Only the server can verify the canonical workspace boundary and reject filesystem links.
function validPath(path: string) {
  const drive = /^[a-z]:[/\\]/i.test(path);
  if (!drive && (!path.startsWith('/') || path.includes('\\'))) return false;
  const relative = path.slice(drive ? 3 : 1);
  if (!/\.html?$/i.test(relative) || /[:?<>"|*\x00-\x1f\x7f]|%[0-9a-f]{2}|[\ud800-\udfff]/iu.test(relative)) return false;
  const parts = relative.split(/[/\\]/);
  return parts.length > 1 && parts.every(part => part && !part.startsWith('.') && part.trim() === part &&
    !part.endsWith('.') && !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part));
}

async function verifyHost(request: HtmlRequest, signal?: AbortSignal) {
  const active = () => !signal?.aborted && request.current() && isDesktopHtmlOrigin(request.base);
  if (!active() || !isLocalSessionReview(await getCueMeshHostStatus(), request.base) || !active()) unavailable();
}

async function get(request: HtmlRequest, route: '/api/workspace/file' | '/api/v1/files/html-source', signal?: AbortSignal) {
  await verifyHost(request, signal);
  if (signal?.aborted || !request.current()) unavailable();
  const url = request.base + route + '?path=' + encodeURIComponent(request.path);
  // Keep the request outside general HTTP telemetry. The native transport must reject
  // redirects, enforce the byte bound before IPC and return the exact UTF-8 string.
  const reply = await invoke<NativeReply>('cuemesh_workbench_fetch', {
    url,
    method: 'GET',
    headers: route === '/api/workspace/file' ? HTML_PREVIEW_HEADER : {},
    body: null,
  });
  await verifyHost(request, signal);
  if (reply.redirected || (reply.url !== undefined && reply.url !== url) || typeof reply.body !== 'string' ||
      !reply.headers || Object.getPrototypeOf(reply.headers) !== Object.prototype) unavailable();
  const headers = new Headers();
  for (const [name, value] of Object.entries(reply.headers)) {
    if (headers.has(name) || typeof value !== 'string' || value.trim() !== value) unavailable();
    headers.set(name, value);
  }
  if (['location', 'content-range', 'www-authenticate', 'proxy-authenticate', 'content-encoding', 'transfer-encoding']
    .some(name => headers.has(name))) unavailable();
  return { status: reply.status, body: reply.body, headers };
}

async function metadata(request: HtmlRequest, signal?: AbortSignal): Promise<LoadedWorkspaceFile | undefined> {
  const { status, body, headers } = await get(request, '/api/workspace/file', signal);
  if (status === 200) {
    const file = JSON.parse(body) as LoadedWorkspaceFile;
    if (!file || typeof file.path !== 'string' || !file.path || typeof file.name !== 'string' ||
        (file.mediaKind !== 'html' && file.exists !== false) ||
        (file.mediaUrl != null && typeof file.mediaUrl !== 'string') ||
        (file.content != null && typeof file.content !== 'string')) unavailable();
    return request.normalize(file);
  }
  if (status !== 404 || body !== '' || headers.has('content-disposition') || (headers.get('content-length') ?? '0') !== '0' ||
      !/^(?:text\/plain(?:;\s*charset=utf-8)?)?$/i.test(headers.get('content-type') ?? '')) unavailable();
  return undefined;
}

function checkedSource({ status, body, headers }: Awaited<ReturnType<typeof get>>) {
  if (status !== 200 || body.length > MAX_LOCAL_HTML_BYTES || !body.trim() || /[\0\ud800-\udfff]/u.test(body) ||
      headers.get('content-type') !== 'text/plain; charset=utf-8' || headers.get('cache-control') !== 'no-store' ||
      headers.get('x-content-type-options') !== 'nosniff' || headers.get('content-disposition') !== 'attachment' ||
      headers.get('content-security-policy') !== "default-src 'none'; sandbox") unavailable();
  const size = new TextEncoder().encode(body).byteLength;
  if (size > MAX_LOCAL_HTML_BYTES || headers.get('content-length') !== String(size)) unavailable();
  return body;
}

export async function readWorkspaceHtmlPreview(request: HtmlRequest): Promise<LoadedWorkspaceFile> {
  const { path, base, current } = request;
  if (!validPath(path)) unavailable();
  try {
    const regular = await metadata(request);
    if (!current()) unavailable();
    if (regular) return regular;
    const name = path.split(/[/\\]/).at(-1)!;
    const file: LoadedWorkspaceFile = {
      path, name, ext: name.slice(name.lastIndexOf('.')).toLowerCase(), language: 'html',
      mediaKind: 'html', readOnly: true, content: '', updatedAt: '', sizeBytes: 0,
    };
    let pending = true;
    readers.set(file, {
      base, current,
      get pending() { return pending; },
      async read(signal) {
        try {
          // A refresh must not bypass a newly available Studio route or a denial.
          const initial = pending;
          pending = false;
          if (!initial && await metadata(request, signal)) {
            throw new Error(WORKSPACE_HTML_CHANGED);
          }
          const reply = await get(request, '/api/v1/files/html-source', signal);
          if (!current() || signal.aborted) unavailable();
          return checkedSource(reply);
        } catch (error) {
          if (error instanceof Error && error.message === WORKSPACE_HTML_CHANGED) throw error;
          return unavailable();
        }
      },
    });
    return file;
  } catch {
    return unavailable();
  }
}
