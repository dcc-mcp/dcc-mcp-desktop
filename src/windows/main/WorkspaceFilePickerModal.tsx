import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Eye, FileCode2, FolderOpen, Plus, Search, X } from 'lucide-react';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function WorkspaceFilePickerModal() {
  const { t } = useTranslation();
  const {
    filePickerOpen,
    workspaceFiles,
    setFilePickerOpen,
    searchFiles,
    attachWorkspaceFile,
    attachNativeFileList,
    openFileInRightPane,
  } = useWorkbenchStore();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'dcc' | 'code'>('all');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const diskInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!filePickerOpen) return;
    setSelectedIndex(0);
    const timer = window.setTimeout(() => {
      void searchFiles(query);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [filePickerOpen, query, searchFiles]);

  const filtered = useMemo(() => {
    return workspaceFiles.filter((item) => {
      if (filter === 'dcc') {
        return (
          item.source === 'dcc_output' ||
          ['.obj', '.fbx', '.ma', '.mb', '.hip', '.blend', '.png', '.usd'].includes(
            item.ext.toLowerCase(),
          )
        );
      }
      if (filter === 'code') {
        return item.source === 'workspace';
      }
      return true;
    });
  }, [workspaceFiles, filter]);

  if (!filePickerOpen) return null;

  const activeItem = filtered[selectedIndex] ?? filtered[0];

  const onKeyDown = (ev: React.KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      setFilePickerOpen(false);
    } else if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      setSelectedIndex((idx) => (filtered.length ? (idx + 1) % filtered.length : 0));
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      setSelectedIndex((idx) =>
        filtered.length ? (idx - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (ev.key === 'Enter' && activeItem) {
      ev.preventDefault();
      void attachWorkspaceFile(activeItem);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-[11vh] backdrop-blur-[2px]"
      onClick={() => setFilePickerOpen(false)}
    >
      <div
        className="flex w-full max-w-[580px] flex-col overflow-hidden rounded-[16px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-text)]"
        style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        {/* Top Command Search Bar */}
        <div className="flex items-center gap-2.5 border-b border-[var(--dcc-divider)] px-3.5 py-3">
          <Search size={15} className="shrink-0 text-[var(--dcc-muted)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('filePicker.searchPlaceholder')}
            className="flex-1 bg-transparent text-[13.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
          />
          <button
            type="button"
            onClick={() => diskInputRef.current?.click()}
            className="inline-flex h-[28px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <FolderOpen size={12.5} />
            <span>{t('filePicker.browseDiskBtn')}</span>
          </button>
          <input
            ref={diskInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void attachNativeFileList(e.target.files);
              }
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => setFilePickerOpen(false)}
            className="grid h-6 w-6 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <X size={14} />
          </button>
        </div>

        {/* Category Filter Strip */}
        <div className="flex items-center gap-1.5 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 py-2 text-[11.5px]">
          {(
            [
              ['all', t('filePicker.filterAll', { count: workspaceFiles.length })],
              ['dcc', t('filePicker.filterDcc')],
              ['code', t('filePicker.filterCode')],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setFilter(id);
                setSelectedIndex(0);
              }}
              className={`rounded-full px-2.5 py-0.5 transition-colors ${
                filter === id
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* File Results List */}
        <div className="max-h-[340px] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-[12.5px] text-[var(--dcc-muted)]">
              {t('filePicker.emptyFiles')}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const selected = idx === selectedIndex;
              const is3d = ['.obj', '.fbx', '.ma', '.mb', '.hip', '.blend'].includes(
                item.ext.toLowerCase(),
              );
              return (
                <div
                  key={item.path}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => void attachWorkspaceFile(item)}
                  className={`group flex cursor-pointer items-center justify-between gap-3 rounded-[10px] px-3 py-2 transition-colors ${
                    selected ? 'bg-[var(--dcc-active)]' : 'hover:bg-[var(--dcc-hover)]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {is3d ? (
                      <Box size={15} className="shrink-0 text-[var(--dcc-link)]" />
                    ) : (
                      <FileCode2 size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[12.5px] font-medium text-[var(--dcc-text)]">
                          {item.name}
                        </span>
                        <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                          {formatBytes(item.sizeBytes)}
                        </span>
                      </div>
                      <div className="truncate font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                        {item.relativePath}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1 opacity-85 group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void openFileInRightPane(item.path, item.name);
                        setFilePickerOpen(false);
                      }}
                      className="inline-flex h-[24px] items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                    >
                      <Eye size={11.5} />
                      <span>{t('filePicker.previewAction')}</span>
                    </button>
                    <span className="inline-flex h-[24px] items-center gap-1 rounded-md bg-[var(--dcc-ink-btn)] px-2 text-[11px] font-medium text-[var(--dcc-ink-btn-fg)]">
                      <Plus size={11.5} />
                      <span>{t('filePicker.attachAction')}</span>
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <footer className="flex items-center justify-between border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 py-2 text-[11px] text-[var(--dcc-muted)]">
          <span>{t('filePicker.title')}</span>
          <span className="font-mono-tabular">{t('filePicker.escHint')}</span>
        </footer>
      </div>
    </div>
  );
}
