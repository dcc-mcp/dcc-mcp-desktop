import { useEffect, useRef } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import {
  QUICK_PANEL_SNAPSHOT_EVENT,
  QUICK_PANEL_SNAPSHOT_REQUEST_EVENT,
  type QuickPanelSnapshotV1,
} from '../tray/quickPanelContract';

interface TrayProjection {
  snapshot: QuickPanelSnapshotV1;
  headlines: { id: string; title: string; source?: string; topic?: string; url?: string }[];
}

function publish({ snapshot, headlines }: TrayProjection) {
  void emitTo('tray', QUICK_PANEL_SNAPSHOT_EVENT, snapshot).catch(() => undefined);
  void emitTo('tray', 'tray://feed-headlines', headlines).catch(() => undefined);
}

/** Stream text is not part of the tray contract. Compare only the bounded, sanitized projection. */
export function useTrayPublisher(enabled: boolean, snapshot: TrayProjection['snapshot'], headlines: TrayProjection['headlines']) {
  const latest = useRef({ snapshot, headlines });
  const published = useRef('');
  useEffect(() => {
    if (!enabled) return;
    latest.current = { snapshot, headlines };
    const { context, main_agent, recent_sessions } = snapshot;
    const key = JSON.stringify([context, main_agent, recent_sessions, headlines]);
    if (published.current === key) return;
    published.current = key;
    publish(latest.current);
  }, [enabled, snapshot, headlines]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const subscription = listen(QUICK_PANEL_SNAPSHOT_REQUEST_EVENT, () => {
      if (active) publish(latest.current);
    });
    return () => {
      active = false;
      published.current = '';
      void subscription.then(unlisten => unlisten()).catch(() => undefined);
    };
  }, [enabled]);
}
