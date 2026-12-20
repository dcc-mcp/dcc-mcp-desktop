import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkItemsWorkspace } from '@auroraview/agent-ui/work-tracker';
import { CollaborationSidebar } from './CollaborationSidebar';
import '../../../i18n';
import { WorkTrackersAndInboxView } from '../WorkTrackersAndInboxView';

const controls = vi.hoisted(() => ({
  setRailView: vi.fn(), openSessionTab: vi.fn(), setCustomizeSection: vi.fn(), requestSettingsTab: vi.fn(),
  composerText: 'Existing notes', setComposerText:vi.fn(),
  showToast: vi.fn(), threads: [], cuemeshAgents: [], leadAgentId: 'lead',
}));
const client = vi.hoisted(() => ({
  requestJson: vi.fn(),
  listIssues: vi.fn(), listIssuePrs: vi.fn(), listWorkTrackers: vi.fn(),
  getNeedsYouInbox: vi.fn(), listTrackerItems: vi.fn(), createIssue: vi.fn(), getIssue: vi.fn(),
}));
vi.mock('../../../api/cuemeshNextClient', () => client);
vi.mock('../../../components/updater/QuietUpdateCorner', () => ({ QuietUpdateCorner: () => null }));
vi.mock('../../../components/ui/AnchoredPopover', () => ({
  AnchoredPopover: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? children : null,
}));
vi.mock('../../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: Object.assign((select?: (s: typeof controls) => unknown) => select ? select(controls) : controls,
    {getState:()=>controls}),
}));
vi.mock('../../../stores/useGuidanceStore', () => ({ useGuidanceStore: { getState: () => controls } }));


let view: ReturnType<typeof create>;
const item = {
  id: 'task-a', key: 'A', title: 'Set light', metadata: { project: 'Film' }, status_state: 'review',
  external_bindings: [], bound_sessions: [], linked_prs: [], linked_artifacts: [], comments: [],
};
const source = { id: 'studio', name: 'Studio', driver: 'multica', enabled: true };
const tracker = () => view.root.findByType(WorkItemsWorkspace).props;
const find = (id: string) => view.root.findAllByProps({ 'data-testid': id });
const click = (id: string) => act(() => view.root.findByProps({ 'data-testid': id }).props.onClick());
const scroll = { scrollTop: 0, scrollLeft: 0 };
async function mount(collaboration = true) {
  act(() => {
    view = create(createElement(WorkTrackersAndInboxView, { collaboration }), {
      createNodeMock: () => ({ focus: vi.fn(), querySelector: (query: string) => query === '.av-agent-wt-scroll' ? scroll : null,
        scrollTop: 0, getBoundingClientRect: () => ({ top:0, bottom:56, height:56 }) }),
    });
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  let data = '';
  vi.stubGlobal('localStorage', { getItem: () => data, setItem: (_: string, value: string) => { data = value; } });
  client.listIssues.mockResolvedValue({ items: [item], projects: [{ name: 'Film', count: 1 }], sources: [source] });
  client.listIssuePrs.mockResolvedValue({ items: [] });
  client.listWorkTrackers.mockResolvedValue({ trackers: [source] });
  client.listTrackerItems.mockResolvedValue({ items: [] });
  client.getNeedsYouInbox.mockResolvedValue({ items: [] });
  client.getIssue.mockResolvedValue({ issue: item });
});
afterEach(() => {
  act(() => view?.unmount());

  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetAllMocks();
});


it('routes the desktop sidebar through the shared tracker and returns without replacing a draft', async () => {
  await mount();
  expect(tracker().activeTab).toBe('board');
  expect(find('kanban-card-A')).toHaveLength(1);
  act(() => tracker().onProjectFilterChange('Film'));
  for (const tab of ['prs', 'list', 'needs_you', 'board']) {
    click('collaboration-tab-' + tab);
    expect(tracker()).toMatchObject({activeTab: tab, projectFilter: 'Film'});
  }
  click('collaboration-tab-projects');
  expect(tracker()).toMatchObject({activeTab: 'projects', projectFilter: 'all'});
  click('collaboration-tab-git');
  expect(controls.setRailView).toHaveBeenCalledWith('assay');
  click('collaboration-return');
  expect(controls.setRailView).toHaveBeenCalledWith('home');
  expect(controls.setComposerText).not.toHaveBeenCalled();
  act(() => tracker().onOpenSources());
  expect(controls.requestSettingsTab).toHaveBeenCalledWith('runtimes');
});

it('clears stale selections and scopes related records when changing sources', async () => {
  client.listIssues.mockResolvedValue({items: [item, {...item, id: 'task-b', key:'B',
    metadata: {project:'Feature'}, external_bindings: [{tracker_id:'studio', driver:'multica', external_id:'B'}]}],
    projects: [], sources:[source]});
  client.listIssuePrs.mockResolvedValue({items: [{id:'pr-a',issue_id:'task-a'}, {id:'pr-b',issue_id:'task-b'}]});
  await mount();
  act(() => tracker().onProjectFilterChange('Film'));
  expect(tracker().prs.map((pr: {id: string}) => pr.id)).toEqual(['pr-a']);
  act(() => view.root.findByType(CollaborationSidebar).props.onSource('studio'));
  expect(tracker()).toMatchObject({activeTab: 'board', projectFilter:'all', selectedItem:null});
  expect(tracker().items.map((entry: {key:string}) => entry.key)).toEqual(['B']);
  expect(tracker().prs.map((pr: {id: string}) => pr.id)).toEqual(['pr-b']);
  expect(tracker().projects).toEqual([{id:'Feature',name:'Feature',count:1}]);
});

it('keeps the current view in compact navigation and when restoring the project panel', async () => {
  await mount();
  click('collaboration-toggle-panel');
  expect(find('collaboration-panel')).toHaveLength(0);
  const trigger = () => view.root.findByProps({ 'aria-haspopup': 'dialog' });
  act(() => trigger().props.onClick());
  expect(trigger().props['aria-expanded']).toBe(true);
  click('collaboration-tab-list');
  expect(trigger().props['aria-expanded']).toBe(false);
  click('collaboration-toggle-panel');
  expect(find('collaboration-panel')).toHaveLength(1);
  expect(tracker().activeTab).toBe('list');
});

it('keeps embedded navigation and the existing default list', async () => {
  await mount(false);
  expect(find('collaboration-sidebar')).toHaveLength(0);
  expect(tracker().activeTab).toBe('list');
  expect(tracker().className).toBe('flex-1');
});

it('opens the chosen collaboration binding with its original parent, agent and role', async () => {
  const bindings = ['reviewer', 'worker'].map((role, i) => ({
    session_id: 'child-' + i, parent_session_id: 'parent-' + i, agent_id: 'agent-' + i,
    label: 'same label', state: 'active', relation: 'subagent', role,
  }));
  client.listIssues.mockResolvedValue({ items: [{ ...item, bound_sessions: bindings }] });
  await mount();
  const sessions = tracker().items[0].boundSessions;
  expect(sessions).toHaveLength(2);
  for (const i of [1, 0]) {
    act(() => tracker().onOpenSession(sessions[i]));
    expect(controls.openSessionTab).toHaveBeenLastCalledWith({
      sessionId: bindings[i].session_id, parentSessionId: bindings[i].parent_session_id,
      agentId: bindings[i].agent_id, role: bindings[i].role, label: 'same label',
    });
  }
  expect(controls.setComposerText).not.toHaveBeenCalled();
});
