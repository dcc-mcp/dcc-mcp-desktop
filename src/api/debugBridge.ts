import { invoke } from '@tauri-apps/api/core';

export interface DebugBridgeStatus {
  developmentBuild: boolean;
  enabled: boolean;
  port: number;
  endpoint: string;
  restartRequired: boolean;
}

interface RawStatus {
  development_build: boolean;
  enabled: boolean;
  port: number;
  endpoint: string;
  restart_required: boolean;
}

function normalize(raw: RawStatus): DebugBridgeStatus {
  return {
    developmentBuild: raw.development_build,
    enabled: raw.enabled,
    port: raw.port,
    endpoint: raw.endpoint,
    restartRequired: raw.restart_required,
  };
}

export async function getDebugBridgeStatus(): Promise<DebugBridgeStatus> {
  return normalize(await invoke<RawStatus>('debug_bridge_status'));
}

export async function setDebugBridge(enabled: boolean): Promise<DebugBridgeStatus> {
  return normalize(await invoke<RawStatus>('set_debug_bridge', { enabled }));
}

export const restartApp = () => invoke<void>('restart_app');
