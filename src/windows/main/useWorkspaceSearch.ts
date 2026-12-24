import { useEffect, useState } from 'react';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { WorkspaceFileItem } from '../../types/workbench';

type SearchState = {
  status: 'loading' | 'ready' | 'error';
  items: WorkspaceFileItem[];
};

const loading: SearchState = { status: 'loading', items: [] };

export function useWorkspaceSearch() {
  const search = useWorkbenchStore(state => state.searchFiles);
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [results, setResults] = useState(loading);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const items = await search(query.trim(), signal);
        if (!signal.aborted) setResults({ status: 'ready', items });
      } catch {
        if (!signal.aborted) setResults({ status: 'error', items: [] });
      }
    }, query ? 120 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, search, attempt]);

  function changeQuery(value: string) {
    if (value === query) return;
    // Old rows must stop accepting Enter immediately, including during debounce.
    setResults(loading);
    setQuery(value);
  }

  function retry() {
    setResults(loading);
    setAttempt(current => current + 1);
  }

  return { ...results, query, changeQuery, retry };
}
