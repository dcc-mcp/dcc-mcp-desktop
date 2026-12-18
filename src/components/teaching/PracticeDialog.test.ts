import { act, createElement, Fragment } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { PracticeButton, PracticeDialog } from './PracticeDialog';
import i18n from '../../i18n';

vi.mock('./WeComPractice', () => ({ default: () => 'practice-mounted' }));
const guidance = useGuidanceStore.getState();
const updater = useDesktopUpdaterStore.getState();
let tree: ReturnType<typeof create>;
const nativeDialog = { showModal: vi.fn(), close: vi.fn() };
const press = () => act(async () => {
  tree.root.findAllByType('button').find((node) =>
    node.children.some((label) => label === '企微模拟演练' || label === '取消等待'))!.props.onClick();
});
const render = async () => {
  await act(async () => {
    tree = create(createElement(Fragment, null, createElement(PracticeButton), createElement(PracticeDialog)), {
      createNodeMock: (node) => node.type === 'dialog' ? nativeDialog : null,
    });
  });
};
const content = () => JSON.stringify(tree.toJSON());
beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
});
afterEach(() => {
  act(() => tree?.unmount());
  useGuidanceStore.setState(guidance, true);
  useDesktopUpdaterStore.setState(updater, true);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('opens from settings over a micro tour without a title bar listener or false completion', async () => {
  useGuidanceStore.getState().startMicroTour(2);
  await render();
  expect(content()).toContain('企微模拟演练');
  await press();
  expect(useGuidanceStore.getState()).toMatchObject({
    microTourOpen: false, microTourCompleted: false, microTourStep: 2,
  });
  expect(nativeDialog.showModal).toHaveBeenCalledOnce();
  expect(content()).toContain('practice-mounted');
  await act(async () => { tree.root.findByType('dialog').props.onCancel(); });
  expect(nativeDialog.close).toHaveBeenCalledOnce();
  expect(useGuidanceStore.getState().practiceRequested).toBe(false);
});

it('retains the manual request across wizard and updater conflicts without opening twice', async () => {
  useGuidanceStore.getState().openWizard();
  useDesktopUpdaterStore.setState({ updateModalOpen: true });
  await render();
  await press();
  expect(content()).toContain('请先关闭当前对话框');
  expect(nativeDialog.showModal).not.toHaveBeenCalled();
  await act(async () => { useGuidanceStore.getState().closeWizard(); });
  expect(nativeDialog.showModal).not.toHaveBeenCalled();
  await act(async () => { useDesktopUpdaterStore.setState({ updateModalOpen: false }); });
  expect(nativeDialog.showModal).toHaveBeenCalledOnce();
  expect(content()).toContain('practice-mounted');
});

it('cancels a pending practice and never unexpectedly starts after closing release notes', async () => {
  useGuidanceStore.getState().openWhatsNew();
  await render();
  await press();
  expect(content()).toContain('取消等待');
  await press();
  await act(async () => { useGuidanceStore.getState().closeWhatsNew(); });
  expect(nativeDialog.showModal).not.toHaveBeenCalled();
  expect(content()).not.toContain('practice-mounted');
});

it('does not advertise the native exercise in a browser-only settings view', async () => {
  vi.stubGlobal('window', {});
  await render();
  expect(tree.root.findAllByType('button')).toHaveLength(0);
});

it('mounts the real settings guide and asks the native shell to prepare only once', async () => {
  const invoke = vi.fn(async () => { throw 'notRunning'; });
  vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
  await import('./LiveConnection');
  await render();
  const entry = i18n.t('desktopGuide.live.entry');
  const button = tree.root.findAllByType('button').find(node => node.children.includes(entry));
  expect(button).toBeDefined();
  await act(async () => { button!.props.onClick(); });
  expect(nativeDialog.showModal).toHaveBeenCalledOnce();
  expect(useGuidanceStore.getState().liveGuideRequested).toBe(true);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('live_guide', { command: { op: 'prepare' } }, undefined);
  expect(content()).toContain(i18n.t('desktopGuide.live.errors.notRunning'));
  expect(content()).toContain(i18n.t('desktopGuide.live.launch'));
  expect(content()).not.toContain('practice-mounted');
});
