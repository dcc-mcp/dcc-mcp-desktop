import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../api/artifactsClient';
import type { ArtifactViewerComment, GatewayReviewManifest, MagpieArtifactSummary } from '../../types/artifacts';
import { MagpieArtifactSurface } from './MagpieArtifactSurface';
import { RightMultiTabPane } from '../../windows/main/RightMultiTabPane';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

vi.mock('react-i18next', async load => ({ ...await load<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../lib/useFirstUseLessons', () => ({ useMountedLesson: vi.fn() }));
vi.mock('../../platform/platformAdapter', async load => ({
  ...await load<typeof import('../../platform/platformAdapter')>(),
  resolveCueMeshOrigin: () => 'http://127.0.0.1:17475',
  detectPlatformCapabilities: () => ({ isMobileWeb: false, isAuroraDock: false }),
}));
vi.mock('../../api/artifactsClient', () => ({
  listMagpieArtifacts: vi.fn(), listMagpieArtifactVersions: vi.fn(),
  listArtifactComments: vi.fn(), listArtifactDataCollection: vi.fn(),
  listGatewayReviews: vi.fn(), readGatewayReview: vi.fn(),
  postArtifactComment: vi.fn(), postGatewayReviewComment: vi.fn(),
  publishMagpieArtifact: vi.fn(), subscribeArtifactWorkspaceEvents: vi.fn(() => () => {}),
}));

function artifact(id: string, version: number): MagpieArtifactSummary {
  return {
    id, version, head_version: version, title: 'Review ' + id,
    capabilities: {}, comment_count: 0, created_at: '', updated_at: '',
    path: '', version_path: '', url: '', version_url: '',
  };
}
function comment(id: string, target: string, body: string, version = 1): ArtifactViewerComment {
  return { id, target_kind: 'artifact', target_id: target, version, author: 'Reviewer',
    surface: 'desktop', body, status: 'open', created_at: '' };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const a = artifact('a', 1);
const b = artifact('b', 2);
const recipient = vi.fn();
let view: ReactTestRenderer | undefined;
const captureFeedbackRecipient = vi.fn(() => recipient);
async function mount(initialArtifactId?: string, initialGatewayReviewId?: string) {
  await act(async () => {
    view = create(h(MagpieArtifactSurface, { initialArtifactId, initialGatewayReviewId, captureFeedbackRecipient }));
  });
}
async function selectArtifact(id: string) {
  await act(async () => { view!.root.findAllByType('select')[0].props.onChange({ target: { value: id } }); });
}
const textInput = () => view!.root.findAllByType('input').find(input => input.props.type === 'text')!;
async function typeComment(value: string) {
  await act(async () => textInput().props.onChange({ target: { value } }));
}
async function optIn() {
  await act(async () => view!.root.findAllByType('input').find(input => input.props.type === 'checkbox')!
    .props.onChange({ target: { checked: true } }));
}
async function enter() {
  await act(async () => textInput().props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() }));
}
function displayed() { return JSON.stringify(view!.toJSON()); }
const toggleDb = async () => act(async () => {
  view!.root.findAllByType('button').find(button => button.findAllByType('span')
    .some(span => span.children.includes('DB')))!.props.onClick();
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  captureFeedbackRecipient.mockImplementation(() => recipient);
  vi.mocked(client.subscribeArtifactWorkspaceEvents).mockImplementation(() => () => {});
  vi.mocked(client.listMagpieArtifacts).mockResolvedValue([a, b]);
  vi.mocked(client.listMagpieArtifactVersions).mockImplementation(async id => id === 'a' ? [a] : [b]);
  vi.mocked(client.listArtifactComments).mockResolvedValue([]);
  vi.mocked(client.listArtifactDataCollection).mockResolvedValue([]);
  vi.mocked(client.listGatewayReviews).mockResolvedValue({ available: false, gateway_url: '', publications: [] });
});
afterEach(() => {
  if (view) act(() => view!.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

describe('Magpie artifact selection and review ownership #458', () => {
  it('keeps an explicit missing artifact unavailable instead of showing the first catalog entry', async () => {
    await mount('missing');
    expect(view!.root.findAllByType('iframe')).toHaveLength(0);
    expect(view!.root.findByProps({ 'data-testid': 'artifact-unavailable' })).toBeTruthy();
  });

  it('discards deferred versions, comments and documents from the previous artifact', async () => {
    const versions = deferred<MagpieArtifactSummary[]>();
    const comments = deferred<ArtifactViewerComment[]>();
    const documents = deferred<Array<{ id: string; data: unknown; updated_at: string }>>();
    vi.mocked(client.listMagpieArtifactVersions).mockImplementation(id => id === 'a' ? versions.promise : Promise.resolve([b]));
    vi.mocked(client.listArtifactComments).mockImplementation(id => id === 'a' ? comments.promise :
      Promise.resolve([comment('b-r', 'b', 'B receipt', 2)]));
    vi.mocked(client.listArtifactDataCollection).mockImplementation((id, collection) => id === 'a' && collection === 'rig' ?
      documents.promise : Promise.resolve(id === 'b' && collection === 'rig' ? [{ id: 'B doc', data: 2, updated_at: '' }] : []));
    await mount('a');
    await toggleDb();
    await selectArtifact('b');
    await act(async () => {
      versions.resolve([artifact('a', 99)]);
      comments.resolve([comment('a-r', 'a', 'A receipt')]);
      documents.resolve([{ id: 'A doc', data: 1, updated_at: '' }]);
    });
    expect(view!.root.findByType('iframe').props.title).toBe('Review b');
    expect(view!.root.findAllByType('select')[1].findAllByType('option').map(option => option.props.value)).toEqual([2]);
    expect(displayed()).toContain('B receipt');
    expect(displayed()).toContain('B doc');
    expect(displayed()).not.toContain('A receipt');
    expect(displayed()).not.toContain('A doc');
  });

  it('clears the previous artifact projection immediately while the new read is pending', async () => {
    const bComments = deferred<ArtifactViewerComment[]>();
    vi.mocked(client.listArtifactComments).mockImplementation(id => id === 'a'
      ? Promise.resolve([comment('a-r', 'a', 'Visible A receipt')]) : bComments.promise);
    vi.mocked(client.listArtifactDataCollection).mockImplementation(async (id, collection) =>
      id === 'a' && collection === 'rig' ? [{ id: 'Visible A doc', data: 1, updated_at: '' }] : []);
    await mount('a');
    await toggleDb();
    expect(displayed()).toContain('Visible A receipt');
    expect(displayed()).toContain('Visible A doc');
    await selectArtifact('b');
    expect(view!.root.findByType('iframe').props.title).toBe('Review b');
    expect(displayed()).not.toContain('Visible A receipt');
    expect(displayed()).not.toContain('Visible A doc');
    await act(async () => bComments.resolve([comment('b-r', 'b', 'Visible B receipt', 2)]));
    expect(displayed()).toContain('Visible B receipt');
  });

  it('does not let a closed drawer request overwrite the reopened drawer', async () => {
    const old = deferred<Array<{ id: string; data: unknown; updated_at: string }>>();
    let rigReads = 0;
    vi.mocked(client.listArtifactDataCollection).mockImplementation(async (_id, collection) =>
      collection === 'default' ? [] : ++rigReads === 1 ? old.promise :
        [{ id: 'Current drawer doc', data: 2, updated_at: '' }]);
    await mount('a');
    await toggleDb();
    await toggleDb();
    await toggleDb();
    await act(async () => old.resolve([{ id: 'Closed drawer doc', data: 1, updated_at: '' }]));
    expect(displayed()).toContain('Current drawer doc');
    expect(displayed()).not.toContain('Closed drawer doc');
  });

  it('rejects an obsolete gateway manifest and its comments after switching reviews', async () => {
    const reviewA = { id: 'review-a', version: 1, title: 'Gateway A', created_at: '' };
    const reviewB = { id: 'review-b', version: 2, title: 'Gateway B', created_at: '' };
    const old = deferred<GatewayReviewManifest>();
    vi.mocked(client.listGatewayReviews).mockResolvedValue({
      available: true, gateway_url: '', publications: [reviewA, reviewB],
    });
    vi.mocked(client.readGatewayReview).mockImplementation(id => id === 'review-a' ? old.promise :
      Promise.resolve({ ...reviewB, files: {}, comments: [
        { ...comment('b-g', 'review-b', 'Gateway B receipt', 2), target_kind: 'gateway_review' },
      ] }));
    await mount(undefined, 'review-a');
    await act(async () => view!.root.findAllByType('select')[0].props.onChange({ target: { value: 'review-b' } }));
    await act(async () => old.resolve({ ...reviewA, files: {}, comments: [
      { ...comment('a-g', 'review-a', 'Gateway A receipt'), target_kind: 'gateway_review' },
    ] }));
    expect(displayed()).toContain('Gateway B receipt');
    expect(displayed()).not.toContain('Gateway A receipt');
  });

  it('submits once, then leaves B comments and newer text intact when A resolves', async () => {
    const receipt = deferred<ArtifactViewerComment>();
    vi.mocked(client.postArtifactComment).mockReturnValue(receipt.promise);
    await mount('a');
    await typeComment('A note');
    await optIn();
    await enter();
    await enter();
    expect(client.postArtifactComment).toHaveBeenCalledExactlyOnceWith('a', {
      body: 'A note', version: 1, status: 'open', surface: 'desktop',
    });
    await selectArtifact('b');
    await typeComment('B unsent note');
    await act(async () => receipt.resolve(comment('a-r', 'a', 'A note')));
    expect(textInput().props.value).toBe('B unsent note');
    expect(displayed()).not.toContain('A note');
    expect(recipient).not.toHaveBeenCalled();
  });

  it('keeps an in-flight submission across actual workspace tab remounts and reads back its receipt', async () => {
    const initial = useWorkbenchStore.getState();
    const tabA = { id: 'tab-a', title: 'A', kind: 'artifact' as const, artifactId: 'a', fav: '', favBg: '' };
    const tabB = { id: 'tab-b', title: 'B', kind: 'artifact' as const, artifactId: 'b', fav: '', favBg: '' };
    const threadA = { id: 'a', agentId: 'lead', cuemeshSessionId: 'session-a',
      title: 'A', turns: [], running: false, eventCursor: 0, updatedAt: '' };
    const threadB = { ...threadA, id: 'b', cuemeshSessionId: 'session-b', title: 'B' };
    const receipt = deferred<ArtifactViewerComment>();
    const submission = comment('a-r', 'a', 'First A note');
    let committed = false;
    vi.mocked(client.postArtifactComment).mockReturnValue(receipt.promise);
    vi.mocked(client.listArtifactComments).mockImplementation(async id =>
      id === 'a' && committed ? [submission] : []);
    try {
      useWorkbenchStore.setState({
        threads: [threadA, threadB], activeThreadId: 'a', rightPaneCollapsed: false,
        rightTabs: [tabA, tabB], activeRightTabId: tabA.id,
        composerText: 'A draft', composerRevision: { a: 1, b: 1 },
      });
      await act(async () => { view = create(h(RightMultiTabPane, {})); });
      await typeComment('First A note');
      await optIn();
      await enter();
      await act(async () => useWorkbenchStore.setState({ activeRightTabId: tabB.id,
        activeThreadId: 'b', composerText: 'B draft' }));
      expect(view!.root.findByType('iframe').props.title).toBe('Review b');
      await act(async () => useWorkbenchStore.setState({ activeRightTabId: tabA.id }));
      expect(view!.root.findByType('iframe').props.title).toBe('Review a');
      await typeComment('New A draft');
      await enter();
      expect(client.postArtifactComment).toHaveBeenCalledOnce();
      committed = true;
      await act(async () => receipt.resolve(submission));
      expect(displayed()).toContain('First A note');
      expect(textInput().props.value).toBe('New A draft');
      expect(useWorkbenchStore.getState().composerText).toBe('B draft');
      vi.mocked(client.postArtifactComment).mockResolvedValue(comment('a-r2', 'a', 'New A draft'));
      await enter();
      expect(client.postArtifactComment).toHaveBeenCalledTimes(2);
      expect(textInput().props.value).toBe('');
      await act(async () => useWorkbenchStore.setState({ activeRightTabId: tabB.id }));
      expect(displayed()).not.toContain('First A note');
    } finally {
      if (view) act(() => view!.unmount());
      view = undefined;
      useWorkbenchStore.setState(initial, true);
    }
  });

  it('clears only the exact submitted draft and passes confirmed opt-in feedback to its captured recipient', async () => {
    const receipt = deferred<ArtifactViewerComment>();
    vi.mocked(client.postArtifactComment).mockReturnValue(receipt.promise);
    await mount('a');
    await typeComment('Exact note');
    await optIn();
    await enter();
    expect(captureFeedbackRecipient).toHaveBeenCalledOnce();
    await act(async () => receipt.resolve(comment('a-r', 'a', 'Exact note')));
    expect(textInput().props.value).toBe('');
    expect(recipient).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Exact note'));
  });

  it('does not clear the input or notify when a receipt targets another artifact', async () => {
    vi.mocked(client.postArtifactComment).mockResolvedValue(comment('wrong', 'b', 'Wrong receipt', 2));
    await mount('a');
    await typeComment('A note');
    await optIn();
    await enter();
    expect(textInput().props.value).toBe('A note');
    expect(displayed()).not.toContain('Wrong receipt');
    expect(recipient).not.toHaveBeenCalled();
  });

  it('renders the receipt for the same artifact and does not clear an edited draft', async () => {
    const receipt = deferred<ArtifactViewerComment>();
    vi.mocked(client.postArtifactComment).mockReturnValue(receipt.promise);
    await mount('a');
    await typeComment('A note');
    await enter();
    await typeComment('A newer note');
    await act(async () => receipt.resolve(comment('a-r', 'a', 'A note')));
    expect(displayed()).toContain('A note');
    expect(textInput().props.value).toBe('A newer note');
    expect(recipient).not.toHaveBeenCalled();
  });
});
