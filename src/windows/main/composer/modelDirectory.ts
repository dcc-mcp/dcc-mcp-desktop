import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { cuemeshClient, type CueMeshClient } from '../../../api/cuemeshClient';
import type { ModelOptionItem } from '../../../types/workbench';
import { useWorkbenchStore, type WorkbenchState } from '../../../stores/useWorkbenchStore';
import { pendingFor, type EngineOwner } from '../../../stores/engineSelection';
import { runtimeAgentIds } from './runtimeDiscovery';
import { runtimeBusy } from './runtimeConversation';

interface Preview {
  models: ModelOptionItem[];
  current?: string;
  pending?: boolean;
  error?: boolean;
  cached?: boolean;
  fetchedAt?: number;
}

type Reader = Pick<CueMeshClient, 'getConnectionRevision' | 'getDisplayAccountScope' | 'browseModels'>;
const validText = (value: unknown): value is string => typeof value === 'string' &&
  value.length > 0 && value.length <= 256 && value === value.trim() && !/[\p{Cc}\p{Cs}]/u.test(value);
const ageLimit = 24 * 60 * 60 * 1000;
const cachePrefix = 'dcc.modelPreview.v1.';

/** A preview never contains permission metadata, a prompt, session identifiers or execution tickets. */
export function modelPreview(raw: unknown, agent: string, engine: string): Preview | undefined {
  if (!raw || typeof raw !== 'object') return;
  const data = raw as Record<string, unknown>;
  const expected: Record<string, string[]> = {
    codex: ['codex-app-server'], 'claude-code': ['claude-cli'], antigravity: ['antigravity-acp'],
    workbuddy: ['workbuddy-code', 'workbuddy-http-acp'], codebuddy: ['workbuddy-code'], cursor: ['generic-acp'],
  };
  if (data.agent_id !== agent || typeof data.provider !== 'string' || !expected[engine]?.includes(data.provider) ||
      !Array.isArray(data.models) || data.models.length > 512) return;
  const models: ModelOptionItem[] = [];
  const ids = new Set<string>();
  for (const item of data.models) {
    if (!item || !validText(item.value) || !validText(item.label) || ids.has(item.value) ||
        (item.disabled !== undefined && typeof item.disabled !== 'boolean')) return;
    ids.add(item.value);
    models.push({ value: item.value, label: item.label, ...(item.disabled && { disabled: true }) });
  }
  if (!models.length) return;
  const current = models.find(item => item.value === data.current_model && !item.disabled)?.value;
  return { models, current };
}

const identity = (revision: number, agent: string, engine: string) => JSON.stringify([revision, agent, engine]);
const cacheKey = (account: string, agent: string, engine: string) => cachePrefix + JSON.stringify([account, agent, engine]);

function cachedPreview(key: string, agent: string, engine: string) {
  try {
    const stored = localStorage.getItem(key);
    const snapshot = stored && stored.length <= 98000 ? JSON.parse(stored) : null;
    const age = Date.now() - snapshot?.at;
    if (age >= 0 && age < ageLimit) return modelPreview(snapshot, agent, engine);
  } catch { /* Storage can be unavailable or contain a truncated snapshot. */ }
}

interface Task {
  refresh: boolean;
  done: Promise<void>;
}

/** Share one in-flight catalog per connection and registration. Only display data can be reused. */
export class ModelDirectory {
  private readonly rows = new Map<string, Preview>();
  private readonly tasks = new Map<string, Task>();
  private readonly observers = new Set<() => void>();

  constructor(private readonly client: Reader) {}

  subscribe = (observer: () => void) => {
    this.observers.add(observer);
    return () => { this.observers.delete(observer); };
  };

  read(revision: number, agent: string, engine: string) {
    return this.rows.get(identity(revision, agent, engine));
  }

  /** Restore every known registration before the slowest live probes can delay other tabs. */
  async restore(revision: number, targets: readonly [string, string][]) {
    const missing = targets.filter(([agent, engine]) => !this.read(revision, agent, engine));
    if (!missing.length || revision !== this.client.getConnectionRevision()) return;
    const scope = await this.client.getDisplayAccountScope().catch(() => null);
    if (scope?.revision !== revision || !scope.account || revision !== this.client.getConnectionRevision()) return;
    for (const [agent, engine] of missing) {
      const key = identity(revision, agent, engine);
      if (this.rows.has(key)) continue;
      const view = cachedPreview(cacheKey(scope.account, agent, engine), agent, engine);
      if (view) this.publish(key, { ...view, cached: true });
    }
  }

