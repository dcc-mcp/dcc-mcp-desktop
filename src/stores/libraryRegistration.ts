import { create } from 'zustand';
import { cuemeshClient, type CueMeshRunRecord } from '../api/cuemeshClient';
import { desktopManaged } from '../api/desktopManagement';
import { subscribeProjectRegistry } from '../api/projectRegistry';
import { isProactiveTurn } from '../lib/autonomy';
import { isDraftThreadId } from '../lib/threadLifecycle';
import type { ChatTurn, WorkbenchThread } from '../types/workbench';

type Thread = Pick<WorkbenchThread, 'id' | 'isDraft' | 'agentId' | 'cuemeshSessionId' | 'worktreePath' | 'projectDir' |
  'sourceChannel' | 'importSource' | 'threadKind' | 'scheduledJobId' | 'dispatchedFromThreadId' | 'forkedFrom'>;
export interface RegistrationScope {
  connection: number;
  project: string;
  key: string;
  agentId: string;
  sessionId: string | null;
  draft: boolean;
}
interface Choice { readonly account: string; readonly connection: number }
interface Preferences {
  choices: ReadonlyMap<string, Choice>;
  enable: (scope: RegistrationScope, account: string) => void;
  disable: (scope: RegistrationScope) => void;
}

/** The opt-in belongs to one connection and one project or unbound chat.
 * It never survives an account change, and turning it back on creates new consent. */
export const useLibraryRegistration = create<Preferences>(set => ({
  choices: new Map(),
  enable: (scope, account) => set(state => {
    if (!account.trim() || scope.connection !== cuemeshClient.getConnectionRevision()) return state;
    const choices = new Map([...state.choices].filter(([, prior]) =>
      prior.account === account && prior.connection === scope.connection));
    choices.set(scope.key, { account, connection: scope.connection });
    return { choices };
  }),
  disable: scope => set(state => {
    const choices = new Map(state.choices);
    choices.delete(scope.key);
    return { choices };
  }),
}));

export function registrationScope(
  thread: Thread | undefined, connection: number, agentId: string, draftProject = '',
): RegistrationScope {
  const project = thread ? thread.worktreePath || thread.projectDir || '' : draftProject;
  const chat = thread?.cuemeshSessionId || thread?.id || 'draft';
  const owner = thread?.agentId || agentId;
  const draft = !thread || !!thread.isDraft || !thread.cuemeshSessionId || isDraftThreadId(thread.cuemeshSessionId);
  const key = JSON.stringify(project ? [connection, 'project', project]
    : [connection, draft ? 'draft' : 'chat', owner, chat, thread?.sourceChannel, thread?.importSource, thread?.threadKind ?? 'chat']);
  return { project, connection, key, agentId: owner, sessionId: draft ? null : chat, draft };
}

export function captureRegistration(scope: RegistrationScope) {
  const choice = useLibraryRegistration.getState().choices.get(scope.key);
  return choice && { scope, choice };
}

export type Registration = NonNullable<ReturnType<typeof captureRegistration>>;

/** Materializing a draft may replace its local id but must not enable a different project. */
export function materializeRegistration(
  selection: Registration | undefined, thread: Thread, connection: number,
): Registration | undefined {
  if (!selection || !thread.cuemeshSessionId?.trim() || thread.isDraft || isDraftThreadId(thread.cuemeshSessionId)) return;
  const { scope, choice } = selection;
  const store = useLibraryRegistration.getState();
  if (scope.connection !== connection || connection !== cuemeshClient.getConnectionRevision() ||
      scope.agentId !== thread.agentId || store.choices.get(scope.key) !== choice) return;
  const next = registrationScope(thread, connection, thread.agentId);
  if (scope.project !== next.project) return;
  if (!scope.draft) return scope.key === next.key && scope.sessionId === next.sessionId ? selection : undefined;
  if (thread.cuemeshSessionId.startsWith('personal_') || thread.sourceChannel || thread.importSource ||
      thread.scheduledJobId || thread.dispatchedFromThreadId || thread.forkedFrom || thread.threadKind === 'voice') return;
  if (scope.key === next.key) return { scope: next, choice };
  if (scope.project || store.choices.has(next.key)) return;
  const choices = new Map(store.choices);
  choices.delete(scope.key);
  choices.set(next.key, choice);
  useLibraryRegistration.setState({ choices });
  return { scope: next, choice };
}

