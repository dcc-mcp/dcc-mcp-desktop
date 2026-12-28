import { detectMediaKind } from '../lib/mediaPreview';
import { isLoopbackHostname } from '../platform/platformAdapter';
import type { LoadedWorkspaceFile } from '../types/workbench';
import { loopbackAwareFetch } from './tauriLoopbackFetch';

/** Only the active local service can authorize an absolute media path for streaming. */
export async function probeWorkspaceMedia(
  base: string, path: string, signal?: AbortSignal,
): Promise<LoadedWorkspaceFile | undefined> {
  const mediaKind = detectMediaKind(path, { isDecodedPath: true });
  if (!mediaKind || !/^(?:[a-z]:[/\\]|\/(?![/\\]))/i.test(path) ||
      /(?:^|[/\\])\.\.(?:[/\\]|$)|[\u0000-\u001f]/.test(path)) return;
  const endpoint = new URL(base);
  if (!isLoopbackHostname(endpoint.hostname) || endpoint.username || endpoint.password ||
      !['http:', 'https:'].includes(endpoint.protocol) || endpoint.pathname !== '/' ||
      endpoint.search || endpoint.hash) return;
  const mediaUrl = endpoint.origin + '/api/v1/files/stream?path=' + encodeURIComponent(path);
  const response = await loopbackAwareFetch(mediaUrl, {
    method: 'GET', headers: { Range: 'bytes=0-0' }, redirect: 'error', signal,
  });
  await response.body?.cancel();
  signal?.throwIfAborted();
  if (!response.ok) {
    throw Object.assign(new Error('Media stream HTTP ' + response.status), { status: response.status });
  }
  const type = response.headers.get('content-type')?.split(';')[0]?.toLowerCase();
  const range = /^bytes 0-0\/(\d+)$/i.exec(response.headers.get('content-range') ?? '');
  if (response.status !== 206 || !type?.startsWith(mediaKind + '/') || !range) return;
  const sizeBytes = Number(range[1]);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) return;
  const name = path.split(/[/\\]/).pop()!;
  return {
    name, path, exists: true, ext: name.slice(name.lastIndexOf('.')).toLowerCase(),
    language: 'binary', updatedAt: '', content: '', sizeBytes, mediaKind, mediaUrl,
  };
}
