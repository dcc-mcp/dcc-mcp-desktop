import { useCallback, useEffect, useRef, useState } from 'react';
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
  const [pending, setPending] = useState<SubagentChildSummary | null>(null);
  const awaiting = !!pending && pending.run_id === child?.run_id;

  const announce = useCallback((target: SubagentChildSummary, receipt: SubagentRunReceipt) => {
    const key = messageFor(receipt);
    if (!key) return false;
    toast(t(key, { label: target.label }));
    return true;
  }, [t, toast]);

  useEffect(() => {
    if (!pending) return;
    let disposed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (disposed || !current()) return;
      let receipt: SubagentRunReceipt | undefined;
      try {
        // The child summary may already point to a follow-up. Read only the original run.
        receipt = await readSubagentRun(pending, current);
      } catch {
        // A failed read cannot confirm a stop. Never repeat the mutation.
      }
      if (disposed || !current()) return;
      if (!receipt || !announce(pending, receipt)) {
        if (attempt < checkDelays.length) {
          timer = setTimeout(check, checkDelays[attempt++]);
          return;
        }
        toast(t('subagentControl.unconfirmed'));
      }
      setPending(null);
      refreshSubagentRoster(parent);
      void reload();
    };
    timer = setTimeout(check, checkDelays[attempt++]);
    return () => { disposed = true; clearTimeout(timer); };
  }, [pending, current, parent, announce, t, toast, reload]);

  const stop = async () => {
    if (!child?.run_id || !parent || inFlight.current || awaiting) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      const receipt = await cancelSubagentRun(child, current);
      if (!current()) return;
      if (!announce(child, receipt)) {
        setPending(child);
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