// Hold only a small number of one-turn snapshots. No timer, persistence or
// background account lookup. Losing the page cancels all undelivered work.
const deferred = new Map<string, Pending>();
const recentRuns = new Set<string>();
const maxDeferred = 8;
const maxRecent = 128;
let listening = false;

interface Delivery {
  id: string;
  selection: Registration;
  thread: WorkbenchThread;
  runId: string;
  managed: boolean;
}

interface Pending extends Delivery {
  current: WeakRef<() => boolean>;
  failure?: WeakRef<() => void>;
}

function enabled({ scope, choice }: Registration) {
  return useLibraryRegistration.getState().choices.get(scope.key) === choice &&
    cuemeshClient.getConnectionRevision() === scope.connection;
}

function visible() {
  return typeof document === 'undefined' || typeof window === 'undefined' ||
    (!document.hidden && (!document.visibilityState || document.visibilityState === 'visible') &&
      (typeof document.hasFocus !== 'function' || document.hasFocus()));
}

function clearDeferred() {
  deferred.clear();
  syncListeners();
}

function syncListeners() {
  const needed = deferred.size > 0;
  if (needed === listening) return;
  listening = needed;
  if (needed) {
    window.addEventListener('focus', flush);
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', clearDeferred);
  } else {
    window.removeEventListener('focus', flush);
    document.removeEventListener('visibilitychange', flush);
    window.removeEventListener('pagehide', clearDeferred);
  }
}

function flush() {
  for (const [id, pending] of deferred) {
    if (!enabled(pending.selection) || !desktopManaged()) {
      deferred.delete(id);
    } else if (visible()) {
      deferred.delete(id);
      void resume(pending).catch(() => pending.failure?.deref()?.());
    }
  }
  syncListeners();
}

// setEndpoint publishes this signal after rotating the connection generation.
// Other registry invalidations must not revoke consent for the same connection.
function connectionChanged(revision: number) {
  const { choices } = useLibraryRegistration.getState();
  if (!choices.size || revision !== cuemeshClient.getConnectionRevision()) return;
  const retained = new Map([...choices].filter(([, choice]) => choice.connection === revision));
  if (retained.size !== choices.size) useLibraryRegistration.setState({ choices: retained });
}

let unsubscribe: (() => void) | undefined;
useLibraryRegistration.subscribe(({ choices }) => {
  if (choices.size) unsubscribe ??= subscribeProjectRegistry(connectionChanged);
  else {
    unsubscribe?.();
    unsubscribe = undefined;
  }
  for (const [id, item] of deferred) if (!enabled(item.selection)) deferred.delete(id);
  syncListeners();
});

// The workbench callback closes over its full completed thread. A pending
// registration must not pin that history while the window is minimized.
async function resume(item: Pending) {
  const { thread, selection } = item;
  const captured = item.current.deref();
  if (captured) return deliver(item, captured, item.failure?.deref());
  if (!enabled(selection)) return;
  const { useWorkbenchStore } = await import('./useWorkbenchStore');
  const current = () => {
    const state = useWorkbenchStore.getState();
    const owner = state.threads.find(row => row.id === thread.id);
    return state.cuemeshOnline && state.liveRosterRevision === selection.scope.connection && owner?.agentId === thread.agentId &&
      owner.cuemeshSessionId === thread.cuemeshSessionId && owner.worktreePath === thread.worktreePath &&
      owner.projectDir === thread.projectDir;
  };
  return deliver(item, current, item.failure?.deref());
}

