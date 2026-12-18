import { act, type ReactElement } from 'react';
import { create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { version } from '../../../package.json';
import i18n from '../../i18n';

let preview: ReactElement;
vi.mock('react-dom/client', () => ({
  createRoot: () => ({ render: (element: ReactElement) => { preview = element; } }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('./WeComPractice', () => ({ default: () => 'practice-mounted' }));

it('renders the isolated entry with version, local-only notice and a working practice button', async () => {
  await i18n.changeLanguage('zh-CN');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', { getElementById: () => ({}) });
  let tree: ReturnType<typeof create> | undefined;
  try {
    await import('../../guide');
    await act(async () => { tree = create(preview); });
    expect(invoke).toHaveBeenCalledWith('complete_startup');
    const content = JSON.stringify(tree!.toJSON());
    expect(content).toContain(version);
    expect(content).toContain(i18n.t('desktopGuide.previewLabel'));
    expect(content).toContain(i18n.t('desktopGuide.practice.notice'));
    const practice = tree!.root.findAllByType('button').find((b) =>
      b.findAllByType('span').some((span) => span.children.includes(i18n.t('desktopGuide.practice.entry'))));
    await act(async () => { practice!.props.onClick(); });
    expect(JSON.stringify(tree!.toJSON())).toContain('practice-mounted');
    expect(invoke).toHaveBeenCalledTimes(1);
  } finally {
    act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});
