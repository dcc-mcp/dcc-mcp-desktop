import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useDesktopUpdaterStore as updater } from '../../services/desktopUpdater';
import { ReleaseIndex, releaseSections } from './ReleaseIndex';
import { ReleaseNotesMarkdown } from './ReleaseNotesMarkdown';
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

  it('drops the full heading span for empty trailing sections and Setext headings', async () => {
    await i18n.changeLanguage('en-US');
    // boundedNote trims trailing newlines, so the last heading has no following '\n'.
    const emptyLast = '### Features\n- One\n### Fixes\n';
    expect(releaseSections(emptyLast).map(s => s.text)).toEqual(['- One\n', '']);
    expect(releaseSections('### Features\n- One\n### Fixes').map(s => s.text)).toEqual(['- One\n', '']);
    expect(releaseSections('### Features\n\n### Fixes\n').map(s => s.text)).toEqual(['\n', '']);
    const rendered = render(createElement(ReleaseIndex, { text: emptyLast, version: '1.0.0' }));
    expect(rendered.match(/New features/g)?.length).toBe(2);
    expect(rendered.match(/Bug fixes/g)?.length).toBe(2);
    expect(rendered.match(/<li>One<\/li>/g)).toHaveLength(1);
    expect(rendered).not.toContain('### Fixes');

    const setext = 'Features\n--------\n- One\n\nFixes\n------\n- Two';
    expect(releaseSections(setext).map(s => s.text)).toEqual(['- One\n\n', '- Two']);
    const setextRendered = render(createElement(ReleaseIndex, { text: setext, version: '1.0.0' }));
    expect(setextRendered).not.toContain('--------');
    expect(setextRendered).not.toContain('------');
    expect(setextRendered).not.toMatch(/<hr\b/);
    expect(setextRendered.match(/<li>One<\/li>/g)).toHaveLength(1);
    expect(setextRendered.match(/<li>Two<\/li>/g)).toHaveLength(1);
    await i18n.changeLanguage('zh-CN');
  });

  it('falls back when definitions are nested in blockquotes or list items', () => {
    for (const note of [
      '### Features\n- [Agent][doc]\n\n> [doc]: https://example.invalid\n\n### Fixes\n- Stable',
      '### Features\n> [doc]: https://example.invalid\n\n### Fixes\n- [Agent][doc]',
      '### Features\n[Agent][doc]\n\n### Fixes\n> [doc]: https://example.invalid',
      '### Features\n- One\n\n- [^a]: footnote\n\n### Fixes\n- Two[^a]',
    ]) {
      expect(releaseSections(note)).toEqual([]);
      const resolved = render(createElement(ReleaseIndex, { text: note, version: '1.0.0' }));
      expect(resolved).not.toContain('[Agent][doc]');
      expect(resolved).not.toContain('[^a]: footnote');
    }
  });

  it('falls back before parsing notes with excessive delimiter density', () => {
    const dense = '### Features\n' + '*'.repeat(2100) + '\n### Fixes\n- Stable';
    expect(releaseSections(dense)).toEqual([]);
    const rendered = render(createElement(ReleaseIndex, { text: dense, version: '1.0.0' }));
    expect(rendered).toContain('release-notes-markdown');
    expect(rendered).toContain('*'.repeat(2100));
  });

  it('renders image alt text and line-break spacing in section headings', async () => {
    await i18n.changeLanguage('en-US');
    const note = '### ![Shape](dcc://image) hello  \n### Fixes\n- Stable';
    expect(releaseSections(note).map(s => s.title)).toEqual(['Shape hello', 'Fixes']);
    await i18n.changeLanguage('zh-CN');
  });

  it('preserves authored inline Markdown in section headings while using plain text for categories', async () => {
    await i18n.changeLanguage('en-US');
    const note = '### Use `*args*`\n- One\n### Fixes\n- Stable';
    const sections = releaseSections(note);
    expect(sections.map(s => [s.title, s.label])).toEqual([['Use *args*', 'Use `*args*`'], ['Fixes', 'Fixes']]);
    const rendered = render(createElement(ReleaseIndex, { text: note, version: '1.0.0' }));
    expect(rendered.match(/Use <code>\*args\*<\/code>/g)).toHaveLength(2);
    expect(rendered).not.toContain('Use <em>args</em>');
    expect(rendered).toContain('Bug fixes');
    await i18n.changeLanguage('zh-CN');
  });

  it('keeps trailing hashes in headings and trims Setext underline whitespace', () => {
    const note = '### C#\n- One\n\nSetext title  \n--  \nTwo\n\n### Fixes\n- Stable';
    expect(releaseSections(note).map(s => s.label))
      .toEqual(['C#', 'Setext title', 'Fixes']);
  });

  it('keeps the document heading baseline when rendering nested headings in section bodies', async () => {
    await i18n.changeLanguage('en-US');
    const note = '### Features\n##### Detail\nText\n### Fixes\n- Stable';
    const rendered = render(createElement(ReleaseIndex, { text: note, version: '1.0.0' }));
    expect(rendered).toContain('<h6>Detail</h6>');
    expect(rendered).not.toContain('<h4>Detail</h4>');
    expect(rendered.match(/<h4\b/g)).toHaveLength(2);
    expect(rendered.match(/<h6\b/g)).toHaveLength(1);
    await i18n.changeLanguage('zh-CN');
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
