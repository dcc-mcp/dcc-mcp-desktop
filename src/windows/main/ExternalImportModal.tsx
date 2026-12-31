import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChatIcon, DownloadsIcon, TimelineBranchIcon } from '@auroraview/icons/ui';
import {
  BookOpen,
  Check,
  CheckCircle2,
  Folder,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  executeExternalImport,
  scanExternalSources,
  type ExternalImportSourceId,
  type ScannedExternalSource,
} from '../../api/externalImportClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

const SOURCE_LABELS: Record<ExternalImportSourceId, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
};

function shortPath(p?: string): string {
  if (!p) return '';
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

export function ExternalImportModal() {
  const { t } = useTranslation();
  const {
    importModalOpen,
    setImportModalOpen,
    activeAgentId,
    leadAgentId,
    refreshSessionsList,
    refreshPersonalMemory,
    showToast,
  } = useWorkbenchStore();

  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sources, setSources] = useState<ScannedExternalSource[]>([]);
  const [activeSource, setActiveSource] = useState<ExternalImportSourceId>('codex');
  const [selectedSessions, setSelectedSessions] = useState<Set<string>>(new Set());
  const [selectedMemories, setSelectedMemories] = useState<Set<string>>(new Set());

  const loadScan = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await scanExternalSources(['codex', 'claude-code', 'antigravity'], 60);
      setSources(list);
      const firstAvailable = list.find((s) => s.available);
      if (firstAvailable && !list.some((s) => s.source === activeSource && s.available)) {
        setActiveSource(firstAvailable.source);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!importModalOpen) return;
    setSelectedSessions(new Set());
    setSelectedMemories(new Set());
    void loadScan();
  }, [importModalOpen]);

  const currentSource = useMemo(
    () => sources.find((s) => s.source === activeSource) ?? null,
    [sources, activeSource],
  );

  if (!importModalOpen) return null;

  const toggleSession = (id: string) => {
    setSelectedSessions((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleMemory = (id: string) => {
    setSelectedMemories((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImport = async () => {
    if (selectedSessions.size === 0 && selectedMemories.size === 0) return;
    setImporting(true);
    setError(null);
    try {
      const targetAgent = activeAgentId || leadAgentId || 'voxy-lead';
      const result = await executeExternalImport({
        agentId: targetAgent,
        source: activeSource,
        sessionIds: Array.from(selectedSessions),
        memoryIds: Array.from(selectedMemories),
      });
      await Promise.all([
        refreshSessionsList(),
        refreshPersonalMemory().catch(() => undefined),
      ]);
      const importedCount = result.imported_sessions.length;
      const skippedCount = result.skipped_sessions.length;
      const memCount = result.imported_memories;
      showToast(
        t(
          'importer.toastDone',
          `Imported ${importedCount} sessions (${skippedCount} skipped) and ${memCount} memory facts`,
          { imported: importedCount, skipped: skippedCount, memories: memCount },
        ),
      );
      setSelectedSessions(new Set());
      setSelectedMemories(new Set());
      await loadScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const totalSelected = selectedSessions.size + selectedMemories.size;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onClick={() => setImportModalOpen(false)}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-[740px] flex-col overflow-hidden rounded-[18px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[var(--dcc-text)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--dcc-divider)] px-4 py-3">
          <div>
            <h2 className="text-[14px] font-semibold">
              {t('importer.title', 'Import Conversations & Memory')}
            </h2>
            <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
              {t(
                'importer.subtitle',
                'Read-only import from local Codex, Claude Code, and Antigravity data into CueMesh.',
              )}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadScan()}
              disabled={loading}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--dcc-divider)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] disabled:opacity-50"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              <span>{t('importer.rescan', 'Rescan')}</span>
            </button>
            <button
              type="button"
              onClick={() => setImportModalOpen(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--dcc-divider)] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-4 py-2">
          {(['codex', 'claude-code', 'antigravity'] as ExternalImportSourceId[]).map((srcId) => {
            const info = sources.find((s) => s.source === srcId);
            const active = activeSource === srcId;
            return (
              <button
                key={srcId}
                type="button"
                onClick={() => {
                  setActiveSource(srcId);
                  setSelectedSessions(new Set());
                  setSelectedMemories(new Set());
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11.5px] font-medium transition-colors ${
                  active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[var(--dcc-text)]'
                    : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <span>{SOURCE_LABELS[srcId]}</span>
                {info ? (
                  <span className="rounded-full bg-[var(--dcc-canvas)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                    {info.sessions.length}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {error && (
          <div className="mx-4 mt-3 rounded-lg border border-[#7f1d1d] bg-[#2a1414] px-3 py-2 text-[11.5px] text-[#fecaca]">
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-4 py-3">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-[12px] text-[var(--dcc-muted)]">
              <Loader2 size={15} className="animate-spin" />
              <span>{t('importer.scanning', 'Scanning local directories...')}</span>
            </div>
          ) : !currentSource || !currentSource.available ? (
            <div className="py-10 text-center text-[12px] text-[var(--dcc-muted)]">
              {t('importer.notFound', 'No local data directory found for this source.')}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Sessions Section */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--dcc-secondary)]">
                    <ChatIcon decorative size={12} />
                    <span>
                      {t('importer.sessionsHeading', 'Conversations')} ({currentSource.sessions.length})
                    </span>
                  </span>
                  {currentSource.sessions.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const importable = currentSource.sessions
                          .filter((s) => !s.already_imported)
                          .slice(0, 10)
                          .map((s) => s.external_id);
                        setSelectedSessions(new Set(importable));
                      }}
                      className="text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                    >
                      {t('importer.selectRecent', 'Select latest 10')}
                    </button>
                  )}
                </div>

                {currentSource.sessions.length === 0 ? (
                  <p className="text-[11.5px] text-[var(--dcc-muted)]">
                    {t('importer.noSessions', 'No conversations found.')}
                  </p>
                ) : (
                  <div className="space-y-1">
                    {currentSource.sessions.map((sess) => {
                      const checked = selectedSessions.has(sess.external_id);
                      return (
                        <button
                          key={sess.external_id}
                          type="button"
                          onClick={() => toggleSession(sess.external_id)}
                          className={`flex w-full items-center gap-2.5 rounded-[10px] border px-3 py-2 text-left transition-colors ${
                            checked
                              ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-hover)]'
                              : 'border-[var(--dcc-divider)]/70 bg-[var(--dcc-pane)] hover:bg-[var(--dcc-hover)]'
                          }`}
                        >
                          <span
                            className={`grid h-4 w-4 shrink-0 place-items-center rounded border ${
                              checked
                                ? 'border-[var(--dcc-text)] bg-[var(--dcc-text)] text-[var(--dcc-canvas)]'
                                : 'border-[var(--dcc-divider)]'
                            }`}
                          >
                            {checked && <Check size={10} />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                              {sess.title}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--dcc-muted)]">
                              {sess.project_dir && (
                                <span className="inline-flex items-center gap-1">
                                  <Folder size={10} />
                                  {shortPath(sess.project_dir)}
                                </span>
                              )}
                              {sess.git_branch && (
                                <span className="inline-flex items-center gap-1 font-mono-tabular">
                                  <TimelineBranchIcon decorative size={10} />
                                  {sess.git_branch}
                                </span>
                              )}
                              {sess.message_count > 0 && (
                                <span>{sess.message_count} msgs</span>
                              )}
                            </div>
                          </div>
                          {sess.already_imported && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--dcc-divider)] px-2 py-0.5 text-[10px] text-[#22c55e]">
                              <CheckCircle2 size={10} />
                              <span>{t('importer.importedBadge', 'Imported')}</span>
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Memories Section */}
              <div>
                <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--dcc-secondary)]">
                  <BookOpen size={12} />
                  <span>
                    {t('importer.memoriesHeading', 'Memory & Notes')} ({currentSource.memories.length})
                  </span>
                </div>
                {currentSource.memories.length === 0 ? (
                  <p className="text-[11.5px] text-[var(--dcc-muted)]">
                    {t('importer.noMemories', 'No memory files found.')}
                  </p>
                ) : (
                  <div className="space-y-1">
                    {currentSource.memories.map((mem) => {
                      const checked = selectedMemories.has(mem.id);
                      return (
                        <button
                          key={mem.id}
                          type="button"
                          onClick={() => toggleMemory(mem.id)}
                          className={`flex w-full items-start gap-2.5 rounded-[10px] border px-3 py-2 text-left transition-colors ${
                            checked
                              ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-hover)]'
                              : 'border-[var(--dcc-divider)]/70 bg-[var(--dcc-pane)] hover:bg-[var(--dcc-hover)]'
                          }`}
                        >
                          <span
                            className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border ${
                              checked
                                ? 'border-[var(--dcc-text)] bg-[var(--dcc-text)] text-[var(--dcc-canvas)]'
                                : 'border-[var(--dcc-divider)]'
                            }`}
                          >
                            {checked && <Check size={10} />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                              {mem.label}
                            </div>
                            <div className="mt-0.5 line-clamp-2 text-[10.5px] text-[var(--dcc-muted)]">
                              {mem.preview}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-4 py-2.5">
          <span className="text-[11px] text-[var(--dcc-muted)]">
            {t('importer.readOnlyNote', 'Source files are never modified (read-only).')}
          </span>
          <button
            type="button"
            disabled={importing || totalSelected === 0}
            onClick={() => void handleImport()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-text)] px-3.5 py-1.5 text-[11.5px] font-medium text-[var(--dcc-canvas)] transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {importing ? <Loader2 size={12} className="animate-spin" /> : <DownloadsIcon decorative size={12} />}
            <span>
              {t('importer.importSelected', `Import Selected (${totalSelected})`, {
                count: totalSelected,
              })}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
