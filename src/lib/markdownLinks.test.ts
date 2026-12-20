import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RichMarkdown } from '../components/RichMarkdown';
import {
  extractComposerHyperlinks,
  extractStandaloneComposerHyperlink,
  normalizeBareUrlsForMarkdown,
  sanitizeHyperlinkHref,
  splitBareUrlTrailingPunctuation,
} from './markdownLinks';

describe('markdownLinks CJK boundary & RichMarkdown hyperlink rendering', () => {
  it('stops bare URLs before adjacent CJK punctuation and CJK prose', () => {
    const prompt =
      '请使用官方 Skill `stagecut`（`pr-demo-video`）为 PR dcc-mcp/dcc-mcp-desktop#87 录制演示视频，待确认后再决定是否发布到 PR（https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87）。';
    const normalized = normalizeBareUrlsForMarkdown(prompt);
    expect(normalized).toContain(
      'PR（<https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87>）。',
    );

    expect(normalizeBareUrlsForMarkdown('查看 https://example.com/docs，然后继续。')).toBe(
      '查看 <https://example.com/docs>，然后继续。',
    );
    expect(normalizeBareUrlsForMarkdown('链接 https://example.com/path测试中文')).toBe(
      '链接 <https://example.com/path>测试中文',
    );
  });

  it('preserves balanced parentheses inside URLs while stripping outer sentence punctuation', () => {
    expect(
      splitBareUrlTrailingPunctuation(
        'https://en.wikipedia.org/wiki/Rust_(programming_language)).',
      ),
    ).toEqual({
      url: 'https://en.wikipedia.org/wiki/Rust_(programming_language)',
      trailing: ').',
    });
  });

  it('does not corrupt explicit Markdown links, reference definitions, or angle-bracket autolinks', () => {
    const md =
      'See [PR #87](https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87), [doc][ref], and <https://example.com/ok>.\n\n[ref]: https://example.org/docs';
    expect(normalizeBareUrlsForMarkdown(md)).toBe(md);
  });

  it('defensively strips percent-encoded CJK punctuation from hrefs', () => {
    expect(
      sanitizeHyperlinkHref(
        'https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87%EF%BC%89%E3%80%82',
      ),
    ).toBe('https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87');
  });

  it('renders clean PR chip and preserves surrounding CJK punctuation in RichMarkdown', () => {
    const prompt =
      '待确认后再决定是否发布到 PR（https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87）。';
    const html = renderToStaticMarkup(createElement(RichMarkdown, { content: prompt, variant: 'user' }));
    expect(html).toContain('href="https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87"');
    expect(html).not.toContain('%EF%BC%89');
    expect(html).not.toContain('%E3%80%82');
    expect(html).toContain('dcc-mcp-desktop #87');
    expect(html).toContain('</a>）。');
  });

  it('renders ordinary inline hyperlinks with wrapping inline flow instead of rigid inline-flex', () => {
    const html = renderToStaticMarkup(
      createElement(RichMarkdown, {
        content: '参考 https://example.com/docs/getting-started，然后继续。',
      }),
    );
    expect(html).toContain('href="https://example.com/docs/getting-started"');
    expect(html).toContain('</a>，然后继续。');
    expect(html).toContain('class="inline break-words [overflow-wrap:anywhere]');
    expect(html).not.toContain('inline-flex max-w-full items-baseline');
  });

  it('extracts deduplicated clickable links from composer drafts', () => {
    const draft =
      '为 PR（https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87）录制视频，文档见 https://example.com/docs，重复链接 https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87。';
    expect(extractComposerHyperlinks(draft)).toEqual([
      {
        url: 'https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87',
        label: 'dcc-mcp-desktop #87',
        kind: 'github-pr',
      },
      {
        url: 'https://example.com/docs',
        label: 'example.com/docs',
        kind: 'web',
      },
    ]);
  });

  it('only creates a friendly composer preview for a standalone URL', () => {
    expect(
      extractStandaloneComposerHyperlink('https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87'),
    ).toMatchObject({ label: 'dcc-mcp-desktop #87', kind: 'github-pr' });
    expect(extractStandaloneComposerHyperlink('Review https://example.com/docs')).toBeNull();
    expect(
      extractStandaloneComposerHyperlink('https://example.com/a https://example.com/b'),
    ).toBeNull();
  });

  it('keeps authored repeated URLs and code examples intact', () => {
    const content =
      '[PR](https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87) and https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87\n\n```text\nhttps://github.com/dcc-mcp/dcc-mcp-desktop/pull/87\n```';
    const html = renderToStaticMarkup(createElement(RichMarkdown, { content }));
    expect((html.match(/href="https:\/\/github\.com\/dcc-mcp\/dcc-mcp-desktop\/pull\/87"/g) ?? [])).toHaveLength(2);
    expect(html).toContain('https://github.com/dcc-mcp/dcc-mcp-desktop/pull/87');
  });
});
