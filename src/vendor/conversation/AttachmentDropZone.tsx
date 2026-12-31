import { Paperclip } from 'lucide-react';
import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { attachmentBatch, attachmentFiles, hasAttachmentFiles, type AttachmentBatch } from './attachment-files.js';

export { attachmentFiles };

/** Bind one mounted conversation. The caller owns permissions, validation and queuing. */
export function useAttachmentDropZone(ref: RefObject<HTMLElement | null>, {
  enabled, onFiles, owner, onUnavailable,
}: {
  enabled: boolean;
  owner?: string | number;
  onFiles: (files: File[]) => void;
  onUnavailable?: () => void;
}): boolean {
  const [active, setActive] = useState(false);
  const transferRef = useRef<AbortController | null>(null);
  const deliver = useEffectEvent(({ files, unavailable }: AttachmentBatch) => {
    if (!enabled) {
      if (files.length || unavailable) onUnavailable?.();
      return;
    }
    if (files.length) onFiles(files);
    if (unavailable) onUnavailable?.();
  });
  // A local drag can outlast a change of permissions or a running turn.
  const localDrag = useRef<DragEvent | null>(null);

  // Pending reads belong to the draft, even while its drop listeners are disabled.
  useLayoutEffect(() => {
    const controller = new AbortController();
    transferRef.current = controller;
    return () => {
      controller.abort();
      if (transferRef.current === controller) transferRef.current = null;
    };
  }, [ref, owner]);

  useLayoutEffect(() => {
    const zone = ref.current;
    const doc = zone?.ownerDocument;
    if (!zone || !doc) return;
    const controller = new AbortController();
    const capture = { capture: true, signal: controller.signal };
    let depth = 0;
    if (!enabled) setActive(false);

    function clear() {
      if (depth) setActive(false);
      depth = 0;
    }
    function cancel() {
      localDrag.current = null;
      clear();
    }

    const drag = (event: DragEvent) => {
      const data = event.dataTransfer;
      const source = localDrag.current;
      if (event.type === 'drop') cancel();
      if (!data || (source && !source.defaultPrevented)) return;
      if (!hasAttachmentFiles(data)) return;

      // Never let an external file navigate the conversation, even while offline.
      event.preventDefault();
      const dialog = (event.target as Element).closest?.('dialog, [aria-modal="true"]');
      const accept = enabled && !(dialog && zone.contains(dialog));
      data.dropEffect = accept ? 'copy' : 'none';
      if (event.type === 'drop') {
        event.stopPropagation();
        if (!accept) return;
        const batch = attachmentBatch(data);
        if (batch instanceof Promise) {
          const transfer = transferRef.current;
          void batch.then(value => {
            if (transfer && !transfer.signal.aborted) deliver(value);
          });
        } else deliver(batch);
      } else if (!accept) {
        clear();
      } else if (event.type === 'dragenter' || !depth) {
        if (!depth) setActive(true);
        depth++;
      }
    };

    zone.addEventListener('dragenter', drag, capture);
    zone.addEventListener('dragover', drag, capture);
    zone.addEventListener('drop', drag, capture);
    zone.addEventListener('dragleave', event => {
      // Some WebViews omit relatedTarget when moving between children.
      if (!depth) return;
      const next = event.relatedTarget as Node | null;
      if (next ? !next.nodeType || !zone.contains(next) : depth === 1) clear();
      else if (depth > 1) depth--;
    }, capture);

    // A drag originating in this document (including a review image) is not an import.
    doc.addEventListener('dragstart', event => { localDrag.current = event; clear(); }, capture);
    doc.addEventListener('dragend', cancel, capture);
    doc.addEventListener('drop', clear, capture);
    doc.addEventListener('keydown', event => { if (event.key === 'Escape') cancel(); }, capture);
    doc.addEventListener('visibilitychange', cancel, capture);
    doc.defaultView?.addEventListener('blur', cancel, { signal: controller.signal });
    return () => controller.abort();
  }, [ref, enabled, owner]);

  return enabled && active;
}

/** Place inside the positioned pane, outside its scrolling transcript. */
export function AttachmentDropHint({ active }: { active: boolean }) {
  if (!active) return null;
  return <div className="dc-attachment-drop" role="status">
    <span><Paperclip size={16} aria-hidden />松开以添加图片或文件</span>
  </div>;
}
