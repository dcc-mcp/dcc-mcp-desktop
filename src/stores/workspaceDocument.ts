import { cuemeshClient } from '../api/cuemeshClient';
import i18n from '../i18n';
import { canPreviewChatPath, isPreviewText } from '../lib/chatAttachments';
import type { LoadedWorkspaceFile } from '../types/workbench';
import type { WorkbenchState } from './useWorkbenchStore';

export function isWorkspaceDocument(path: string) {
  return canPreviewChatPath(path) &&
    (isPreviewText({ name: path }) || /\.(?:pdf|mp3|wav|ogg|m4a|flac|aac|docx?|xlsx?|rtf)$/i.test(path));
}

function owner(state: WorkbenchState) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  const root = thread ? thread.worktreePath?.trim() || thread.projectDir?.trim()
    : state.draftWorktreePath?.trim() || state.draftProjectDir?.trim();
  return {
    root: root?.replace(/\\/g, '/').replace(/\/+$/, ''),
    id: state.activeThreadId, session: thread?.cuemeshSessionId, agent: thread?.agentId ?? state.activeAgentId,
    connection: cuemeshClient.getConnectionRevision(), view: state.railView,
  };
}

function documentPath(state: WorkbenchState, path: string, root: string | undefined, truncated: boolean) {
  if (!truncated && /^(?:[a-z]:\/|\/)/i.test(path)) return path;
  const relative = path.replace(/^\.\//, '');
  if (!truncated && root) return root + '/' + relative;
  const candidates = state.workspaceFiles.filter(file => {
    const full = file.path.replace(/\\/g, '/');
    if (root && !full.startsWith(root + '/')) return false;
    const name = file.relativePath.replace(/\\/g, '/');
    return name === relative || (truncated && name.endsWith('/' + relative));
  });
  if (candidates.length === 1) return candidates[0].path;
  // Older Studio bridges can resolve relative paths themselves.
  if (!candidates.length && !truncated) return relative;
}

const inFlight = new Map<string, symbol>();

/** An explicit preview can read the active workspace but never grants write or execute access. */
export async function previewDocumentForPane(
  path: string, truncated: boolean, get: () => WorkbenchState,
): Promise<LoadedWorkspaceFile | undefined> {
  const state = get();
  const scope = owner(state);
  const destination = documentPath(state, path, scope.root, truncated);
  if (!destination || !isWorkspaceDocument(destination)) {
    state.showToast(i18n.t('chat.attachments.chooseDocument'));
    return;
  }
  const token = Symbol();
  inFlight.set(destination, token);
  const current = () => {
    const next = owner(get());
    return inFlight.get(destination) === token && scope.id === next.id && scope.session === next.session &&
      scope.agent === next.agent && scope.connection === next.connection && scope.view === next.view && scope.root === next.root;
  };
  try {
    const loaded = await cuemeshClient.readWorkspaceFile(destination, undefined, 'document-preview');
    if (!current()) return;
    if (!loaded?.path || typeof loaded.ext !== 'string') {
      get().showToast(i18n.t('chat.attachments.documentRetry'));
      return;
    }
    if (loaded.exists === false) get().showToast(i18n.t('chat.attachments.documentMissing'));
    return loaded;
  } catch (error) {
    if (!current()) return;
    const { status, kind } = (error ?? {}) as { status?: number; kind?: string };
    const key = kind === 'unavailable' ? 'chooseDocument'
      : status === 401 || status === 403 ? 'documentDenied'
      : status === 404 || status === 410 ? 'documentMissing' : 'documentRetry';
    get().showToast(i18n.t('chat.attachments.' + key));
  } finally {
    if (inFlight.get(destination) === token) inFlight.delete(destination);
  }
}
