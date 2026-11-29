import { useEffect, useState } from 'react';
import { localGatewayClient } from '../../../api/gatewayClient';
import { supportsUnrealCanvas, type LiveUnrealCanvas } from '../../../api/liveCanvas';
import { useGatewayStore } from '../../../stores/useGatewayStore';

export function useLiveUnrealCanvas(enabled: boolean, preferredId?: string): LiveUnrealCanvas | undefined {
  const [active, setActive] = useState<LiveUnrealCanvas>();

  useEffect(() => {
    if (!enabled) {
      setActive(undefined);
      return;
    }
    const lifecycle = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const candidates = useGatewayStore.getState().instances
        .filter(({ dcc_app, instance_short, status, version }) =>
          dcc_app === 'unreal' && instance_short && status === 'connected' && supportsUnrealCanvas(version));
      const requested = candidates.find(({ instance_id }) => instance_id === preferredId);
      const targets = requested ? [requested] : candidates;
      const snapshots = await Promise.allSettled(targets.map(async (target) => {
        const state = await localGatewayClient.getUnrealCanvas(target, lifecycle.signal);
        return state.status === 'live' ? {
          instanceId: target.instance_id,
          label: target.display_id ?? target.instance_id,
          graph: state.canvas,
        } : undefined;
      }));
      if (lifecycle.signal.aborted) return;
      const live = snapshots.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : []);
      setActive((previous) => live.find(({ instanceId }) => instanceId === previous?.instanceId)
        ?? (live.length === 1 ? live[0] : undefined));
      timer = setTimeout(() => void poll(), live.length ? 1500 : 3500);
    }
    void poll();
    return () => { lifecycle.abort(); clearTimeout(timer); };
  }, [enabled, preferredId]);
  return active;
}
