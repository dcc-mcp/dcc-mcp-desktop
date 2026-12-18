import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Crosshair } from 'lucide-react';
import type { Snapshot } from '../../vendor/guidekit/runtime.js';

type Binding = Snapshot['binding'];
type Update = { state: Snapshot; mode: string; marked?: boolean };
const labels = {
  'zh-CN': ['拖动标记', '用户标记', '按住准星，拖到当前入口后松手。仅指示，不会点击。'],
  'en-US': ['Drag', 'Marked', 'Drag the crosshair to the entry. This only marks it and never clicks.'],
  'ja-JP': ['位置指定', '手動指定', '照準を項目にドラッグしてください。クリックは行いません。'],
};

export function manualStep(update: Update) {
  const binding = update?.state?.binding;
  if (update?.state?.status !== 'active' || binding?.surface !== 'workbench'
      || !['workspace', 'bot'].includes(binding.step_id)
      || !(['manual', 'window'].includes(update.mode) || (update.mode === 'anchor' && update.marked))) return;
  return binding;
}

// Only an explicit drag starting on our handle can mark an unlabeled entry.
// While dragging, the WebView owns the pointer. It does not click the host.
export function GuideMarker({ language }: { language: string }) {
  const copy = labels[language as keyof typeof labels] ?? labels['en-US'];
  const [target, setTarget] = useState<Update>();
  const [help, setHelp] = useState(false);
  const drag = useRef<{ id: number; binding: Binding } | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    const subscription = listen<Update>('guide-coach-state', ({ payload }) => {
      if (!alive) return;
      drag.current = undefined;
      setHelp(false);
      setTarget(manualStep(payload) ? payload : undefined);
    });
    return () => {
      alive = false;
      void subscription.then(release => release()).catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    if (!help) return;
    const timer = setTimeout(() => setHelp(false), 2800);
    return () => clearTimeout(timer);
  }, [help]);
  if (!target) return null;
  return <>
    <button type="button" title={copy[2]} aria-label={copy[2]}
      className="absolute right-14 top-2 z-20 flex h-5 cursor-crosshair touch-none items-center gap-1 whitespace-nowrap rounded bg-[var(--dcc-popover)] px-1 text-[10px] text-[var(--dcc-link)] hover:bg-[var(--dcc-hover)]"
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, binding: target.state.binding };
      }}
      onLostPointerCapture={() => { drag.current = undefined; }}
      onPointerUp={e => {
        const start = drag.current;
        if (start?.id !== e.pointerId) return;
        drag.current = undefined;
        if (e.clientX >= 0 && e.clientY >= 0 && e.clientX < window.innerWidth && e.clientY < window.innerHeight) {
          setHelp(true);
          return;
        }
        const pin = { binding: start.binding, x: Math.round(e.clientX), y: Math.round(e.clientY) };
        void invoke('guide_coach_done', { binding: null, refresh: false, pin }).catch(() => setHelp(true));
      }}>
      <Crosshair size={12} aria-hidden />{copy[target.marked ? 1 : 0]}
    </button>
    {help && <p role="status" className="pointer-events-none absolute inset-x-3 top-14 z-20 rounded bg-[var(--dcc-popover)] px-1 text-xs leading-4 text-[var(--dcc-text)]">{copy[2]}</p>}
  </>;
}
