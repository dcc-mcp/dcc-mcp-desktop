import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useDesktopUpdaterStore as updater } from '../../services/desktopUpdater';
import { releaseSections } from './ReleaseIndex';
import { UpdateReleaseModal } from './UpdateReleaseModal';
import { DesktopUpdateIndicator } from './DesktopUpdateIndicator';

// Zustand's server snapshot is the immutable startup state. Bind the SSR
// fixture to the current snapshot, keeping the real store actions and policy.
vi.mock('../../services/desktopUpdater', async (load) => {
  const module = await load<typeof import('../../services/desktopUpdater')>();
  const store = module.useDesktopUpdaterStore;
  return { ...module, useDesktopUpdaterStore: Object.assign(() => store.getState(), store) };
});

const initial = updater.getState();
afterEach(() => updater.setState(initial, true));

describe('desktop update disclosure', () => {
  it('indexes only real headings and top-level release entries', () => {
    const text = '### Features\n- One\n  - Detail\n~~~\n### Example\n* Code\n~~~\n### Bug Fixes\n* Two';
    expect(releaseSections(text).map(({ title, items }) => [title, items])).toEqual([['Features', 1], ['Bug Fixes', 1]]);
    expect(releaseSections('### Intro\n[doc]: https://example.org')).toEqual([]);
  });

  it.each(['zh-CN', 'en-US', 'ja-JP'])('localizes the index without activating links or changing policy (%s)', async locale => {
    await i18n.changeLanguage(locale);
    updater.setState({ phase: 'available', updateModalOpen: true, currentVersion: '1.0.0',
      availableVersion: '1.1.0', notesI18n: { 'en-US': '### Features\n- [Model](dcc://blender/select/Box)\n### Bug Fixes\n- Stable' },
      directUpgradeSupported: false });
    const output = render(createElement(UpdateReleaseModal));
    expect(output).toContain(i18n.t('desktopUpdate.features'));
    expect(output).toContain(i18n.t('desktopUpdate.fixes'));
    expect(output).toContain('aria-controls');
    expect(output.includes('release-notes-fallback')).toBe(locale !== 'en-US');
    expect(output).not.toMatch(/dcc:|install-update|<a /);
  });

  it('renders active section styles and a focusable outline on the current nav button', () => {
    updater.setState({ phase: 'available', updateModalOpen: true, currentVersion: '1.0.0',
      availableVersion: '1.1.0', notesI18n: { 'en-US': '### Features\n- One\n### Bug Fixes\n- Two' },
      directUpgradeSupported: false });
    const output = render(createElement(UpdateReleaseModal));
    expect(output).toContain('aria-current="location"');
    expect(output).toContain('aria-[current=location]:bg-[var(--dcc-active)]');
    expect(output).toContain('focus-visible:outline-[var(--dcc-focus-border)]');
  });

  it('emits active-index and focus-ring styles with the configured Tailwind version', async () => {
    const root = resolve(process.cwd());
    const source = readFileSync(resolve(root, 'src/components/updater/ReleaseIndex.tsx'), 'utf8');
    const config = (await import(resolve(root, 'tailwind.config.ts'))).default;
    const result = await postcss([tailwindcss({ ...config, content: [{ raw: source, extension: 'tsx' }] })])
      .process('@tailwind utilities;', { from: undefined });
    expect(result.css).toContain('[aria-current="location"] {');
    expect(result.css).toContain('background-color: var(--dcc-active)');
    expect(result.css).toContain('.focus-visible\\:outline:focus-visible {');
    expect(result.css).toContain('outline-style: solid');
    expect(result.css).toContain('.focus-visible\\:outline-\\[var\\(--dcc-focus-border\\)\\]:focus-visible {');
    expect(result.css).toContain('outline-color: var(--dcc-focus-border)');
    expect(result.css).not.toContain('--dcc-focus]');
    const tokens = readFileSync(resolve(root, 'src/styles/tokens.css'), 'utf8');
    expect(tokens).toContain('--dcc-focus-border:');
  });

  it.each(['zh-CN', 'en-US', 'ja-JP'])('discloses versions and notes only after opening (%s)', async (locale) => {
    await i18n.changeLanguage(locale);
    updater.setState({ phase: 'available', currentVersion: '2.5.0', availableVersion: '2.5.1',
      notes: '## New\n\n- **Read** [details](file:///private)', directUpgradeSupported: true });
    const pill = render(createElement(DesktopUpdateIndicator));
    expect(pill).toContain(i18n.t('cards.newVersion'));
    expect(pill).not.toContain('2.5.');
    expect(render(createElement(UpdateReleaseModal))).toBe('');
    updater.getState().openUpdateModal();
    const modal = render(createElement(UpdateReleaseModal));
    expect(modal).toContain('2.5.0');
    expect(modal.match(/2\.5\.1/g)).toHaveLength(1);
    expect(modal).toContain('<strong>Read</strong>');
    expect(modal).not.toContain('file:');
    expect(modal).toContain('install-update');
  });

  it('allows only an explicit official bridge link and never offers a direct install for a blocked update', () => {
    updater.setState({ phase: 'available', updateModalOpen: true, currentVersion: '1.0.0',
      availableVersion: '3.0.0', directUpgradeSupported: false });
    expect(render(createElement(UpdateReleaseModal))).toContain(i18n.t('cards.manual'));
    updater.setState({ bridgeRequiredVersion: '2.0.0', bridgeDownloadUrl: 'https://example.org/releases/tag/v2.0.0' });
    const blocked = render(createElement(UpdateReleaseModal));
    expect(blocked).not.toContain('install-update');
    expect(blocked).not.toContain('external-link');
    updater.setState({ bridgeDownloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v2.0.0' });
    expect(render(createElement(UpdateReleaseModal))).toContain('external-link');
    updater.setState({ phase: 'no-release' });
    expect(render(createElement(DesktopUpdateIndicator))).toBe('');
    expect(render(createElement(UpdateReleaseModal))).toBe('');
  });
});
