import { invoke } from '@tauri-apps/api/core';
import { readMagpieArtifact } from '../../../api/artifactsClient';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { loopbackAwareFetch } from '../../../api/tauriLoopbackFetch';
import { isTauriShell, resolveCueMeshOrigin, resolveWorkspaceStreamUrl } from '../../../platform/platformAdapter';
import { useExternalSessionsStore } from '../../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { readFailure } from '../../../lib/assistantActions';
import { publishedRaster } from '../../../lib/chatAttachments';
import { canSearchLocal, materialProject, materialThreads } from '../materialSearch';
import { emptyLibrary } from './data';
import { locateOutput, normalized } from './locations';
import { libraryEntries, type LibraryEntry } from './projection';
import { openStudioPreview, previewFormat, previewRange } from './studioPreview';

type Current = (selectedThread?: string) => boolean;
const state = () => useWorkbenchStore.getState();

function hasOrigin(entry: LibraryEntry) {
  const { threads, leadAgentId, liveRosterRevision } = state();
  const live = materialThreads(threads, leadAgentId, true).find((t) =>
    t.id === entry.thread?.id && t.cuemeshSessionId === entry.thread.cuemeshSessionId &&
    materialProject(t) === materialProject(entry.thread));
  if (!live) return false;
  if (entry.source !== 'thread' || live.turns === entry.thread.turns) return true;
  return libraryEntries(emptyLibrary, [live], leadAgentId, cuemeshClient.getStudioBridgeUrl(),
    cuemeshClient.getBaseUrl(), liveRosterRevision).some(item =>
    item.record.id === entry.record.id && item.key === entry.key &&
    (entry.location.type !== 'picture' || (item.location.type === 'picture' && item.location.read() === entry.location.read())));
}

async function openOrigin(entry: LibraryEntry, current: Current) {
  const { thread, record } = entry;
  if (!thread || !hasOrigin(entry)) return { status: 'origin_unavailable' } as const;
  useExternalSessionsStore.getState().closeExternalSession();
  state().setRailView('home');
  try {
    await state().selectThread(thread.id);
  } catch {
    return { status: 'origin_unavailable' } as const;
  }
  const selected = state().threads.find((t) => t.id === thread.id);
  if (!current(thread.id) || state().activeThreadId !== thread.id || state().railView !== 'home' ||
      !hasOrigin(entry) || (!selected?.historyLoaded && !selected?.running && !selected?.turns.length)) {
    return { status: 'origin_unavailable' } as const;
  }
  if (record.session_id === thread.cuemeshSessionId && (record.message_id || record.turn_index != null)) {
    const turn = selected.turns.find(item => item.replySource?.assistantMessageId === record.message_id && !!record.message_id);
    window.requestAnimationFrame(() => {
      if (!current(thread.id) || state().activeThreadId !== thread.id || state().railView !== 'home') return;
      window.dispatchEvent(new CustomEvent('dcc:jump-to-turn', {
        detail: { turnAnchor: turn?.runId || turn?.id || record.message_id || undefined, turnIndex: record.turn_index ?? undefined },
      }));
    });
  }
  return { status: 'ok', threadId: thread.id } as const;
}

function activeTab() {
  const { activeRightTabId, rightTabs, rightPaneCollapsed } = state();
  return rightPaneCollapsed ? undefined : rightTabs.find((tab) => tab.id === activeRightTabId);
}

async function openPreview(entry: LibraryEntry, current: Current) {
  const { location, record, project } = entry;
  const canOpen = () => current() && (!entry.thread || hasOrigin(entry));
  if (!canOpen()) return { status: 'stale' } as const;
  if (location.type === 'artifact') {
    const manifest = await readMagpieArtifact(location.value);
    if (!canOpen()) return { status: 'stale' } as const;
    if (manifest.id !== location.value || (manifest.author_agent && manifest.author_agent !== state().leadAgentId) ||
        (manifest.project_id && manifest.project_id !== (entry.projectId || project))) return { status: 'denied' } as const;
    state().setRailView('home');
    state().openArtifactTab({ artifactId: location.value, title: record.title });
    return { status: activeTab()?.artifactId === location.value ? 'ok' : 'unavailable' } as const;
  }
  if (location.type === 'picture') {
    const image = publishedRaster(location.read());
    if (!image) return { status: 'unavailable' } as const;
    state().setRailView('home');
    state().openMediaInRightPane(image, record.title, 'image');
    const tab = activeTab();
    return { status: tab?.kind === 'media' && tab.url === image ? 'ok' : 'unavailable' } as const;
  }

  // A link in a reply is not permission to contact a third party or read an arbitrary local path.
  if (location.type === 'external') return { status: 'unsupported' } as const;
  const studio = cuemeshClient.getStudioBridgeUrl();
  if (!canSearchLocal(cuemeshClient.getBaseUrl(), resolveCueMeshOrigin(), isTauriShell(), window.location?.origin) ||
      !canSearchLocal(studio, studio, true)) return { status: 'denied' } as const;
  let path = location.value;
  if (location.type === 'file') {
    if (!project || !isTauriShell()) return { status: 'denied' } as const;
    path = await invoke<string>('inspect_library_file', { projectRoot: project, path });
    if (!canOpen()) return { status: 'stale' } as const;
    const checked = locateOutput(path, project, studio, cuemeshClient.getBaseUrl());
    if (checked?.type !== 'file' || normalized(checked.value) !== normalized(location.value)) {
      return { status: 'denied' } as const;
    }
    path = checked.value;
  }
  const format = previewFormat(entry);
  if (location.type === 'media' || format === 'video' || format === 'image' || format === 'presentation') {
    if (!format) return { status: 'unsupported' } as const;
    const url = location.type === 'media' ? studio + path : resolveWorkspaceStreamUrl(path);
    const response = await loopbackAwareFetch(url, {
      method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
      headers: { ...(new URL(url).origin === cuemeshClient.getBaseUrl() ? cuemeshClient.getAuthHeaders() : {}),
        Range: previewRange(format) },
    });
    try {
      if (!canOpen()) return { status: 'stale' } as const;
      if (response.redirected || (response.url && response.url !== url)) return { status: 'denied' } as const;
      if (!response.ok) return readFailure(response);
      return await openStudioPreview(entry, url, response, canOpen);
    } finally {
      if (!response.bodyUsed) await response.body?.cancel();
    }
  }

  state().setRailView('home');
  const previous = state().loadedFiles;
  await state().openFileInRightPane(path, record.title, { isDecodedPath: true });
  if (!canOpen()) return { status: 'stale' } as const;
  const tab = activeTab();
  if (!tab?.filePath || normalized(tab.filePath) !== normalized(path)) {
    return { status: 'unavailable' } as const;
  }
  const loaded = state().loadedFiles[tab.filePath];
  // The workspace opener reports failures via toast and can leave an older copy of the same tab active.
  if (!loaded || previous[tab.filePath] === loaded) return { status: 'unavailable' } as const;
  return { status: loaded.exists === false ? 'missing_file' : 'ok' } as const;
}

export async function openLibraryEntry(entry: LibraryEntry, target: 'preview' | 'origin', current: Current) {
  if (!current()) return { status: 'stale' } as const;
  try {
    return target === 'origin' ? await openOrigin(entry, current) : await openPreview(entry, current);
  } catch (error) {
    return current() ? readFailure(error) : { status: 'stale' } as const;
  }
}
