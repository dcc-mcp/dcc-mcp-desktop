import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { cuemeshClient } from '../../api/cuemeshClient';
import type { SessionPolicy } from '../../api/sessionPolicy';
import { engineOwner, ownerKey } from '../../stores/engineSelection';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { sessionPolicyScope, useSessionPolicyStore } from '../../stores/sessionPolicy';
import { HybridComposer } from './HybridComposer';
import * as clipboard from '../../api/clipboardClient';

vi.mock('../../api/voiceClient', () => ({ startVoiceDictation: vi.fn() }));
vi.mock('../../lib/uiSounds', () => ({ playUiSound: vi.fn() }));
vi.mock('../../components/chat/AutoSpaceContextPill', () => ({ AutoSpaceContextPill: () => null }));
vi.mock('../../components/ModelProviderLogo', () => ({ ModelProviderLogo: () => null }));
vi.mock('../../components/ExternalSourceIcon', () => ({
  ExternalSourceIcon: () => null, externalSourceLabel: String, normalizeExternalSourceId: String,
}));

const initial = useWorkbenchStore.getState();
const makeThread = (id: string, isDraft: boolean, agentId = 'fixture') => ({
  id,
  agentId,
  cuemeshSessionId: id,
  title: id,
  isDraft,
  updatedAt: '',
  turns: [],
  running: false,
  eventCursor: -1,
});

let view: ReturnType<typeof create> | undefined;

