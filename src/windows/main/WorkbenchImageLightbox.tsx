import { useId, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, PanelRightOpen, X } from 'lucide-react';

function previewFilename(url: string): string {
  if (/^(data|blob):/i.test(url)) return 'preview.png';
  const filename = url.split(/[?#]/)[0].split(/[/\\]/).pop() || 'preview.png';
  try { return decodeURIComponent(filename); } catch { return filename; }
}

interface ImageLightboxProps {
  url: string;
  onDismiss: () => void;
  onCompare?: (url: string, filename: string) => void;
  onAttach: (url: string, filename: string) => void;
}

export function WorkbenchImageLightbox({ url, onDismiss, onCompare, onAttach }: ImageLightboxProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const filename = previewFilename(url);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const opener = document.activeElement;
    dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-modal="true"
      onCancel={event => { event.preventDefault(); onDismiss(); }}
      onClick={event => { if (event.target === event.currentTarget) onDismiss(); }}
      className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none items-center justify-center border-0 bg-transparent p-2 text-[var(--dcc-text)] open:flex backdrop:bg-black/75 sm:p-6"
    >
      <div className="flex max-h-full max-w-full flex-col overflow-hidden rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)]" style={{ boxShadow: 'var(--dcc-shadow-pop)' }}>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--dcc-divider)] px-3 py-2 text-[12px]">
          <h2 id={titleId} className="min-w-0 max-w-full flex-[1_1_8rem] truncate font-mono-tabular" title={filename}>{filename}</h2>
          <div className="flex flex-wrap items-center gap-1">
            {onCompare && (
              <button type="button" onClick={() => { onCompare(url, filename); onDismiss(); }} className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]">
                <PanelRightOpen size={13} aria-hidden="true" /> {t('conversation.openContainer')}
              </button>
            )}
            <button type="button" onClick={() => { onAttach(url, filename); onDismiss(); }} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[var(--dcc-ink-btn)] px-2 text-[var(--dcc-ink-btn-fg)] hover:opacity-90">
              <Camera size={13} aria-hidden="true" /> {t('rightPane.attachToChat')}
            </button>
            <button ref={closeRef} type="button" data-lightbox-close aria-label={t('titlebar.close')} title={t('titlebar.close')} onClick={onDismiss} className="grid h-9 w-9 place-items-center rounded-lg text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="flex min-h-0 min-w-0 items-center justify-center overflow-hidden bg-black/90 p-2 sm:p-4">
          <img src={url} alt={filename} className="block h-auto max-h-[76dvh] min-h-0 w-auto max-w-full object-contain" />
        </div>
      </div>
    </dialog>
  );
}
