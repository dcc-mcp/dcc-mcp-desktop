import { DCC_ECOSYSTEM_CATALOG, normalizeDccKey } from '../config/dccCatalog';
import { linkedDcc, type LinkedDcc } from '../platform/linkedDcc';
import type { BuddyInstance, DccInstanceBinding, DccRunIntent, LiveDccEndpoint } from '../types/workbench';

// Different registrations can share an app, label, port or proxy endpoint. Keep
// the complete inventory so duplicate identities are visible to the verifier.
export function liveDccInstances(endpoints: LiveDccEndpoint[]): BuddyInstance[] {
  return endpoints.filter((ep) => ep.online).map((ep) => ({
    id: ep.id,
    name: ep.name,
    dccApp: ep.dcc_app,
    version: ep.version,
    scene: ep.scene,
    protocol: ep.protocol,
    port: String(ep.port),
    pid: ep.pid,
    hostPid: ep.host_pid,
    parentPid: ep.parent_pid,
    launchId: ep.launch_id,
    instanceType: ep.instance_type,
    role: ep.role,
    displayName: ep.display_name,
    source: ep.source,
    transport: ep.transport,
    endpointUrl: ep.endpoint_url,
    online: true,
    nodes: [],
    loadedSkills: ['dcc-mcp'],
  }));
}

function binding(instance: BuddyInstance): DccInstanceBinding {
  return {
    id: instance.id,
    app: normalizeDccKey(instance.dccApp),
    pid: instance.hostPid ?? instance.pid,
    launchId: instance.launchId,
  };
}

export function captureDccBinding(instances: BuddyInstance[], id: string) {
  const matches = instances.filter((item) => item.online && item.id === id);
  return matches.length === 1 ? binding(matches[0]) : undefined;
}

interface Selection {
  instances: BuddyInstance[];
  activeBoundDccId: string | null;
  activeDccBinding?: DccInstanceBinding;
  pendingDccRefs: string[];
  pendingDccBindings: Record<string, DccInstanceBinding>;
}

/** Queues and retries must prove their original destination. Never upgrade a label to a grant. */
export function matchesLinkedRun(panel: LinkedDcc | null | undefined, intent?: DccRunIntent): boolean {
  if (panel === undefined) return true;
  if (!panel || intent?.target?.kind !== 'instance' || !Array.isArray(intent.refs)) return false;
  const selected = intent.target.binding;
  return selected?.id === panel.id && selected.app === panel.app && selected.pid === panel.pid &&
    intent.refs.every(ref => ref === panel.id || ref === panel.app || ref === `dcc-target:${panel.app}`);
}

/** The wire context is also echoed by CueMesh in the admission receipt. */
export function matchesLinkedContext(panel: LinkedDcc, context: unknown): boolean {
  if (!context || typeof context !== 'object') return false;
  const { kind, app, attrs } = context as { kind?: unknown; app?: unknown; attrs?: Record<string, unknown> };
  return kind === 'dcc' && app === panel.app && attrs?.gateway_session === panel.id &&
    attrs.instance_id === panel.id && attrs.dcc_lock === panel.id && attrs.pid === panel.pid;
}

export function matchesLinkedReceipt(
  panel: LinkedDcc, receipt: unknown, sessionId: string, agentId: string, personal: boolean,
): boolean {
  if (!receipt || typeof receipt !== 'object') return false;
  const run = receipt as Record<string, unknown>;
  return typeof run.id === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,199}$/.test(run.id) &&
    run.session_id === sessionId && run.agent_id === agentId && matchesLinkedContext(panel, run.context) &&
    (!personal || (run.dcc_lock === panel.id && run.personal_session_id === sessionId));
}

