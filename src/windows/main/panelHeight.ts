import { useState } from 'react';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { clampSize } from './panelSizing';

type HeightKey = 'stackedSidebarHeightPx' | 'stackedPreviewHeightPx' | 'composerHeightPx';

export function panelHeight(available: number, key: HeightKey, natural?: number, preferred?: number) {
  const height = Math.max(0, Math.floor(available));
  if (key === 'composerHeightPx') {
    const min = 26;
    const max = Math.max(min, Math.min(480, Math.floor(height * 0.5), height - 156));
    const automatic = Math.min(180, natural ?? min);
    return { min, max, value: clampSize(preferred ?? automatic, min, max) };
  }
  const max = Math.max(0, height - Math.min(280, Math.max(164, Math.floor(height * 0.56))));
  const min = Math.min(96, max);
  return { min, max, value: clampSize(preferred ?? height * 0.4, min, max) };
}

/** Only explicit commits replace the preferred height. A short window merely clamps it. */
export function usePanelHeight(key: HeightKey, available: number, natural?: number) {
  const preferred = useWorkbenchStore(state => state.layoutOverrides[key]);
  const update = useWorkbenchStore(state => state.updateLayoutOverride);
  const [draft, setDraft] = useState<number | undefined>();
  const [dragging, setDragging] = useState(false);
  const limits = panelHeight(available, key, natural, draft ?? preferred);
  function commit(value?: number) {
    setDraft(undefined);
    update({ [key]: value });
  }
  return {
    ...limits, dragging,
    handle: {
      ...limits,
      onChange: setDraft,
      onCommit: commit,
      onReset: () => commit(),
      onDraggingChange: (active: boolean) => {
        setDragging(active);
        if (!active) setDraft(undefined);
      },
    },
  };
}
