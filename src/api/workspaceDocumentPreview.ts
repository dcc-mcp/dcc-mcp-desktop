import { isLoopbackHostname, isTauriShell } from '../platform/platformAdapter';
import type { LoadedWorkspaceFile } from '../types/workbench';
import { loopbackAwareFetch } from './tauriLoopbackFetch';

export class WorkspaceDocumentPreviewUnavailable extends Error {
  readonly kind = 'unavailable';

  constructor() {
    super('Workspace document preview unavailable');
    this.name = 'WorkspaceDocumentPreviewUnavailable';
  }
}

const textLimit = 1024 * 1024;

// CueMesh 0.17 authorizes CSV but its MIME table uses the binary default for it.
const formats = new Map<string, { mime: string; mediaKind?: 'audio' | 'pdf' }>([
  ['.txt', { mime: 'text/plain' }],
  ['.md', { mime: 'text/plain' }],
  ['.csv', { mime: 'application/octet-stream' }],
  ['.json', { mime: 'application/json' }],
  ['.pdf', { mime: 'application/pdf', mediaKind: 'pdf' }],
  ['.mp3', { mime: 'audio/mpeg', mediaKind: 'audio' }],
  ['.wav', { mime: 'audio/wav', mediaKind: 'audio' }],
  ['.ogg', { mime: 'audio/ogg', mediaKind: 'audio' }],
]);

interface PreviewRequest {
  base: string;
  bridge: string;
  path: string;
  signal?: AbortSignal;
  assertCurrent: () => void;
}

function httpError(status: number) {
  return Object.assign(new Error('Read file HTTP ' + status), { status });
}

async function get(url: URL, request: PreviewRequest, range?: string): Promise<Response> {
  request.assertCurrent();
  const response = await loopbackAwareFetch(url.href, {
    method: 'GET', signal: request.signal, redirect: 'error', cache: 'no-store',
    headers: range ? { Range: range } : {},
  }).catch(() => {
    request.assertCurrent();
    throw new Error('Workspace preview request failed');
  });
  if (response.redirected || (response.url && response.url !== url.href)) {
    await response.body?.cancel();
    throw new Error('Unexpected workspace preview redirect');
  }
  return response;
}

// Enforce the limit on bytes actually received, including chunked responses.
async function readBounded(response: Response, limit: number): Promise<Uint8Array | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const bytes = new Uint8Array(limit);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return bytes.subarray(0, offset);
      if (offset + value.length > limit) {
        await reader.cancel();
        return;
      }
      bytes.set(value, offset);
      offset += value.length;
    }
  } catch {
    throw new Error('Workspace preview request failed');
  } finally {
    reader.releaseLock();
  }
}

function decodeText(bytes: Uint8Array | undefined, size: number): string {
  if (bytes?.length !== size) throw new WorkspaceDocumentPreviewUnavailable();
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new WorkspaceDocumentPreviewUnavailable();
  }
  // The native HTTP bridge converts invalid UTF-8 bytes to replacement characters.
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]/.test(content)) throw new WorkspaceDocumentPreviewUnavailable();
  return content;
}

function rangeSize(response: Response, probe: boolean): number {
  const length = response.headers.get('content-length');
  const range = response.headers.get('content-range');
  // CueMesh special-cases an empty file even when the request specifies Range.
  if (!probe && response.status === 200 && length === '0' && range === null) return 0;
  const match = /^bytes 0-(\d+)\/([1-9]\d*)$/i.exec(range ?? '');
  const size = Number(match?.[2]);
  const expected = probe ? 1 : size;
  if (response.status !== 206 || !Number.isSafeInteger(size) || expected > textLimit ||
      match?.[1] !== String(expected - 1) || (length !== null && length !== String(expected))) {
    throw new WorkspaceDocumentPreviewUnavailable();
  }
  return size;
}

async function readRange(request: PreviewRequest): Promise<LoadedWorkspaceFile> {
  const { base, path, assertCurrent } = request;
  const parts = path.split(/[/\\]/);
  const name = parts.at(-1)!;
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  const format = formats.get(ext);
  if (!format || name.lastIndexOf('.') <= 0 || !/^(?:[a-z]:[/\\]|\/)(?![/\\])/i.test(path) ||
      /[:?<>"|*\x00-\x1f\x7f]/.test(path.replace(/^[a-z]:/i, '')) ||
      parts.some(part => part.trimEnd() === '..')) {
    throw new WorkspaceDocumentPreviewUnavailable();
  }

  const url = new URL(base + '/api/v1/files/stream?path=' + encodeURIComponent(path));
  const response = await get(url, request, format.mediaKind ? 'bytes=0-0' : 'bytes=0-' + (textLimit - 1));
  try {
    assertCurrent();
    if (!response.ok) throw httpError(response.status);
    const mime = response.headers.get('content-type')?.toLowerCase().replace(/;\s*charset=utf-8$/, '');
    if (mime !== format.mime) throw new WorkspaceDocumentPreviewUnavailable();
    const sizeBytes = rangeSize(response, Boolean(format.mediaKind));
    const file = { path, name, ext, sizeBytes, exists: true, updatedAt: '', readOnly: true };
    if (format.mediaKind) {
      // A non-UTF-8 first byte (e.g. MP3 frame sync) becomes U+FFFD in the native string bridge.
      const probe = await readBounded(response, 3);
      const replaced = isTauriShell() && url.protocol === 'http:' && response.headers.get('content-length') === '1' &&
        probe?.length === 3 && new TextDecoder().decode(probe) === '\ufffd';
      if (probe?.length !== 1 && !replaced) throw new WorkspaceDocumentPreviewUnavailable();
      return { ...file, language: 'binary', content: '', mediaKind: format.mediaKind, mediaUrl: url.href };
    }
    const content = decodeText(await readBounded(response, sizeBytes), sizeBytes);
    return { ...file, language: ext === '.json' ? 'json' : 'text', content };
  } finally {
    if (!response.bodyUsed) await response.body?.cancel();
    assertCurrent();
  }
}

/** Only a bare missing route on the active local service permits a Range request. */
export async function readWorkspaceDocumentPreview(request: PreviewRequest): Promise<LoadedWorkspaceFile> {
  const { bridge, base, path, assertCurrent } = request;
  const url = new URL(bridge + '/api/workspace/file?path=' + encodeURIComponent(path));
  const response = await get(url, request);
  try {
    assertCurrent();
    if (response.ok) return await response.json().catch(() => { throw new Error('Invalid workspace file response'); });
    if (response.status !== 404 || bridge !== base || url.origin !== base ||
        !isLoopbackHostname(url.hostname) || !['http:', 'https:'].includes(url.protocol) ||
        response.headers.has('www-authenticate') || response.headers.has('location') ||
        response.headers.has('content-range') || (response.headers.get('content-length') ?? '0') !== '0' ||
        !/^(?:text\/plain(?:;\s*charset=utf-8)?)?$/i.test(response.headers.get('content-type') ?? '') ||
        !(await readBounded(response, 0))) {
      throw httpError(response.status);
    }
  } finally {
    if (!response.bodyUsed) await response.body?.cancel();
    assertCurrent();
  }
  return readRange(request);
}
