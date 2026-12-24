import { create } from 'zustand';
import { GatewayClient, normalizeGatewayCall } from '../api/gatewayClient';
import {
  gatewayUrlMatchesLocalSidecar,
  getConfiguredGatewayUrl,
  getGatewayConfigurationError,
  hasExplicitGatewayUrl,
  resetGatewayUrl,
  saveGatewayUrl,
} from '../api/gatewayRoute';
import {
  getGatewayLogs,
  getGatewayStatus,
  restartGateway,
  scanLocalAgents,
  startGateway,
  stopGateway,
} from '../api/tauriCommands';
import type {
  DccInstance,
  GatewayCallEvent,
  GatewayRuntimeStatus,
  SidecarLog,
  SidecarStatus,
} from '../types/gateway';
import type { DetectedAgent } from '../types/agent';

const emptyStatus: GatewayRuntimeStatus = {
  sidecar: {
    state: 'stopped',
    mode: 'stopped',
    pid: null,
    started_at: null,
    last_error: null,
    binary: 'dcc-mcp-server',
    host: '127.0.0.1',
    port: 9765,
    registry: {
      state: 'not_applicable',
      configured_dir: null,
      reported_pid: null,
      reported_instance_id: null,
      registered_pid: null,
      registered_instance_id: null,
      registered_sentinel_path: null,
      message: 'No gateway listener is available for registry verification.',
    },
  },
  health: {
    reachable: false,
    verified: false,
    status: 'offline',
    version: null,
    pid: null,
    instance_id: null,
  },
};

