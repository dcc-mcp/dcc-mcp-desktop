import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import {
  OPEN_CUEMESH_LOCATION_COMMAND,
  QUICK_PANEL_SNAPSHOT_REQUEST_EVENT,
  type CueMeshOpenLocation,
} from './quickPanelContract';

export function requestQuickPanelSnapshot() {
  return emitTo('main', QUICK_PANEL_SNAPSHOT_REQUEST_EVENT, {
    request_id: crypto.randomUUID(),
  });
}

export function openCueMeshLocation(location: CueMeshOpenLocation) {
  return invoke<void>(OPEN_CUEMESH_LOCATION_COMMAND, { location });
}
