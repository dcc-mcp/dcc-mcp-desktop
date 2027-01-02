import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { copyTextToClipboard } from '../../lib/copyTextToClipboard';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { computeClampedPointPosition } from './AnchoredPopover';

type SelectionRecipient = (action: 'ask' | 'quote', text: string) => void;
type SelectedText = { text: string; x: number; y: number; recipient: SelectionRecipient };

export function TextSelectionActions({ children, scope, captureRecipient, onCopyError }: {
  children: ReactNode;
  scope: string;
  captureRecipient: () => SelectionRecipient | undefined;
  onCopyError: () => void;
}) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<SelectedText | null>(null);
  const capture = useRef(captureRecipient);
  capture.current = captureRecipient;
  useOverlayOcclusion(Boolean(selected));

  useEffect(() => {
    setSelected(null);
    const root = container.current;
    if (!root) return;
    const doc = root.ownerDocument;
    const read = () => {
      const selection = doc.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
        setSelected(null);
        return;
      }
      const range = selection.getRangeAt(0);
      const editable = (node: Node) => (node.nodeType === 1 ? node as Element : node.parentElement)
        ?.closest('input, textarea, [contenteditable]:not([contenteditable="false"])');
      const text = selection.toString();
      if (!root.contains(range.startContainer) || !root.contains(range.endContainer) ||
          editable(range.startContainer) || editable(range.endContainer) || !text.trim()) {
        setSelected(null);
        return;
      }
      const recipient = capture.current();
      if (!recipient) { setSelected(null); return; }
      const rect = range.getBoundingClientRect();
      setSelected({ text, x: rect.left, y: rect.bottom + 6, recipient });
    };
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelected(null);
    };
    const onPointerDown = (event: Event) => {
      const pointerEvent = event as PointerEvent;
      const target = pointerEvent.target as Node | null;
      if (target && toolbarRef.current?.contains(target)) return;
      if (pointerEvent.button === 2 && target && root.contains(target)) return;
      setSelected(null);
    };
    const close = () => setSelected(null);
    doc.addEventListener('selectionchange', read);
    doc.addEventListener('keydown', dismiss);
    doc.addEventListener('pointerdown', onPointerDown, { capture: true });
    doc.addEventListener('scroll', close, { capture: true });
    return () => {
      doc.removeEventListener('selectionchange', read);
      doc.removeEventListener('keydown', dismiss);
      doc.removeEventListener('pointerdown', onPointerDown, { capture: true });
      doc.removeEventListener('scroll', close, { capture: true });
    };
  }, [scope]);

  const action = (kind: 'ask' | 'quote') => {
    if (!selected) return;
    selected.recipient(kind, selected.text);
    setSelected(null);
  };
  const btn = 'whitespace-nowrap shrink-0 rounded-md px-2 py-1.5 hover:bg-[var(--dcc-hover)] focus-visible:outline focus-visible:outline-[var(--dcc-focus-border)]';
  const menu = selected && container.current ? (() => {
    const doc = container.current!.ownerDocument;
    const viewport = doc.defaultView;
    const { left, top } = computeClampedPointPosition(selected.x, selected.y,
      { width: 190, height: 108 }, { width: viewport?.innerWidth ?? 380, height: viewport?.innerHeight ?? 860 }, 8);
    return createPortal(
      <div ref={toolbarRef} role="toolbar" aria-label={t('threadMenu.reference')} style={{ left, top, boxShadow: 'var(--dcc-shadow-pop)' }}
        className="fixed z-[70] flex w-[190px] max-w-[calc(100vw-16px)] flex-col rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1 text-left text-[12px] text-[var(--dcc-text)]"
        onMouseDown={event => event.preventDefault()}>
        <button type="button" className={btn} onClick={() => action('ask')}>{t('browser.askElement')}</button>
        <button type="button" className={btn} onClick={() => action('quote')}>{t('threadMenu.reference')}</button>
        <button type="button" className={btn} onClick={() => {
          void copyTextToClipboard(selected.text).catch(onCopyError);
          setSelected(null);
        }}>{t('chat.fold.copyText')}</button>
      </div>, doc.body);
  })() : null;

  return <div ref={container} data-testid="text-selection-surface" onContextMenuCapture={event => {
    // Existing link/image menus own their surface, even when they stop bubbling.
    if (event.target instanceof Element && event.target.closest('a, img, input, textarea, [contenteditable]')) {
      setSelected(null);
    }
  }} onContextMenu={event => {
    // Link/image menus and keyboard context menus keep their existing behavior.
    if (selected && event.button === 2 && !event.defaultPrevented &&
        !(event.target instanceof Element && event.target.closest('a, img, input, textarea, [contenteditable]'))) {
      event.preventDefault();
      setSelected({ ...selected, x: event.clientX, y: event.clientY });
    }
  }}>
    {children}
    {menu}
  </div>;
}
