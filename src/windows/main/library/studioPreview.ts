import { classifyFileExtension } from '../../../lib/fileUri';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type { LoadedWorkspaceFile, RightTab } from '../../../types/workbench';
import { outputName } from './locations';
import type { LibraryEntry } from './projection';

const maxTextBytes = 1024 * 1024;

export function previewFormat(entry: LibraryEntry) {
  const { ext, mediaKind } = classifyFileExtension(outputName(entry.location));
  if (ext === '.pptx' || ext === '.potx') return 'presentation';
  if (mediaKind === 'hdr') return 'hdr_image';
  if (ext === '.pdf') return 'pdf';
  if (/^\.html?$/.test(ext)) return 'html';
  if (entry.record.kind === 'code' || /^\.(?:mdx?|txt|csv|tsv|log)$/.test(ext)) return 'text';
  if (entry.record.kind === 'image' || entry.record.kind === 'video' ||
      entry.record.kind === 'audio' || entry.record.kind === 'model3d') return entry.record.kind;
}

export function previewRange(format: ReturnType<typeof previewFormat>) {
  return format === 'text' ? 'bytes=0-' + (maxTextBytes - 1) : 'bytes=0-0';
}

async function readText(response: Response) {
  const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
  if (response.status === 206 && (!range || Number(range[1]) + 1 !== Number(range[2]))) throw 'unavailable';
  const reader = response.body?.getReader();
  if (!reader) throw 'unavailable';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let content = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxTextBytes) throw 'unavailable';
      content += decoder.decode(value, { stream: true });
    }
    content += decoder.decode();
    if ((range && size !== Number(range[2])) || /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]/.test(content)) throw 'unavailable';
    return { content, size };
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

/** Project a verified Studio response into the existing read-only asset or source pane. */
export async function openStudioPreview(
  entry: LibraryEntry, url: string, response: Response, current: () => boolean,
) {
  const format = previewFormat(entry);
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!format) return { status: 'unsupported' } as const;
  if ((mime === 'text/html' && format !== 'html') || (mime === 'application/json' && format !== 'text') ||
      (format === 'pdf' && mime !== 'application/pdf') || (format === 'html' && mime !== 'text/html')) {
    return { status: 'unavailable' } as const;
  }
  const text = format === 'text' ? await readText(response) : undefined;
  if (!current()) return { status: 'stale' } as const;
  const state = useWorkbenchStore.getState();
  state.setRailView('home');
  if (format === 'image' || format === 'video') {
    state.openMediaInRightPane(url, entry.record.title, format);
  } else if (format === 'presentation') {
    state.openPresentationInRightPane(url, entry.record.title);
  } else {
    const name = outputName(entry.location);
    const mediaKind = format === 'text' ? null : format;
    const id = 'tab-library-' + encodeURIComponent(url);
    const file: LoadedWorkspaceFile = {
      path: url, name, ext: classifyFileExtension(name).ext, readOnly: true, exists: true,
      content: text?.content ?? '', language: text ? 'text' : 'binary', updatedAt: entry.timestamp ?? '',
      sizeBytes: text?.size ?? entry.record.size_bytes ?? 0, mediaKind, mediaUrl: text ? null : url,
    };
    const tab: RightTab = {
      id, title: entry.record.title, kind: text ? 'code' : 'asset', url, filePath: file.path,
      mediaKind: mediaKind ?? undefined, fav: text ? '</>' : '◈', favBg: 'var(--dcc-inset)',
    };
    useWorkbenchStore.setState(previous => ({
      loadedFiles: { ...previous.loadedFiles, [file.path]: file },
      rightTabs: previous.rightTabs.some(item => item.id === id)
        ? previous.rightTabs.map(item => item.id === id ? tab : item) : [...previous.rightTabs, tab],
      activeRightTabId: id, rightPaneCollapsed: false,
    }));
  }
  const next = useWorkbenchStore.getState();
  const tab = next.rightTabs.find(item => item.id === next.activeRightTabId);
  return { status: !next.rightPaneCollapsed && tab?.url === url ? 'ok' : 'unavailable' } as const;
}
