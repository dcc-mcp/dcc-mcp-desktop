import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import type { WorkbenchState } from '../../stores/useWorkbenchStore';
import type { BuddyInstance, DccSceneObjectItem } from '../../types/workbench';
import { InstanceSidebar } from './InstanceSidebar';

let state: Partial<WorkbenchState>;
vi.mock('../../stores/useWorkbenchStore', () => ({ useWorkbenchStore: () => state }));

const initialLocale = i18n.language;

function host(dccApp: string, id: string, online = true): BuddyInstance {
  return {
    id, dccApp, online, name: id, version: '', scene: '', protocol: 'mcp', port: '',
    nodes: [], loadedSkills: [],
  };
}

function node(app: string, name: string): DccSceneObjectItem {
  return { name, path: name, type: 'mesh', uri: `dcc://${app}/select/${name}` };
}

const maya = host('maya', 'host-a');
const blender = host('blender', 'host-b');
const stale = Array.from({ length: 7 }, (_, i) => node('maya', 'OldCube' + i));

function render(patch: Partial<WorkbenchState>) {
  state = {
    workspaceMode: 'muse', layoutOverrides: {}, runningDccWindows: [], plugins: [],
    instances: [maya], sceneOutlinerDcc: 'maya', sceneOutlinerObjects: stale,
    sceneOutlinerLoading: false, refreshSceneOutliner: vi.fn(), ...patch,
  };
  const html = renderToStaticMarkup(createElement(InstanceSidebar, { forceGatewayDrawer: true }));
  expect(state.refreshSceneOutliner).not.toHaveBeenCalled();
  return html;
}

beforeEach(async () => { await i18n.changeLanguage('zh-CN'); });
afterEach(async () => { await i18n.changeLanguage(initialLocale); });

describe('gateway scene outliner', () => {
  it('does not relabel stale Maya data when only Blender is online', () => {
    const html = render({ instances: [blender], activeBoundDccId: blender.id });
    expect(html).toContain('场景大纲');
    expect(html).toContain('请选择上方的在线实例');
    expect(html).not.toMatch(/MAYA 场景物体|BLENDER 场景物体|OldCube|过滤大纲节点/);
  });

  it('hides disconnected rows even during a pending read', () => {
    const offline = { ...maya, online: false };
    const html = render({ instances: [offline], sceneOutlinerLoading: true });
    expect(html).toContain('暂无在线 DCC 进程');
    expect(html).not.toMatch(/OldCube|MAYA 场景物体|正在同步/);
    expect(render({ instances: [] })).not.toContain('OldCube');
  });

  it('keeps a disconnected target separate from another live host during a refresh', () => {
    const html = render({
      instances: [blender, { ...maya, online: false }],
      activeBoundDccId: maya.id, sceneOutlinerLoading: true,
    });
    expect(html).toContain('请选择上方的在线实例');
    expect(html).not.toMatch(/OldCube|MAYA 场景物体|BLENDER 场景物体|正在同步/);
  });

  it('cannot attribute an app-only result to either of two online instances', () => {
    const second = host('Maya', 'host-c');
    const html = render({ instances: [maya, second], activeBoundDccId: second.id });
    expect(html).toContain('多个 MAYA 实例在线');
    expect(html).not.toMatch(/OldCube|MAYA 场景物体|过滤大纲节点/);
  });

  it('does not present pending or unavailable readback as a successful count', () => {
    const pending = render({ sceneOutlinerLoading: true });
    expect(pending).toContain('正在同步 MAYA 场景节点');
    expect(pending).not.toMatch(/OldCube|MAYA 场景物体|过滤大纲节点/);
    const unavailable = render({ sceneOutlinerObjects: [] });
    expect(unavailable).toContain('未读到 MAYA 场景节点');
    expect(unavailable).not.toMatch(/MAYA 场景物体|暂无匹配节点/);
  });

  it('counts only verified objects for the requested online app regardless of order', () => {
    const html = render({
      instances: [maya, blender, host('blender', 'host-c', false)],
      sceneOutlinerDcc: 'BLENDER', sceneOutlinerObjects: [...stale, node('blender', 'NewSphere')],
    });
    expect(html).toContain('BLENDER 场景物体 (1)');
    expect(html).toContain('NewSphere');
    expect(html).not.toMatch(/OldCube|过滤大纲节点/);
  });

  it('keeps the current host and its filter for a verified long list', () => {
    const html = render({ instances: [blender, maya] });
    expect(html).toContain('MAYA 场景物体 (7)');
    expect(html).toContain('OldCube6');
    expect(html).toContain('过滤大纲节点');
  });

  it.each(['en-US', 'zh-CN', 'ja-JP'])('has a localized selection prompt in %s', async locale => {
    await i18n.changeLanguage(locale);
    const key = 'sidebar.outliner.chooseHost';
    expect(i18n.getResource(locale, 'translation', key)).toBeTruthy();
    expect(render({ instances: [blender] })).toContain(i18n.t(key));
  });
});
