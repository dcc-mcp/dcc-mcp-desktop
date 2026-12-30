import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { projectVideoUrl } from './linkedReplyTargets';
import { VideoReviewDialog } from './chat/VideoReviewDialog';
import i18n from '../i18n';
import { liveDccInstances } from '../lib/dccRunTarget';
import { linkedDcc, panelInstances } from '../platform/linkedDcc';
import { connectLinkedInput } from '../platform/linkedInput';
import { parsePersistedMessagesToTurns, useWorkbenchStore as store } from '../stores/useWorkbenchStore';
import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import { LinkedReplyLink, useLinkedReply } from './LinkedReplyLink';
import { RichMarkdown } from './RichMarkdown';

const initial = store.getState();
const language = i18n.language;
const id = 'a0000001-0000-4000-8000-000000000001';
const pid = 4172;
const agentId = 'lead';
const session = 'personal_lead';
const scene = 'D:/项目/shot 01/crate.ma';
const object = 'Assistant_Crate';
const actions = ['revealFile', 'selectObject'];
const identity = 'Maya 2022 · UUID **' + id + '** · PID：`4172`';
const code = (value: string) => '`' + value + '`';
const content = ['场景文件名：crate.ma', '完整路径：' + code(scene), '对象：' + code(object)].join('\n\n');
const legacy = vi.fn();
let tree: ReturnType<typeof create>;
let dispose: (() => void) | undefined;

function Reply({ turn, scoped }: { turn: ChatTurn; scoped: boolean }) {
  const linkedReply = useLinkedReply(turn, session);
  return createElement(RichMarkdown, {
    content: turn.replyMarkdown, streaming: turn.streaming, linkedReply: scoped ? linkedReply : undefined,
    onDccDeepLink: legacy, onOpenFile: legacy, onRunCommand: legacy,
  });
}

function render(markdown: string, patch: Partial<ChatTurn> = {}, scoped = true) {
  const [persisted] = parsePersistedMessagesToTurns([
    { id: 'prompt', role: 'user', run_id: 'run', session_id: session, content: 'Inspect',
      context: { kind: 'dcc', app: 'maya', origin_source: 'maya' } },
    { id: 'answer', role: 'assistant', run_id: 'run', session_id: session, content: markdown },
  ], agentId);
  const turn: ChatTurn = {
    ...persisted, dccRun: { refs: [], target: { kind: 'instance', binding: { app: 'maya', id, pid } } }, ...patch,
  };
  const thread: WorkbenchThread = {
    id: session, cuemeshSessionId: session, agentId, title: '', updatedAt: '', eventCursor: 0, running: false,
    turns: [turn],
  };
  act(() => {
    store.setState({ threads: [thread], activeThreadId: session });
    const element = createElement(Reply, { turn, scoped });
    if (tree) tree.update(element);
    else tree = create(element);
  });
}

const buttons = () => tree.root.findAllByType('button');
const titles = () => buttons().map(button => button.props.title);
const shown = () => JSON.stringify(tree.toJSON());

