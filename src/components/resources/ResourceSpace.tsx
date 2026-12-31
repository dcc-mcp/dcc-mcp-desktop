import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DownloadsIcon } from '@auroraview/icons/ui';
import { ArrowLeft, File, FileUp, Presentation, RefreshCw } from 'lucide-react';
import type { AgentDeliverableItem } from '@auroraview/agent-ui/deliverables';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { LoadedWorkspaceFile, WorkspaceFileItem } from '../../types/workbench';
import type { PresentationDraft } from '../presentation/PresentationPreviewSurface';
import { downloadOriginal, loadResourceFile, outputEntry, workspaceEntry, type ResourceFile } from './resourceFiles';
import { useResourceLabels } from './resourceLabels';

const AgentEditor = lazy(() => import('./ResourceAgentEditor'));
const Player = lazy(() => import('../presentation/PresentationPreviewSurface').then((m) => ({ default: m.PresentationPreviewSurface })));
const Media = lazy(() => import('../ui/MediaPreviewStage').then((m) => ({ default: m.MediaPreviewStage })));
const Asset = lazy(() => import('../UniversalAssetViewport').then((m) => ({ default: m.UniversalAssetViewport })));

const tool = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-2 text-xs hover:bg-[var(--dcc-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-focus,var(--dcc-link))] disabled:opacity-50 [@media(pointer:coarse)]:min-h-11';
const unavailable = 'grid min-h-0 flex-1 place-items-center p-4 text-center text-sm text-[var(--dcc-secondary)]';
type Section = 'library' | 'files' | 'agent';
export type OpenResource = (item: AgentDeliverableItem | WorkspaceFileItem) => void;

interface Props {
  ready: boolean;
  local: boolean;
  connectionRevision: number;
  items: AgentDeliverableItem[];
  onOpenArtifact: (item: AgentDeliverableItem) => void;
  children: (open: OpenResource) => ReactNode;
}

