import { useEffect, useRef, useState } from 'react';
import { listSessionSubagents, type SubagentChildSummary } from '../../api/cuemeshNextClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

const listeners = new Set<(parent: string) => void>();
const active = new Set(['queued', 'starting', 'running', 'retry_wait', 'cancel_requested']);

/** Invalidate server data across the split pane and header, without copying it into another store. */
export function refreshSubagentRoster(parent: string) {
  for (const changed of listeners) changed(parent);
}

export function useSubagentRoster(parent: string, current: () => boolean) {
  const [children, setChildren] = useState<SubagentChildSummary[]>([]);
  const running = useWorkbenchStore(s => Boolean(
    s.threads.find(thread => thread.cuemeshSessionId === parent)?.running,
  ));
  const previous = useRef(running);

  useEffect(() => {
    const page = typeof document === 'undefined' ? undefined : document;
    let disposed = false;
    let loading = false;
    let dirty = false;
    let retry = false;
    // The child index can be committed just after the parent turn ends.
    let settling = previous.current && !running;
    previous.current = running;
    let timer: ReturnType<typeof setTimeout>;

    const refresh = async () => {
      clearTimeout(timer);
      if (disposed || page?.hidden) return;
      if (loading) {
        dirty = true;
        return;
      }
      loading = true;
      let polling = false;
      try {
        const response = await listSessionSubagents(parent, current);
        if (disposed) return;
        const rows = Array.isArray(response?.children) ? response.children : [];
        setChildren(rows);
        polling = running || rows.some(child => active.has(child.status));
        retry = false;
      } catch {
        if (disposed) return;
        setChildren([]);
        polling = !retry && current();
        retry = true;
      } finally {
        loading = false;
        if (!disposed && !page?.hidden && current() && (dirty || settling || polling)) {
          timer = setTimeout(refresh, dirty ? 0 : settling ? 800 : 2400);
          dirty = settling = false;
        }
      }
    };

    const changed = (id: string) => { if (parent === id) void refresh(); };
    listeners.add(changed);
    page?.addEventListener('visibilitychange', refresh);
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
      listeners.delete(changed);
      page?.removeEventListener('visibilitychange', refresh);
    };
  }, [parent, current, running]);

  return children;
}