  private publish(key: string, value: Preview) {
    this.rows.delete(key);
    this.rows.set(key, value);
    if (this.rows.size > 24) this.rows.delete(this.rows.keys().next().value!);
    for (const update of this.observers) update();
  }

  load(revision: number, agent: string, engine: string, refresh = false) {
    if (!agent || !engine || this.client.getConnectionRevision() !== revision) return Promise.resolve();
    const key = identity(revision, agent, engine);
    const active = this.tasks.get(key);
    // An existing non-forced read can satisfy a normal viewer. A manual refresh
    // must never silently reuse a warm-up or background read: it needs its own
    // provider request, while a concurrent forced read is already sufficient.
    if (active && (active.refresh || !refresh)) return active.done;
    const previous = this.rows.get(key);
    if (!refresh && previous?.fetchedAt && Date.now() - previous.fetchedAt < (previous.error ? 2000 : 60000)) return Promise.resolve();
    const entry: Task = { refresh, done: Promise.resolve() };
    this.tasks.set(key, entry);
    entry.done = this.fetch(key, revision, agent, engine, entry).finally(() => {
      if (this.tasks.get(key) === entry) this.tasks.delete(key);
    });
    return entry.done;
  }

  private async fetch(key: string, revision: number, agent: string, engine: string, entry: Task) {
    const current = () => this.client.getConnectionRevision() === revision && this.tasks.get(key) === entry;
    const last = this.rows.get(key);
    this.publish(key, { ...last, models: last?.models ?? [], pending: true, error: false });
    try {
      const scope = await this.client.getDisplayAccountScope();
      if (scope?.revision !== revision || !scope.account || !current()) throw new Error('Catalog owner changed');
      const storageKey = cacheKey(scope.account, agent, engine);
      if (!last?.models.length) {
        const view = cachedPreview(storageKey, agent, engine);
        if (view) this.publish(key, { ...view, pending: true, cached: true });
      }
      const raw = await this.client.browseModels(agent, entry.refresh);
      // A late background read must never overwrite a newer manual refresh.
      if (!current()) return;
      const view = modelPreview(raw, agent, engine);
      if (!view) throw new Error('Invalid model list');
      const fetchedAt = Date.now();
      this.publish(key, { ...view, fetchedAt });
      try {
        const payload = JSON.stringify({ at: fetchedAt, agent_id: agent, provider: (raw as { provider: string }).provider,
          models: view.models, current_model: view.current });
        if (payload.length <= 98000) localStorage.setItem(storageKey, payload);
      } catch { /* Cache writes never block a confirmed choice. */ }
    } catch {
      if (current()) {
        const saved = this.rows.get(key);
        this.publish(key, { models: saved?.models ?? [], current: saved?.current, error: true,
          cached: !!saved?.models.length, fetchedAt: Date.now() });
      }
    }
  }
}

export const modelDirectory = new ModelDirectory(cuemeshClient);

/** A pending availability probe may delay choosing a model, but it need
 * not delay reading its list. Never start a remote or disabled runtime. */
export function warmTargets(
  agent: string, engine: string,
  cuemeshAgents: WorkbenchState['cuemeshAgents'], cuemeshRuntimes: WorkbenchState['cuemeshRuntimes'],
) {
  const selected: [string, string][] = [];
  for (const kind of ['workbuddy', 'claude-code', 'antigravity', 'codebuddy', 'codex']) {
    if (kind === engine) continue;
    const id = runtimeAgentIds(kind).find(id => {
      const entries = cuemeshRuntimes.filter(row => row.agent_id === id);
      const profiles = cuemeshAgents.filter(row => row.id === id);
      if (id === agent || entries.length !== 1 || profiles.length !== 1) return false;
      const [runtime] = entries, [profile] = profiles;
      const entry = runtime.entrypoints?.acp;
      const probing = profile.available_pending || runtime.availability === 'checking';
      if (profile.enabled === false || profile.can_chat !== true || runtime.access_mode === 'disabled' ||
          entry?.transport !== 'command' || !entry.configured ||
          (!probing && (!profile.available || !entry.available || runtime.available === false))) return false;
      if (kind === 'claude-code') return entry.protocol === 'claude-cli';
      if (kind === 'codex') return entry.protocol === 'codex-app-server';
      return entry.protocol === 'acp' && (kind !== 'workbuddy' || runtime.type === 'workbuddy');
    });
    if (id) selected.push([id, kind]);
  }
  return selected;
}