function mountComposer(focus: ReturnType<typeof vi.fn>) {
  act(() => {
    view = create(createElement(HybridComposer), {
      createNodeMock: (el) => (el.type === 'textarea' ? { focus, style: {}, scrollHeight: 24 } : null),
    });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  // Intentionally omit setTimeout/clearTimeout on window to verify portable global timers are used.
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 1200,
    requestAnimationFrame: vi.fn(),
    cancelAnimationFrame: vi.fn(),
    location: { search: '', hostname: 'localhost', pathname: '/' },
  }));
  useWorkbenchStore.setState({
    activeAgentId: 'fixture',
    leadAgentId: 'fixture',
    activeThreadId: 'draft-a',
    threads: [makeThread('draft-a', true)],
    cuemeshAgents: [],
    composerText: '',
    composerVoiceMeta: null,
    composerFocusSeq: 0,
    composerFocusConsumedSeq: 0,
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('Muse draft composer focus', () => {
  it('never submits a candidate or the Return immediately following an IME commit', async () => {
    const sendPrompt = vi.fn();
    useWorkbenchStore.setState({ composerText: 'Character', sendPrompt });
    mountComposer(vi.fn());
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    const key = (timeStamp: number, composing = false) => ({
      key: 'Enter', nativeEvent: { key: 'Enter', timeStamp, isComposing: composing },
      preventDefault: vi.fn(), stopPropagation: vi.fn(),
    });
    const commit = key(110);
    act(() => {
      input.onCompositionStart();
      input.onKeyDown(key(90, true));
      input.onKeyDown(key(99));
      input.onCompositionEnd({ timeStamp: 100 });
      input.onKeyDown(commit);
      input.onKeyUp();
    });
    expect(commit.preventDefault).toHaveBeenCalledOnce();
    expect(sendPrompt).not.toHaveBeenCalled();
    await act(async () => input.onKeyDown(key(200)));
    expect(sendPrompt).toHaveBeenCalledOnce();
  });

  it('keeps both same-name screenshots from one paste and never reads the duplicate item list', () => {
    const attachNativeFileList = vi.fn();
    useWorkbenchStore.setState({ attachNativeFileList });
    mountComposer(vi.fn());
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    const files = [new File(['a'], 'screen.png'), new File(['b'], 'screen.png')];
    const preventDefault = vi.fn();
    act(() => input.onPaste({ preventDefault, clipboardData: { files, getData: () => '',
      items: files.map(file => ({ kind: 'file', getAsFile: () => file })) } }));
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(attachNativeFileList).toHaveBeenCalledExactlyOnceWith(files);
  });

  it('disables sending during a read and exposes retry and removal by attachment identity', () => {
    const retryPendingFile = vi.fn(), removePendingFile = vi.fn();
    const file = { id: 'source', name: 'scene.py', path: '', relativePath: '', ext: '.py', sizeBytes: 8,
      language: 'py', readState: 'failed' as const };
    useWorkbenchStore.setState({ pendingFiles: [file], retryPendingFile, removePendingFile, composerText: 'Describe' });
    mountComposer(vi.fn());
    const send = () => view!.root.findByProps({ 'data-dcc-slot': 'send' });
    expect(send().props.disabled).toBe(true);
    const card = view!.root.findByProps({ 'data-attachment-state': 'failed' });
    const [retry, remove] = card.findAllByType('button');
    act(() => retry.props.onClick());
    act(() => remove.props.onClick());
    expect(retryPendingFile).toHaveBeenCalledWith(file.id);
    expect(removePendingFile).toHaveBeenCalledWith(file.id);
    act(() => useWorkbenchStore.setState({ pendingFiles: [{ ...file, readState: undefined }] }));
    expect(send().props.disabled).toBe(false);
  });

  it('keeps attachment-only queue and upload actions available without a text-only steer', async () => {
    const sendPrompt = vi.fn(), enqueueComposerPrompt = vi.fn(), steerActiveTurn = vi.fn();
    const images = ['a', 'b'].map(id => ({ id, name: 'same.png', mimeType: 'image/png', kind: 'upload' as const,
      base64Data: 'iVBORw0KGgo=', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }));
    useWorkbenchStore.setState({
      sendPrompt, enqueueComposerPrompt, steerActiveTurn, pendingImages: images,
      activeThreadId: 'live', threads: [{ ...makeThread('live', false), running: true }],
    });
    mountComposer(vi.fn());
    expect(view!.root.findAllByProps({ 'data-attachment-state': 'ready' })).toHaveLength(2);
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    const enter = (modifiers: object) => ({ key: 'Enter', ...modifiers, preventDefault: vi.fn(), stopPropagation: vi.fn(),
      nativeEvent: { key: 'Enter', ...modifiers, timeStamp: 500 } });
    act(() => input.onKeyDown(enter({ altKey: true })));
    expect(enqueueComposerPrompt).toHaveBeenCalledOnce();
    await act(async () => input.onKeyDown(enter({ ctrlKey: true })));
    expect(steerActiveTurn).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledOnce();
    act(() => useWorkbenchStore.setState({ pendingImages: [{ ...images[0], uploadState: 'uploading' }] }));
    expect(view!.root.findAllByProps({ 'data-dcc-slot': 'send' })).toHaveLength(0);
  });

  it('never attaches a delayed native paste to a different draft and handles item-only pastes', async () => {
    const attachNativeFileList = vi.fn(), attachNativeFilePaths = vi.fn();
    useWorkbenchStore.setState({ attachNativeFileList, attachNativeFilePaths });
    mountComposer(vi.fn());
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    const file = new File(['text'], 'local.txt');
    const paste = (items: object[], text = '', types: string[] = []) => input.onPaste({
      nativeEvent: { isTrusted: true },
      preventDefault: vi.fn(), clipboardData: { files: [], items, types, getData: () => text },
    });
    act(() => paste([{ kind: 'file', getAsFile: () => file }], 'caption'));
    expect(attachNativeFileList).toHaveBeenCalledExactlyOnceWith([file]);
    expect(useWorkbenchStore.getState().composerText).toBe('caption');
    const result = { files: [{ name: 'clip.wav', path: 'clip.wav', sizeBytes: 6 }], rejected: [] };
    const read = vi.spyOn(clipboard, 'readNativeClipboardFiles').mockResolvedValue(result);
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    await act(async () => { paste([], 'C:/private/clip.wav', ['Files']); });
    expect(useWorkbenchStore.getState().composerText).toBe('caption');
    expect(attachNativeFilePaths).toHaveBeenCalledExactlyOnceWith(result.files);
    await act(async () => {
      paste([], 'stale', ['Files']);
      useWorkbenchStore.setState({ activeThreadId: 'other', composerText: 'new draft' });
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(attachNativeFilePaths).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().composerText).toBe('new draft');
  });

  it('does not paste rejected native paths into chat as plain text', async () => {
    const showToast = vi.fn();
    useWorkbenchStore.setState({ showToast });
    mountComposer(vi.fn());
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    vi.spyOn(clipboard, 'readNativeClipboardFiles').mockResolvedValue({ files: [], rejected: ['Access denied'] });
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    await act(async () => input.onPaste({
      nativeEvent: { isTrusted: true }, preventDefault: vi.fn(), clipboardData: {
        files: [], items: [], types: ['Files'], getData: () => 'C:/private/secret.exe',
      },
    }));
    expect(useWorkbenchStore.getState().composerText).toBe('');
    expect(showToast).toHaveBeenCalledOnce();
    expect(JSON.stringify(showToast.mock.calls)).not.toContain('private');
  });

  it('leaves ordinary text paste to the browser even in the linked WebView', () => {
    const attachNativeFilePaths = vi.fn();
    const read = vi.spyOn(clipboard, 'readNativeClipboardFiles');
    useWorkbenchStore.setState({ attachNativeFilePaths, composerText: '' });
    mountComposer(vi.fn());
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    const preventDefault = vi.fn();
    act(() => input.onPaste({
      preventDefault, clipboardData: {
        files: [], items: [], types: ['text/plain'], getData: () => '普通文本',
      },
    }));
    expect(preventDefault).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(attachNativeFilePaths).not.toHaveBeenCalled();
  });

  it('uses the native fallback only when Windows declares file clipboard data', async () => {
    const attachNativeFilePaths = vi.fn();
    const read = vi.spyOn(clipboard, 'readNativeClipboardFiles').mockResolvedValue({
      files: [{ name: 'notes.txt', path: 'C:/safe/notes.txt', sizeBytes: 5 }], rejected: [],
    });
    useWorkbenchStore.setState({ attachNativeFilePaths, composerText: '' });
    mountComposer(vi.fn());
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    const preventDefault = vi.fn();
    await act(async () => input.onPaste({
      nativeEvent: { isTrusted: true }, preventDefault, clipboardData: {
        files: [], items: [], types: ['Files'], getData: () => 'C:/safe/notes.txt',
      },
    }));
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(attachNativeFilePaths).toHaveBeenCalledExactlyOnceWith([
      { name: 'notes.txt', path: 'C:/safe/notes.txt', sizeBytes: 5 },
    ]);
  });

  it('imports paste-owned entries in the linked workbench without touching the system clipboard', async () => {
    const attachNativeFileList = vi.fn(), showToast = vi.fn();
    const native = vi.spyOn(clipboard, 'readNativeClipboardFiles');
    useWorkbenchStore.setState({ attachNativeFileList, showToast, composerText: 'Draft ' });
    mountComposer(vi.fn());
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    const shot = new File(['x'], 'shot.png'), note = new File(['y'], '剧本.txt');
    const preventDefault = vi.fn();
    await act(async () => input.onPaste({
      preventDefault, nativeEvent: { isTrusted: true }, clipboardData: {
        files: [], types: ['Files'], items: [
          { kind: 'file', getAsFile: () => null, getAsFileSystemHandle: async () =>
            ({ kind: 'file', getFile: async () => shot }) },
          { kind: 'file', getAsFile: () => note },
        ], getData: () => 'C:/private/shot.png\n说明',
      },
    }));
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(attachNativeFileList).toHaveBeenCalledExactlyOnceWith([shot, note]);
    expect(native).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().composerText).toBe('Draft 说明');
  });

  it('discards delayed files when a draft is replaced, including under the same thread id', async () => {
    const attachNativeFileList = vi.fn(), showToast = vi.fn();
    useWorkbenchStore.setState({ attachNativeFileList, showToast, composerText: 'Original' });
    mountComposer(vi.fn());
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    let finish!: (file: File) => void;
    act(() => input.onPaste({
      preventDefault: vi.fn(), clipboardData: {
        files: [], types: ['Files'], getData: () => 'old caption', items: [{
          kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => ({
            isFile: true, file(resolve: typeof finish) { finish = resolve; },
          }),
        }],
      },
    }));
    await act(async () => {
      const generation = useWorkbenchStore.getState().draftGeneration;
      useWorkbenchStore.setState({ draftGeneration: generation + 1, composerText: 'Replaced' });
      finish(new File(['x'], 'old.mov'));
    });
    expect(attachNativeFileList).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().composerText).toBe('Replaced');
  });

  it('never exposes a raw file path when only a Files marker is available', async () => {
    const native = vi.spyOn(clipboard, 'readNativeClipboardFiles');
    const showToast = vi.fn();
    useWorkbenchStore.setState({ showToast, composerText: 'Safe' });
    mountComposer(vi.fn());
    const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
    const preventDefault = vi.fn();
    const paste = (isTrusted: boolean) => input.onPaste({
      preventDefault, nativeEvent: { isTrusted }, clipboardData: {
        files: [], items: [], types: ['Files'], getData: () => 'C:/private/secret.txt',
      },
    });
    act(() => paste(true));
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    act(() => paste(false));
    expect(native).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(showToast).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(showToast.mock.calls)).not.toContain('secret');
    expect(useWorkbenchStore.getState().composerText).toBe('Safe');
  });

  it('shows the selected preview as pending only in the draft that owns the choice', () => {
    const draft = useWorkbenchStore.getState().threads[0];
    const owner = ownerKey(engineOwner(draft, draft.agentId, cuemeshClient.getConnectionRevision()));
    const model = { label: 'Pending model', value: 'pending-model' };
    useWorkbenchStore.setState({ pendingDestinationModel: { owner, model } });
    mountComposer(vi.fn());
    const trigger = () => view!.root.findByProps({ 'data-tour-anchor': 'model' });
    expect(trigger().props['aria-busy']).toBe(true);
    expect(trigger().findAllByProps({ children: model.label })).toHaveLength(1);
    expect(trigger().findAllByProps({ 'data-model-syncing': true }).length).toBeGreaterThan(0);
    act(() => useWorkbenchStore.setState({ activeThreadId: 'draft-b', threads: [draft, makeThread('draft-b', true)] }));
    expect(trigger().props['aria-busy']).toBe(false);
    expect(trigger().findAllByProps({ children: model.label })).toHaveLength(0);
  });

  it('keeps the last session model after a failed refresh instead of displaying the agent default', () => {
    useWorkbenchStore.setState({ modelCatalog: { ...initial.modelCatalog, currentModel: 'current',
      models: [{ value: 'current', label: 'Last session choice' }], unconfirmed: true, source: 'run_options' } });
    mountComposer(vi.fn());
    const trigger = view!.root.findByProps({ 'data-tour-anchor': 'model' });
    expect(trigger.props['aria-label']).toContain('Last session choice');
    expect(trigger.findAllByProps({ children: 'Last session choice' })).toHaveLength(1);
    expect(trigger.findAllByProps({ className: 'dcc-model-pending' })).toHaveLength(1);
    act(() => useWorkbenchStore.setState(s => ({ modelCatalog: { ...s.modelCatalog, currentModel: 'missing' } })));
    expect(trigger.props['aria-label']).not.toContain('Last session choice');
    expect(trigger.props['aria-label']).not.toContain('missing');
  });

  it('keeps the confirmed model visible while waiting for its own selection receipt', () => {
    const current = { ...initial.modelCatalog, currentModel: 'current', source: 'run_options' as const,
      models: [{ value: 'current', label: 'Current model' }, { value: 'next', label: 'New model' }] };
    useWorkbenchStore.setState({ modelCatalog: current, pendingModelWrite: 'fixture' });
    mountComposer(vi.fn());
    const trigger = () => view!.root.findByProps({ 'data-tour-anchor': 'model' });
    expect(trigger().props['aria-busy']).toBe(true);
    expect(trigger().findAllByProps({ children: 'Current model' })).toHaveLength(1);
    expect(trigger().findAllByProps({ 'data-model-syncing': true }).length).toBeGreaterThan(0);
    act(() => useWorkbenchStore.setState({ pendingModelWrite: null, modelCatalog: { ...current, currentModel: 'next' } }));
    expect(trigger().props['aria-busy']).toBe(false);
    expect(trigger().findAllByProps({ children: 'New model' })).toHaveLength(1);
    act(() => useWorkbenchStore.setState({ pendingModelWrite: 'other' }));
    expect(trigger().findAllByProps({ 'data-model-syncing': true })).toHaveLength(0);
  });

  it('keeps picker popovers unclipped in the leading row and send in the trailing row', () => {
    mountComposer(vi.fn());
    const box = view!.root.findByProps({ 'data-dcc-slot': 'composer' });
    const toolbar = box.findByProps({ 'data-dcc-slot': 'toolbar' });
    const group = (name: string) => toolbar.find(node =>
      node.type === 'div' && node.props.className?.split(' ').includes(name));
    const leading = group('dcc-composer-leading');
    const actions = group('dcc-composer-actions');
    expect(toolbar.children).toEqual([leading, actions]);
    expect(leading.findByProps({ 'data-tour-anchor': 'model' })).toBeDefined();
    expect(actions.findByProps({ 'data-dcc-slot': 'send' })).toBeDefined();
    expect(leading.props.className).toContain('overflow-visible');
    for (const node of [box, toolbar, leading, actions]) {
      expect(node.props.className).not.toMatch(/overflow-(?:hidden|clip)/);
    }
  });

  it('keeps the real editor, project context and send path when switching to Minimal', async () => {
    vi.setSystemTime(new Date(2026, 11, 24));
    const focus = vi.fn();
    const sendPrompt = vi.fn(async () => {});
    useWorkbenchStore.setState({ sendPrompt, workspaceMode: 'muse', draftProjectDir: 'sample-project' });
    mountComposer(focus);
    await act(async () => { vi.runOnlyPendingTimers(); });
    const box = view!.root.findByProps({ 'data-dcc-slot': 'composer' });
    const editor = box.findByType('textarea');
    const row = () => view!.root.findAllByProps({ 'data-testid': 'project-context-row' });
    expect(box.parent!.props['data-context']).toBe(true);
    expect(row()).toHaveLength(1);
    const snow = () => view!.root.findAllByProps({ className: 'dcc-composer-snow' });
    expect(snow()).toHaveLength(1);
    act(() => { view!.update(createElement(HybridComposer, { home: true })); });
    expect(snow()).toHaveLength(0);
    act(() => { editor.props.onChange({ target: { value: 'Check this model' } }); });
    act(() => { view!.update(createElement(HybridComposer, { home: true, minimal: true })); });
    expect(view!.root.findByProps({ 'data-dcc-slot': 'composer' })).toBe(box);
    expect(box.parent!.props.className).not.toContain('dcc-composer-stack');
    expect(box.parent!.props['data-context']).toBeUndefined();
    expect(row()).toHaveLength(0);
    expect(view!.root.findByType('textarea')).toBe(editor);
    expect(editor.props.value).toBe('Check this model');
    expect(useWorkbenchStore.getState().draftProjectDir).toBe('sample-project');
    expect(focus).toHaveBeenCalledTimes(1);
    expect(sendPrompt).not.toHaveBeenCalled();
    const send = view!.root.findByProps({ 'data-dcc-slot': 'send' });
    expect(send.props.disabled).toBe(false);
    await act(async () => { send.props.onClick(); });
    expect(sendPrompt).toHaveBeenCalledOnce();
    act(() => {
      useWorkbenchStore.setState({ composerText: '', threads: [{ ...makeThread('draft-a', false), running: true }] });
      view!.update(createElement(HybridComposer, { minimal: true }));
    });
    expect(view!.root.findByType('textarea')).toBe(editor);
    expect(view!.root.findAllByProps({ 'data-dcc-slot': 'stop' })).toHaveLength(1);
    act(() => { view!.update(createElement(HybridComposer)); });
    expect(snow()).toHaveLength(0);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('focuses the composer textarea when a draft becomes active and when New Chat reuses it', async () => {
    const focus = vi.fn();
    mountComposer(focus);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });

    const beforeSeq = useWorkbenchStore.getState().composerFocusSeq;
    let reusedId: string | null = null;
    await act(async () => {
      reusedId = await useWorkbenchStore.getState().createNewThread('fixture');
    });

    expect(reusedId).toBe('draft-a');
    expect(useWorkbenchStore.getState().composerFocusSeq).toBe(beforeSeq + 1);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(2);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  });

  it('skips focusing when the active thread is not a draft', async () => {
    useWorkbenchStore.setState({
      activeThreadId: 'saved-a',
      threads: [makeThread('saved-a', false)],
    });
    const focus = vi.fn();
    mountComposer(focus);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();
  });

  it('skips focusing when chat is unsupported for the active agent', async () => {
    useWorkbenchStore.setState({
      cuemeshAgents: [{
        id: 'fixture',
        name: 'Fixture Agent',
        provider: 'fixture',
        can_chat: false,
      } as (typeof initial.cuemeshAgents)[number]],
    });
    const focus = vi.fn();
    mountComposer(focus);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();
  });

  it('clears the pending focus timer on unmount and on thread switch', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const setSpy = vi.spyOn(globalThis, 'setTimeout');
    const focus = vi.fn();
    useWorkbenchStore.setState({
      activeThreadId: 'draft-a',
      threads: [makeThread('draft-a', true), makeThread('saved-b', false)],
    });
    mountComposer(focus);
    const firstFocusTimers = setSpy.mock.calls
      .map((call, idx) => ({ delay: call[1], id: setSpy.mock.results[idx]?.value }))
      .filter((entry) => entry.delay === 0);
    expect(firstFocusTimers.length).toBe(1);

    // Switching to a non-draft before the timer fires must cancel the stale timer.
    act(() => {
      useWorkbenchStore.setState({ activeThreadId: 'saved-b' });
    });
    expect(clearSpy).toHaveBeenCalledWith(firstFocusTimers[0].id);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();

    // Switching back to a draft schedules a fresh timer; unmounting must cancel it.
    const priorCallCount = setSpy.mock.calls.length;
    act(() => {
      useWorkbenchStore.setState({ activeThreadId: 'draft-a' });
    });
    const nextFocusTimers = setSpy.mock.calls
      .slice(priorCallCount)
      .map((call, idx) => ({ delay: call[1], id: setSpy.mock.results[priorCallCount + idx]?.value }))
      .filter((entry) => entry.delay === 0);
    expect(nextFocusTimers.length).toBe(1);
    act(() => { view?.unmount(); });
    view = undefined;
    expect(clearSpy).toHaveBeenCalledWith(nextFocusTimers[0].id);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();
  });

  it('does not throw or focus if the textarea ref is unavailable when the timer runs', async () => {
    const setSpy = vi.spyOn(globalThis, 'setTimeout');
    act(() => {
      view = create(createElement(HybridComposer), {
        createNodeMock: () => null,
      });
    });

    const zeroDelayTimers = setSpy.mock.calls.filter((call) => call[1] === 0);
    expect(zeroDelayTimers.length).toBe(1);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(useWorkbenchStore.getState().composerFocusSeq).toBe(0);
  });

  it('focuses a real selected session when composerFocusSeq increments and exposes session attributes', async () => {
    useWorkbenchStore.setState({
      activeThreadId: 'ses_verified_42',
      threads: [makeThread('ses_verified_42', false)],
      composerFocusSeq: 0,
      composerFocusConsumedSeq: 0,
    });
    const focus = vi.fn();
    mountComposer(focus);

    const textarea = view!.root.findByProps({ 'data-testid': 'composer-input' });
    expect(textarea.props['data-session-id']).toBe('ses_verified_42');
    expect(textarea.props['data-session-draft']).toBe('false');

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();

    act(() => {
      useWorkbenchStore.setState((s) => ({ composerFocusSeq: s.composerFocusSeq + 1 }));
    });
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  });

  it('focuses a non-draft session when composerFocusSeq increments before mount, without re-focusing on unrelated remounts', async () => {
    useWorkbenchStore.setState({
      activeThreadId: 'ses_from_other_view',
      threads: [makeThread('ses_from_other_view', false)],
      composerFocusSeq: 1,
      composerFocusConsumedSeq: 0,
    });
    const focus = vi.fn();
    mountComposer(focus);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(useWorkbenchStore.getState().composerFocusConsumedSeq).toBe(1);

    // Unmount and remount without a new focus request (e.g. Settings -> Home).
    act(() => { view?.unmount(); });
    view = undefined;
    mountComposer(focus);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);

    // Unmount, bump focus seq while unmounted, then remount (e.g. clicking history row from Settings).
    act(() => { view?.unmount(); });
    view = undefined;
    act(() => {
      useWorkbenchStore.setState((s) => ({ composerFocusSeq: s.composerFocusSeq + 1 }));
    });
    mountComposer(focus);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(2);
    expect(useWorkbenchStore.getState().composerFocusConsumedSeq).toBe(2);
  });

  it('does not consume a pending focus request if unmounted before the focus timer runs', async () => {
    useWorkbenchStore.setState({
      activeThreadId: 'ses_strict_mode',
      threads: [makeThread('ses_strict_mode', false)],
      composerFocusSeq: 1,
      composerFocusConsumedSeq: 0,
    });
    const focus = vi.fn();
    mountComposer(focus);
    // Simulate StrictMode cleanup / unmount before timer fires.
    act(() => { view?.unmount(); });
    view = undefined;
    expect(useWorkbenchStore.getState().composerFocusConsumedSeq).toBe(0);

    mountComposer(focus);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(useWorkbenchStore.getState().composerFocusConsumedSeq).toBe(1);
  });
});

