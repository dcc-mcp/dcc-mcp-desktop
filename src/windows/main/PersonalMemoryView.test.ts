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
  useWorkbenchStore.setState({personalMemory:memory, externalMemories:[], refreshPersonalMemory:vi.fn(),showToast:vi.fn()});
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