interface GatewayStore {
  runtime: GatewayRuntimeStatus;
  gatewayUrl: string;
  gatewayGeneration: number;
  events: GatewayCallEvent[];
  instances: DccInstance[];
  detectedAgents: DetectedAgent[];
  logs: SidecarLog[];
  connectionError: string | null;
  refreshGateway: () => Promise<void>;
  refreshCalls: () => Promise<void>;
  refreshAgents: () => Promise<void>;
  connectGateway: () => () => void;
  startGateway: () => Promise<void>;
  stopGateway: () => Promise<void>;
  restartGateway: () => Promise<void>;
  setGatewayUrl: (gatewayUrl: string) => Promise<void>;
  resetGatewayUrl: () => Promise<void>;
  setRuntime: (runtime: GatewayRuntimeStatus | SidecarStatus) => void;
  setLog: (log: SidecarLog) => void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
interface GatewayRefresh {
  generation: number;
  gatewayUrl: string;
  promise: Promise<void>;
}
let gatewayRefresh: GatewayRefresh | undefined;
let gatewayRouteGeneration = 0;

const routeIsCurrent = (
  state: Pick<GatewayStore, 'gatewayGeneration' | 'gatewayUrl'>,
  generation: number,
  gatewayUrl: string,
) => state.gatewayGeneration === generation && state.gatewayUrl === gatewayUrl;

export const useGatewayStore = create<GatewayStore>((set) => ({
  runtime: emptyStatus,
  gatewayUrl: getConfiguredGatewayUrl(),
  gatewayGeneration: gatewayRouteGeneration,
  events: [],
  instances: [],
  detectedAgents: [],
  logs: [],
  connectionError: null,
  refreshGateway: () => {
    const snapshot = useGatewayStore.getState();
    const { gatewayGeneration: generation, gatewayUrl } = snapshot;
    if (
      gatewayRefresh
      && gatewayRefresh.generation === generation
      && gatewayRefresh.gatewayUrl === gatewayUrl
    ) {
      return gatewayRefresh.promise;
    }

    const operation = (async () => {
      const native = await getGatewayStatus().catch(() => null);
      if (!routeIsCurrent(useGatewayStore.getState(), generation, gatewayUrl)) return;
      const configurationError = getGatewayConfigurationError();
      if (configurationError) {
        set((state) => routeIsCurrent(state, generation, gatewayUrl) ? {
          runtime: { sidecar: native?.sidecar ?? state.runtime.sidecar,
            health: { reachable: false, verified: false, status: 'offline', version: null, pid: null, instance_id: null } },
          instances: [], events: [], connectionError: configurationError,
        } : {});
        return;
      }
      if (native && !hasExplicitGatewayUrl() && native.sidecar.host === '127.0.0.1'
        && Number.isInteger(native.sidecar.port) && native.sidecar.port > 0 && native.sidecar.port <= 65535) {
        const localUrl = `http://${native.sidecar.host}:${native.sidecar.port}`;
        if (localUrl !== gatewayUrl) {
          const nextGeneration = ++gatewayRouteGeneration;
          set({ gatewayUrl: localUrl, gatewayGeneration: nextGeneration, instances: [], events: [], connectionError: null });
          await useGatewayStore.getState().refreshGateway();
          return;
        }
      }
      const client = new GatewayClient({ baseUrl: gatewayUrl });
      const [healthResult, instancesResult, eventsResult, logsResult] = await Promise.allSettled([
        client.getHealth(),
        client.getInstances(),
        client.getCalls(),
        getGatewayLogs(),
      ]);
      const localRoute = native ? gatewayUrlMatchesLocalSidecar(gatewayUrl, native.sidecar) : false;
      const verified = localRoute && native?.health.verified === true;
      const reachable = healthResult.status === 'fulfilled'
        || instancesResult.status === 'fulfilled'
        || eventsResult.status === 'fulfilled';
      const routeHealth = healthResult.status === 'fulfilled' ? healthResult.value : null;
      const version = typeof routeHealth?.version === 'string'
        ? routeHealth.version
        : localRoute ? native?.health.version ?? null : null;
      const runtime: GatewayRuntimeStatus = native
        ? {
            ...native,
            health: {
              reachable,
              verified,
              status: reachable ? (verified ? 'ok' : 'external_unverified') : 'offline',
              version,
              pid: localRoute ? native.health.pid : null,
              instance_id: localRoute ? native.health.instance_id : null,
            },
          }
        : {
            sidecar: useGatewayStore.getState().runtime.sidecar,
            health: {
              reachable,
              verified: false,
              status: reachable ? 'external_unverified' : 'offline',
              version,
              pid: null,
              instance_id: null,
            },
          };
      const scope = verified ? 'verified_registry' as const : 'external_unverified' as const;
      const instances = instancesResult.status === 'fulfilled'
        ? instancesResult.value.map((instance) => ({
            ...instance,
            gateway_scope: scope,
            gateway_url: gatewayUrl,
            registry_state: verified ? 'confirmed' as const : native?.sidecar.registry.state ?? 'unknown' as const,
          }))
        : [];
      const requestError = healthResult.status === 'rejected' && instancesResult.status === 'rejected'
        ? message(healthResult.reason)
        : null;
      set((state) => ({
        ...(routeIsCurrent(state, generation, gatewayUrl) ? {
          runtime,
          instances,
          events: eventsResult.status === 'fulfilled' ? eventsResult.value : [],
          connectionError: requestError,
          logs: logsResult.status === 'fulfilled' ? logsResult.value : state.logs,
        } : {}),
      }));
    })().catch((error) => {
      set((state) => routeIsCurrent(state, generation, gatewayUrl)
        ? { connectionError: message(error) }
        : {});
    });
    gatewayRefresh = { generation, gatewayUrl, promise: operation };
    void operation.then(
      () => {
        if (gatewayRefresh?.promise === operation) gatewayRefresh = undefined;
      },
      () => {
        if (gatewayRefresh?.promise === operation) gatewayRefresh = undefined;
      },
    );
    return operation;
  },
  refreshAgents: async () => {
    try {
      set({ detectedAgents: await scanLocalAgents() });
    } catch (error) {
      set({ connectionError: message(error) });
    }
  },
  refreshCalls: async () => {
    const { gatewayGeneration: generation, gatewayUrl } = useGatewayStore.getState();
    try {
      const events = await new GatewayClient({ baseUrl: gatewayUrl }).getCalls();
      set((state) => routeIsCurrent(state, generation, gatewayUrl) ? { events } : {});
    } catch (error) {
      set((state) => routeIsCurrent(state, generation, gatewayUrl)
        ? { connectionError: message(error) }
        : {});
    }
  },
  connectGateway: () => {
    const { gatewayGeneration: generation, gatewayUrl } = useGatewayStore.getState();
    const stopEvents = new GatewayClient({ baseUrl: gatewayUrl }).subscribe((event) => {
      const call = normalizeGatewayCall(event);
      if (!call) return;
      set((state) => routeIsCurrent(state, generation, gatewayUrl) ? {
        events: [call, ...state.events.filter((previous) => (previous.request_id ?? previous.trace_id) !== (call.request_id ?? call.trace_id))].slice(0, 200),
      } : {});
    });
    return stopEvents;
  },
  startGateway: async () => {
    const { gatewayGeneration: generation, gatewayUrl } = useGatewayStore.getState();
    try {
      await startGateway();
      await useGatewayStore.getState().refreshGateway();
    } catch (error) {
      set((state) => routeIsCurrent(state, generation, gatewayUrl)
        ? { connectionError: message(error) }
        : {});
    }
  },
  stopGateway: async () => {
    const { gatewayGeneration: generation, gatewayUrl } = useGatewayStore.getState();
    try {
      await stopGateway();
      await useGatewayStore.getState().refreshGateway();
    } catch (error) {
      set((state) => routeIsCurrent(state, generation, gatewayUrl)
        ? { connectionError: message(error) }
        : {});
    }
  },
  restartGateway: async () => {
    const { gatewayGeneration: generation, gatewayUrl } = useGatewayStore.getState();
    try {
      await restartGateway();
      await useGatewayStore.getState().refreshGateway();
    } catch (error) {
      set((state) => routeIsCurrent(state, generation, gatewayUrl)
        ? { connectionError: message(error) }
        : {});
    }
  },
  setGatewayUrl: async (gatewayUrl) => {
    try {
      const normalized = saveGatewayUrl(gatewayUrl);
      const generation = ++gatewayRouteGeneration;
      set((state) => ({
        gatewayUrl: normalized,
        gatewayGeneration: generation,
        instances: [],
        events: [],
        connectionError: null,
        runtime: {
          ...state.runtime,
          health: {
            ...state.runtime.health,
            reachable: false,
            verified: false,
            status: 'offline',
            version: null,
            pid: null,
            instance_id: null,
          },
        },
      }));
      await useGatewayStore.getState().refreshGateway();
    } catch (error) {
      set({ connectionError: message(error) });
    }
  },
  resetGatewayUrl: async () => {
    try {
      const normalized = resetGatewayUrl();
      const generation = ++gatewayRouteGeneration;
      set((state) => ({
        gatewayUrl: normalized,
        gatewayGeneration: generation,
        instances: [],
        events: [],
        connectionError: null,
        runtime: {
          ...state.runtime,
          health: {
            ...state.runtime.health,
            reachable: false,
            verified: false,
            status: 'offline',
            version: null,
            pid: null,
            instance_id: null,
          },
        },
      }));
      await useGatewayStore.getState().refreshGateway();
    } catch (error) {
      set({ connectionError: message(error) });
    }
  },
  setRuntime: (runtime) =>
    set((state) => {
      if ('health' in runtime) {
        return { runtime };
      }
      const localRoute = gatewayUrlMatchesLocalSidecar(state.gatewayUrl, runtime);
      if (!localRoute) {
        return { runtime: { ...state.runtime, sidecar: runtime } };
      }
      const verified = runtime.registry.state === 'confirmed';
      const externalEndpointReachable = runtime.mode === 'external'
        && ['confirmed', 'mismatch', 'unknown'].includes(runtime.registry.state);
      return {
        runtime: {
          sidecar: runtime,
          health: {
            ...state.runtime.health,
            reachable: externalEndpointReachable,
            verified,
            status: verified ? 'ok' : runtime.state === 'failed' ? 'unverified' : 'offline',
          },
        },
      };
    }),
  setLog: (log) =>
    set((state) => ({ logs: [...state.logs, log].slice(-200) })),
}));
