export type MediaPreviewKind = 'image' | 'video';

export type MediaErrorKind = 'missing' | 'access' | 'unsupported' | 'network';

export interface ClassifiedMediaError {
  kind: MediaErrorKind;
  title: string;
  detail: string;
}

export interface MediaPathOptions {
  /**
   * Set to true when the caller already holds a decoded native filesystem path
   * (for example from `parseFileReference` or a persisted `RightTab.filePath`),
   * so `?`/`#` and `%XX` sequences are treated as literal filename characters
   * rather than URL fragments or percent-encoding.
   */
  isDecodedPath?: boolean;
}

const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const DRIVE_PATH_RE = /^[a-zA-Z]:[/\\]/;

function safeDecodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function detectMediaKind(
  filePath: string,
  options?: MediaPathOptions,
): MediaPreviewKind | null {
  if (options?.isDecodedPath) {
    const clean = filePath.trim();
    if (VIDEO_EXT_RE.test(clean)) return 'video';
    if (IMAGE_EXT_RE.test(clean)) return 'image';
    return null;
  }
  const withoutQuery = filePath.split('?')[0];
  const withoutQueryOrHash = withoutQuery.split('#')[0];
  const candidates = [safeDecodePath(withoutQueryOrHash).trim(), safeDecodePath(withoutQuery).trim()];
  for (const clean of candidates) {
    if (VIDEO_EXT_RE.test(clean)) return 'video';
    if (IMAGE_EXT_RE.test(clean)) return 'image';
  }
  return null;
}

export function isRelativeMediaPath(raw: string, options?: MediaPathOptions): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (URL_SCHEME_RE.test(trimmed) || DRIVE_PATH_RE.test(trimmed)) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
  if (trimmed.startsWith('#')) return false;
  return detectMediaKind(trimmed, options) !== null;
}

function normalizePosixSegments(input: string): string[] {
  const parts = input.replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out;
}

/**
 * Resolve a permitted relative media path against the originating workspace root.
 * Returns null if the input is not a relative media path or attempts to escape the workspace root.
 */
export function resolveRelativeMediaPath(
  rawHref: string,
  workspaceRoot?: string | null,
  options?: MediaPathOptions,
): string | null {
  if (!isRelativeMediaPath(rawHref, options)) return null;

  let decoded: string;
  if (options?.isDecodedPath) {
    decoded = rawHref.trim().replace(/\\/g, '/');
  } else {
    const withoutQuery = rawHref.trim().split('?')[0];
    const withoutQueryOrHash = withoutQuery.split('#')[0];
    const decodedNoHash = safeDecodePath(withoutQueryOrHash);
    const decodedNoQuery = safeDecodePath(withoutQuery);
    decoded = (
      VIDEO_EXT_RE.test(decodedNoHash.trim()) || IMAGE_EXT_RE.test(decodedNoHash.trim())
        ? decodedNoHash
        : decodedNoQuery
    ).replace(/\\/g, '/');
  }

  // Reject decoded absolute paths, drive prefixes, alternate streams and control characters.
  if (decoded.startsWith('/') || decoded.includes(':') || /[\u0000-\u001f]/.test(decoded)) return null;
  const relSegments = decoded.split('/');
  let depth = 0;
  for (const seg of relSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      depth -= 1;
      if (depth < 0) return null;
    } else {
      depth += 1;
    }
  }

  const normalizedRel = normalizePosixSegments(decoded).join('/');
  if (!normalizedRel) return null;

  if (!workspaceRoot || !workspaceRoot.trim()) {
    return normalizedRel;
  }

  const root = workspaceRoot.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return `${root}/${normalizedRel}`;
}

/**
 * Classify HTMLMediaElement errors or HTTP status codes into actionable user feedback.
 */
export function classifyVideoMediaError(
  mediaErrorCode?: number | null,
  httpStatus?: number | null,
  mediaKind: MediaPreviewKind = 'video',
): ClassifiedMediaError {
  if (httpStatus === 404 || httpStatus === 410) {
    return {
      kind: 'missing',
      title: 'File not found',
      detail: 'The media file could not be found at the resolved workspace path. Verify the file still exists or open it externally.',
    };
  }
  if (httpStatus === 401) {
    return {
      kind: 'access',
      title: 'Authentication required',
      detail: 'Please sign in or reconnect to the local service to preview this media file.',
    };
  }
  if (httpStatus === 403) {
    return {
      kind: 'access',
      title: 'Unable to access media file',
      detail: 'The server refused to read this media file. It may be missing, outside permitted workspace roots, unsupported, or unreadable.',
    };
  }
  if (httpStatus === 415) {
    return {
      kind: 'unsupported',
      title: 'Unsupported media format',
      detail:
        mediaKind === 'image'
          ? 'This image format cannot be previewed inside the side pane. Open it externally in your system viewer.'
          : 'This video codec or container cannot be decoded inside the side pane. Open it in your system media player.',
    };
  }
  // HTMLMediaElement error codes:
  // 1 = MEDIA_ERR_ABORTED, 2 = MEDIA_ERR_NETWORK, 3 = MEDIA_ERR_DECODE, 4 = MEDIA_ERR_SRC_NOT_SUPPORTED
  if (mediaErrorCode === 2 || (typeof httpStatus === 'number' && httpStatus >= 500)) {
    return {
      kind: 'network',
      title: 'Network or read error',
      detail:
        mediaKind === 'image'
          ? 'Loading the image stream was interrupted. Retry or open the file in your system viewer.'
          : 'Loading the video stream was interrupted. Retry or open the file in your system player.',
    };
  }
  if (mediaErrorCode === 3 || mediaErrorCode === 4) {
    return {
      kind: 'unsupported',
      title: 'Unsupported media format',
      detail: 'This video codec or container cannot be decoded inside the side pane. Open it in your system media player.',
    };
  }
  if (mediaKind === 'image') {
    return {
      kind: 'unsupported',
      title: 'Unable to preview image',
      detail: 'The side pane could not load or decode this image. Verify the file is valid and inside the workspace, or open it externally.',
    };
  }
  return {
    kind: 'unsupported',
    title: 'Unable to play media',
    detail: 'The side pane could not play this clip. Try opening it externally in your system media player.',
  };
}
