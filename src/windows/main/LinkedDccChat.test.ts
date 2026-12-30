import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { publishedCatalog } from '../../stores/modelCatalog.fixture';
import { ExternalSessionLiveView } from './ExternalSessionLiveView';
import { HybridComposer } from './HybridComposer';

vi.mock('../../components/chat/AutoSpaceContextPill', () => ({ AutoSpaceContextPill: () => null }));
vi.mock('../../lib/uiSounds', () => ({ playUiSound: vi.fn() }));

const initial = useWorkbenchStore.getState();
const external = useExternalSessionsStore.getState();
const language = i18n.language;
const session = {
  id: 'ext:codex:fixture', source: 'codex', external_id: 'fixture', title: 'External example',
  preview: '', project_dir: null, space_name: null, git_branch: null, updated_at: '2026-12-29T00:00:00Z',
  updated_epoch: 1, message_count: 1, file_path: '/fixtures/turn.jsonl', resume_command: 'example',
};
const query = '?workbench=personal&surface=auroraview&dcc=maya&dccPid=101&instanceId=a0000001-0000-4000-8000-000000000001';
let view: ReturnType<typeof create>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: new URL('http://127.0.0.1:7474/' + query),
    setTimeout, clearTimeout, setInterval, clearInterval, innerWidth: 480, innerHeight: 720,
    requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn(),
  }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected request')));
  useExternalSessionsStore.setState({
    sessions: [session], activeSession: session, detailLoaded: true,
    refreshSessions: vi.fn(), refreshActiveSession: vi.fn(),
  });
  useWorkbenchStore.setState({
    activeThreadId: 'work', activeAgentId: 'voxy-lead', modelCatalog: publishedCatalog(),
    composerText: 'Question', showToast: vi.fn(), sendPrompt: vi.fn(), steerActiveTurn: vi.fn(),
    threads: [{ id: 'work', cuemeshSessionId: 'work', title: 'Test', agentId: 'voxy-lead',
      turns: [], running: true, activeRunId: 'old', eventCursor: 0, updatedAt: '' }],
  });
});