async function deliver(item: Delivery, current: () => boolean, onFailure?: () => void) {
  const { selection, thread, runId, managed } = item;
  const valid = () => enabled(selection) && desktopManaged() === managed && current();
  const defer = () => {
    if (!managed || visible()) return false;
    if (deferred.size >= maxDeferred) deferred.delete(deferred.keys().next().value!);
    deferred.set(item.id, { ...item, current: new WeakRef(current), failure: onFailure && new WeakRef(onFailure) });
    syncListeners();
    return true;
  };
  if (!valid() || defer()) return;
  try {
    const { registerOutputs } = await import('../api/registerOutputs');
    // Focus can change while loading the module. After crossing this boundary
    // an attempted batch may have committed even if no receipt arrives.
    if (!valid() || defer()) return;
    await registerOutputs(thread, runId, selection, () => valid() && (!managed || visible()));
  } catch (error) {
    if (!valid()) return;
    if (error instanceof Error && error.message === 'Owner changed') {
      useLibraryRegistration.setState({ choices: new Map() });
    }
    onFailure?.();
  }
}

/** Keep only public output candidates and their ownership. Never retain the
 * conversation, local file handles, command output, prompts or reasoning. */
function snapshot(thread: WorkbenchThread, turn: ChatTurn): WorkbenchThread {
  const { id, agentId, cuemeshSessionId, projectDir, worktreePath } = thread;
  return {
    id, agentId, cuemeshSessionId, projectDir, worktreePath,
    title: '', eventCursor: -1, updatedAt: '', running: false,
    turns: [{
      id: turn.id, runId: turn.runId, agentId, timestamp: '', streaming: false,
      userText: '', thoughtText: '', thoughtDurationSec: '', steeredNotes: [],
      fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], replyMarkdown: turn.replyMarkdown,
      inputOwner: turn.inputOwner && { ...turn.inputOwner },
      replyPictures: turn.replyPictures?.filter(p => !p.src?.startsWith('data:')).map(p => ({ ...p })),
      steps: turn.steps.filter(step => step.status === 'done' && !step.cancelled && !step.command?.exitCode)
        .map(({ id, status, toolName, file, generatedImage }) => ({
          id, status, toolName, text: '', file: file && { ...file },
          generatedImage: generatedImage && !generatedImage.imageUrl?.startsWith('data:')
            ? { ...generatedImage, prompt: '' } : undefined,
        })),
    }],
  };
}

export function registerFinishedTurn(
  selection: Registration | undefined,
  run: CueMeshRunRecord,
  turnId: string,
  thread: WorkbenchThread,
  current: () => boolean,
  onFailure: () => void,
): void {
  if (!selection || run.status !== 'completed' || !run.id || !thread.cuemeshSessionId ||
      run.agent_id !== thread.agentId || run.session_id !== thread.cuemeshSessionId || thread.isDraft) return;
  const turn = thread.turns.find(item => item.id === turnId && item.runId === run.id);
  if (!turn || turn.streaming || turn.errorText || turn.interrupted || turn.agentId !== thread.agentId ||
      turn.kind === 'fresh-start' || isProactiveTurn(turn)) return;
  const { scope } = selection;
  const owner = turn.inputOwner;
  const source = turn.replySource?.event?.session_id;
  if ((source && source !== thread.cuemeshSessionId) ||
      scope.agentId !== thread.agentId || scope.sessionId !== thread.cuemeshSessionId ||
      (owner && (owner.connection !== scope.connection || owner.agentId !== thread.agentId ||
        owner.sessionId !== thread.cuemeshSessionId)) ||
      registrationScope(thread, scope.connection, thread.agentId).key !== scope.key ||
      !enabled(selection) || !current()) return;
  const id = JSON.stringify([scope.connection, scope.sessionId, run.id]);
  if (recentRuns.has(id)) return;
  recentRuns.add(id);
  if (recentRuns.size > maxRecent) recentRuns.delete(recentRuns.values().next().value!);
  void deliver({ id, selection, thread: snapshot(thread, turn), runId: run.id, managed: desktopManaged() }, current, onFailure);
}
