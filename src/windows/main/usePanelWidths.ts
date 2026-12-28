import { useLayoutEffect, useState } from 'react';
import type { WorkspaceLayoutOverrides } from '../../config/workspaceModes';

type WidthKey = 'sidebarWidthPx' | 'previewWidthPx' | 'widePreviewWidthPx';

interface WidthStore {
  layoutOverrides: WorkspaceLayoutOverrides;
  updateLayoutOverride: (patch: WorkspaceLayoutOverrides) => void;
}

/** Keep transient drag values out of the persisted workbench preferences. */
export function usePanelWidths({ layoutOverrides, updateLayoutOverride }: WidthStore, wide: boolean) {
  const [drag, setDrag] = useState<{ key: WidthKey; width?: number } | null>(null);

  function panel(key: WidthKey) {
    const save = (width?: number) => {
      setDrag(null);
      updateLayoutOverride({ [key]: width });
    };
    return {
      width: drag?.key === key && drag.width !== undefined ? drag.width : layoutOverrides[key],
      handle: {
        onChange: (width: number) => setDrag({ key, width }),
        onCommit: (width: number) => save(width),
        onReset: () => save(),
        onDraggingChange: (active: boolean) => setDrag(current =>
          active ? { key } : current?.key === key ? null : current),
      },
    };
  }

  return {
    dragging: !!drag,
    sidebar: panel('sidebarWidthPx'),
    preview: panel(wide ? 'widePreviewWidthPx' : 'previewWidthPx'),
  };
}

/** The flex row can change size independently of the outer window or monitor. */
export function usePanelContainer(fallback: number) {
  const [row, ref] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number>();
  const [height, setHeight] = useState<number>();
  const [resizing, setResizing] = useState(false);

  useLayoutEffect(() => {
    if (!row) return;
    let last = 0;
    let timer: ReturnType<typeof setTimeout>;
    const measure = () => {
      const next = row.clientWidth;
      if (next && row.clientHeight) setHeight(row.clientHeight);
      if (!next || next === last) return;
      last = next;
      setWidth(next);
      setResizing(true);
      clearTimeout(timer);
      timer = setTimeout(() => setResizing(false), 120);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(row);
    const host = row.ownerDocument?.defaultView;
    // The browser can publish a new viewport before its first ResizeObserver delivery.
    host?.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      host?.removeEventListener('resize', measure);
      clearTimeout(timer);
    };
  }, [row]);

  const actualWidth = row && width ? Math.min(width, fallback || width) : fallback;
  return { ref, width: actualWidth, height: row && height ? height : 0, resizing: !!row && resizing };
}