afterEach(async () => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  useExternalSessionsStore.setState(external, true);
  await i18n.changeLanguage(language);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('linked DCC chat controls', () => {
  it.each(['en-US', 'zh-CN'])('keeps citations and outstanding failures visible in %s', async locale => {
    await i18n.changeLanguage(locale);
    useExternalSessionsStore.setState({ uncertainContinuationsBySession: {
      [session.id]: { idempotencyKey: 'fixture', mode: 'resume', targetBackend: 'codex',
        status: 'unresolved', error: 'Unconfirmed', createdAtIso: session.updated_at },
    } });
    act(() => { view = create(createElement(ExternalSessionLiveView)); });
    expect(view.root.findByProps({ 'data-testid': 'external-session-live-view' }).props['data-continue-mode']).toBe('read-only');
    expect(view.root.findByProps({ 'data-testid': 'external-cite-to-chat' }).props['aria-label'])
      .toBe(locale === 'zh-CN' ? '引用到主对话' : 'Cite in main chat');
    expect(view.root.findAllByProps({ 'data-testid': 'external-continue-uncertain' })).toHaveLength(1);
    for (const action of ['send', 'input', 'retry-idem']) {
      expect(view.root.findAllByProps({ 'data-testid': 'external-continue-' + action })).toHaveLength(0);
    }
    expect(JSON.stringify(view.toJSON())).toContain(locale === 'zh-CN' ? '只读' : 'read-only');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['en-US', 'zh-CN'])('routes a cited follow-up through the bound composer in %s', async locale => {
    await i18n.changeLanguage(locale);
    useExternalSessionsStore.setState({ activeSession: null, pendingExternalRefsByDraft: {
      work: [{ key: 'codex:fixture', requestId: 1, source: 'codex', iconId: 'Codex', externalId: 'fixture',
        title: 'Example', summary: 'Example', promptContext: 'Historic context', estimatedTokens: 4 }],
    } });
    act(() => { view = create(createElement(HybridComposer, { embedded: true })); });
    const followUp = view.root.find(node => node.type === 'button' && node.props.className?.includes('dcc-steer'));
    expect(followUp.props['aria-label']).toBe(locale === 'zh-CN'
      ? '排队发送。发送前会再次核对当前 DCC。'
      : 'Queue this message. The current DCC will be verified again before sending.');
    await act(async () => { followUp.props.onClick(); });
    const state = useWorkbenchStore.getState();
    expect(state.sendPrompt).toHaveBeenCalledOnce();
    expect(state.steerActiveTurn).not.toHaveBeenCalled();
    expect(state.composerText).toBe('Historic context\n\nQuestion');
  });

  it('keeps the detail open on a failed citation and lets the user retry only the digest', async () => {
    await i18n.changeLanguage('en-US');
    const request = vi.mocked(fetch);
    request.mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(Response.json({
        session, mode: 'digest', digest: {
          source: session.source, icon_id: 'Codex', external_id: session.external_id, title: session.title,
          summary: 'Summary', recent_turns: [], prompt_context: 'Citation', message_count: 1, estimated_tokens: 4,
        },
      }));
    act(() => { view = create(createElement(ExternalSessionLiveView)); });
    const cite = () => view.root.findByProps({ 'data-testid': 'external-cite-to-chat' }).props.onClick();
    await act(async () => { cite(); });
    expect(useExternalSessionsStore.getState().activeSession?.id).toBe(session.id);
    expect(useWorkbenchStore.getState().showToast).toHaveBeenCalledWith('Could not load the summary. Try citing it again.');
    await act(async () => { cite(); });
    expect(useExternalSessionsStore.getState().activeSession).toBeNull();
    expect(useExternalSessionsStore.getState().getExternalRefsForDraft('work')).toMatchObject([
      { promptContext: 'Citation', failed: false, loading: false },
    ]);
    expect(request.mock.calls.map(([url]) => String(url))).toEqual(
      Array(2).fill('http://127.0.0.1:7474/api/v1/external-sessions/codex/fixture/digest'),
    );
    expect(useWorkbenchStore.getState().sendPrompt).not.toHaveBeenCalled();
  });

  it('leaves ordinary web continuation available', async () => {
    window.location.search = '';
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    act(() => { view = create(createElement(ExternalSessionLiveView)); });
    const input = view.root.findByProps({ 'data-testid': 'external-continue-input' });
    expect(input).toBeTruthy();
    expect(view.root.findByProps({ 'data-testid': 'external-continue-send' })).toBeTruthy();

    act(() => { view.root.findByProps({ 'data-testid': 'external-inspector-toggle' }).props.onClick(); });
    await act(async () => { view.root.findByProps({ 'data-testid': 'external-copy-resume-cmd' }).props.onClick(); });
    expect(writeText).toHaveBeenCalledWith('example');

    act(() => { view.root.findByProps({ 'data-testid': 'external-space-pill' }).props.onClick(); });
    const editor = view.root.findByProps({ 'data-testid': 'external-space-editor' });
    const inputs = editor.findAllByType('input');
    act(() => {
      inputs[0].props.onChange({ target: { value: 'demo-space' } });
      inputs[1].props.onChange({ target: { value: '/fixtures/demo' } });
    });
    const editorButtons = editor.findAllByType('button');
    act(() => { editorButtons[editorButtons.length - 1].props.onClick(); });
    expect(view.root.findAllByProps({ 'data-testid': 'external-space-editor' })).toHaveLength(0);

    act(() => { view.root.findByProps({ 'data-testid': 'external-space-pill' }).props.onClick(); });
    await act(async () => {
      view.root.findByProps({ 'data-testid': 'external-space-editor' }).props.onSubmit({ preventDefault: vi.fn() });
    });

    act(() => {
      input.props.onChange({ target: { value: 'hello' } });
      input.props.onKeyDown({ key: 'a', shiftKey: false, preventDefault: vi.fn() });
    });
    const refreshBtn = view.root.findAllByType('button').find(b => String(b.props.title ?? '').startsWith('实时同步'));
    await act(async () => { refreshBtn?.props.onClick(); });

    const cite = view.root.findByProps({ 'data-testid': 'external-cite-to-chat' });
    await act(async () => { cite.props.onClick(); });
  });
});
