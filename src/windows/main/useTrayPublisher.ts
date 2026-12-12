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

type Delivery = {
  key: string;
  snapshot?: 'pending' | 'sent';
  headlines?: 'pending' | 'sent';
};

// Attempts only mutate the delivery they started on. A newer projection or an
// explicit tray request owns a separate object, even when the key repeats.
function publish({ snapshot, headlines }: TrayProjection, delivery: Delivery) {
  async function send(channel: 'snapshot' | 'headlines', event: string) {
    if (delivery[channel]) return;
    delivery[channel] = 'pending';
    try {
      await emitTo('tray', event, channel === 'snapshot' ? snapshot : headlines);
      delivery[channel] = 'sent';
    } catch {
      delete delivery[channel];
    }
  }
  void send('snapshot', QUICK_PANEL_SNAPSHOT_EVENT);
  void send('headlines', 'tray://feed-headlines');
}

/** Stream text is not part of the tray contract. Compare only the bounded, sanitized projection. */
export function useTrayPublisher(enabled: boolean, snapshot: TrayProjection['snapshot'], headlines: TrayProjection['headlines']) {
  const latest = useRef({ snapshot, headlines });
  const delivery = useRef<Delivery>({ key: '' });
  useEffect(() => {
    if (!enabled) return;
    latest.current = { snapshot, headlines };
    const { context, main_agent, recent_sessions } = snapshot;
    const key = JSON.stringify([context, main_agent, recent_sessions, headlines]);
    if (delivery.current.key !== key) delivery.current = { key };
    publish(latest.current, delivery.current);
  }, [enabled, snapshot, headlines]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const subscription = listen(QUICK_PANEL_SNAPSHOT_REQUEST_EVENT, () => {
      if (!active) return;
      delivery.current = { key: delivery.current.key };
      publish(latest.current, delivery.current);
    });
    return () => {
      active = false;
      delivery.current = { key: '' };
      void subscription.then(unlisten => unlisten()).catch(() => undefined);
    };
  }, [enabled]);
}
