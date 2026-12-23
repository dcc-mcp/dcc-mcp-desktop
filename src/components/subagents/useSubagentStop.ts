import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  cancelSubagentRun, readSubagentRun, type SubagentChildSummary, type SubagentRunReceipt,
} from '../../api/cuemeshNextClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { refreshSubagentRoster } from './useSubagentRoster';

const checkDelays = [300, 600, 1200, 2400, 4800];

function messageFor(receipt: SubagentRunReceipt) {
  if (receipt.blocked) return 'subagentControl.blocked';
  if (receipt.outcomeUnconfirmed) return 'subagentControl.uncertain';
  if (receipt.status === 'cancelled') return 'subagentControl.stopped';
  if (receipt.status === 'completed' || receipt.status === 'failed') return 'subagentControl.ended';
  return null;
}

export function useSubagentStop(
  parent: string,
  child: SubagentChildSummary | null,
  current: () => boolean,
  reload: () => Promise<void>,
) {
  const { t } = useTranslation();
  const toast = useWorkbenchStore(s => s.showToast);
  const inFlight = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const awaiting = !!child?.run_id && pendingIds.includes(child.run_id);

  // The pane is keyed by parent and child. Replacing the displayed run must not
  // cancel another run's timer or discard a read already in progress.
  useEffect(() => {
    const active = timers.current;
    return () => {
      for (const timer of active.values()) clearTimeout(timer);
      active.clear();
    };
  }, []);

  const announce = (target: SubagentChildSummary, receipt: SubagentRunReceipt) => {
    const key = messageFor(receipt);
    if (!key) return false;
    toast(t(key, { label: target.label }));
    return true;
  };

  const track = (target: SubagentChildSummary) => {
    const id = target.run_id;
    const active = timers.current;
    let attempt = 0;
    const schedule = () => active.set(id, setTimeout(check, checkDelays[attempt++]));
    async function check() {
      if (!active.has(id)) return;
      let receipt: SubagentRunReceipt | undefined;
      try {
        if (current()) receipt = await readSubagentRun(target, current);
      } catch {
        // A failed read cannot confirm a stop. Never repeat the mutation.
      }
      if (!active.has(id)) return;
      if (current() && (!receipt || !announce(target, receipt))) {
        if (attempt < checkDelays.length) {
          schedule();
          return;
        }
        toast(t('subagentControl.unconfirmed'));
      }
      active.delete(id);
      setPendingIds([...active.keys()]);
      if (!current()) return;
      refreshSubagentRoster(parent);
      void reload();
    }
    schedule();
    setPendingIds([...active.keys()]);
  };

  const stop = async () => {
    if (!child?.run_id || !parent || inFlight.current || timers.current.has(child.run_id)) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      const receipt = await cancelSubagentRun(child, current);
      if (!current()) return;
      if (!announce(child, receipt)) {
        track(child);
        toast(t('subagentControl.pending', { label: child.label }));
      }
    } catch {
      if (current()) toast(t('subagentControl.unconfirmed'));
    } finally {
      if (current()) refreshSubagentRoster(parent);
      await reload();
      setSubmitting(false);
      inFlight.current = false;
    }
  };
  return { stop, awaiting, cancelling: submitting || awaiting };
}
