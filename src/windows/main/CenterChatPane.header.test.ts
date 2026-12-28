import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { PersonalMemoryGauge, StudioRuntimeConfig } from '../../types/workbench';
import { CenterChatPane } from './CenterChatPane';
import { HybridComposer } from './HybridComposer';

vi.mock('./HybridComposer', () => ({ HybridComposer: () => null }));
vi.mock('../../components/handoffs/DurableHandoffList', () => ({ DurableHandoffList: () => null }));

const initial = useWorkbenchStore.getState();
const locale = i18n.language;
let view: ReturnType<typeof create>;

function mount(clientWidth: number) {
  const pane = { clientWidth };
  let notify: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe(target: unknown) {
      if (target === pane) notify = this.callback;
    }
    disconnect() {}
  });
  act(() => {
    view = create(createElement(CenterChatPane), {
      createNodeMock: (node: { type: string }) => node.type === 'main' ? pane : null,
    });
  });
  return (width: number) => act(() => {
    pane.clientWidth = width;
    notify();
  });
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 1440, setInterval: vi.fn(), clearInterval: vi.fn(),
  }));
  useWorkbenchStore.setState({
    workspaceMode: 'muse', layoutOverrides: { minimalPersonalHeader: false },
    rightPaneCollapsed: false, threads: [], toggleRightPane: vi.fn(),
  });
});

afterEach(async () => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
  await i18n.changeLanguage(locale);
});

it('uses the compact chat menu when a preview narrows the pane in a wide window', () => {
  const resize = mount(440);
  const header = () => view.root.findByType('header');
  const composer = view.root.findByType(HybridComposer);
  expect(header().findByProps({ 'aria-haspopup': 'menu' }).props['aria-label']).toContain('对话选项');
  act(() => { header().findByProps({ 'aria-label': '收起右侧面板' }).props.onClick(); });
  expect(useWorkbenchStore.getState().toggleRightPane).toHaveBeenCalledOnce();

  const channels = () => header().findAllByProps({ 'aria-label': i18n.t('bots.im.title') });
  resize(480);
  expect(channels()).toHaveLength(1);
  const channelButton = channels()[0];
  expect(channelButton.type).toBe('button');
  expect(channelButton.props.title).toBe(i18n.t('bots.im.title'));
  expect(channelButton.findAllByType('svg')).toHaveLength(1);
  expect(channelButton.findAllByType('span')).toHaveLength(0);
  resize(440);
  expect(channels()).toHaveLength(0);
  expect(header().findAllByProps({ 'data-testid': 'chat-options' })).toHaveLength(1);
  expect(view.root.findByType(HybridComposer)).toBe(composer);
});

it('labels incomplete memory data and preserves a real zero and the reported limit', () => {
  useWorkbenchStore.setState({ personalMemoryGauge: { max_lines: 200 } as PersonalMemoryGauge });
  mount(900);
  const memory = () => view.root.findByProps({ title: '跨端互通记忆 (MEMORY.md)' });
  expect(memory().findByType('span').children.join('')).toBe('记忆');
  act(() => {
    useWorkbenchStore.setState({
      personalMemoryGauge: { lines: 0, max_lines: 300, bytes: 0, max_bytes: 800, pct: 0, status: 'ok' },
    });
  });
  expect(memory().findByType('span').children.join('')).toBe('0/300');
  expect(memory().props['aria-label']).toContain('记忆');
});

it('keeps Chinese actions on one line and the full profile name accessible at the breakpoint', () => {
  const agentName = '动画制作与镜头审阅助理'.repeat(6);
  useWorkbenchStore.setState({ runtimeConfig: { agentName } as StudioRuntimeConfig });
  mount(480);
  const header = view.root.findByType('header');
  const profile = header.findByProps({ 'aria-label': `个人助手档案 · ${agentName}` });
  expect(profile.findByProps({ children: agentName }).props.className.split(' '))
    .toEqual(expect.arrayContaining(['min-w-0', 'truncate']));
  const labels = ['对话', '记忆', '容器'];
  const actions = [
    ...labels.map(label => header.findByProps({ children: label }).parent!),
    header.findByProps({ 'aria-label': i18n.t('bots.im.title') }),
  ];
  for (const button of actions) {
    expect(button.props.className.split(' ')).toEqual(expect.arrayContaining(['shrink-0', 'whitespace-nowrap']));
  }
});

it('keeps the Studio live call action when switching from a narrow Muse pane', () => {
  mount(440);
  act(() => { useWorkbenchStore.setState({ workspaceMode: 'studio' }); });
  expect(view.root.findByType('header').findByProps({ 'aria-label': '开启实时语音通话' }).type).toBe('button');
});
