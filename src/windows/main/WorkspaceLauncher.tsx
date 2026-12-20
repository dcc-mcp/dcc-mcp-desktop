import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileCode2, FolderOpen, Globe, Images, Library, MonitorPlay, Search, Server, TerminalSquare } from 'lucide-react';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import { isComposingKey, useResultNavigation } from '../../lib/useResultNavigation';
import { useGatewayStore } from '../../stores/useGatewayStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { DccSceneObjectItem, WorkspaceFileItem } from '../../types/workbench';

type Match =
  | { kind: 'file'; item: WorkspaceFileItem }
  | { kind: 'scene'; name: string; uri: string }
  | { kind: 'web'; url: string };

function findMatches(raw: string, files: WorkspaceFileItem[], objects: DccSceneObjectItem[]): Match[] {
  const query = raw.trim();
  if (!query) return [];
  if (/^dcc:\/\//i.test(query)) return [{ kind: 'scene', uri: query, name: query }];
  if (/^https?:\/\//i.test(query)) return [{ kind: 'web', url: query }];

  const q = query.toLowerCase();
  const exact: Match[] = [];
  const partial: Match[] = [];
  for (const item of files) {
    const name = item.name.toLowerCase();
    const path = item.relativePath.toLowerCase();
    if (name === q || path === q) exact.push({ kind: 'file', item });
    else if (name.includes(q) || path.includes(q)) partial.push({ kind: 'file', item });
  }
  const scenes = objects.filter(o => o.name.toLowerCase().includes(q) || o.path.toLowerCase().includes(q))
    .slice(0, 5).map<Match>(o => ({ kind: 'scene', uri: o.uri, name: o.name }));
  const matches = [...exact.slice(0, 6), ...scenes, ...partial.slice(0, Math.max(0, 6 - exact.length))];
  if (matches.length) return matches;
  if (/^(?:127\.0\.0\.1|localhost)(?=[:/?#]|$)/i.test(query)) return [{ kind: 'web', url: 'http://' + query }];
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?=[:/?#]|$)/i.test(query)) return [{ kind: 'web', url: 'https://' + query }];
  return [];
}

interface LauncherProps {
  openViewport?: () => void;
  onMobileClose?: () => void;
}

export function WorkspaceLauncher({ openViewport, onMobileClose }: LauncherProps) {
  const { t } = useTranslation();
  const { workspaceFiles, sceneOutlinerObjects, sceneOutlinerDcc, openBrowserTab,
    openFileInRightPane, triggerDccDeepLink, openCodeReviewDiffTab, openSlideshowTab,
    setRailView, setFilePickerOpen } = useWorkbenchStore();
  const gatewayUrl = useGatewayStore(state => state.gatewayUrl);
  const [query, setQuery] = useState('');
  const matches = useMemo(() => findMatches(query, workspaceFiles, sceneOutlinerObjects),
    [query, workspaceFiles, sceneOutlinerObjects]);
  const nav = useResultNavigation(query, matches.length);
  const actions = [
    { label: t('launcher.changes'), icon: TerminalSquare, run: openCodeReviewDiffTab },
    { label: t('launcher.gateway'), icon: Server, run: () => openBrowserTab(`${gatewayUrl}/instances`, t('launcher.gateway')) },
    { label: t('launcher.files'), icon: FolderOpen, run: () => setFilePickerOpen(true) },
    { label: t('launcher.renders'), icon: Images, run: openSlideshowTab },
    { label: t('launcher.viewport'), icon: MonitorPlay, run: openViewport },
    { label: t('launcher.library'), icon: Library, run: () => { onMobileClose?.(); setRailView('files'); } },
  ];

  function choose(index: number) {
    const match = matches[index];
    if (match.kind === 'scene') void triggerDccDeepLink(match.uri);
    if (match.kind === 'file') void openFileInRightPane(match.item.path, match.item.name);
    if (match.kind === 'web') openBrowserTab(match.url, match.url.replace(/^https?:\/\//i, '').slice(0, 24));
    setQuery('');
  }

  return (
    <div className="dcc-scroll-thin dcc-search-surface flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--dcc-canvas)] p-4">
      <div className="dcc-launcher m-auto w-full max-w-[448px] shrink-0">
        <div className="dcc-result-input flex h-11 items-center gap-2 rounded-xl border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3">
          <Search size={16} className="shrink-0 text-[var(--dcc-muted)]" />
          <input type="text" role="combobox" autoFocus={!onMobileClose} aria-autocomplete="list" aria-expanded={matches.length > 0}
            aria-label={t('launcher.placeholder')} {...nav.inputProps}
            value={query} onChange={event => setQuery(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.defaultPrevented || isComposingKey(event)) return;
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery('');
              } else nav.handleKey(event, choose);
            }}
            placeholder={t('launcher.placeholder')}
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
          />
        </div>
        <div className="mt-4 h-[256px]">
          {query.trim() ? (
            matches.length ? (
              <div id={nav.listId} role="listbox" aria-label={t('launcher.results')}
                className="dcc-scroll-thin max-h-full overflow-y-auto rounded-xl border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-1.5">
                {matches.map((match, i) => {
                  const label = match.kind === 'file' ? match.item.relativePath : match.kind === 'scene' ? match.name : match.url;
                  return (
                    <button key={match.kind + ':' + i} type="button" role="option" tabIndex={-1}
                      {...nav.rowProps(i)} onClick={() => choose(i)}
                      className="dcc-result-row flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-[var(--dcc-secondary)]">
                      {match.kind === 'scene' ? <DccBrandLogo dccApp={sceneOutlinerDcc} size={16} />
                        : match.kind === 'web' ? <Globe size={16} className="shrink-0" /> : <FileCode2 size={16} className="shrink-0" />}
                      <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
                      {match.kind === 'scene' && <span className="shrink-0 text-xs">{t('launcher.selectObject')}</span>}
                    </button>
                  );
                })}
              </div>
            ) : <p role="status" className="p-3 text-center text-sm text-[var(--dcc-secondary)]">{t('launcher.empty')}</p>
          ) : (
            <>
              <h2 className="mb-2 text-xs font-medium text-[var(--dcc-secondary)]">{t('launcher.quickAccess')}</h2>
              <div className="dcc-launcher-actions">
                {actions.map(({ label, icon: Icon, run }) => (
                  <button key={label} type="button" disabled={!run} onClick={run}
                    title={run ? label : t('launcher.offline')}
                    className="flex h-[72px] min-w-0 shrink-0 flex-col items-start justify-between whitespace-nowrap rounded-xl border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 text-left text-[var(--dcc-text)] enabled:hover:bg-[var(--dcc-hover)]">
                    <Icon size={16} className="shrink-0 text-[var(--dcc-secondary)]" />
                    <span className="w-full min-w-0 truncate text-xs font-medium">{label}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
