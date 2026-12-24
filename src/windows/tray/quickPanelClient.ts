import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import { isTauriShell } from '../../platform/platformAdapter';
import {
  OPEN_CUEMESH_LOCATION_COMMAND,
  QUICK_PANEL_SNAPSHOT_REQUEST_EVENT,
  type CueMeshOpenLocation,
} from './quickPanelContract';

export function requestQuickPanelSnapshot() {
  if (!isTauriShell()) return Promise.resolve();
  return emitTo('main', QUICK_PANEL_SNAPSHOT_REQUEST_EVENT, {
    request_id: crypto.randomUUID(),
  });
}

export function openCueMeshLocation(location: CueMeshOpenLocation) {
  if (!isTauriShell()) {
    window.open('/', '_blank', 'noopener');
    return Promise.resolve();
  }
  return invoke<void>(OPEN_CUEMESH_LOCATION_COMMAND, { location });
}
