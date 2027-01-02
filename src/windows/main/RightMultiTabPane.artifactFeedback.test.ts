import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RightMultiTabPane } from './RightMultiTabPane';
import { MagpieArtifactSurface } from '../../components/artifacts/MagpieArtifactSurface';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { WorkbenchThread } from '../../types/workbench';

vi.mock('react-i18next', async load => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../components/artifacts/MagpieArtifactSurface', () => ({
  MagpieArtifactSurface: () => h('div', { 'data-testid': 'artifact-feedback-surface' }),
}));

const initial = useWorkbenchStore.getState();
const thread = (id: string): WorkbenchThread => ({
  id, agentId: 'lead', cuemeshSessionId: 'session-' + id,
  title: id, turns: [], running: false, eventCursor: 0, updatedAt: '',
});
const a = thread('a');
const b = thread('b');
const tab = { id: 'artifact-tab', kind: 'artifact' as const, artifactId: 'artifact-a',
  title: 'Review A', fav: '', favBg: '' };
let view: ReactTestRenderer;
const send = vi.fn();
const receive = () => {
  const props = view.root.findByType(MagpieArtifactSurface).props;
  // The baseline invokes its callback directly; the scoped version captures the recipient first.
  return props.captureFeedbackRecipient ? props.captureFeedbackRecipient() : props.onSendFeedbackToAgent;
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useWorkbenchStore.setState({
    threads: [a, b], activeThreadId: a.id, rightPaneCollapsed: false,
    rightTabs: [tab], activeRightTabId: tab.id, composerText: 'Existing input',
    composerRevision: { a: 1, b: 1 }, draftsByThreadId: { a: 'Existing input', b: 'B draft' },
    showToast: vi.fn(), sendPrompt: send,
  });
  await act(async () => { view = create(h(RightMultiTabPane, {})); });
});
afterEach(() => {
  act(() => view.unmount());
  useWorkbenchStore.setState(initial, true);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('right workspace artifact feedback recipient', () => {
  it('preserves existing same-conversation input and never sends automatically', () => {
    const deliver = receive();
    act(() => deliver('Review feedback'));
    expect(useWorkbenchStore.getState().composerText).toBe('Existing input\n\nReview feedback');
    expect(send).not.toHaveBeenCalled();
  });

  it('does not route a delayed A receipt into active conversation B', () => {
    const deliver = receive();
    act(() => useWorkbenchStore.setState({ activeThreadId: b.id, composerText: 'B draft' }));
    act(() => deliver('Review feedback'));
    expect(useWorkbenchStore.getState().composerText).toBe('B draft');
    expect(useWorkbenchStore.getState().draftsByThreadId.b).toBe('B draft');
    expect(send).not.toHaveBeenCalled();
  });

  it('does not overwrite a newer draft in the originating conversation', () => {
    const deliver = receive();
    act(() => useWorkbenchStore.getState().setComposerText('Newer input'));
    act(() => deliver('Review feedback'));
    expect(useWorkbenchStore.getState().composerText).toBe('Newer input');
    expect(send).not.toHaveBeenCalled();
  });
});