it('clears the landing spot for queued controls while preserving the draft and input', () => {
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    querySelector: () => null, getElementById: () => null,
  }));
  useWorkbenchStore.setState({ composerText: 'keep me', queuedPrompts: [] });
  act(() => { view = create(createElement(HybridComposer, { home: true })); });
  const input = view!.root.findByProps({ 'data-testid': 'composer-input' });
  const mascot = () => view!.root.findAllByProps({ 'data-testid': 'composer-buddy' });
  expect(mascot()).toHaveLength(1);
  const queued = { id: 'test', threadId: 'draft-a', text: 'first', createdAt: '10:01' };
  act(() => useWorkbenchStore.setState({ queuedPrompts: [queued] }));
  expect(mascot()).toHaveLength(0);
  expect(view!.root.findAllByProps({ title: '编辑排队消息' })).toHaveLength(1);
  expect(view!.root.findAllByProps({ title: '删除排队消息' })).toHaveLength(1);
  act(() => {
    view!.root.findByProps({ title: '编辑排队消息' }).props.onClick();
    view!.root.findByProps({ title: '删除排队消息' }).props.onClick();
  });
  act(() => {
    useWorkbenchStore.setState({ queuedPrompts: [{ ...queued, threadId: 'other' }], composerText: 'keep me' });
  });
  expect(mascot()).toHaveLength(1);
  expect(view!.root.findByProps({ 'data-testid': 'composer-input' })).toBe(input);
  expect(useWorkbenchStore.getState().composerText).toBe('keep me');
  const toggle = view!.root.findAllByProps({ 'data-testid': 'unified-execution-mode-toggle' });
  if (toggle.length) act(() => { toggle[0].props.onClick(); });
});

