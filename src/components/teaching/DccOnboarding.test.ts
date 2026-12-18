import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { evaluateDccOnboarding, scanDccInstallations, type OnboardingDecision } from '../../api/tauriCommands';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { BuddyInstance } from '../../types/workbench';
import type { DetectedDcc } from '../../types/dcc';
import DccOnboarding from './DccOnboarding';
import i18n from '../../i18n';

vi.mock('../../api/tauriCommands', async (original) => ({
  ...await original<typeof import('../../api/tauriCommands')>(),
  evaluateDccOnboarding: vi.fn(),
  scanDccInstallations: vi.fn(),
}));

const initial = useWorkbenchStore.getState();
const host = (id: string, port: string): BuddyInstance => ({
  id, port, dccApp: 'blender', name: 'Blender', pid: 42, online: true,
  version: '5.1', scene: 'empty', protocol: 'mcp', loadedSkills: [], nodes: [],
});
const one = host('one', '4100');
const two = host('two', '4200');
const installed = { id: 'blender', app_name: 'Blender', installed: true } as DetectedDcc;
const close = vi.fn();
const evaluate = vi.mocked(evaluateDccOnboarding);
let view: ReturnType<typeof create>;
const mount = () => act(async () => { view = create(createElement(DccOnboarding, { onClose: close })); });
const state = (instances: BuddyInstance[]) => act(async () => {
  useWorkbenchStore.setState({ instances, activeBoundDccId: instances[0]?.id ?? null });
});
const button = (label: string) => view.root.findAllByType('button').find((b) => b.children.includes(label));
const click = (label: string) => act(async () => { button(label)!.props.onClick(); });
const select = (value: string) => act(async () => { view.root.findByType('select').props.onChange({ target: { value } }); });
const text = () => JSON.stringify(view.toJSON());

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useWorkbenchStore.setState({ refreshLiveDccs: vi.fn(async () => {}), openDccSetupDrawer: vi.fn(async () => {}) });
  vi.mocked(scanDccInstallations).mockResolvedValue([]);
  // Synthetic host observations only. The Rust integration test runs the real evaluator and MCP handshake.
  evaluate.mockImplementation(async ({ detected, selected, target }, verify) => {
    if (target && verify) return { status: 'completed', step_id: null };
    const step = !detected ? 'detect' : !selected ? 'select' : !target ? 'connect' : 'verify';
    return { status: 'active', step_id: step, instruction: 'step-' + step };
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('scans installations, waits for the selected app and opens the existing setup drawer', async () => {
  await mount();
  expect(text()).toContain('检测软件');
  vi.mocked(scanDccInstallations).mockResolvedValue([installed]);
  await click('重新检测');
  expect(text()).toContain('选择目标');
  await select('app:blender');
  expect(text()).toContain('连接实例');
  await click('连接设置');
  expect(close).toHaveBeenCalled();
  expect(useWorkbenchStore.getState().openDccSetupDrawer).toHaveBeenCalledWith('blender');
});

it('does not guess between two instances or follow an automatic fallback after disconnect', async () => {
  vi.mocked(scanDccInstallations).mockResolvedValue([installed]);
  await mount();
  await select('app:blender');
  await state([one, two]);
  expect(text()).toContain('选择目标');
  await select('instance:two');
  expect(useWorkbenchStore.getState().activeBoundDccId).toBe('two');
  expect(text()).toContain('验证连接');
  await click('验证连接');
  expect(button('完成')).toBeTruthy();
  await state([one]);
  expect(text()).toContain('原实例已断开');
  expect(button('完成')).toBeUndefined();
  await state([one, two]);
  expect(text()).toContain('验证连接');
  expect(evaluate).toHaveBeenLastCalledWith(expect.objectContaining({ target: expect.objectContaining({ id: 'two' }) }), false);
});

it('skips a bound host to verification, recovers from failed probes and resets on re-entry', async () => {
  await state([one]);
  await mount();
  expect(text()).toContain('验证连接');
  evaluate.mockResolvedValueOnce({ status: 'active', step_id: 'verify', instruction: 'retry' });
  await click('验证连接');
  expect(text()).toContain('未收到目标实例');
  await click('验证连接');
  expect(button('完成')).toBeTruthy();
  await state([{ ...one, scene: 'changed' }]);
  expect(button('完成')).toBeTruthy();
  act(() => view.unmount());
  await mount();
  expect(text()).toContain('验证连接');
  expect(button('完成')).toBeUndefined();
});

it('only emits completion for a verified target and allows opening release notes separately', async () => {
  await state([one]);
  const onComplete = vi.fn();
  const onRelease = vi.fn();
  await act(async () => {
    view = create(createElement(DccOnboarding, { onClose: close, onComplete, onRelease }));
  });
  await click('查看本版更新');
  expect(onRelease).toHaveBeenCalledOnce();
  expect(onComplete).not.toHaveBeenCalled();
  expect(button('完成')).toBeUndefined();
  await click('验证连接');
  await click('完成');
  expect(onComplete).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
});

it('discards late replies when a new process reuses the same target id', async () => {
  await state([one]);
  await mount();
  let reply: (result: OnboardingDecision) => void;
  evaluate.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
  await click('验证连接');
  await state([{ ...one, pid: 43 }]);
  await act(async () => { reply({ status: 'completed', step_id: null }); });
  expect(button('完成')).toBeUndefined();
  expect(button('验证连接')).toBeTruthy();
});

it('does not accept verification when the workbench switches targets', async () => {
  await state([one, two]);
  await mount();
  let reply: (result: OnboardingDecision) => void;
  evaluate.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
  await click('验证连接');
  await act(async () => { useWorkbenchStore.setState({ activeBoundDccId: 'two' }); });
  await act(async () => { reply({ status: 'completed', step_id: null }); });
  expect(button('完成')).toBeUndefined();
  expect(view.root.findByType('select').props.value).toBe('instance:two');
});

it('changes language in place without another scan, handshake or loss of completion', async () => {
  await state([one]);
  await mount();
  await click('验证连接');
  const calls = evaluate.mock.calls.length;
  for (const [language, result, aria, port] of [
    ['en-US', 'Connection verified', 'Target app or instance', 'Port 4100'],
    ['ja-JP', '接続を確認しました', '対象ソフトまたはインスタンス', 'ポート 4100'],
    ['zh-CN', '连接验证通过', '目标软件或实例', '端口 4100'],
  ]) {
    await act(async () => { await i18n.changeLanguage(language); });
    expect(text()).toContain(result);
    expect(text()).toContain(port);
    expect(view.root.findByType('select').props['aria-label']).toBe(aria);
    expect(view.root.findByType('select').props.value).toBe('instance:one');
  }
  expect(evaluate).toHaveBeenCalledTimes(calls);
  expect(scanDccInstallations).toHaveBeenCalledOnce();
});

it('surfaces a remote gateway without claiming a local connection', async () => {
  await state([one]);
  evaluate.mockRejectedValueOnce('local_profile_required');
  await mount();
  expect(text()).toContain('切换到本地配置');
  expect(button('验证连接')).toBeUndefined();
  await click('重新检测');
  expect(button('验证连接')).toBeTruthy();
});
