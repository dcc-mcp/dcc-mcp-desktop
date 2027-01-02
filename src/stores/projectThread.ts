import type { CueMeshClient, CueMeshPromptEvent, CueMeshRawSession, CueMeshRunRecord } from '../api/cuemeshClient';
import { isLocalProjectDirectory as localProject, projectPathKey } from '../api/projectRegistry';
import { createDraftThreadId, isDraftThreadId, isRawSessionIdTitle } from '../lib/threadLifecycle';
import { pushNavHistory } from '../lib/workbenchNavigation';
import type { SessionModelCatalog, WorkbenchThread } from '../types/workbench';
import { projectAgents } from '../windows/main/projects/projectGroups';
import type { WorkbenchState } from './useWorkbenchStore';
import { ownerKey, type PendingModel } from './engineSelection';

type Session = CueMeshRawSession & { archived?: boolean; account_id?: string; session_id?: string };
type Thread = WorkbenchThread & { archived?: boolean };
type Scope = NonNullable<Awaited<ReturnType<CueMeshClient['getDisplayAccountScope']>>>;

function printable(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}

function sessionId(id: unknown): id is string {
  return printable(id) && id.length <= 256 && !isDraftThreadId(id) && id !== '.' && id !== '..' &&
    !/[\\/%?#]/u.test(id) && !Object.hasOwn(Object.prototype, id);
}

function sameOwner(session: Session, scope?: Scope) {
  return (session.session_id === undefined || session.session_id === session.id) &&
    (session.account_id === undefined || (printable(session.account_id) && scope?.userId === 'account-' + session.account_id));
}

function validCreated(session: Session, agent: string, path: string | null, scope: Scope) {
  return session && sessionId(session.id) && !session.id.startsWith('personal_') && sameOwner(session, scope) &&
    session.agent_id === agent && session.status === 'open' && session.external_id == null && session.source == null &&
    (session.has_voice === undefined || session.has_voice === false) &&
    (session.archived === undefined || session.archived === false) &&
    (session.pinned === undefined || typeof session.pinned === 'boolean') &&
    (session.thread_kind == null || session.thread_kind === 'chat') &&
    (session.title == null || typeof session.title === 'string') &&
    (session.git_branch == null || session.git_branch === '' || printable(session.git_branch)) &&
    (session.worktree_path == null || session.worktree_path === '' || localProject(session.worktree_path)) &&
    printable(session.updated_at) && Number.isFinite(Date.parse(session.updated_at)) &&
    (path == null ? !session.project_dir && !session.worktree_path && !session.git_branch :
      localProject(session.project_dir) && projectPathKey(session.project_dir) === projectPathKey(path));
}

/** Legacy list rows are already scoped by the client. Never ignore an explicit conflicting claim. */
export async function validSessionIndex(
  rows: readonly Session[], client: Pick<CueMeshClient, 'getDisplayAccountScope'>, revision: number,
) {
  const scope = rows.some(row => row?.account_id !== undefined) ? await client.getDisplayAccountScope() : undefined;
  if (scope && scope.revision !== revision) return false;
  const seen = new Set<string>();
  for (const row of rows) {
    if (!sessionId(row?.id) || !printable(row.agent_id) || !sameOwner(row, scope ?? undefined) || seen.has(row.id)) return false;
    seen.add(row.id);
  }
  return true;
}

/** Polling can recreate objects for the same sessions. Compare identity, not mutable metadata. */
export function captureThreadOwners(threads: readonly WorkbenchThread[]) {
  const original = new Map(threads.map(thread => [thread.id, thread]));
  return (next: readonly WorkbenchThread[]) => next === threads || (next.length === threads.length &&
    next.every(thread => {
      const prior = original.get(thread.id);
      return prior?.agentId === thread.agentId && prior.cuemeshSessionId === thread.cuemeshSessionId;
    }));
}

/** Bound recent history independently of project membership. Never cache full histories here. */
export function sidebarSessions(rows: Session[], limit: number, personalId?: string, activeId?: string | null,
  draftIds?: ReadonlySet<string>) {
  return rows.filter(row => !row.archived &&
    (!row.id.startsWith('personal_') || row.id === personalId))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .filter((row, index) => index < limit || row.id === personalId || row.id === activeId || draftIds?.has(row.id) || !!row.project_dir?.trim());
}

/** Missing fields on older responses are distinct from explicit null or empty clears. */
export function projectMetadata(session: Partial<Session>, previous?: WorkbenchThread) {
  return {
    projectDir: session.project_dir === undefined ? previous?.projectDir : session.project_dir || undefined,
    gitBranch: session.git_branch === undefined ? previous?.gitBranch : session.git_branch || undefined,
    worktreePath: session.worktree_path === undefined ? previous?.worktreePath : session.worktree_path || undefined,
    pinned: session.pinned ?? previous?.pinned ?? false,
    archived: session.archived === true,
  };
}

export function isLocalDraft(thread: WorkbenchThread) {
  return thread.isDraft || isDraftThreadId(thread.cuemeshSessionId);
}

export function personalProjectSession(lead: string) {
  return 'personal_' + lead.replace(/[^A-Za-z0-9_-]/gu, '_');
}

const createsProject = (name?: string) => /^(?:mcp__[\w.-]+__)?create_project$/u.test(name ?? '');

/** Only signal invalidation. The sidebar obtains all project details from the authenticated registry. */
export function projectCreationObserver(before: WorkbenchState, revision: number, session: string, run: string) {
  const registryOwner = (state: WorkbenchState) => state.cuemeshOnline && state.bootstrapPhase === 'ready' &&
    state.liveRosterRevision === revision
    ? projectAgents(state.cuemeshAgents, state.workspaceMode, state.leadAgentId, state.activeAgentId).owner?.id
    : undefined;
  const lead = registryOwner(before);
  if (!lead || session !== personalProjectSession(lead)) return;
  const tools = new Set<string>();
  let completed = false;
  let consumed = false;
  let attempt: number | undefined;
  return {
    events(events: readonly CueMeshPromptEvent[]) {
      for (const { data, event_type, session_id } of events) {
        if (data.run_id !== run || (session_id && session_id !== session) ||
            (data.session_id && data.session_id !== session)) continue;
        if (data.attempt != null && attempt != null && data.attempt < attempt) continue;
        if (event_type === 'prompt.started' || (data.attempt != null && attempt != null && data.attempt !== attempt)) {
          tools.clear();
          completed = false;
        }
        attempt = data.attempt ?? attempt;
        if (!data.tool_id) continue;
        if (event_type === 'prompt.tool.started' && createsProject(data.tool_name)) tools.add(data.tool_id);
        if (event_type === 'prompt.tool.completed' && !data.error &&
            (!data.status || data.status === 'completed' || data.status === 'success') &&
            (data.tool_name ? createsProject(data.tool_name) : tools.has(data.tool_id))) completed = true;
      }
    },
    finish(result: CueMeshRunRecord, state: WorkbenchState, current: number) {
      if (consumed) return false;
      consumed = true;
      if (!completed || current !== revision || registryOwner(state) !== lead || result.status !== 'completed' ||
          result.agent_id !== lead || result.session_id !== session || result.id !== run) return false;
      // A visible successful lastResult is already handled by useProjectRegistry.
      const active = state.threads.find(t => t.id === state.activeThreadId && t.cuemeshSessionId === session);
      const turn = active?.turns.at(-1);
      return !(active?.agentId === lead && turn?.runId === run && turn.steps.some(step =>
        step.status === 'done' && !step.cancelled && createsProject(step.toolName)));
    },
  };
}

function collides(state: WorkbenchState, id: string) {
  return state.threads.some(thread => thread.id === id || thread.cuemeshSessionId === id) ||
    [state.draftsByThreadId, state.voiceDraftsByThreadId, state.attachmentDrafts].some(map => Object.hasOwn(map, id)) ||
    state.stagedImageHandoffs.some(item => item.threadId === id) ||
    state.queuedPrompts.some(item => item.threadId === id);
}

/** Allocating a source draft and a new destination can share the same millisecond. */
export function availableDraftId(state: WorkbenchState, agentId: string, incoming?: ReadonlyMap<string, WorkbenchThread>) {
  const base = createDraftThreadId(agentId);
  let id = base;
  for (let i = 1; collides(state, id) || incoming?.has(id); i++) id = base + ':' + i;
  return id;
}

/** When a public ID is reassigned, unsent input belongs to the original agent.
 * Keep it under a local draft ID, without carrying the old history or run into the new session. */
export function preserveReassignedDrafts(
  state: WorkbenchState, incoming: WorkbenchThread[],
  save: (state: WorkbenchState, next: null, mode: 'select') => Partial<WorkbenchState>,
): Partial<WorkbenchState> & { threads: WorkbenchThread[] } {
  const owners = new Map(incoming.map(t => [t.id, t]));
  const changed = state.threads.filter(t => {
    const next = owners.get(t.id);
    return next && (next.agentId !== t.agentId || next.cuemeshSessionId !== t.cuemeshSessionId);
  });
  if (!changed.length) return { threads: incoming };
  const detach = changed.some(t => t.id === state.activeThreadId);
  const saved = detach ? save(state, null, 'select') : {};
  const draftsByThreadId = { ...(saved.draftsByThreadId ?? state.draftsByThreadId) };
  const voiceDraftsByThreadId = { ...(saved.voiceDraftsByThreadId ?? state.voiceDraftsByThreadId) };
  const attachmentDrafts = { ...(saved.attachmentDrafts ?? state.attachmentDrafts) };
  const drafts: WorkbenchThread[] = [];
  for (const old of changed) {
    const { id, agentId } = old;
    const attachments = attachmentDrafts[id];
    if (!draftsByThreadId[id] && !attachments && !voiceDraftsByThreadId[id]) continue;
    const key = availableDraftId(state, agentId, owners);
    const draft: WorkbenchThread = {
      id: key, cuemeshSessionId: key, agentId, title: old.title, isDraft: true,
      turns: [], running: false, eventCursor: -1, updatedAt: old.updatedAt,
    };
    owners.set(key, draft);
    drafts.push(draft);
    if (draftsByThreadId[id]) draftsByThreadId[key] = draftsByThreadId[id];
    if (voiceDraftsByThreadId[id]) voiceDraftsByThreadId[key] = voiceDraftsByThreadId[id];
    if (attachments) attachmentDrafts[key] = { ...attachments, owner: attachments.owner &&
      { ...attachments.owner, sessionId: key } };
    delete draftsByThreadId[id];
    delete voiceDraftsByThreadId[id];
    delete attachmentDrafts[id];
  }
  return { ...saved, ...(detach && { activeThreadId: null, newChatThreadId: null }),
    draftsByThreadId, voiceDraftsByThreadId, attachmentDrafts, threads: [...drafts, ...incoming] };
}

interface Operations {
  client: Pick<CueMeshClient, 'getConnectionRevision' | 'getDisplayAccountScope' | 'createSession' | 'projectRegistry' |
    'isCurrentModelCatalog'>;
  read(): WorkbenchState;
  update(patch: (state: WorkbenchState) => Partial<WorkbenchState>): void;
  capture(state: WorkbenchState): (current: WorkbenchState) => boolean;
  composer(state: WorkbenchState, next: string, mode: 'select'): Partial<WorkbenchState>;
  hasInputs(state: WorkbenchState): boolean;
  external(): unknown;
  closeExternal(): void;
  emptyCatalog(): SessionModelCatalog;
  initializePermissions?(agent: string, session: string, revision: number): Promise<void>;
  models(agent: string, session: string, refresh: boolean): Promise<SessionModelCatalog>;
  newTitle(): string;
}

function projectOwner(state: WorkbenchState, agent: string, revision: number) {
  if (!state.cuemeshOnline || state.bootstrapPhase !== 'ready' || state.liveRosterRevision !== revision ||
      state.runtimeChangePending || state.pendingModelWrite || !printable(agent)) return;
  const { owner, chat } = projectAgents(state.cuemeshAgents, state.workspaceMode, state.leadAgentId, state.activeAgentId);
  return chat?.id === agent ? owner?.id : undefined;
}

/** Give anonymous input a local owner before navigating to a new or existing session. */
export function preserveAnonymousComposer(
  state: WorkbenchState, ops: Pick<Operations, 'newTitle' | 'hasInputs'>,
): WorkbenchState {
  if (state.activeThreadId || !(state.composerText || state.composerVoiceMeta || ops.hasInputs(state))) return state;
  const agentId = state.activeAgentId || state.leadAgentId;
  const key = availableDraftId(state, agentId);
  const draft: WorkbenchThread = {
    id: key, cuemeshSessionId: key, agentId, title: ops.newTitle(), isDraft: true, turns: [],
    projectDir: state.draftProjectDir || undefined, gitBranch: state.draftGitBranch || undefined,
    worktreePath: state.draftWorktreePath || undefined, running: false, updatedAt: new Date().toISOString(), eventCursor: -1,
  };
  const nav = pushNavHistory({ entries: state.navHistory, index: state.navHistoryIndex },
    { railView: 'home', threadId: draft.id });
  return { ...state, activeThreadId: key, threads: [draft, ...state.threads],
    navHistory: nav.entries, navHistoryIndex: nav.index };
}

function selection(state: WorkbenchState, session: Session, ops: Operations): Partial<WorkbenchState> {
  const id = session.id;
  const thread: Thread = {
    id, cuemeshSessionId: id, agentId: session.agent_id, isDraft: false, historyLoaded: true,
    title: !isRawSessionIdTitle(session.title) && session.title
      ? session.title : session.project_dir?.split(/[\\/]/u).filter(Boolean).pop() || ops.newTitle(),
    rawTitleWasSessionId: false, ...projectMetadata(session),
    running: false, turns: [], eventCursor: -1, updatedAt: session.updated_at,
  };
  const previous = preserveAnonymousComposer(state, ops);
  // Local drafts are hidden in the sidebar. Back must still reach the saved composer.
  const history = { entries: previous.navHistory, index: previous.navHistoryIndex };
  const origin = state.activeThreadId
    ? pushNavHistory(history, { railView: 'home', threadId: previous.activeThreadId }) : history;
  const nav = pushNavHistory(origin, { railView: 'home', threadId: id });
  return {
    ...ops.composer(previous, id, 'select'), threads: [thread, ...previous.threads],
    activeThreadId: id, activeAgentId: thread.agentId, newChatThreadId: id, railView: 'home',
    navHistory: nav.entries, navHistoryIndex: nav.index, composerFocusSeq: state.composerFocusSeq + 1,
    modelCatalog: ops.emptyCatalog(), modelCatalogRequestId: state.modelCatalogRequestId + 1,
  };
}

/** Preserve local user input before the first send. A target session must
 * upload its own bytes. Session handles, DCC bindings and grants stay behind. */
function unsentInput(state: WorkbenchState): Partial<WorkbenchState> {
  return {
    composerText: state.composerText,
    composerVoiceMeta: state.composerVoiceMeta,
    pendingFiles: state.pendingFiles.map(file => file.readState === 'reading' ? { ...file, readState: 'failed' } : file),
    pendingImages: state.pendingImages.filter(image => image.kind === 'upload').map(image => ({
      id: image.id, name: image.name, kind: image.kind, mimeType: image.mimeType,
      dataUrl: image.dataUrl, base64Data: image.base64Data,
    })),
  };
}

type Start = { project: string } | { runtimeCurrent: () => boolean; keepDraft?: boolean; model?: PendingModel['model'] };

/** Both entry points publish a conversation only after CueMesh confirms its
 * owner. A failed or late request must never replace the artist's composer. */
export function confirmedThreadActions(ops: Operations): Pick<WorkbenchState, 'createProjectThread' | 'createRuntimeThread'> {
  const { client, read, update } = ops;
  const starting = new Set<number>();
  const start = async (agent: string, destination: Start, revision: number) => {
    const path = 'project' in destination ? destination.project : null;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision !== client.getConnectionRevision() ||
        !printable(agent) || ('project' in destination && !localProject(destination.project)) ||
        starting.has(revision)) return null;
    const before = read();
    const owner = (state: WorkbenchState) => {
      if ('project' in destination) return projectOwner(state, agent, revision);
      const source = before.activeThreadId;
      if (destination.keepDraft && (state.pendingFiles !== before.pendingFiles ||
          state.pendingImages !== before.pendingImages ||
          state.threads.some(t => t.id === source && (t.turns.length || t.running || t.activeRunId || t.runReview)))) return;
      if (state.composerText !== before.composerText ||
          (source && state.composerRevision[source] !== before.composerRevision[source])) return;
      return state.cuemeshOnline && state.bootstrapPhase === 'ready' && !state.runtimeChangePending &&
        !state.pendingModelWrite && destination.runtimeCurrent() ? agent : undefined;
    };
    const leadId = owner(before);
    if (!leadId) return null;
    const guard = ops.capture(before);
    const external = ops.external();
    const sameThreads = captureThreadOwners(before.threads);
    const current = (state = read()) => guard(state) && client.getConnectionRevision() === revision &&
      owner(state) === leadId && state.activeAgentId === before.activeAgentId &&
      state.leadAgentId === before.leadAgentId && state.workspaceMode === before.workspaceMode &&
      state.railView === before.railView && state.newChatThreadId === before.newChatThreadId &&
      ops.external() === external && sameThreads(state.threads);
    starting.add(revision);
    try {
      let projectDir: string | undefined;
      if (path !== null) {
        const directory = await client.projectRegistry.list({ leadId, connectionRevision: revision });
        if (!current()) return null;
        const matches = directory.projects.filter(p => projectPathKey(p.path) === projectPathKey(path));
        if (matches.length !== 1 || !localProject(matches[0].path)) return null;
        projectDir = matches[0].path;
      }
      const scope = await client.getDisplayAccountScope();
      if (!scope?.account || !scope.userId || scope.revision !== revision || !current()) return null;
      const session = projectDir ? await client.createSession(agent, { projectDir }) : await client.createSession(agent);
      if (!current() || !validCreated(session, agent, path, scope)) return null;
      const confirmed = await client.getDisplayAccountScope();
      if (!confirmed || confirmed.account !== scope.account || confirmed.revision !== revision || confirmed.userId !== scope.userId) return null;
      let request = -1;
      update(state => {
        if (!current(state) || collides(state, session.id)) return state;
        request = state.modelCatalogRequestId + 1;
        const next = selection(state, session, ops);
        return path !== null ? next : {
          ...next, ...('keepDraft' in destination && destination.keepDraft && unsentInput(state)),
          ...('model' in destination && destination.model && { pendingDestinationModel: {
            model: destination.model, owner: ownerKey({ agentId: agent, sessionId: session.id, threadId: session.id, connection: revision }),
          } }),
          draftProjectDir: '', draftGitBranch: '', draftWorktreePath: '',
        };
      });
      if (request < 0) return null;
      const selected = (state: WorkbenchState) => state.activeThreadId === session.id && state.activeAgentId === agent &&
        state.modelCatalogRequestId === request && client.getConnectionRevision() === revision &&
        state.liveRosterRevision === revision && state.threads.some(t =>
          t.id === session.id && t.cuemeshSessionId === session.id && t.agentId === agent);
      if (!selected(read())) return session.id;
      if (external && ops.external() === external) ops.closeExternal();
      // Activate the policy gate before any dispatch. Fetch the model catalog
      // concurrently so a slow provider cannot delay permission initialization.
      const permissions = ops.initializePermissions?.(agent, session.id, revision);
      // Navigation has succeeded. A failed model lookup cannot undo it or replay the POST.
      void ops.models(agent, session.id, before.activeAgentId !== agent).then(catalog => {
        update(state => selected(state) && client.isCurrentModelCatalog(catalog, agent, session.id)
          ? { modelCatalog: catalog } : state);
      }).catch(() => {});
      await permissions;
      return session.id;
    } catch {
      // The sidebar already owns a localized error. Transport details can contain private paths.
      return null;
    } finally {
      starting.delete(revision);
    }
  };
  return {
    createProjectThread: (agent, project, revision) => start(agent, { project }, revision),
    createRuntimeThread: (agent, revision, runtimeCurrent, options) =>
      start(agent, { runtimeCurrent, keepDraft: options?.keepDraft, model: options?.model }, revision),
  };
}
