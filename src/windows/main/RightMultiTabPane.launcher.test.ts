import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { WorkspaceFileItem } from '../../types/workbench';
import { RightMultiTabPane } from './RightMultiTabPane';

vi.mock('react-i18next', async load => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

function file(relativePath: string): WorkspaceFileItem {
  return {
    path: '/workspace/' + relativePath, relativePath, name: relativePath.split('/').pop()!,
    ext: relativePath.slice(relativePath.lastIndexOf('.')), sizeBytes: 128, updatedAt: '',
    language: 'text', source: 'workspace',
  };
}

const initial = useWorkbenchStore.getState();
const workspaceFiles = [
  ...Array.from({ length: 8 }, (_, i) => file('tools/' + i + '-scene.py')),
  file('tools/scene.py'), file('renders/preview.png'),
];
const preview = vi.fn();
const browse = vi.fn();
const selectObject = vi.fn();
let view: ReturnType<typeof create>;

function search(value: string) {
  const input = view.root.findByType('form').findByType('input');
  act(() => { input.props.onChange({ target: { value } }); });
}

function submit() {
  act(() => { view.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useWorkbenchStore.setState({
    workspaceFiles, sceneOutlinerObjects: [], rightPaneCollapsed: false, activeRightTabId: 'tab-newtab',
    openFileInRightPane: preview, openBrowserTab: browse, triggerDccDeepLink: selectObject,
  });
  act(() => { view = create(h(RightMultiTabPane, {})); });
});

afterEach(() => {
  act(() => { view.unmount(); });
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('new tab file routing', () => {
  it('ranks an exact name ahead of the limit and never treats it as a guessed domain', () => {
    search('  SCENE.py ');
    submit();
    expect(browse).not.toHaveBeenCalled();
    expect(preview).toHaveBeenCalledExactlyOnceWith('/workspace/tools/scene.py', 'scene.py');
  });

  it('routes a selected image through the same workspace preview as Enter', () => {
    search('renders/preview.png');
    const result = view.root.findByProps({ children: 'renders/preview.png' });
    act(() => { result.parent.props.onClick(); });
    search('preview.png');
    submit();
    expect(browse).not.toHaveBeenCalled();
    expect(preview.mock.calls).toEqual([
      ['/workspace/renders/preview.png', 'preview.png'],
      ['/workspace/renders/preview.png', 'preview.png'],
    ]);
  });

  it('respects explicit links and keeps address shortcuts for unmatched hosts', () => {
    for (const value of ['dcc://scene/Light', 'https://scene.py', 'localhost:3000', 'example.org']) {
      search(value);
      submit();
    }
    expect(selectObject).toHaveBeenCalledExactlyOnceWith('dcc://scene/Light');
    expect(browse.mock.calls.map(call => call[0])).toEqual(['https://scene.py', 'http://localhost:3000', 'https://example.org']);
    expect(preview).not.toHaveBeenCalled();
  });
});
