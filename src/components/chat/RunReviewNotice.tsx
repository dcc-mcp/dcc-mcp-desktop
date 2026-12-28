import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cuemeshClient } from '../../api/cuemeshClient';
import { SessionReviewBusy } from '../../api/runReview';
import { currentRunReview, useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { ChatInputOwner } from '../../types/workbench';

type Props = { threadId: string; owner: ChatInputOwner };

export function RunReviewNotice({ threadId, owner }: Props) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<string[]>();
  const [problem, setProblem] = useState<'busy' | 'permission' | 'unavailable'>('unavailable');
  const [busy, setBusy] = useState(false);
  const request = useRef<symbol | undefined>(undefined);
  const run = pending?.[0];
  const refresh = useCallback(async (verifiedRun?: string) => {
    if (request.current) return;
    const token = request.current = Symbol();
    const current = () => {
      const state = useWorkbenchStore.getState();
      return request.current === token && state.activeThreadId === threadId &&
        currentRunReview(state.threads.find(item => item.id === threadId)) === owner;
    };
    setBusy(true);
    try {
      const outstanding = verifiedRun
        ? await cuemeshClient.confirmRunReview(owner.sessionId, owner.agentId, verifiedRun, current)
        : await cuemeshClient.getUnresolvedRuns(owner.sessionId, owner.agentId);
      if (!current()) return;
      if (outstanding.length) setPending(outstanding);
      else {
        useWorkbenchStore.setState(state => ({
          threads: state.threads.map(thread => thread.id === threadId && thread.runReview === owner
            ? { ...thread, runReview: undefined } : thread),
        }));
      }
    } catch (error) {
      // A lost acknowledgement may already have succeeded. Require a read before another write.
      if (current()) {
        setPending(undefined);
        setProblem(error instanceof SessionReviewBusy ? 'busy'
          : error instanceof Error && /^CueMesh HTTP (401|403)\b/.test(error.message) ? 'permission' : 'unavailable');
      }
    } finally {
      if (request.current === token) {
        request.current = undefined;
        setBusy(false);
      }
    }
  }, [threadId, owner]);
  useEffect(() => {
    void refresh();
    return () => { request.current = undefined; };
  }, [refresh]);

  return <div role="alert" data-testid="run-review" aria-busy={busy}
    className="mb-2 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-[var(--dcc-divider)] bg-[var(--dcc-inset)] p-2 text-xs text-[var(--dcc-text)]">
    <span className="min-w-0 flex-[1_1_13rem] break-words leading-5">{busy
      ? t('chat.runReview.checking') : run
        ? t('chat.runReview.prompt', { id: run.slice(-8) }) : t('chat.runReview.' + problem)}</span>
    <button type="button" disabled={busy} onClick={() => void refresh(run)}
      className="inline-flex min-h-8 shrink-0 items-center whitespace-nowrap rounded-md border border-[var(--dcc-border-strong)] px-2 hover:bg-[var(--dcc-hover)] disabled:opacity-50">
      {t(run ? 'chat.runReview.confirm' : 'chat.runReview.refresh')}
    </button>
  </div>;
}