/** Start with the selected runtime. Let the rest warm in the background
 * without creating a chat or competing with the first paint. */
export function useModelWarmup(state: WorkbenchState, agent: string, engine: string, live: boolean) {
  const { liveRosterRevision, cuemeshOnline, cuemeshRuntimes, cuemeshAgents, modelCatalog } = state;
  const revision = cuemeshClient.getConnectionRevision();
  const eligible = !live && cuemeshOnline && liveRosterRevision === revision;
  const current = useModelDirectory(revision, eligible && !modelCatalog.models.length ? agent : undefined, engine);
  const eligibleTargets = useMemo(() => {
    if (!eligible) return '';
    return JSON.stringify(warmTargets(agent, engine, cuemeshAgents, cuemeshRuntimes));
  }, [eligible, agent, engine, cuemeshRuntimes, cuemeshAgents]);
  useEffect(() => {
    if (!eligibleTargets) return;
    let stopped = false;
    const queue: [string, string][] = JSON.parse(eligibleTargets);
    void modelDirectory.restore(revision, queue);
    const retries: ReturnType<typeof setTimeout>[] = [];
    // Stable registration identities keep roster updates from continually
    // cancelling the slowest provider. Each worker awaits just its own read.
    const warm = async () => {
      while (!stopped && queue.length && revision === cuemeshClient.getConnectionRevision()) {
        const [agentId, kind] = queue.shift()!;
        await modelDirectory.load(revision, agentId, kind);
        const view = modelDirectory.read(revision, agentId, kind);
        if (!stopped && view?.error && !view.models.length) {
          retries.push(setTimeout(() => { void modelDirectory.load(revision, agentId, kind); }, 2200));
        }
      }
    };
    const timer = setTimeout(() => { void warm(); void warm(); }, 150);
    return () => { stopped = true; clearTimeout(timer); retries.forEach(clearTimeout); };
  }, [eligibleTargets, revision]);
  return current?.models.find(item => item.value === current.current)?.label;
}

/** Preview rows are never write authority. Validate the actual destination's
 * response and wait for the session receipt before reporting success. */
export async function selectDestinationModel(destination: EngineOwner, request: ModelOptionItem): Promise<boolean> {
  const model = request.value;
  const { agentId: agent, connection: revision, sessionId, threadId } = destination;
  const initial = useWorkbenchStore.getState();
  if (!sessionId || !threadId) return false;
  const owns = (state: WorkbenchState) => revision === cuemeshClient.getConnectionRevision() && state.cuemeshOnline &&
    pendingFor(state.pendingDestinationModel, destination) === request &&
    state.activeAgentId === agent && state.activeThreadId === threadId && !runtimeBusy(state) &&
    state.threads.some(t => !t.isDraft && t.id === threadId && t.agentId === agent && t.cuemeshSessionId === sessionId);
  if (owns(initial) && !initial.modelCatalog.models.length && !initial.modelCatalog.unconfirmed) {
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); unsubscribe(); resolve(); };
      const timer = setTimeout(done, 21000);
      const unsubscribe = useWorkbenchStore.subscribe(next => {
        if (!owns(next) || next.modelCatalog.unconfirmed || next.modelCatalog.models.length) done();
      });
    });
  }
  const state = useWorkbenchStore.getState();
  const catalog = state.modelCatalog;
  if (!owns(state) || catalog.unconfirmed || state.pendingModelWrite || state.runtimeChangePending ||
      !cuemeshClient.isCurrentModelCatalog(catalog, agent, sessionId) ||
      !catalog.models.some(row => row.value === model && !row.disabled)) return false;
  if (catalog.currentModel !== model) {
    if (catalog.modelReadOnly) return false;
    await state.selectModelOption(model);
  }
  const after = useWorkbenchStore.getState();
  return owns(after) && !after.modelCatalog.unconfirmed && after.modelCatalog.currentModel === model &&
    cuemeshClient.isCurrentModelCatalog(after.modelCatalog, agent, sessionId);
}

export function useModelDirectory(revision: number, agent: string | undefined, engine: string) {
  const snapshot = () => agent ? modelDirectory.read(revision, agent, engine) : undefined;
  const value = useSyncExternalStore(modelDirectory.subscribe, snapshot, snapshot);
  useEffect(() => {
    if (agent) void modelDirectory.load(revision, agent, engine);
  }, [revision, agent, engine]);
  return value;
}