it('keeps the home mascot out of the visible call retry card and restores it on dismissal', () => {
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    querySelector: () => null, getElementById: () => null,
  }));
  const original = useLiveCallStore.getState();
  try {
    act(() => useLiveCallStore.setState({ phase: 'idle', lastHangupSummary: null, mediaIssue: null }));
    act(() => { view = create(createElement(HybridComposer, { home: true })); });
    const mascot = () => view!.root.findAllByProps({ 'data-testid': 'composer-buddy' });
    expect(mascot()).toHaveLength(1);
    for (const phase of ['error', 'ended'] as const) {
      act(() => useLiveCallStore.setState({ phase, caption: 'Voice connection failed' }));
      expect(mascot()).toHaveLength(0);
      expect(view!.root.findByProps({ 'data-testid': 'live-call-bar' }).props['data-live-call-phase']).toBe(phase);
      expect(view!.root.findByProps({ 'data-testid': 'live-call-retry' })).toBeDefined();
    }
    act(() => useLiveCallStore.setState({ phase: 'idle' }));
    expect(mascot()).toHaveLength(1);
  } finally {
    act(() => useLiveCallStore.setState(original, true));
  }
});

it('invokes stop action while active turn is running and exposes dictation/popover controls', () => {
  const cancelActiveRun = vi.fn();
  useWorkbenchStore.setState({
    activeThreadId: 'running-1',
    threads: [{ ...makeThread('running-1', false), running: true }],
    cancelActiveRun,
    composerText: '',
  });
  mountComposer(vi.fn());
  const stop = view!.root.findByProps({ 'data-dcc-slot': 'stop' });
  act(() => { stop.props.onClick(); });
  expect(cancelActiveRun).toHaveBeenCalledOnce();
  const textarea = view!.root.findByProps({ 'data-testid': 'composer-input' });
  Object.assign(window, { setTimeout: globalThis.setTimeout.bind(globalThis) });
  act(() => {
    textarea.props.onFocus?.();
    textarea.props.onBlur?.();
  });
});

