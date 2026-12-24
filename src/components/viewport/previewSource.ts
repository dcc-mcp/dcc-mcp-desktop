import type { LoadedWorkspaceFile } from '../../types/workbench';

/** Decoders can read bounded slices from either a local File or the Studio media bridge. */
export interface PreviewSource {
  readonly size: number;
  slice(start: number, end: number): Pick<Blob, 'arrayBuffer'>;
}

export function workspaceSource(file: LoadedWorkspaceFile, signal: AbortSignal, bridge: string): PreviewSource {
  const url = new URL(file.mediaUrl ?? '');
  const size = file.sizeBytes;
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.origin !== bridge ||
      url.username || url.password || url.pathname !== '/api/media' ||
      url.hash || url.searchParams.size !== 1 || url.searchParams.get('path') !== file.path ||
      !Number.isSafeInteger(size) || size < 1) {
    throw new Error('Invalid Studio asset reference');
  }
  let remaining = 96 * 1024 * 1024;
  let requests = 512;
  let cache: { start: number; data: ArrayBuffer } | undefined;
  async function read(start: number, end: number): Promise<ArrayBuffer> {
    signal.throwIfAborted();
    end = Math.min(end, size);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
        end <= start || end - start > 4 * 1024 * 1024) throw new RangeError('Invalid asset slice');
    if (cache && start >= cache.start && start < cache.start + cache.data.byteLength) {
      const prefix = cache.data.slice(start - cache.start, end - cache.start);
      if (prefix.byteLength === end - start) return prefix;
      // PSD image rows can start inside the header read and extend past its end.
      const joined = new Uint8Array(end - start);
      joined.set(new Uint8Array(prefix));
      joined.set(new Uint8Array(await read(start + prefix.byteLength, end)), prefix.byteLength);
      return joined.buffer;
    }
    // Nearby directory records and image headers share one read.
    const stop = Math.min(size, Math.max(end, start + 65536));
    remaining -= stop - start;
    if (--requests < 0 || remaining < 0) throw new RangeError('Preview read budget exhausted');
    const response = await fetch(url, {
      headers: { Range: `bytes=${start}-${stop - 1}` }, credentials: 'omit',
      redirect: 'error', cache: 'no-store', signal,
    });
    const contentRange = response.headers.get('content-range');
    if (response.status !== 206 || response.headers.get('content-length') !== String(stop - start) ||
        contentRange !== `bytes ${start}-${stop - 1}/${size}`) {
      await response.body?.cancel();
      throw new Error('Studio did not confirm the requested byte range');
    }
    const data = await response.arrayBuffer();
    signal.throwIfAborted();
    if (data.byteLength !== stop - start) throw new Error('Incomplete Studio asset range');
    cache = { start, data };
    return data.slice(0, end - start);
  }
  return { size, slice: (start, end) => ({ arrayBuffer: () => read(start, end) }) };
}
