import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Eye, FileCode2, FolderOpen, Plus, Search, X } from 'lucide-react';
import { isComposingKey, useResultNavigation } from '../../lib/useResultNavigation';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { WorkspaceFileItem } from '../../types/workbench';
import { useWorkspaceSearch } from './useWorkspaceSearch';

type FileFilter = 'all' | 'dcc' | 'workspace';

function isArtifact(file: WorkspaceFileItem) {
  return file.source === 'dcc_output' || /^\.(obj|fbx|ma|mb|hip|blend|png|usd[ac]?|glb|gltf|exr)$/i.test(file.ext);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface PickerProps {
  onPreview?: () => void;
  onAttached?: () => void;
  canPreview?: boolean;
}

export function WorkspaceFilePickerModal({ onPreview, onAttached, canPreview = true }: PickerProps) {
  const { t } = useTranslation();
  const setOpen = useWorkbenchStore(state => state.setFilePickerOpen);
  const attachWorkspaceFile = useWorkbenchStore(state => state.attachWorkspaceFile);
  const attachNativeFileList = useWorkbenchStore(state => state.attachNativeFileList);
  const openFileInRightPane = useWorkbenchStore(state => state.openFileInRightPane);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const diskInput = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionHint, setActionHint] = useState('');
  const [filter, setFilter] = useState<FileFilter>('all');
  const { query, changeQuery, status, items, retry } = useWorkspaceSearch();
  const files = useMemo(() => {
    if (filter === 'all') return items;
    return items.filter(item => filter === 'dcc' ? isArtifact(item) : item.source === 'workspace');
  }, [filter, items]);
  const nav = useResultNavigation<HTMLDivElement>(filter + ':' + query, files.length);

  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    input.current?.focus();
    return () => {
      pending.current?.abort();
      node?.close();
    };
  }, []);

  function close() {
    pending.current?.abort();
    setOpen(false);
  }

  // WebView2 displays native title tooltips over the next row on keyboard focus.
  // Use the same visible action name and accessible label without a second popup.
  function actionLabel(label: string) {
    return {
      'aria-label': label,
      onFocus: () => setActionHint(label),
      onBlur: () => setActionHint(''),
    };
  }

  async function attach(item: WorkspaceFileItem) {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    await attachWorkspaceFile(item, request.signal);
    if (!request.signal.aborted) {
      close();
      onAttached?.();
    }
  }

  const filters = [
    ['all', t('filePicker.filterAll', { count: items.length })],
    ['dcc', t('filePicker.filterDcc')],
    ['workspace', t('filePicker.filterCode')],
  ] as const;

  return (
    <dialog
      ref={dialog}
      aria-label={t('filePicker.title')}
      onCancel={close}
      onClick={event => { if (event.target === event.currentTarget) close(); }}
      onKeyDown={event => {
        if (event.defaultPrevented || isComposingKey(event) || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      className="dcc-file-picker dcc-search-surface m-auto w-[580px] overflow-hidden rounded-2xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-0 text-[var(--dcc-text)] backdrop:bg-black/45"
      style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
    >
      <div className="flex flex-col">
        <header className="flex shrink-0 items-center gap-2 px-3 pt-2">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{t('filePicker.title')}</h2>
          <button type="button" disabled={busy} {...actionLabel(t('filePicker.browseDiskBtn'))}
            onClick={() => diskInput.current?.click()}
            className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
            <FolderOpen size={15} />
            <span className="dcc-file-label">{t('filePicker.browseDiskBtn')}</span>
          </button>
          <input ref={diskInput} type="file" multiple className="hidden"
            onChange={event => {
              const files = event.currentTarget.files;
              if (files?.length) {
                void attachNativeFileList(files);
                close();
                onAttached?.();
              }
              event.currentTarget.value = '';
            }} />
          <button type="button" {...actionLabel(t('titlebar.close'))} onClick={close}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
            <X size={16} />
          </button>
        </header>
        <div className="dcc-result-input mx-3 mt-2 flex h-10 shrink-0 items-center gap-2 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3">
          <Search size={16} className="shrink-0 text-[var(--dcc-muted)]" />
          <input
            ref={input}
            role="combobox"
            aria-label={t('filePicker.searchPlaceholder')}
            aria-haspopup="grid"
            aria-autocomplete="list"
            aria-expanded={files.length > 0}
            {...nav.inputProps}
            readOnly={busy}
            value={query}
            onChange={event => changeQuery(event.currentTarget.value)}
            onKeyDown={event => { if (!busy) nav.handleKey(event, index => void attach(files[index])); }}
            placeholder={t('filePicker.searchPlaceholder')}
            className="min-w-0 flex-1 bg-transparent text-sm placeholder:text-[var(--dcc-muted)]"
          />
        </div>
        <div className="dcc-scroll-none flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--dcc-divider)] px-3 py-2">
          {filters.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} disabled={busy}
              onClick={() => { setFilter(id); input.current?.focus(); }}
              className={`h-8 shrink-0 whitespace-nowrap rounded-lg px-2 text-xs transition-colors ${
                filter === id ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]'
              }`}>
              {label}
            </button>
          ))}
        </div>
        {files.length === 0 ? (
          <div role="status" className="min-h-0 overflow-y-auto px-4 py-8 text-center text-sm text-[var(--dcc-secondary)]">
            {status === 'error' ? (
              <>
                <p>{t('filePicker.searchFailed')}</p>
                <button type="button" className="mt-2 h-8 rounded-lg bg-[var(--dcc-active)] px-3 text-[var(--dcc-text)]"
                  onClick={() => { retry(); input.current?.focus(); }}>{t('filePicker.retry')}</button>
              </>
            ) : t(status === 'loading' ? 'filePicker.searching' : 'filePicker.emptyFiles')}
          </div>
        ) : (
          <div role="grid" id={nav.listId} aria-label={t('filePicker.title')} aria-busy={busy}
            className="dcc-scroll-thin min-h-0 max-h-[360px] overflow-y-auto p-1.5">
            {files.map((item, index) => {
              const Icon = isArtifact(item) ? Box : FileCode2;
              const selected = index === nav.activeIndex;
              return (
                <div role="row" key={item.path} {...nav.rowProps(index)}
                  className="dcc-result-row flex items-center gap-2 rounded-lg p-1.5 text-xs">
                  <div role="gridcell" className="min-w-0 flex-1">
                    <button type="button" disabled={busy} tabIndex={selected ? 0 : -1}
                      {...actionLabel(t('filePicker.attachFile', { name: item.relativePath }))}
                      onClick={() => void attach(item)}
                      className="flex w-full min-w-0 items-center gap-2 rounded-md px-1 text-left">
                      <Icon size={16} className="shrink-0 text-[var(--dcc-secondary)]" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{item.name}</span>
                        <span className="block truncate text-[var(--dcc-secondary)]" title={item.relativePath}>
                          {formatBytes(item.sizeBytes)} · {item.relativePath}
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[var(--dcc-ink-btn)] px-2 py-1.5 text-[var(--dcc-ink-btn-fg)]">
                        <Plus size={14} />
                        <span className="dcc-file-label">{t('filePicker.attachAction')}</span>
                      </span>
                    </button>
                  </div>
                  {canPreview && (
                    <div role="gridcell">
                      <button type="button" disabled={busy} tabIndex={selected ? 0 : -1}
                        {...actionLabel(t('filePicker.previewFile', { name: item.relativePath }))}
                        onClick={() => {
                          void openFileInRightPane(item.path, item.name);
                          close();
                          onPreview?.();
                        }}
                        className="inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
                        <Eye size={15} />
                        <span className="dcc-file-label">{t('filePicker.previewAction')}</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <footer role="status" className="shrink-0 truncate border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-2 text-xs text-[var(--dcc-secondary)]">
          {busy ? t('filePicker.attaching') : actionHint || t('filePicker.escHint')}
        </footer>
      </div>
    </dialog>
  );
}
