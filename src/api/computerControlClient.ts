import { invoke } from '@tauri-apps/api/core';
import { isTauriShell } from '../platform/platformAdapter';

export type ControlledBrowser = 'chrome' | 'edge';

export interface AllowedApp {
  id: string;
  name: string;
  path?: string | null;
}

export interface BrowserControl {
  enabled: boolean;
}

export interface ComputerControlSettings {
  general_enabled: boolean;
  chrome: BrowserControl;
  edge: BrowserControl;
  allowed_apps: AllowedApp[];
}

export interface DetectedApp {
  id: string;
  name: string;
  path: string | null;
  pid: number | null;
  running: boolean;
}

export interface BrowserExtensionStatus {
  browser: ControlledBrowser;
  extension_id: string;
  native_host_registered: boolean;
  manifest_path: string | null;
}

/** Published Chrome Web Store listing of "DCC-CUA Browser Provider". */
export const BROWSER_EXTENSION_STORE_URL =
  'https://chromewebstore.google.com/detail/dcc-cua-browser-provider/nnldjiodjadodfjfeheoiojhpfmhgnbi';

/** Everything is off until the person turns it on. */
export const DEFAULT_COMPUTER_CONTROL_SETTINGS: ComputerControlSettings = {
  general_enabled: false,
  chrome: { enabled: false },
  edge: { enabled: false },
  allowed_apps: [],
};

/** Computer control needs the desktop shell; mobile and external surfaces get nothing. */
export function isComputerControlAvailable(): boolean {
  return isTauriShell();
}

export function appKey(name: string, path?: string | null): string {
  const trimmed = path?.trim();
  return (trimmed ? trimmed : name.trim()).toLowerCase();
}

export function toAllowedApp(app: { name: string; path?: string | null }): AllowedApp {
  return { id: appKey(app.name, app.path), name: app.name, path: app.path };
}

export function isAppAllowed(settings: ComputerControlSettings, app: Pick<DetectedApp, 'id'>): boolean {
  return settings.allowed_apps.some((item) => item.id === app.id);
}

export function withAppAllowed(
  settings: ComputerControlSettings,
  app: { name: string; path?: string | null },
  allowed: boolean,
): ComputerControlSettings {
  const next = toAllowedApp(app);
  const rest = settings.allowed_apps.filter((item) => item.id !== next.id);
  return { ...settings, allowed_apps: allowed ? [...rest, next] : rest };
}

export async function getComputerControlSettings(): Promise<ComputerControlSettings> {
  if (!isComputerControlAvailable()) return DEFAULT_COMPUTER_CONTROL_SETTINGS;
  return invoke<ComputerControlSettings>('computer_control_get_settings');
}

export async function saveComputerControlSettings(
  settings: ComputerControlSettings,
): Promise<ComputerControlSettings> {
  if (!isComputerControlAvailable()) return settings;
  return invoke<ComputerControlSettings>('computer_control_save_settings', { settings });
}

export async function listComputerControlApps(): Promise<DetectedApp[]> {
  if (!isComputerControlAvailable()) return [];
  return invoke<DetectedApp[]>('computer_control_list_apps');
}

export async function getBrowserExtensionStatus(
  browser: ControlledBrowser,
): Promise<BrowserExtensionStatus> {
  return invoke<BrowserExtensionStatus>('computer_control_browser_status', { browser });
}

export async function installBrowserNativeHost(
  browser: ControlledBrowser,
): Promise<BrowserExtensionStatus> {
  return invoke<BrowserExtensionStatus>('computer_control_install_browser_host', { browser });
}
