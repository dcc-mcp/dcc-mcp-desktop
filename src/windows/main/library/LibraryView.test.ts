import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { AgentDeliverableLibrary, type AgentDeliverableLibraryProps } from '@auroraview/agent-ui/deliverables';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { notifyLibraryChanged, type LibraryItem } from '../../../api/libraryIndex';
import { loopbackAwareFetch } from '../../../api/tauriLoopbackFetch';
import { ResourceSpace } from '../../../components/resources/ResourceSpace';
import i18n from '../../../i18n';
import * as platform from '../../../platform/platformAdapter';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type { WorkbenchThread } from '../../../types/workbench';
import { LibraryView } from '../LibraryView';

vi.mock('../../../api/tauriLoopbackFetch', () => ({ loopbackAwareFetch: vi.fn() }));
const base = 'http://127.0.0.1:17350';
const project = '/work/editorial';
const route = '/api/v1/library/items';
const previousEndpoint = cuemeshClient.getBaseUrl();
const previousStudio = cuemeshClient.getStudioBridgeUrl();
const original = useWorkbenchStore.getState();
const at = '2026-01-06T08:00:00Z';
const thread: WorkbenchThread = {
  id: 'desk', cuemeshSessionId: 's1', agentId: 'lead', title: 'Test',
  worktreePath: project, projectDir: '/work', eventCursor: 0, running: false, updatedAt: at,
  turns: [{
    id: 'turn', agentId: 'lead', timestamp: at, streaming: false, fileRefs: [], imageRefs: [],
    userText: 'Input', thoughtText: '', thoughtDurationSec: '', dccRefs: [], skillChips: [], steeredNotes: [], steps: [],
    replyMarkdown: '[Package](scene.zip)', replyPictures: [{ src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'final.png' }],
  }],
};
const item: LibraryItem = {
  id: 'receipt', account_id: 'owner', session_id: 's1', agent_id: 'lead', project,
  kind: 'code', title: 'Source', path: 'public/script.py', created_at: at, updated_at: at, source: 'output',
};
let view: ReturnType<typeof create>;
let items: LibraryItem[];
let revision: number;
let listing: (url: URL) => Response | Promise<Response>;
const transport = vi.mocked(loopbackAwareFetch);
const library = () => view.root.findByType(AgentDeliverableLibrary).props as AgentDeliverableLibraryProps;
const change = (field: string, value: string) => act(() => {
  view.root.findByProps({ 'aria-label': i18n.t('materials.' + field) }).props.onChange({ currentTarget: { value } });
});
const submit = () => act(async () => {
  view.root.findAllByType('form')[0].props.onSubmit({ preventDefault: vi.fn() });
});
const mount = () => act(async () => { view = create(createElement(LibraryView)); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: new URL(base), localStorage: { getItem: () => null }, requestAnimationFrame: (fn: () => void) => fn(),
  }));
  vi.spyOn(platform, 'resolveCueMeshOrigin').mockReturnValue(base);
  cuemeshClient.setEndpoint(base, 'fixture', base);
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  revision = cuemeshClient.getConnectionRevision();
  useWorkbenchStore.setState({
    activeThreadId: thread.id, threads: [thread], leadAgentId: 'lead', activeAgentId: 'lead',
    liveRosterRevision: revision, rightTabs: [], rightPaneCollapsed: true, railView: 'files',
    cuemeshOnline: true, bootstrapPhase: 'ready', showToast: vi.fn(),
  });
  items = [item];
  listing = () => Response.json({ items, count: items.length, has_more: false, next_offset: null, partial: true, truncated: true });
  transport.mockImplementation(async input => {
    const url = new URL(input);
    if (url.pathname === '/api/v1/accounts/me') return Response.json({ account_id: 'owner' });
    if (url.pathname === route) return listing(url);
    return new Response(null, { status: 403 });
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  useWorkbenchStore.setState(original, true);
  cuemeshClient.setEndpoint(previousEndpoint, '', previousStudio);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('LibraryView generated results', () => {
  it('filters all generated kinds, exposes both warnings and never streams a locator without revalidation', async () => {
    await mount();
    expect(library().items).toHaveLength(3);
    expect(view.root.findByType(ResourceSpace).props.items.map((entry: { id: string }) => entry.id)).not.toContain(item.id);
    const status = view.root.findAllByProps({ role: 'status' }).flatMap(node => node.children).join(' ');
    expect(status).toContain(i18n.t('materials.partial'));
    expect(status).toContain(i18n.t('materials.truncated'));
    const options = view.root.findAllByType('option').map(option => option.props.value);
    expect(options.filter((value: string) => value.startsWith('output:'))).toHaveLength(8);
    change('type', 'output:archive');
    expect(library().items.map(row => row.title)).toEqual(['scene.zip']);
    change('type', 'output:code');
    expect(library().items.map(row => row.title)).toEqual(['Source']);
    await act(async () => { library().onPreview!(library().items[0]); });
    expect(transport.mock.lastCall![0]).toBe(base + route + '/receipt?agent_id=lead');
    expect(useWorkbenchStore.getState().rightTabs).toEqual([]);
    expect(useWorkbenchStore.getState().showToast).toHaveBeenCalledWith(i18n.t('materials.previewUnavailable'));
    change('type', 'output:image');
    await act(async () => { library().onPreview!(library().items[0]); });
    expect(useWorkbenchStore.getState().rightTabs[0]).toMatchObject({ kind: 'media', mediaKind: 'image', title: 'final.png' });
  });

  it('searches only selected outputs, keeps unsafe terms local, and clears results on a roster change', async () => {
    const sessions = vi.spyOn(cuemeshClient, 'searchSessions').mockResolvedValue([]);
    await mount();
    change('project', project);
    change('type', 'output:code');
    change('search', 'script');
    await submit();
    const params = new URL(transport.mock.lastCall![0]).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ agent_id: 'lead', project, q: 'script', kind: 'code' });
    expect(sessions).not.toHaveBeenCalled();
    expect(library().items).toHaveLength(1);
    transport.mockClear();
    change('search', 'Bearer fake-value');
    await submit();
    expect(transport).not.toHaveBeenCalled();
    change('search', '');
    await act(async () => { useWorkbenchStore.setState({ threads: [{ ...thread, worktreePath: '/elsewhere', turns: [] }] }); });
    expect(library().items).toHaveLength(0);
    await act(async () => { useWorkbenchStore.setState({ cuemeshOnline: false }); });
    expect(library().items).toHaveLength(0);
  });

  it('coalesces successful registration notices for the current revision and roster only', async () => {
    vi.useFakeTimers();
    await mount();
    transport.mockClear();
    items = [{ ...item, title: 'Registered' }];
    notifyLibraryChanged(revision + 1, 's1');
    notifyLibraryChanged(revision, 'other');
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(transport).not.toHaveBeenCalled();
    notifyLibraryChanged(revision, 's1');
    notifyLibraryChanged(revision, 's1');
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(library().items.map(entry => entry.title)).toContain('Registered');
    notifyLibraryChanged(revision);
    act(() => { view.unmount(); });
    view = undefined;
    await vi.advanceTimersByTimeAsync(200);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('discards a late listing when the owner is replaced even on the same endpoint', async () => {
    let finish: (response: Response) => void;
    listing = () => new Promise(resolve => { finish = resolve; });
    await mount();
    expect(library().loading).toBe(true);
    listing = () => Response.json({
      items: [], count: 0, has_more: false, next_offset: null, partial: false, truncated: false,
    });
    await act(async () => { useWorkbenchStore.setState({ leadAgentId: 'new', threads: [] }); });
    await act(async () => { finish(Response.json({
      items: [{ ...item, source: 'artifact', kind: 'space', artifact_id: 'previous',
        session_id: undefined, agent_id: undefined }], count: 1, has_more: false, next_offset: null,
      partial: false, truncated: false,
    })); });
    expect(library().items).toEqual([]);
    expect(library().loading).toBe(false);
  });

  it('wires facet reset, refresh, origin jump, artifact preview, and create space actions', async () => {
    const showToast = vi.fn();
    useWorkbenchStore.setState({ showToast });
    await mount();
    change('type', 'output:code');
    expect(library().items).toHaveLength(1);
    act(() => { library().onFacetChange!('image'); });
    expect(library().activeFacet).toBe('image');
    const resourceSpace = view.root.findByType(ResourceSpace);
    await act(async () => { resourceSpace.props.onOpenArtifact(item); });
    await act(async () => { library().onJumpToTurn!(library().items[0]); });
    const callsBeforeRefresh = transport.mock.calls.length;
    await act(async () => { library().onRefresh!(); });
    expect(transport.mock.calls.length).toBeGreaterThan(callsBeforeRefresh);
    act(() => { library().onCreateSpace!(); });
    expect(useWorkbenchStore.getState().railView).toBe('home');
    change('type', 'sent');
    const rowButtons = view.root.findAllByType('button').filter(btn => btn.props.title === 'Input');
    if (rowButtons.length) await act(async () => { rowButtons[0].props.onClick(); });
  });

  it('shows truncated status without partial and offline status when disconnected', async () => {
    listing = () => Response.json({ items, count: items.length, has_more: true, next_offset: 1, partial: false, truncated: true });
    await mount();
    const statusText = () => view.root.findAllByProps({ role: 'status' }).flatMap(node => node.children).join(' ');
    expect(statusText()).toContain(i18n.t('materials.truncated'));
    await act(async () => { useWorkbenchStore.setState({ cuemeshOnline: false }); });
    expect(statusText()).toContain(i18n.t('materials.offline'));
  });

  it('shows standalone truncated status when partial is false', async () => {
    const statusText = () => view.root.findAllByProps({ role: 'status' }).flatMap(node => node.children).join(' ');
    transport.mockImplementation(async input => {
      const url = new URL(input);
      if (url.pathname === '/api/v1/accounts/me') return Response.json({ account_id: 'owner' });
      if (url.pathname === route) {
        return Response.json({ items, count: items.length, has_more: false, next_offset: null, partial: false, truncated: true });
      }
      return Response.json({ artifacts: [], items: [] });
    });
    await mount();
    expect(statusText()).toBe(i18n.t('materials.truncated'));
  });

  it('refreshes scene outliner from systemSlot and renders empty filtered rows', async () => {
    const refreshSceneOutliner = vi.fn();
    useWorkbenchStore.setState({ refreshSceneOutliner });
    listing = () => Response.json({ items: [], count: 0, has_more: false, next_offset: null, partial: false, truncated: false });
    await mount();
    act(() => { library().onFacetChange!('system'); });
    const refreshScene = view.root.findAllByType('button').find(btn => btn.children.includes('刷新场景'));
    expect(refreshScene).toBeTruthy();
    act(() => { refreshScene!.props.onClick(); });
    expect(refreshSceneOutliner).toHaveBeenCalled();
    change('type', 'link');
    expect(JSON.stringify(view.toJSON())).toContain(i18n.t('materials.empty'));
    change('search', 'nothing');
    await submit();
    expect(JSON.stringify(view.toJSON())).toContain(i18n.t('materials.searched'));
  });
});
