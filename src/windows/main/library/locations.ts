import type { OutputAssetKind } from '../../../api/cuemeshNextClient';
import { attachmentCategory, canPreviewChatPath } from '../../../lib/chatAttachments';
import { classifyFileExtension } from '../../../lib/fileUri';

export type LibraryLocation =
  | { type: 'artifact' | 'media' | 'file' | 'external'; value: string }
  | { type: 'picture'; value: string; read: () => string };

const controls = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
const sensitive = /(?:^|[^\w])(?:authorization|bearer|(?:access|read|refresh|session)[_-]?token|token|api[_-]?key|password|secret|signature|cookie)["']?[\s:=]+|(?:^|\s)(?:sk-|ghp_|github_pat_)[\w-]{12,}/i;

export function safeSearchTerm(value: string) {
  return !!value && value.length <= 256 && !controls.test(value) && !sensitive.test(value) &&
    !/(?:\w+:\/\/|[a-z]:[\\/]|[?&#]|^[/\\]|^data:)/i.test(value);
}

export function publicTitle(value: unknown, fallback: string) {
  if (typeof value !== 'string' || !value.trim() || controls.test(value) || sensitive.test(value) ||
      /(?:\w+:\/\/|[a-z]:[\\/]|(?:^|\s)[\\/]|^data:|[?&][^=\s]+=[^\s]+|[<>])/i.test(value)) return fallback;
  return value.trim().slice(0, 240);
}

export function validArtifactId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w.-]{1,256}$/.test(value) && value !== '.' && value !== '..';
}

export function normalized(path: string) {
  const clean = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[a-z]:\//i.test(clean) ? clean.toLowerCase() : clean;
}

function safeSegments(path: string) {
  return path.length <= 4096 && !controls.test(path) && !sensitive.test(path) &&
    !/[%][a-f\d]{2}|[\\?#<>:"|*]/i.test(path) &&
    path.split('/').every(part => part && !/[. ]$/.test(part) &&
      !/^(?:\.env(?:\.|$)|\.ssh$|\.git$|\.aws$|\.npmrc$|\.netrc$|(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))/i.test(part));
}

/** Resolve a relative publication only against the worktree bound to its live thread. */
function projectFile(path: string, project: string | null, relative: boolean): LibraryLocation | undefined {
  if (!project || path.trim() !== path || project.trim() !== project) return;
  const root = project.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!/^(?:[a-z]:)?\/[^/]/i.test(root) || !safeSegments(root.replace(/^(?:[a-z]:)?\//i, ''))) return;
  let file = path.replace(/\\/g, '/').replace(/^\/([a-z]:\/)/i, '$1');
  if (relative && !/^(?:[a-z]:|\/)/i.test(file)) {
    if (/^(?:~|\.{3,}|…)\//.test(file)) return;
    file = root + '/' + file.replace(/^\.\//, '');
  }
  if (!normalized(file).startsWith(normalized(root) + '/') || !safeSegments(file.slice(root.length + 1))) return;
  return { type: 'file', value: file };
}

function studioMedia(raw: string): LibraryLocation | undefined {
  const path = raw.split(/[?#]/, 1)[0].slice('/artifacts/'.length);
  if (/%(?:2f|5c)/i.test(path)) return;
  const decoded = decodeURIComponent(path);
  if (!safeSegments(decoded)) return;
  return { type: 'media', value: '/artifacts/' + decoded.split('/').map(encodeURIComponent).join('/') };
}

const streamRoute = /^\/(?:api\/v1\/files\/stream|api\/media|api\/image-preview)$/;
const spaceRoute = /^\/(?:a|api\/v1\/artifacts)\/([^/?#]+)\/?$/;

/** Resolve a destination without opening it. Check the raw path before URL can collapse dot segments. */
export function locateOutput(
  raw: string, project: string | null, studio: string, origin: string, relative = false,
): LibraryLocation | undefined {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || controls.test(raw) || raw !== raw.trim()) return;
  try {
    const bare = raw.split(/[?#]/, 1)[0];
    if (/^(?:[\\/]{2}|[a-z]+:\/\/[^/]*\\)/i.test(raw) || /(?:^|[/\\])(?:\.|%2e){2}(?:[/\\]|$)/i.test(bare)) return;
    if (raw.startsWith('/artifacts/')) return studioMedia(raw);
    if (/^file:/i.test(raw)) {
      if (!/^file:\/\/(?:localhost)?\/(?!\/)/i.test(raw) || /\\|%(?:2f|5c)/i.test(bare)) return;
      return projectFile(decodeURIComponent(new URL(raw).pathname), project, false);
    }
    let path = bare;
    if (/^https?:\/\//i.test(raw) || streamRoute.test(bare)) {
      if (bare.includes('\\')) return;
      const url = new URL(raw, origin);
      if (url.username || url.password) return;
      if ((url.origin === studio || url.origin === origin) && url.pathname.startsWith('/artifacts/')) {
        return studioMedia(url.pathname);
      }
      if (streamRoute.test(url.pathname)) {
        if (url.origin !== origin && (url.origin !== studio || url.pathname === '/api/v1/files/stream')) return;
        const paths = url.searchParams.getAll('path');
        return paths.length === 1 ? projectFile(paths[0], project, false) : undefined;
      }
      if (url.origin !== origin || !spaceRoute.test(url.pathname)) {
        return { type: 'external', value: url.origin + url.pathname };
      }
      path = url.pathname;
    }
    const artifact = spaceRoute.exec(path);
    if (artifact) {
      const id = decodeURIComponent(artifact[1]);
      return validArtifactId(id) ? { type: 'artifact', value: id } : undefined;
    }
    if (/^(?:[a-z][\w+.-]+:|\/(?:api|a)\/)/i.test(raw) && !/^[a-z]:[\\/]/i.test(raw)) return;
    if (raw.includes('?') || /%(?:2f|5c)/i.test(raw)) return;
    const file = relative ? decodeURIComponent(raw.replace(/#(?:L?\d+(?:C\d+)?(?:-L?\d+)?|t=\d+(?:\.\d+)?)$/i, '')) : raw;
    return projectFile(file, project, relative);
  } catch {
    return; // A malformed historical link must not hide other publications.
  }
}

export function outputName(location: LibraryLocation) {
  const filename = location.value.split('/').at(-1) || '';
  if (location.type !== 'media' && location.type !== 'external') return filename;
  try { return decodeURIComponent(filename); } catch { return ''; }
}

/** Use the same format table as chat and the workspace viewer. */
export function outputKind(location: LibraryLocation): OutputAssetKind | undefined {
  if (location.type === 'artifact') return 'space';
  if (location.type === 'picture') return 'image';
  const name = outputName(location);
  if (!name || controls.test(name) || sensitive.test(name) || /[\\/?#]/.test(name)) return;
  if (/\.(?:zip|rar|7z|tar|gz|tgz|bz2|xz|zst)$/i.test(name)) return 'archive';
  if (location.type === 'file' && !canPreviewChatPath(location.value) && !/\.html?$/i.test(name)) return;
  const { mediaKind, isKnownFile } = classifyFileExtension(name);
  if (mediaKind === 'presentation') return 'document';
  if (mediaKind === 'hdr' || /\.(?:tga|tiff?)$/i.test(name)) return 'image';
  if (/\.html?$/i.test(name)) return 'space';
  if (mediaKind) return mediaKind;
  const kind = attachmentCategory(name);
  if (kind === 'text' || kind === 'spreadsheet' || kind === 'document') return 'document';
  if (kind === 'archive' || kind === 'code') return kind;
  if (isKnownFile && !/\.(?:env|sh|bat|cmd|ps1)$/i.test(name)) return 'code';
}
