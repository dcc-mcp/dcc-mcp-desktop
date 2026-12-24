import { createElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RichMarkdown } from './RichMarkdown';
import { CardLabel, ReleaseNotesMarkdown, ReleaseNotesSummary } from './updater/ReleaseNotesMarkdown';

describe('message and read-only cards', () => {
  it.each([false, true])('keeps alert Markdown in the chat renderer (streaming %s)', (streaming) => {
    const content = '> [!NOTE]\n> **Check** [guide](https://example.org/info)\n>\n> - one\n> - two\n\nAfter';
    const html = render(createElement(RichMarkdown, { content, streaming }));
    expect(html).toContain('>NOTE<');
    expect(html).not.toContain('[!NOTE]');
    expect(html).toMatch(/<strong[^>]*>Check<\/strong>/);
    expect(html).toContain('https://example.org/info');
    expect(html).toMatch(/<li[ >]/);
    expect(html).toContain('After');
  });

  it('does not split a callout at inline code or consume ordinary quotes', () => {
    const content = '> [!TIP]\n> **Try** `/help`\n\n> a quotation';
    const html = render(createElement(RichMarkdown, { content }));
    expect(html).not.toContain('[!TIP]');
    expect(html).toContain('>TIP<');
    expect(html).toContain('/help');
    expect(html).toContain('<blockquote');
  });

  it('renders labels inline and never turns passive content into navigation or network requests', () => {
    const text = '## **Guide** `/help`\n\n- [docs](file:///local)\n- ![cover](https://example.org/private)\n\n<script>alert(0)</script>';
    const card = render(createElement(ReleaseNotesMarkdown, { text }));
    expect(card).toMatch(/<h4><strong>Guide<\/strong> <code>\/help<\/code>/);
    expect(card).toContain('<ul>');
    expect(card).toContain('cover');
    expect(card).not.toMatch(/<(?:script|img|a)\b|file:|https:/);
    const label = render(createElement(CardLabel, { text }));
    expect(label).toContain('<code>/help</code>');
    expect(label).not.toMatch(/<(?:p|ul|li|h4|script|img|a)\b/);
    expect(render(createElement(ReleaseNotesSummary, { text }))).toBe('docs');
  });
});