it('translates the verified read-only badge across inline text, title and aria-label without writing policy', async () => {
  const { default: i18n } = await import('../../i18n');
  const readOnlyValues = { sandbox: 'read-only', permission_mode: 'read-only', approval_policy: 'on-request' };
  const policy: SessionPolicy = {
    provider: 'codex-app-server' as const, account_id: 'profile', session_id: 'shot',
    sync_state: 'effective' as const, revision: 4, revoked: false, proven_callable: true, can_write: true,
    desired: null, configured: null, effective: readOnlyValues, execution_class: 'interactive_bounded' as const,
    last_source: 'native_readback' as const,
    capabilities: {
      provider: 'codex-app-server' as const, can_readback_native: true, can_apply_permission_mode: true,
      can_apply_approval_policy: true, can_apply_sandbox: true, can_apply_scoped_non_interactive: true,
      supported_permission_modes: ['read-only', 'workspace-write'],
      supported_permission_aliases: [], supported_approval_policies: ['on-request', 'never'],
      supported_scoped_non_interactive_sandboxes: ['read-only', 'workspace-write'],
      supported_sandboxes: ['read-only', 'workspace-write'],
    },
  };
  useWorkbenchStore.setState({
    activeThreadId: 'shot',
    threads: [{ ...makeThread('shot', false), agentId: 'fixture', cuemeshSessionId: 'shot' }],
    activeAgentId: 'fixture',
    leadAgentId: 'fixture',
  });
  vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue(policy);
  const update = vi.spyOn(cuemeshClient, 'updateSessionPolicy');
  useSessionPolicyStore.setState({
    state: { scope: sessionPolicyScope('shot', 'fixture'), status: 'ready', policy,
      choices: ['scoped-read', 'scoped', 'approval'], canSave: true, error: null },
  });

  const badges: Record<string, string> = {
    'en-US': 'Read only, may ask',
    'zh-CN': '只读，可能询问',
    'ja-JP': '読み取り専用・確認あり',
  };
  for (const locale of ['en-US', 'zh-CN', 'ja-JP']) {
    await i18n.changeLanguage(locale);
    act(() => { view = create(createElement(HybridComposer, { home: true })); });
    const button = view!.root.findByProps({ 'data-testid': 'unified-execution-mode-toggle' });
    const expected = badges[locale];
    const title = `${i18n.t('executionPolicy.title')} · ${expected}`;
    expect(button.props.title).toBe(title);
    expect(button.props['aria-label']).toBe(title);
    const inline = button.findAllByType('span')
      .find(node => node.props.className?.includes('dcc-toolbar-secondary-label'))
      ?.children.join('') ?? '';
    expect(inline).toBe(expected);
    expect(inline).not.toContain('executionPolicy.');
    expect(button.props['data-elevated']).toBeUndefined();
    act(() => { view?.unmount(); });
    view = undefined;
  }
  await i18n.changeLanguage('zh-CN');
  expect(update).not.toHaveBeenCalled();
});

