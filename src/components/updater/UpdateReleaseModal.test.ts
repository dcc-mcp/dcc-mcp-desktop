import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { create } from 'react-test-renderer';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useDesktopUpdaterStore as updater } from '../../services/desktopUpdater';
import { ReleaseIndex, releaseSections } from './ReleaseIndex';
import { ReleaseNotesMarkdown } from './ReleaseNotesMarkdown';
import { boundedNote, selectReleaseNotes } from './selectReleaseNotes';
import { UpdateReleaseModal } from './UpdateReleaseModal';
import { DesktopUpdateIndicator } from './DesktopUpdateIndicator';
import { UpdateStatus } from './UpdateStatus';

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
  it.each([
    ['DCC_BUDDY_CUA_BUSY', 'desktopUpdate.cuaBusy'],
    ['DCC_BUDDY_CUA_ACCESS', 'desktopUpdate.cuaAccess'],
    ['DCC_BUDDY_CUA_STALE', 'desktopUpdate.cuaStale'],
  ])('offers a fresh check after %s without replaying the install', (errorMessage, key) => {
    updater.setState({ phase: 'error', updateModalOpen: true, availableVersion: '2.0.0', errorMessage });
    const output = render(createElement(UpdateReleaseModal));
    expect(output).toContain(i18n.t(key));
    expect(output).toContain('DCC-CUA');
    expect(output).toContain('desktop-update-recheck');
    expect(output).not.toContain('install-update');
    expect(output).not.toContain(errorMessage);
  });

  it('keeps private native error text out of the release modal', () => {
    updater.setState({ phase: 'error', updateModalOpen: true, availableVersion: '2.0.0',
      errorMessage: 'DCC_BUDDY_CUA_BUSY private-path' });
    const output = render(createElement(UpdateReleaseModal));
    expect(output).toContain(i18n.t('desktopUpdate.status.error'));
    expect(output).not.toContain('private-path');
    expect(output).not.toContain('desktop-update-recheck');
  });

  it('requests a manual check from the blocked modal without starting an install', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', { activeElement: null });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const checkForUpdate = vi.fn().mockResolvedValue(undefined);
    const installUpdate = vi.fn();
    updater.setState({ phase: 'error', updateModalOpen: true, availableVersion: '2.0.0',
      errorMessage: 'DCC_BUDDY_CUA_BUSY', checkForUpdate, installUpdate });
    let view: ReturnType<typeof create> | undefined;
    try {
      act(() => { view = create(createElement(UpdateReleaseModal)); });
      const retry = view!.root.findByProps({ 'data-testid': 'desktop-update-recheck' });
      act(() => { retry.props.onClick(); });
      expect(checkForUpdate).toHaveBeenCalledWith({ silentAutoInstall: false });
      expect(installUpdate).not.toHaveBeenCalled();
    } finally {
      act(() => { view?.unmount(); });
      vi.unstubAllGlobals();
    }
  });

  it('keeps unconfirmed restarts and byte progress distinct from preflight blocks', () => {
    const status = (changes: Partial<typeof initial>) =>
      render(createElement(UpdateStatus, { state: { ...initial, ...changes } }));
    const unconfirmed = status({ phase: 'error', currentVersion: '1.0.0', unconfirmedVersion: '2.0.0' });
    expect(unconfirmed).toContain(i18n.t('desktopUpdate.unconfirmed', { current: '1.0.0', target: '2.0.0' }));
    const unknown = status({ phase: 'downloading', percent: Number.NaN });
    expect(unknown).toContain('<progress');
    expect(unknown).not.toContain('NaN');
    const known = status({ phase: 'downloading', totalBytes: 4096, downloadedBytes: 2048, percent: 50 });
    expect(known).toContain('value="50"');
    expect(known).toContain('50%');
  });

  it('indexes only real headings and top-level release entries', () => {
    const text = '### Features\n- One\n  - Detail\n~~~\n### Example\n* Code\n~~~\n### Bug Fixes\n* Two';
    expect(releaseSections(text).map(({ title, items }) => [title, items])).toEqual([['Features', 1], ['Bug Fixes', 1]]);
    expect(releaseSections('### Intro\n[doc]: https://example.org')).toEqual([]);
  });

  it('preserves Markdown block structure without repeating section headings', async () => {
    expect(releaseSections('### Features\n\n    **literal**\n\n### Fixes\n- Stable').map(s => s.text))
      .toEqual(['\n    **literal**\n\n', '- Stable']);
    // Indented code stays a code block in both the full document and indexed sections.
    const indented = '### Features\n\n    **literal**\n\n### Fixes\n- Stable';
    expect(render(createElement(ReleaseIndex, { text: indented, version: '1.0.0' }))).toContain('<pre><code>**literal**');
    // Use English so source headings and localized category titles are identical.
    await i18n.changeLanguage('en-US');
    const note = readFileSync(resolve(process.cwd(), 'release-notes/0.1.16/en-US.md'), 'utf8');
    const rendered = render(createElement(ReleaseIndex, { text: note, version: '0.1.16' }));
    expect(rendered.match(/Chat and permissions/g)).toHaveLength(2);
    expect(rendered.match(/New features/g)).toHaveLength(2);
    expect(rendered.match(/Bug fixes/g)).toHaveLength(2);
    expect(rendered.match(/<h[4-6]\b/g)).toHaveLength(5);
    expect(rendered).not.toMatch(/<h[4-6][^>]*>\s*<h[4-6]\b/);
    expect(rendered).toContain('<h4');
    expect(rendered).toContain('<h5');
    expect(rendered).not.toContain('<h6');
    expect(rendered).not.toContain('### ');
    // Preamble before the first heading is preserved as an overview section.
    const preamble = render(createElement(ReleaseIndex, {
      text: 'Release overview text.\n\n### Features\n- One\n\n### Fixes\n- Two', version: '1.0.0',
    }));
    expect(preamble).toContain('Release overview text.');
    expect(preamble).toContain(i18n.t('desktopUpdate.overview'));
    await i18n.changeLanguage('zh-CN');
  });

  it('falls back to full rendering when a reference definition is shared across sections', () => {
    const defined = '### Features\n- [Agent][doc]\n\n [doc]: https://example.invalid\n\n### Fixes\n- Stable';
    expect(releaseSections(defined)).toEqual([]);
    const resolved = render(createElement(ReleaseIndex, { text: defined, version: '1.0.0' }));
    expect(resolved).toContain('Agent');
    expect(resolved).not.toContain('[Agent][doc]');
    expect(releaseSections('### Intro\n[doc]: https://example.org')).toEqual([]);
    expect(releaseSections('### Features\n- One[^a]\n\n[^a]: footnote\n\n### Fixes\n- Two')).toEqual([]);
    expect(releaseSections('### Features\n- One\n\n> [doc]: https://example.invalid\n\n### Fixes\n- Two')).toEqual([]);
    // Headings inside list items stay within their parent section.
    const nested = '### Features\n- Parent\n\n  ### Nested\n\n  Child text\n\n### Fixes\n- Stable';
    expect(releaseSections(nested).map(({ title, items }) => [title, items]))
      .toEqual([['Features', 1], ['Fixes', 1]]);
    // Indented root lists count their direct items only.
    expect(releaseSections('### Features\n  - One\n  - Two\n### Fixes\n- Stable').map(s => s.items))
      .toEqual([2, 1]);
    expect(releaseSections('### Features\n- One\n  - Detail\n### Fixes\n- Two').map(s => s.items))
      .toEqual([1, 1]);
    // Indented code lines that look like list markers must not inflate counts.
    expect(releaseSections('### Features\n\n    - literal\n\n### Fixes\n- Stable').map(s => s.items))
      .toEqual([0, 1]);
    // One-space indented root lists establish list context for nested markers.
    expect(releaseSections('### Features\n - Parent\n   - Child\n - Second\n### Fixes\n- Stable').map(s => s.items))
      .toEqual([2, 1]);
    expect(releaseSections('### Features\n - Parent\n\n   ### Nested\n\n   Child text\n\n### Fixes\n- Stable').map(s => s.items))
      .toEqual([1, 1]);
  });

  it('keeps authored heading hierarchy when a preamble creates an overview section', async () => {
    await i18n.changeLanguage('en-US');
    const note = 'Release overview text.\n\n### Features\n- One\n\n#### Detail\nMore text\n\n### Fixes\n- Two';
    const rendered = render(createElement(ReleaseIndex, { text: note, version: '1.0.0' }));
    expect(rendered).toContain('Release overview text.');
    expect(rendered).toContain(i18n.t('desktopUpdate.overview'));
    expect(rendered).toContain('<h4');
    expect(rendered).toContain('<h5');
    expect(rendered).not.toContain('<h6');
    expect(rendered.match(/<bdi[^>]*>v1\.0\.0<\/bdi>/g)).toHaveLength(3);
    await i18n.changeLanguage('zh-CN');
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

  it('bounds the final section body when the last heading has no following newline', () => {
    const sections = releaseSections('## Features\n- One\n## Empty');
    expect(sections.map(({ title, text }) => [title, text])).toEqual([['Features', '- One\n'], ['Empty', '']]);
    // A real Setext heading with a body must not leave its underline in the text.
    const setext = releaseSections('## Features\n- One\n\nImprovements\n------------\n- Faster startup');
    expect(setext.map(({ title, text }) => [title, text]))
      .toEqual([['Features', '- One\n\n'], ['Improvements', '- Faster startup']]);
    expect(render(createElement(ReleaseIndex, {
      text: '## Features\n- One\n\nImprovements\n------------\n- Faster startup', version: '1.0.0',
    }))).not.toContain('<hr');
    // Inline code inside a heading must stay literal in the rendered label.
    expect(releaseSections('### Features\n- One\n### Use `*args*`\n- Two').map(s => s.title))
      .toEqual(['Features', 'Use `*args*`']);
  });

  it('preserves inline formatting, image alt text and escapes in section headings', async () => {
    await i18n.changeLanguage('en-US');
    const note = '### ![Windows](icon) setup\n- One\n### **Bold** and *italic* and \\*literal\\*\n- Two\n### Fixes\n- Three';
    const sections = releaseSections(note);
    expect(sections.map(s => s.title)).toEqual([
      'Windows setup', '**Bold** and *italic* and \\*literal\\*', 'Fixes',
    ]);
    const html = render(createElement(ReleaseIndex, { text: note, version: '1.0.0' }));
    expect(html.match(/Windows/g)).toHaveLength(2);
    expect(html).not.toContain('icon');
    expect(html).toContain('<strong>Bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html.match(/\*literal\*/g)).toHaveLength(2);
    expect(html).not.toContain('<em>literal</em>');
    expect(render(createElement(ReleaseIndex, {
      text: '### Features\n- One\n### Use `*args*`\n- Two', version: '1.0.0',
    }))).toContain('<code>*args*</code>');
    await i18n.changeLanguage('zh-CN');
  });

  it('keeps a single document-wide heading depth baseline across sections', async () => {
    await i18n.changeLanguage('en-US');
    const note = '### Features\n##### Detail\nNested text\n### Fixes\n- Done';
    const html = render(createElement(ReleaseIndex, { text: note, version: '1.0.0' }));
    const headings = html.match(/<h[4-6]\b/g) ?? [];
    expect(headings).toEqual(['<h4', '<h6', '<h4']);
    expect(html).toContain('Nested text');
    expect(html).toContain('Done');
    await i18n.changeLanguage('zh-CN');
  });

  it('bounds CRLF trailing line endings in linear time', () => {
    const start = performance.now();
    expect(boundedNote('a' + '\r\n'.repeat(8000) + 'b')?.text.split('\n')).toHaveLength(256);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(boundedNote('\r\n\r\n')).toBeNull();
    expect(boundedNote('  \r\n\n')).toBeNull();
    expect(boundedNote('a\r\n\r\n')?.text).toBe('a');
  });

  it('returns no note when bounded note truncation leaves only whitespace', () => {
    expect(selectReleaseNotes('en-US', { 'en-US': '\r\n'.repeat(128) }, null).text).toBe('');
    // Localized notes are trimmed upstream; only legacy notes can keep leading blank lines.
    expect(selectReleaseNotes('en-US', null, '\n'.repeat(256) + 'Actual notes').text).toBe('Actual notes');
    expect(boundedNote('    **literal**\n- One')?.text).toBe('    **literal**\n- One');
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
    expect(result.css).toContain('.focus-visible\\:outline-\\[var\\(--dcc-text\\)\\]:focus-visible {');
    expect(result.css).toContain('outline-color: var(--dcc-text)');
    expect(result.css).not.toContain('--dcc-focus-border]');
    const tokens = readFileSync(resolve(root, 'src/styles/tokens.css'), 'utf8');
    expect(tokens).toContain('--dcc-focus-border:');
    expect(tokens).toContain('--dcc-active:');
    expect(tokens).toContain('--dcc-text:');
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