export function ResourceSpace({ ready, local, connectionRevision, items, onOpenArtifact, children }: Props) {
  const labels = useResourceLabels();
  const workspaceFiles = useWorkbenchStore((state) => state.workspaceFiles);
  const [section, setSection] = useState<Section>('library');
  const [agentVisited, setAgentVisited] = useState(false);
  const [selected, setSelected] = useState('');
  const [imports, setImports] = useState<ResourceFile[]>([]);
  const [query, setQuery] = useState('');
  const [refreshed, setRefreshed] = useState<WorkspaceFileItem[]>();
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const drafts = useRef(new Map<string, PresentationDraft>());
  const [dirtyFiles, setDirtyFiles] = useState(new Set<string>());
  const input = useRef<HTMLInputElement>(null);
  const search = useRef<AbortController>(null);
  const serial = useRef(0);
  const connected = ready && cuemeshClient.getConnectionRevision() === connectionRevision;
  const remember = useCallback((draft: PresentationDraft) => {
    // Page changes and individual keystrokes stay in the player. The file list
    // only needs to render when its unsaved marker changes.
    const wasDirty = !!drafts.current.get(selected)?.dirty;
    drafts.current.set(selected, draft);
    if (draft.dirty !== wasDirty) setDirtyFiles((before) => {
      const next = new Set(before);
      if (draft.dirty) next.add(selected);
      else next.delete(selected);
      return next;
    });
  }, [selected]);

  useEffect(() => () => search.current?.abort(), [connectionRevision, connected, local]);

  const entries = useMemo(() => {
    const entries = new Map<string, ResourceFile>();
    if (!connected || section !== 'files') return entries;
    for (const item of items) {
      const entry = outputEntry(item);
      if (entry) entries.set(entry.key, entry);
    }
    if (local) {
      for (const file of refreshed ?? workspaceFiles) {
        const entry = workspaceEntry(file);
        entries.set(entry.key, entry);
      }
      for (const entry of imports) entries.set(entry.key, entry);
    }
    return entries;
  }, [connected, section, items, local, refreshed, workspaceFiles, imports]);
  const current = entries.get(selected);
  const filter = query.trim().toLocaleLowerCase();
  const visible = Array.from(entries.values()).filter(({ name, detail }) =>
    !filter || [name, detail].some((value) => value?.toLocaleLowerCase().includes(filter)));

  function choose(key: string) {
    setFailed(false);
    setSelected(key);
    setSection('files');
  }

  const open: OpenResource = (item) => {
    if (!connected) return;
    if ('relativePath' in item) {
      if (local) {
        setRefreshed(undefined);
        choose(workspaceEntry(item).key);
      }
      return;
    }
    if (item.metadata?.artifact_id) {
      onOpenArtifact(item);
      return;
    }
    const entry = outputEntry(item);
    if (entry) choose(entry.key);
    else {
      choose('');
      setFailed(true);
    }
  };

  async function refresh() {
    if (!local || !connected) return;
    search.current?.abort();
    const controller = new AbortController();
    search.current = controller;
    setSearching(true);
    setFailed(false);
    try {
      const files = await cuemeshClient.searchWorkspaceFiles(query.trim(), controller.signal);
      if (!controller.signal.aborted && connectionRevision === cuemeshClient.getConnectionRevision()) setRefreshed(files);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setSearching(false);
    }
  }

  const loading = <div className={unavailable} role="status">{labels.loading}</div>;
  return (
    <div data-testid="library-view" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dcc-canvas)] text-[var(--dcc-text)] [container-type:inline-size]">
      <header className="flex shrink-0 items-center gap-2 border-b border-[var(--dcc-divider)] px-3 py-2">
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold [@container(max-width:540px)]:sr-only">{labels.title}</h1>
        <nav className="flex min-w-0 items-center gap-1" aria-label={labels.title}>
          {(['library', 'files', 'agent'] as const).map((key) => (
            <button key={key} type="button" aria-pressed={section === key} data-testid={'resources-' + key}
              className={tool + (section === key ? ' bg-[var(--dcc-active)] font-medium' : ' text-[var(--dcc-secondary)]')}
              onClick={() => { setSection(key); if (key === 'agent') setAgentVisited(true); }}>
              {labels[key]}
            </button>
          ))}
        </nav>
      </header>
      {section === 'library' && children(open)}
      {!connected && section !== 'library' && <p className={unavailable} role="status">{labels.unavailable}</p>}
      {connected && agentVisited && (
        <div className={section === 'agent' ? 'flex min-h-0 flex-1' : 'hidden'} hidden={section !== 'agent'}>
          <Suspense fallback={loading}><AgentEditor connectionRevision={connectionRevision} /></Suspense>
        </div>
      )}
      {connected && section === 'files' && (
        <div className="flex min-h-0 min-w-0 flex-1">
          <aside aria-label={labels.files} className={`flex min-h-0 w-60 shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] [@container(max-width:720px)]:w-full ${current ? '[@container(max-width:720px)]:hidden' : ''}`}>
            <form className="flex items-center gap-1 p-2" onSubmit={(event) => { event.preventDefault(); void refresh(); }}>
              <input type="search" value={query} aria-label={labels.search} placeholder={labels.search}
                className="h-9 min-w-0 flex-1 rounded-lg bg-[var(--dcc-card)] px-2 text-xs"
                onChange={(event) => {
                  search.current?.abort();
                  setSearching(false);
                  setQuery(event.currentTarget.value);
                  setRefreshed(undefined);
                }} />
              {local && <>
                <button type="submit" className={tool} aria-label={labels.refresh} title={labels.refresh} disabled={searching}><RefreshCw size={15} /></button>
                <button type="button" className={tool} aria-label={labels.importFile} title={labels.importFile} onClick={() => input.current?.click()}><FileUp size={16} /></button>
                <input type="file" multiple hidden ref={input} onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? [], (file): ResourceFile => ({
                    key: 'import-' + ++serial.current, name: file.name, detail: labels.importFile, source: { kind: 'import', file },
                  }));
                  event.currentTarget.value = '';
                  if (!files.length) return;
                  setImports((before) => [...files, ...before]);
                  setQuery('');
                  choose(files[0].key);
                }} />
              </>}
            </form>
            {failed && <p role="alert" className="p-3 text-xs">{labels.readFailed}</p>}
            <div className="dcc-scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {visible.length === 0 && <p className="p-2 text-xs text-[var(--dcc-secondary)]">{labels.noFiles}</p>}
              {visible.map((file) => (
                <button key={file.key} type="button" title={file.detail} aria-current={selected === file.key ? 'true' : undefined}
                  onClick={() => choose(file.key)}
                  className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left text-xs ${selected === file.key ? 'bg-[var(--dcc-active)]' : 'hover:bg-[var(--dcc-hover)]'}`}>
                  {/\.(pptx|potx)$/i.test(file.name) ? <Presentation size={16} className="shrink-0" /> : <File size={16} className="shrink-0" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{file.name}</span>
                    <span className="block truncate text-[var(--dcc-secondary)]">{file.detail}</span>
                  </span>
                  {dirtyFiles.has(file.key) && <span className="shrink-0 text-[var(--dcc-secondary)]">{labels.draft}</span>}
                </button>
              ))}
            </div>
          </aside>
          {current ? (
            <ResourcePreview key={selected} entry={current} onBack={() => setSelected('')} connectionRevision={connectionRevision}
              draft={drafts.current.get(selected)} onDraftChange={remember} />
          ) : <p className={unavailable + ' [@container(max-width:720px)]:hidden'}>{labels.selectFile}</p>}
        </div>
      )}
    </div>
  );
}

function ResourcePreview({ entry, connectionRevision, onBack, draft, onDraftChange }: {
  entry: ResourceFile;
  connectionRevision: number;
  onBack: () => void;
  draft?: PresentationDraft;
  onDraftChange: (draft: PresentationDraft) => void;
}) {
  const labels = useResourceLabels();
  const [file, setFile] = useState<LoadedWorkspaceFile>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const request = useRef<AbortController>(null);
  const preview = useRef<HTMLElement>(null);
  const source = entry.source;
  const link = source.kind === 'output' ? source.url : undefined;
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    preview.current?.focus({ preventScroll: true });
    let localUrl: string | null = null;
    setFile(undefined);
    setFailed(false);
    void loadResourceFile(entry, controller.signal).then((loaded) => {
      if (source.kind === 'import') localUrl = loaded.mediaUrl;
      if (controller.signal.aborted || cuemeshClient.getConnectionRevision() !== connectionRevision) {
        if (localUrl) URL.revokeObjectURL(localUrl);
        return;
      }
      setFile(loaded);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [entry.key, link, retry, connectionRevision]);

  async function download() {
    const signal = request.current?.signal;
    if (!file || downloading || !signal || signal.aborted || cuemeshClient.getConnectionRevision() !== connectionRevision) return;
    setDownloading(true);
    setFailed(false);
    try {
      await downloadOriginal(file, signal);
    } catch {
      if (!signal.aborted) setFailed(true);
    } finally {
      if (!signal.aborted) setDownloading(false);
    }
  }

  const loading = <div className={unavailable} role="status">{labels.loading}</div>;
  return (
    <section data-resource-preview ref={preview} tabIndex={-1} aria-label={entry.name} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-[var(--dcc-divider)] px-2 py-1">
        <button className={tool} type="button" aria-label={labels.back} title={labels.back} onClick={onBack}><ArrowLeft size={16} /></button>
        <span className="min-w-0 flex-1 truncate text-sm" title={entry.name}>{entry.name}</span>
        {file && <button className={tool} type="button" disabled={downloading} aria-label={labels.download} title={labels.download} onClick={() => void download()}><DownloadsIcon decorative size={16} /></button>}
      </header>
      {failed && <p role="alert" className="p-3 text-xs">{labels.readFailed}
        {!file && <button className={tool} type="button" onClick={() => setRetry(retry + 1)}>{labels.retry}</button>}
      </p>}
      {!file ? !failed && loading : (
        <Suspense fallback={loading}>
          {file.mediaKind === 'presentation' ? (
            <Player file={file} title={file.name} initialDraft={draft} onDraftChange={onDraftChange} />
          ) : file.mediaKind === 'image' || file.mediaKind === 'video' ? (
            <Media title={file.name} url={file.mediaUrl} mediaKind={file.mediaKind} videoLoop={false} />
          ) : file.mediaKind === 'html' ? (
            <Asset file={file} studioOrigin={cuemeshClient.getStudioBridgeUrl()} isolatedHtml onOpenFile={() => undefined} onAskAgentToGenerate={() => undefined} />
          ) : (
            <div className={unavailable}>
              <div className="space-y-2">
                <p>{labels.unsupported}</p>
                <button type="button" className={tool} disabled={downloading} onClick={() => void download()}><DownloadsIcon decorative size={15} />{labels.download}</button>
                {source.kind === 'workspace' && <button type="button" className={tool} onClick={() => {
                  const state = useWorkbenchStore.getState();
                  if (cuemeshClient.getConnectionRevision() !== connectionRevision || state.liveRosterRevision !== connectionRevision) return;
                  state.setRailView('home');
                  void state.openFileInRightPane(source.path, entry.name);
                }}>{labels.openFile}</button>}
              </div>
            </div>
          )}
        </Suspense>
      )}
    </section>
  );
}