it.each([
  ['workspace-write', 'never'],
  ['read-only', 'on-request'],
] as const)(
  'disables Send with loading feedback while an existing %s/%s session policy is loading, preserves draft, and never auto-replays on ready',
  async (sandbox, approval) => {
    const { default: i18n } = await import('../../i18n');
    const initialLocale = i18n.language;
    const sendPrompt = vi.fn().mockResolvedValue(undefined);
    const sessionId = `existing-${sandbox}`;
    const scope = sessionPolicyScope(sessionId, 'fixture')!;
    const completedTurns = [
      {
        id: 't1', runId: 'r1', agentId: 'fixture', userText: 'turn 1', replyMarkdown: 'ok 1',
        streaming: false, thoughtText: '', thoughtDurationSec: '0.1', steps: [], timestamp: '',
        fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], steeredNotes: [],
      },
      {
        id: 't2', runId: 'r2', agentId: 'fixture', userText: 'turn 2', replyMarkdown: 'ok 2',
        streaming: false, thoughtText: '', thoughtDurationSec: '0.1', steps: [], timestamp: '',
        fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], steeredNotes: [],
      },
    ];
    const readyPolicy: SessionPolicy = {
      provider: 'codex-app-server', account_id: 'profile', session_id: sessionId,
      sync_state: 'effective', revision: 3, revoked: false, proven_callable: true, can_write: true,
      desired: null, configured: null,
      effective: { sandbox, permission_mode: sandbox, approval_policy: approval },
      execution_class: approval === 'never' ? 'scoped_non_interactive' : 'interactive_bounded',
      last_source: 'native_readback',
      capabilities: {
        provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
        can_apply_approval_policy: true, can_apply_sandbox: true, can_apply_scoped_non_interactive: true,
        supported_permission_modes: ['read-only', 'workspace-write'],
        supported_permission_aliases: [], supported_approval_policies: ['on-request', 'never'],
        supported_scoped_non_interactive_sandboxes: ['read-only', 'workspace-write'],
        supported_sandboxes: ['read-only', 'workspace-write'],
      },
    };
    try {
      await i18n.changeLanguage('en-US');
      useWorkbenchStore.setState({
        activeThreadId: sessionId,
        activeAgentId: 'fixture',
        leadAgentId: 'fixture',
        threads: [{ ...makeThread(sessionId, false), turns: completedTurns }],
        composerText: 'Keep this draft while policy loads',
        sendPrompt,
      });
      useSessionPolicyStore.setState({
        state: { scope, status: 'loading', policy: null, choices: [], canSave: false, error: null },
        reviewRequest: null,
      });
      mountComposer(vi.fn());

      const sendBtn = () => view!.root.findByProps({ 'data-dcc-slot': 'send' });
      expect(sendBtn().props.disabled).toBe(true);
      expect(sendBtn().props['aria-busy']).toBe(true);
      expect(sendBtn().props['data-policy-loading']).toBe('true');
      expect(sendBtn().props.title).toBe(i18n.t('executionPolicy.status.loading'));

      // Pressing Enter during policy loading must not dispatch or drop the draft.
      const input = view!.root.findByProps({ 'data-testid': 'composer-input' }).props;
      await act(async () => {
        input.onKeyDown({
          key: 'Enter',
          nativeEvent: { key: 'Enter', timeStamp: 100, isComposing: false },
          preventDefault: vi.fn(),
          stopPropagation: vi.fn(),
        });
      });
      expect(sendPrompt).not.toHaveBeenCalled();
      expect(useWorkbenchStore.getState().composerText).toBe('Keep this draft while policy loads');
      expect(useWorkbenchStore.getState().threads[0].turns).toHaveLength(2);

      // Once policy settles to ready, Send becomes enabled without auto-replaying.
      act(() => {
        useSessionPolicyStore.setState({
          state: { scope, status: 'ready', policy: readyPolicy, choices: ['scoped-read', 'scoped'], canSave: true, error: null },
          reviewRequest: null,
        });
      });
      expect(sendBtn().props.disabled).toBe(false);
      expect(sendBtn().props['aria-busy']).toBeUndefined();
      expect(sendPrompt).not.toHaveBeenCalled();
      expect(useWorkbenchStore.getState().composerText).toBe('Keep this draft while policy loads');

      // Explicit click after ready submits once.
      await act(async () => {
        sendBtn().props.onClick();
      });
      expect(sendPrompt).toHaveBeenCalledOnce();
    } finally {
      useSessionPolicyStore.getState().clear();
      await i18n.changeLanguage(initialLocale);
    }
  },
);
