import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { cuemeshClient } from '../../api/cuemeshClient';
import { PersonalMemoryView } from './PersonalMemoryView';
import i18n from '../../i18n';

const initial = useWorkbenchStore.getState();
const gauge = { lines: 1, max_lines: 200, bytes: 100, max_bytes: 24000, pct: 1, status: 'ok' };
const memory = {
  workspace_path: 'sample', agent_id: 'lead', gauge, memory_md: 'index', hash: 'index-v1',
  topics: ['A', 'B'].map((name) => ({
    name, title: name, description: 'context', path: 'memory/' + name + '.md', bytes: 30, updated_at: '',
  })),
  logs: ['memory/log/sample.md'], episodes: [],
};
const file = (path: string) => ({path, hash:path + '-v1', content:path + ' content', bytes:30});
let view: ReturnType<typeof create>;
const button = (label: string) => view.root.findAllByType('button').find((item) =>
  item.children.includes(label) || item.props.title === label || item.props['aria-label'] === label ||
  item.findAllByType('span').some((span) => String(span.children[0]).startsWith(label)))!;
const click = (label: string) => act(async () => { await button(label).props.onClick({currentTarget:{focus:vi.fn()}}); });
const editor = () => view.root.findByType('textarea');
const edit = (value: string) => act(() => editor().props.onChange({ currentTarget: {value} }));
const mount = () => act(() => { view = create(createElement(PersonalMemoryView)); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => run());
  useWorkbenchStore.setState({personalMemory:memory, externalMemories:[], refreshPersonalMemory:vi.fn(),
    compactNowPersonalTimeline:vi.fn(), importExternalMemory:vi.fn(), showToast:vi.fn()});
  vi.spyOn(cuemeshClient, 'readPersonalMemoryFile').mockImplementation(async path => file(path));
  vi.spyOn(cuemeshClient, 'writePersonalMemoryFile').mockImplementation(async ({path}) =>
    ({ok:true,path,hash:'saved',gauge}));
});
afterEach(() => {
  act(() => view?.unmount());
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('preserves dirty text and the original concurrency hash across refresh, tabs and back', async () => {
  mount();
  edit('unsaved index');
  act(() => useWorkbenchStore.setState({ personalMemory: {...memory, memory_md:'server edit',hash:'index-v2'} }));
  await click('专题节点');
  await click('A');
  edit('topic draft');
  await click(i18n.t('memoryPage.backList'));
  expect(view.root.findAllByType('textarea')).toHaveLength(0);
  await click('A');
  expect(editor().props.value).toBe('topic draft');
  await click('核心索引');
  expect(editor().props.value).toBe('unsaved index');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenCalledWith({
    path:'MEMORY.md',content:'unsaved index',expectedHash:'index-v1',
  });
});

it('ignores late topic reads and only saves the selected document', async () => {
  let resolve!: (value: ReturnType<typeof file>) => void;
  vi.mocked(cuemeshClient.readPersonalMemoryFile).mockImplementationOnce(() => new Promise(done => {resolve = done;}));
  mount();
  await click('专题节点');
  await click('A');
  expect(view.root.findAllByType('textarea')).toHaveLength(0);
  await click('B');
  await act(async () => resolve(file('memory/A.md')));
  expect(editor().props.value).toBe('memory/B.md content');
  edit('new topic B');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenCalledWith({
    path:'memory/B.md',content:'new topic B',expectedHash:'memory/B.md-v1',
  });
});

it('keeps an archive draft separate, rejects unverified reads and clears drafts on workspace change', async () => {
  mount();
  await click('两阶段分集');
  await click('sample.md');
  edit('log draft');
  await click('核心索引');
  expect(editor().props.value).toBe('index');
  await click('两阶段分集');
  expect(editor().props.value).toBe('log draft');
  vi.mocked(cuemeshClient.readPersonalMemoryFile).mockRejectedValueOnce(new Error('offline'));
  await click('专题节点');
  await click('A');
  expect(view.root.findAllByType('textarea')).toHaveLength(0);
  expect(view.root.findByProps({role:'status'}).children).toBeTruthy();
  act(() => useWorkbenchStore.setState({personalMemory:{...memory,workspace_path:'other',memory_md:'fresh'}}));
  expect(editor().props.value).toBe('fresh');
});

it('blocks a mismatched topic read and retries the selected path with its own hash', async () => {
  vi.mocked(cuemeshClient.readPersonalMemoryFile).mockResolvedValueOnce(file('memory/B.md'));
  mount();
  await click('专题节点');
  await click('A');
  expect(view.root.findAllByType('textarea')).toHaveLength(0);
  expect(button(i18n.t('memoryPage.save')).props.disabled).toBe(true);

  await click(i18n.t('memoryPage.retry'));
  expect(cuemeshClient.readPersonalMemoryFile).toHaveBeenCalledTimes(2);
  expect(cuemeshClient.readPersonalMemoryFile).toHaveBeenLastCalledWith('memory/A.md');
  expect(editor().props.value).toBe('memory/A.md content');
  edit('verified revision');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenCalledWith({
    path: 'memory/A.md', content: 'verified revision', expectedHash: 'memory/A.md-v1',
  });
});

it('does not run recall while composing text', async () => {
  const recall = vi.spyOn(cuemeshClient, 'recallPersonalMemory').mockResolvedValue({query:'project',results:[]});
  mount();
  const search = () => view.root.findByProps({'aria-label':i18n.t('memoryPage.search')});
  act(() => search().props.onChange({target:{value:'project'}}));
  act(() => search().props.onKeyDown({key:'Enter',nativeEvent:{isComposing:true}}));
  expect(recall).not.toHaveBeenCalled();
  await act(async () => search().props.onKeyDown({key:'Enter',nativeEvent:{isComposing:false}}));
  expect(recall).toHaveBeenCalledWith('project');
});

it('keeps the selected topic readable when another document finishes saving', async () => {
  let finish!: (value: Awaited<ReturnType<typeof cuemeshClient.writePersonalMemoryFile>>) => void;
  vi.mocked(cuemeshClient.writePersonalMemoryFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  mount();
  await click('专题节点');
  await click('A');
  edit('saved A');
  await click(i18n.t('memoryPage.save'));
  await click('B');
  expect(editor().props.value).toBe('memory/B.md content');
  await act(async () => finish({ ok: true, path: 'memory/A.md', hash: 'saved-A', gauge }));
  expect(editor().props.value).toBe('memory/B.md content');
  await click('A');
  expect(editor().props.value).toBe('saved A');
  edit('A again');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenLastCalledWith({
    path: 'memory/A.md', content: 'A again', expectedHash: 'saved-A',
  });
});

it.each(['topic', 'log'])('retains a saved %s without rereading it', async (kind) => {
  mount();
  await click(kind === 'topic' ? '专题节点' : '两阶段分集');
  await click(kind === 'topic' ? 'A' : 'sample.md');
  const originalEditor = editor();
  edit('confirmed content');
  vi.mocked(cuemeshClient.readPersonalMemoryFile).mockRejectedValue(new Error('offline'));
  await click(i18n.t('memoryPage.save'));
  expect(editor()).toBe(originalEditor);
  expect(editor().props.value).toBe('confirmed content');
  expect(cuemeshClient.readPersonalMemoryFile).toHaveBeenCalledTimes(1);
  edit('second revision');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenLastCalledWith({
    path: kind === 'topic' ? 'memory/A.md' : 'memory/log/sample.md',
    content: 'second revision', expectedHash: 'saved',
  });
});

it('retains the confirmed core text and hash when the store refresh fails', async () => {
  const savedGauge = { ...gauge, lines: 2, bytes: 200 };
  vi.mocked(cuemeshClient.writePersonalMemoryFile).mockResolvedValueOnce({ ok: true, path: 'MEMORY.md', hash: 'saved', gauge: savedGauge });
  const getMemory = vi.spyOn(cuemeshClient, 'getPersonalMemory').mockRejectedValue(new Error('offline'));
  vi.spyOn(cuemeshClient, 'listExternalAgentMemories').mockResolvedValue([]);
  useWorkbenchStore.setState({ refreshPersonalMemory: initial.refreshPersonalMemory });
  await act(async () => { view = create(createElement(PersonalMemoryView)); });
  edit('confirmed index');
  await click(i18n.t('memoryPage.save'));
  expect(getMemory).toHaveBeenCalled();
  expect(editor().props.value).toBe('confirmed index');
  expect(useWorkbenchStore.getState().personalMemory?.hash).toBe('saved');
  expect(useWorkbenchStore.getState().personalMemory?.gauge).toEqual(savedGauge);
  expect(useWorkbenchStore.getState().personalMemoryGauge).toEqual(savedGauge);
  edit('next index');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenLastCalledWith({
    path: 'MEMORY.md', content: 'next index', expectedHash: 'saved',
  });
});

it('preserves edits made during a save and advances their concurrency hash', async () => {
  let finish!: (value: Awaited<ReturnType<typeof cuemeshClient.writePersonalMemoryFile>>) => void;
  vi.mocked(cuemeshClient.writePersonalMemoryFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  mount();
  await click('专题节点');
  await click('A');
  edit('first revision');
  await click(i18n.t('memoryPage.save'));
  edit('second revision');
  await act(async () => finish({ ok: true, path: 'memory/A.md', hash: 'saved-first', gauge }));
  expect(editor().props.value).toBe('second revision');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenLastCalledWith({
    path: 'memory/A.md', content: 'second revision', expectedHash: 'saved-first',
  });
});

const external = {
  id: 'external-A', provider: 'claude' as const, memoryType: 'project' as const,
  slug: 'A', title: 'A', description: '', projectLabel: 'sample', updatedAt: '', preview: '', fullMarkdown: '',
};

const refreshThrough = async (action: string) => {
  if (action === 'import') {
    await click('本地 Agent 记忆联邦');
    await click('已同步 (点击更新)');
  } else {
    await click(action === 'compact' ? '归档压缩历史' : '刷新记忆状态');
  }
};

it.each(['refresh', 'compact', 'import'].flatMap(action => ['topic', 'log'].map(kind => [action, kind])))
('reloads clean %s/%s snapshots and saves with their refreshed hash', async (action, kind) => {
  useWorkbenchStore.setState({ externalMemories: [external] });
  mount();
  const tab = kind === 'topic' ? '专题节点' : '两阶段分集';
  const name = kind === 'topic' ? 'A' : 'sample.md';
  const path = kind === 'topic' ? 'memory/A.md' : 'memory/log/sample.md';
  await click(tab);
  await click(name);
  expect(editor().props.value).toBe(path + ' content');
  vi.mocked(cuemeshClient.readPersonalMemoryFile).mockImplementation(async path => ({ ...file(path), content: 'server v2', hash: 'v2' }));
  await refreshThrough(action);
  await click(tab);
  await click(name);
  expect(editor().props.value).toBe('server v2');
  expect(cuemeshClient.readPersonalMemoryFile).toHaveBeenCalledTimes(2);
  edit('new edit');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenLastCalledWith({ path, content: 'new edit', expectedHash: 'v2' });
});

it.each(['refresh', 'compact', 'import'])('preserves dirty drafts when %s invalidates clean snapshots', async action => {
  useWorkbenchStore.setState({ externalMemories: [external] });
  mount();
  await click('专题节点');
  await click('A');
  edit('unsaved A');
  await click('B');
  vi.mocked(cuemeshClient.readPersonalMemoryFile).mockImplementation(async path => ({ ...file(path), content: 'updated B', hash: 'v2' }));
  await refreshThrough(action);
  await click('专题节点');
  await click('B');
  expect(editor().props.value).toBe('updated B');
  await click('A');
  expect(editor().props.value).toBe('unsaved A');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenLastCalledWith({
    path: 'memory/A.md', content: 'unsaved A', expectedHash: 'memory/A.md-v1',
  });
});

it.each([true, false])('replaces old snapshots and drafts when creating the same slug (deleted: %s)', async deleted => {
  const topic = { ...memory.topics[0], name: 'a', title: 'a', path: 'memory/a.md' };
  useWorkbenchStore.setState({ personalMemory: { ...memory, topics: [topic] } });
  vi.spyOn(cuemeshClient, 'updatePersonalMemory').mockResolvedValue({ ok: true, hash: 'index-v2', gauge });
  vi.spyOn(cuemeshClient, 'deletePersonalMemoryFile').mockResolvedValue(undefined);
  mount();
  await click('专题节点');
  await click('a');
  edit('obsolete draft');
  if (deleted) {
    await click('删除专题文件');
    await click('a');
    expect(cuemeshClient.readPersonalMemoryFile).toHaveBeenCalledTimes(2);
  }
  await click('新建专题记忆');
  act(() => view.root.findByProps({ placeholder: '文件名标识 (如 maya-cloth-spec)' }).props.onChange({ target: { value: 'a' } }));
  act(() => view.root.findByProps({ placeholder: '输入详细规范、路径约定或排查经验（支持 [[other-topic]] 双向引用）…' }).props.onChange({ target: { value: 'replacement body' } }));
  await click('保存并写入索引');
  expect(editor().props.value).toContain('replacement body');
  expect(editor().props.value).not.toContain('obsolete draft');
  edit('next edit');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenLastCalledWith({ path: topic.path, content: 'next edit', expectedHash: 'saved' });
});

it('keeps the authoritative core snapshot returned after saving', async () => {
  mount();
  const serverGauge = { ...gauge, lines: 3 };
  vi.mocked(useWorkbenchStore.getState().refreshPersonalMemory).mockImplementation(async () => {
    expect(useWorkbenchStore.getState().personalMemory?.memory_md).toBe('submitted');
    useWorkbenchStore.setState({ personalMemory: { ...memory, memory_md: 'normalized and appended', hash: 'server-v3', gauge: serverGauge } });
  });
  edit('submitted');
  await click(i18n.t('memoryPage.save'));
  expect(editor().props.value).toBe('normalized and appended');
  expect(useWorkbenchStore.getState().personalMemory?.gauge).toEqual(serverGauge);
  edit('next server edit');
  vi.mocked(useWorkbenchStore.getState().refreshPersonalMemory).mockResolvedValue(undefined);
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenLastCalledWith({ path: 'MEMORY.md', content: 'next server edit', expectedHash: 'server-v3' });
});

it('ignores an old read that finishes after an explicit refresh', async () => {
  let finish!: (value: ReturnType<typeof file>) => void;
  vi.mocked(cuemeshClient.readPersonalMemoryFile)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ...file('memory/A.md'), content: 'fresh A', hash: 'fresh-v2' });
  mount();
  await click('专题节点');
  await click('A');
  await click('刷新记忆状态');
  await act(async () => finish(file('memory/A.md')));
  expect(editor().props.value).toBe('fresh A');
  edit('new A');
  await click(i18n.t('memoryPage.save'));
  expect(cuemeshClient.writePersonalMemoryFile).toHaveBeenLastCalledWith({ path: 'memory/A.md', content: 'new A', expectedHash: 'fresh-v2' });
});