// Exercise the real input channel with a local EventTarget and a fake peer, never a real host.
function connect(links: string[] | null = actions, liveScene = scene) {
  const parent = { postMessage: vi.fn() };
  const child = Object.assign(new EventTarget(), {
    parent, top: parent, location: new URL('http://127.0.0.1:7474/?workbench=personal&surface=auroraview&dcc=maya&instanceId=' + id + '&dccPid=' + pid),
    setTimeout, clearTimeout, requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn(),
  });
  vi.stubGlobal('window', child);
  const panel = linkedDcc()!;
  const instances = liveDccInstances(panelInstances({ instances: [{
    id, app: 'maya', host_pid: pid, instance_type: 'gui', access_mode: 'allow', scene: liveScene,
  }] }, panel));
  const port = Object.assign(new EventTarget(), {
    postMessage: vi.fn(), close: vi.fn(), onmessage: null as ((event: unknown) => void) | null,
  });
  act(() => {
    store.setState({ instances, activeAgentId: agentId, cuemeshOnline: true,
      liveRosterRevision: cuemeshClient.getConnectionRevision(), bootstrapPhase: 'ready' });
    dispose = connectLinkedInput(panel);
    const capabilities = { folder: false, languages: [], ...(links && { links }) };
    const event = Object.assign(new Event('message'), {
      data: { ...parent.postMessage.mock.lastCall![0], type: 'dcc-buddy:workbench-connected', capabilities },
      source: parent, origin: 'https://auroraview.localhost', ports: [port],
    });
    Object.defineProperty(event, 'isTrusted', { value: true });
    child.dispatchEvent(event);
  });
  function click(index: number, options: { trusted?: boolean; button?: number; detail?: number } = {}) {
    const { onClick } = buttons()[index].props;
    const { trusted = true, button = 0, detail = 1 } = options;
    const event = Object.assign(new Event('click'), { view: child, button, detail });
    Object.defineProperties(event, { isTrusted: { value: trusted }, currentTarget: { value: child } });
    child.addEventListener('click', () => {
      void onClick({ nativeEvent: event, button, detail, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    }, { once: true });
    act(() => { child.dispatchEvent(event); });
  }
  const last = () => port.postMessage.mock.lastCall![0];
  async function receipt(value: unknown) {
    await act(async () => {
      port.onmessage?.({ isTrusted: true, ports: [], data: { id: last().id, ok: true, value } });
    });
  }
  return { child, port, click, receipt, last };
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network access')));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => true }));
  vi.stubGlobal('navigator', { userActivation: { isActive: true } });
  vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue('http://127.0.0.1:7474');
  await i18n.changeLanguage('zh-CN');
});

afterEach(async () => {
  act(() => { tree?.unmount(); dispose?.(); });
  tree = undefined;
  dispose = undefined;
  store.setState(initial, true);
  expect(fetch).not.toHaveBeenCalled();
  expect(legacy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await i18n.changeLanguage(language);
});

it('locates both forms of the current scene and waits for exact host confirmation, including keyboard clicks', async () => {
  const { click, receipt, last, port } = connect();
  render(identity + '\n\n' + content, { dccRun: undefined });
  expect(titles()).toEqual(['在文件资源管理器中定位 · ' + scene, '在文件资源管理器中定位 · ' + scene,
    '在 Maya 中选中 · ' + object + ' · ' + scene]);
  expect(port.postMessage).not.toHaveBeenCalled();
  expect(tree.root.findAllByType('a')).toHaveLength(0);
  click(0);
  click(0);
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  expect(last().input).toEqual({ action: 'revealFile', path: scene });
  expect(shown()).toContain('正在定位');
  expect(shown()).not.toContain('已定位文件');
  await receipt({ action: 'revealFile', revealed: true });
  expect(shown()).toContain('已定位文件');
  click(1);
  expect(last().input).toEqual({ action: 'revealFile', path: scene });
  await receipt({ action: 'revealFile', revealed: false });
  expect(shown()).toContain('未确认文件位置');
  click(2, { detail: 0 });
  expect(last().input).toEqual({ action: 'selectObject', scene, object });
  await receipt({ action: 'selectObject', selected: 'different' });
  expect(shown()).toContain('未确认选中');
  expect(port.postMessage).toHaveBeenCalledTimes(3);
  click(2);
  await receipt({ action: 'selectObject', selected: object });
  expect(shown()).toContain('已选中');
  expect(port.postMessage).toHaveBeenCalledTimes(4);
});

it('accepts explicit selection links and exact inline DAG names only in a settled owned reply', async () => {
  const { click, last, receipt } = connect(['selectObject'], 'crate.ma');
  const node = '|root|asset:rig:arm_01';
  const encoded = encodeURIComponent(node);
  const text = '场景：' + scene + '。\n\n' + code(node) + ' [手臂](dcc://maya/select/' + encoded +
    ')，dcc://maya/node/' + encoded + '。' + code('dcc://maya/select/' + encoded);
  render(text, { streaming: true });
  expect(titles()).toEqual([]);
  render(text);
  expect(titles()).toEqual(Array(4).fill('在 Maya 中选中 · ' + node + ' · ' + scene));
  click(1);
  expect(last().input).toEqual({ action: 'selectObject', scene, object: node });
  await receipt({ action: 'selectObject', selected: node, extra: true });
  expect(shown()).toContain('未确认选中');
});

it('requires the advertised subset and keeps old or revoked panels away from the legacy handlers', () => {
  const { port } = connect(null);
  const text = content + ' [node](dcc://maya/select/Cube) [file](file:///D:/x.txt) [run](cmd://whoami)';
  render(text);
  expect(titles()).toEqual([]);
  expect(shown()).toContain(scene);
  expect(tree.root.findAllByType('a')).toHaveLength(0);
  expect(port.postMessage).not.toHaveBeenCalled();
  const next = connect(['revealFile']);
  expect(buttons()).toHaveLength(3);
  act(() => { next.child.dispatchEvent(new Event('pagehide')); });
  expect(buttons()).toHaveLength(0);
});

it('ignores synthetic, secondary, repeated and stale clicks and never competes with dictation', async () => {
  const { click, port, child } = connect();
  render(content);
  click(0, { trusted: false });
  click(1, { button: 1 });
  click(2, { detail: 2 });
  const preventDefault = vi.fn();
  buttons()[2].props.onKeyDown({ key: 'Enter', repeat: true, preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  act(() => { store.setState({ voiceListening: true }); });
  click(2);
  expect(shown()).toContain('请先结束听写');
  act(() => { store.setState({ voiceListening: false }); });
  child.location.search = '';
  click(0);
  expect(port.postMessage).not.toHaveBeenCalled();
});

it('never assigns another turn, external reader, stale session or mismatching identity to the current panel', () => {
  connect();
  const text = identity + '\n\n' + content + ' [node](dcc://maya/select/Cube)';
  render(text, {}, false);
  expect(buttons()).toHaveLength(0);
  for (const patch of [
    { source: 'desktop' }, { source: 'blender' }, { source: undefined }, { interrupted: true },
    { userText: '[跨端会话摘要 · 来源: Other]\nInspect' },
    { quotedText: 'other' }, { threadRefs: [{ sessionId: 'other', title: '', digest: '', messageCount: 1 }] },
    { dccRun: { refs: [], target: { kind: 'instance', binding: { app: 'maya', id, pid: pid + 1 } } } },
    { inputOwner: { sessionId: 'old', agentId, connection: cuemeshClient.getConnectionRevision() } },
  ] as Partial<ChatTurn>[]) {
    render(text, patch);
    expect(buttons()).toHaveLength(0);
  }
  for (const bad of [identity.replace(id, ''), identity.replace('4172', '4173'), identity.replace(id, 'a' + id.slice(1).replace('1', '2')),
    identity + ' PID 413', '> ' + identity, code(id), code('D:/logs/' + id + '.txt') + ' PID 4172',
    code('dcc://maya/select/Cube?instance=' + id + '&pid=4172')]) {
    render(bad + '\n\n' + content, { dccRun: undefined });
    expect(buttons()).toHaveLength(0);
  }
  render(content);
  act(() => { store.setState({ activeThreadId: 'different' }); });
  expect(buttons()).toHaveLength(0);
});

it('keeps a verified Maya name readable and sends exactly one scoped selection for the saved scene', async () => {
  const { click, last, receipt, port } = connect(['selectObject'], '');
  const uri = 'dcc://maya/select/' + object + '?scene=' + encodeURIComponent(scene);
  render('场景中的方块为 [' + object + '](' + uri + ')。');
  expect(titles()).toEqual(['在 Maya 中选中 · ' + object + ' · ' + scene]);
  click(0);
  expect(last().input).toEqual({ action: 'selectObject', object, scene });
  await receipt({ action: 'selectObject', selected: object });
  expect(shown()).toContain('已选中');
  act(() => { store.setState({ instances: store.getState().instances.map(row => ({ ...row, scene: 'D:/other.ma' })) }); });
  expect(titles()).toEqual([]);
  expect(port.postMessage).toHaveBeenCalledTimes(1);
});

it('offers a viewer only within the current project and closes it on a project change', () => {
  const { click, port } = connect(['revealFile']);
  const path = 'D:/项目/shot 01/turntable.mp4';
  render(code(path));
  const project = (projectDir: string) => act(() => {
    store.setState({ threads: store.getState().threads.map(thread => ({ ...thread, projectDir })) });
  });
  expect(buttons()).toHaveLength(1);
  project('D:/项目/shot 01');
  expect(buttons()).toHaveLength(2);
  expect(tree.root.findAllByType(VideoReviewDialog)).toHaveLength(0);
  click(1, { trusted: false });
  expect(tree.root.findAllByType(VideoReviewDialog)).toHaveLength(0);
  click(1);
  expect(tree.root.findByType(VideoReviewDialog).props.url).toBe(
    'http://127.0.0.1:7474/api/v1/files/stream?path=' + encodeURIComponent(path));
  expect(port.postMessage).not.toHaveBeenCalled();
  project('D:/项目/shot 02');
  expect(tree.root.findAllByType(VideoReviewDialog)).toHaveLength(0);
  project('D:/项目/shot 01');
  expect(tree.root.findAllByType(VideoReviewDialog)).toHaveLength(0);
});

it('prefers worktreePath over projectDir when offering and validating a video viewer', () => {
  const { click, port } = connect(['revealFile']);
  const worktreePath = 'D:/trees/review';
  const videoPath = worktreePath + '/take.mp4';
  render(code(videoPath));
  const setRoots = (projectDir: string, nextWorktreePath?: string) => act(() => {
    store.setState({
      threads: store.getState().threads.map(thread => ({
        ...thread, projectDir, worktreePath: nextWorktreePath,
      })),
    });
  });
  setRoots('D:/repo', undefined);
  expect(buttons()).toHaveLength(1);
  setRoots('D:/repo', worktreePath);
  expect(buttons()).toHaveLength(2);
  click(1);
  expect(tree.root.findByType(VideoReviewDialog).props.url).toBe(
    'http://127.0.0.1:7474/api/v1/files/stream?path=' + encodeURIComponent(videoPath));
  expect(port.postMessage).not.toHaveBeenCalled();
  setRoots('D:/repo', 'D:/trees/other');
  expect(tree.root.findAllByType(VideoReviewDialog)).toHaveLength(0);
});

it('never loads a URL, another project or a path suffix as a video', () => {
  const origin = 'http://127.0.0.1:7474';
  const folder = 'C:/studio/project';
  for (const path of ['https://example.org/media.mp4', 'C:/studio/project2/a.mp4', folder + '/../a.mp4',
    folder + '/clip.mp4?path=other.webm', folder + '/name.mp4.exe', folder + '/x%2Fy.webm']) {
    expect(projectVideoUrl(origin, folder, path)).toBeUndefined();
  }
  expect(projectVideoUrl('http://localhost:7474', folder, folder + '/movie.mp4')).toBeUndefined();
  expect(projectVideoUrl(origin, undefined, folder + '/movie.mp4')).toBeUndefined();
  expect(projectVideoUrl(origin, folder, folder + '/cut & A.MOV')).toBe(
    origin + '/api/v1/files/stream?path=' + encodeURIComponent(folder + '/cut & A.MOV'));
});

it('resolves only literal paths and unique scene names, with no lookup from earlier replies', async () => {
  const { click, last, receipt } = connect();
  const path = 'D:/项目/shot 01/report.txt';
  render('[报告](file:///D:/%E9%A1%B9%E7%9B%AE/shot%2001/report.txt) · ' + code(path) + ' · D:/report.pdf');
  expect(buttons()).toHaveLength(3);
  click(0);
  expect(last().input).toEqual({ action: 'revealFile', path });
  await receipt({ action: 'revealFile', revealed: true });
  render(content);
  expect(buttons()).toHaveLength(3);
  render('crate.ma · ' + code(object));
  expect(titles()).toEqual(['在文件资源管理器中定位 · ' + scene]);
  const other = 'C:/temp/crate.ma';
  render(content + '\n\n' + 'More text. '.repeat(240) + '\n\n' + code(other));
  expect(titles()).toEqual([scene, other].map(file => '在文件资源管理器中定位 · ' + file));
  render(code(other) + '\n\n' + code('crate.ma') + ' · ' + code(object));
  expect(titles()).toEqual(['在文件资源管理器中定位 · ' + other]);
  act(() => { store.setState({ instances: store.getState().instances.map(row => ({ ...row, scene: '' })) }); });
  render(code('crate.ma') + ' · ' + code(object));
  expect(buttons()).toHaveLength(0);
});

it('ignores examples, quotations, hidden destinations, commands, malformed names and invalid files', () => {
  connect();
  const uri = 'dcc://maya/select/' + object;
  const unsafe = [
    '> ' + content.replaceAll('\n', '\n> ') + ' [hidden](' + uri + ')',
    '~~~python\n' + content + '\n~~~',
    '[' + code(object) + '](https://example.org)',
    '[run](exec://start) [cmd](cmd://open) [node](dcc://maya/run/quit) [pid](' + uri + '?pid=4172)',
    'dcc://maya/select/Cube;quit()',
    '~~' + code(object) + '~~',
    ['foo.*', 'foo[0:3]', 'a | b', 'pCube1.tx', ' foo ', 'a|b', 'quit()', 'name*', 'D:/x/../test.ma',
      'D:/file:stream', 'D:/NUL.txt', 'D:/test.ma:12', 'D:/bad//file.txt'].map(code).join(' '),
  ].join('\n\n');
  render(code(scene) + '\n\n' + unsafe);
  expect(tree.root.findAllByType(LinkedReplyLink).map(link => link.props.target))
    .toEqual([{ action: 'revealFile', path: scene }]);
  render('> ' + code(scene) + '\n\n' + code(object) + ' [explicit](' + uri + ')');
  expect(buttons()).toHaveLength(0);
});

it('does not allow stale links after refresh, offline status or a revoked registration', () => {
  const { port } = connect();
  render(content);
  const state = store.getState();
  const [instance] = state.instances;
  for (const change of [
    { instances: [] }, { instances: [instance, instance] }, { instances: [{ ...instance, hostPid: 222 }] },
    { instances: [{ ...instance, online: false }] }, { instances: [{ ...instance, source: 'other' }] },
    { cuemeshOnline: false }, { liveRosterRevision: -1 },
  ]) {
    act(() => { store.setState({ ...state, ...change }); });
    expect(buttons()).toHaveLength(0);
  }
  expect(port.postMessage).not.toHaveBeenCalled();
});
