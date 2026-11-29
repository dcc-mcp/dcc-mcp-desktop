import { create } from 'zustand';
import { localGatewayClient, normalizeGatewayCall } from '../api/gatewayClient';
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
  },
  health: { reachable: false, status: 'offline', version: null },
};

interface GatewayStore {
  runtime: GatewayRuntimeStatus;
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
  setRuntime: (runtime: GatewayRuntimeStatus | SidecarStatus) => void;
  setLog: (log: SidecarLog) => void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
let gatewayRefresh: Promise<void> | undefined;

export const useGatewayStore = create<GatewayStore>((set) => ({
  runtime: emptyStatus,
  events: [],
  instances: [],
  detectedAgents: [],
  logs: [],
  connectionError: null,
  refreshGateway: () => {
    if (gatewayRefresh) return gatewayRefresh;
    const inventory = Promise.allSettled([getGatewayStatus(), localGatewayClient.getInstances()]).then(([native, instances]) => {
      set((state) => {
        const runtime = native.status === 'fulfilled' ? native.value : state.runtime;
        const reachable = instances.status === 'fulfilled'
          || (native.status === 'fulfilled' && native.value.health.reachable);
        return {
          runtime: { ...runtime, health: { ...runtime.health, reachable, status: reachable ? 'ok' : 'offline' } },
          instances: instances.status === 'fulfilled' ? instances.value : state.instances,
          connectionError: instances.status === 'rejected' ? message(instances.reason) : null,
        };
      });
    });
    const activity = Promise.allSettled([localGatewayClient.getCalls(), getGatewayLogs()]).then(([events, logs]) => {
      set((state) => ({
        events: events.status === 'fulfilled' ? events.value : state.events,
        logs: logs.status === 'fulfilled' ? logs.value : state.logs,
      }));
    });
    gatewayRefresh = Promise.all([inventory, activity]).then(() => {}).finally(() => { gatewayRefresh = undefined; });
    return gatewayRefresh;
  },
  refreshAgents: async () => {
    try {
      set({ detectedAgents: await scanLocalAgents() });
    } catch (error) {
      set({ connectionError: message(error) });
    }
  },
  refreshCalls: async () => {
    try {
      set({ events: await localGatewayClient.getCalls() });
    } catch (error) {
      set({ connectionError: message(error) });
    }
  },
  connectGateway: () => {
    const stopEvents = localGatewayClient.subscribe((event) => {
      const call = normalizeGatewayCall(event);
      if (!call) return;
      set((state) => ({
        events: [call, ...state.events.filter((previous) => (previous.request_id ?? previous.trace_id) !== (call.request_id ?? call.trace_id))].slice(0, 200),
      }));
    });
    return stopEvents;
  },
  startGateway: async () => {
    try {
      await startGateway();
      await useGatewayStore.getState().refreshGateway();
    } catch (error) {
      set({ connectionError: message(error) });
    }
  },
  stopGateway: async () => {
    try {
      await stopGateway();
      await useGatewayStore.getState().refreshGateway();
    } catch (error) {
      set({ connectionError: message(error) });
    }
  },
  restartGateway: async () => {
    try {
      await restartGateway();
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
      const reachable =
        runtime.mode === 'external'
          ? true
          : runtime.state === 'stopped' || runtime.state === 'failed'
          ? false
          : state.runtime.health.reachable;
      return {
        runtime: {
          sidecar: runtime,
          health: {
            ...state.runtime.health,
            reachable,
            status: reachable ? 'ok' : 'offline',
          },
        },
      };
    }),
  setLog: (log) =>
    set((state) => ({ logs: [...state.logs, log].slice(-200) })),
}));