/** Capture once, before async work. Queues and retries must not borrow the next selection. */
export function captureDccRun(state: Selection, surface: string): DccRunIntent {
  const refs = [...state.pendingDccRefs];
  const unavailable: DccRunIntent = { refs, target: { kind: 'unavailable' } };
  const panel = linkedDcc();
  if (panel !== undefined) {
    // References add context; they never switch the owner of an embedded turn.
    if (!panel || surface !== panel.app) return unavailable;
    const { id, app, pid } = panel;
    const previous = state.pendingDccBindings[id];
    if (previous && (previous.id !== id || previous.pid !== pid || previous.app !== app)) return unavailable;
    const intent: DccRunIntent = { refs, target: { kind: 'instance', binding: previous ?? { id, app, pid } } };
    return matchesLinkedRun(panel, intent) ? intent : unavailable;
  }
  const apps = new Set<string>();
  let explicit: DccInstanceBinding | undefined;
  for (const ref of refs) {
    const exact = state.pendingDccBindings[ref] ?? captureDccBinding(state.instances, ref);
    if (exact) {
      if (explicit && explicit.id !== exact.id) return unavailable;
      explicit = exact;
      apps.add(exact.app);
      continue;
    }
    // Only catalog selectors can name an app. A stale instance ID containing
    // an app name must never be reinterpreted by fuzzy display-name matching.
    const catalogId = ref.replace(/^dcc-target:/, '').toLowerCase();
    if (!DCC_ECOSYSTEM_CATALOG.some((item) => item.id === catalogId)) return unavailable;
    apps.add(normalizeDccKey(catalogId));
  }
  if (apps.size > 1) return unavailable;
  if (explicit) return { refs, target: { kind: 'instance', binding: explicit } };

  const [mentionedApp] = apps;
  const app = mentionedApp ?? (surface !== 'desktop' && surface !== 'dcc' ? surface : undefined);
  if (state.activeBoundDccId) {
    const selected = state.activeDccBinding ?? captureDccBinding(state.instances, state.activeBoundDccId);
    if (!selected || selected.id !== state.activeBoundDccId) return unavailable;
    if (!app || selected.app === app) return { refs, target: { kind: 'instance', binding: selected } };
  }
  if (!app) return { refs };
  const candidates = state.instances.filter((item) => item.online && normalizeDccKey(item.dccApp) === app);
  if (candidates.length > 1) return unavailable;
  return { refs, target: { kind: 'app', app, previous: candidates[0] && binding(candidates[0]) } };
}

type Resolution =
  | { kind: 'unbound' | 'unavailable' }
  | { kind: 'online'; instance: BuddyInstance; binding: DccInstanceBinding; pid: number };

export function resolveDccRun(intent: DccRunIntent, live: BuddyInstance[]): Resolution {
  const panel = linkedDcc();
  if (!matchesLinkedRun(panel, intent)) return { kind: 'unavailable' };
  const { target } = intent;
  if (!target) return { kind: 'unbound' };
  if (target.kind === 'unavailable') return target;
  const previous = target.kind === 'instance' ? target.binding : target.previous;
  const matches = live.filter((item) => item.online && (target.kind === 'instance'
    ? item.id === target.binding.id
    : normalizeDccKey(item.dccApp) === target.app));
  // Preserve setup guidance for catalog apps that were never online.
  if (!matches.length && !previous) return { kind: 'unbound' };
  if (matches.length !== 1) return { kind: 'unavailable' };
  const [instance] = matches;
  if (panel && (instance.hostPid !== panel.pid || instance.dccApp !== panel.app || instance.instanceType !== 'gui')) {
    return { kind: 'unavailable' };
  }
  const current = binding(instance);
  const { id, pid } = current;
  if (!id?.trim() || id === `${instance.dccApp}-${instance.port}` || instance.role === 'custom-endpoint'
      || !pid || !Number.isSafeInteger(pid) || pid < 1
      || live.some((other) => other !== instance && other.online && other.id === id)) {
    return { kind: 'unavailable' };
  }
  if (previous && (previous.id !== id || previous.app !== current.app
      || (previous.pid != null && previous.pid !== pid)
      || (previous.launchId && previous.launchId !== current.launchId))) {
    return { kind: 'unavailable' };
  }
  return { kind: 'online', instance, binding: current, pid };
}

/** Reconcile a concurrent refresh without changing the destination of an in-flight turn. */
export function sameDccTarget(before: Resolution, after: Resolution): boolean {
  if (before.kind === 'unbound') return after.kind === 'unbound';
  return before.kind === 'online' && after.kind === 'online'
    && before.instance.id === after.instance.id && before.pid === after.pid
    && before.instance.dccApp === after.instance.dccApp
    && before.instance.launchId === after.instance.launchId;
}
