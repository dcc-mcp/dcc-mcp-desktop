import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RichMarkdown } from '../RichMarkdown';
import { GeneratedImageCard } from './GeneratedImageCard';
import { MathExpression, safeWidget } from './TranscriptBlocks';

const html = (content: string, streaming = false) =>
  renderToStaticMarkup(h(RichMarkdown, { content, streaming, onSelectAgUiChoice: vi.fn() }));
const block = (lang: string, body: string, closed = true) =>
  '```' + lang + '\n' + body + (closed ? '\n```' : '');
const choice = JSON.stringify({ type: 'choices', title: 'Pick one', options: ['First', 'Second'] });
const tool = JSON.stringify({ schema: 'auroraview.activity/v1', id: 'call', kind: 'tool',
  name: 'Read mesh', input: 'hidden input', status: 'completed', output: 'Mesh found' });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('streamed transcript blocks', () => {
  it('preserves Markdown, tables and code around shared read-only activity and diff cards', () => {
    const source = [
      '# Review', '| A | B |\n|---|---|\n| 1 | **mesh** |', block('ts', 'const x = 1;'),
      block('auroraview-tool', tool), block('diff', '@@ -1 +1 @@\n-old\n+new'),
      block('auroraview-command', JSON.stringify({ kind: 'command', id: 'build', status: 'completed',
        command: 'compile', output: '<script>never()</script>', cwd: '/private/path' })),
    ].join('\n\n');
    const final = html(source);
    expect(final).toContain('<table');
    expect(final).toContain('mesh');
    expect(final).toContain('av-agent-activity-card');
    expect(final).toContain('data-kind="tool"');
    expect(final).toContain('data-kind="command"');
    expect(final).toContain('av-agent-diff');
    expect(final).not.toMatch(/hidden input|<script|private\/path/);
    expect(html(source, true)).toBe(final.replace('aria-busy="false"', 'aria-busy="true"'));
  });

  it('requires a closed, valid widget before exposing controls and keeps unsupported content readable', () => {
    const pending = html(block('ag-ui', choice, false), true);
    expect(pending).not.toContain('av-agent-choice');
    const ready = html(block('ag-ui', choice), true);
    expect(ready).toContain('av-agent-choice');
    expect(ready).toContain('First');
    expect(html(block('ag-ui', '{"type":"future","text":"fallback"}'))).toContain('fallback');
    expect(html(block('auroraview-tool', tool, false), true)).not.toContain('av-agent-activity-card');
    expect(html(block('ag-ui', '{"type":"choices","options":[null]}'))).not.toContain('av-agent-choice');
    expect(html(block('ag-ui', '{"type":"file-card","path":"docs/report.pdf"}'))).toContain('av-agent-attachment');
  });

  it('keeps unclosed fences inert when their container ends before later blocks', () => {
    const quote = (text: string) => text.split('\n').map(line => '> ' + line).join('\n');
    const source = [
      quote(block('ag-ui', choice, false)), 'Outside the quote',
      '- ~~~auroraview-tool\n  ' + tool, 'Outside the list',
      quote('$$\na + b'), 'After math',
    ].join('\n\n');
    for (const streaming of [true, false]) {
      const rendered = html(source, streaming);
      expect(rendered).not.toMatch(/av-agent-choice|av-agent-activity-card|hidden input|block max-w-full overflow-x-auto/);
      expect(rendered).toContain('Outside the quote');
      expect(rendered).toContain('Outside the list');
      expect(rendered).toContain('After math');
      expect(rendered).toContain('a + b');
    }
    const mixed = html([source, quote(block('ag-ui', choice)), quote('$$\na + b\n$$'), 'Outside'].join('\n\n'), true);
    expect(mixed.match(/av-agent-choice-card/g)).toHaveLength(1);
    expect(mixed.match(/block max-w-full overflow-x-auto/g)).toHaveLength(1);
  });

  it('keeps tool arguments private even while a fence is incomplete or malformed', () => {
    for (const snippet of [block('auroraview-tool', tool, false), block('auroraview-tool', tool.slice(0, -2))]) {
      expect(html(snippet, true)).not.toContain('hidden input');
    }
    const nested = block('ag-ui', choice, false).split('\n').map(line => '> ' + line).join('\n');
    expect(html(nested, true)).not.toContain('av-agent-choice');
  });

  it('renders unsupported file widgets as safe metadata without open controls or private paths', () => {
    for (const path of ['file:///private/test.exe', 'C:/private/test.cmd', '../private/notes.txt', 'file:///private/demo.html']) {
      const file = block('ag-ui', JSON.stringify({ type: 'file-card', path, name: 'notes.txt' }));
      const changed = block('ag-ui', JSON.stringify({ type: 'changed-files', files: [{ path }] }));
      for (const content of [file, changed]) {
        const rendered = renderToStaticMarkup(h(RichMarkdown, { content, onOpenFile: vi.fn() }));
        expect(rendered).not.toMatch(/private|<button|<iframe|<script/);
      }
    }
  });

  it('keeps executable and unsupported file links inert without displaying their directory', () => {
    for (const path of ['file:///C:/private/test.exe', 'file:///private/launch.cmd', 'file:///private/unknown.xyz']) {
      const rendered = renderToStaticMarkup(h(RichMarkdown, {
        content: '[Download](' + path + ')', onOpenFile: vi.fn(),
      }));
      expect(rendered).toContain('Download');
      expect(rendered).not.toMatch(/<button|private|href=/);
    }
  });

  it('never mounts an app from a fence or interprets raw HTML as controls', () => {
    const invalid = html(block('mcp-app', '<iframe src="file:///private/demo"></iframe>'));
    expect(invalid).toContain('MCP App');
    expect(invalid).not.toMatch(/<iframe|private|srcdoc/);
    expect(html('<script>alert(1)</script>\n\n<img src="file:///unsafe">')).not.toMatch(/<script|<img/);
    expect(safeWidget({ type: 'link-card', url: 'javascript:alert(1)' }, 'link-card')).toBe(false);
    expect(safeWidget({ type: 'link-card', url: 'no url' }, 'link-card')).toBe(false);
    expect(safeWidget({ type: 'link-card', url: 'https://docs.example/guide' }, 'link-card')).toBe(true);
    expect(safeWidget({ type: 'choices', fields: [], options: ['x'] }, 'choices')).toBe(false);
    expect(safeWidget({ type: 'choices', options: [{ label: 'x', value: 'v' }] }, 'choices')).toBe(true);
    expect(safeWidget({ type: 'form', fields: [{ key: '__proto__', label: 'invalid' }] }, 'form')).toBe(false);
    expect(safeWidget({ type: 'form', fields: [{ key: 'step', label: 'Step', min: 0, max: 4, step: 1,
      type: 'select', choices: ['a', 'b'] }] }, 'form')).toBe(true);
    expect(safeWidget({ type: 'changed-files', files: [{ path: 'src/test.ts', added: 3 }] }, 'changed-files')).toBe(true);
    expect(safeWidget({ type: 'changed-files', files: [{ path: '', added: NaN }] }, 'changed-files')).toBe(false);
  });

  it('projects real inline and display math without executing untrusted TeX', async () => {
    const math = html('Inline $x^2$\n\n$$\na + b\n$$');
    expect(math).toContain('x^2');
    expect(math).not.toContain('$x^2$');
    expect(math).toContain('overflow-x-auto');
    expect(html('$$\na + b', true)).not.toContain('block max-w-full overflow-x-auto');
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const katex = (await import('katex')).default;
    expect(katex.renderToString('y=2', { output: 'mathml', trust: false })).toContain('<math');
    const render = vi.spyOn(katex, 'render').mockImplementation(() => {});
    const target = { textContent: '' };
    let view: ReturnType<typeof create>;
    await act(async () => { view = create(h(MathExpression, { value: 'y=2', display: true }), {
      createNodeMock: () => target,
    }); });
    await vi.waitFor(() => expect(render).toHaveBeenCalledWith('y=2', target, expect.objectContaining({
      trust: false, output: 'mathml', maxExpand: 256, displayMode: true,
    })));
    render.mockImplementationOnce(() => { throw new Error('Invalid expression'); });
    await act(async () => view.update(h(MathExpression, { value: 'invalid' })));
    await vi.waitFor(() => expect(target.textContent).toBe('invalid'));
    await act(async () => view.update(h(MathExpression, { value: 'x'.repeat(8193) })));
    expect(render).toHaveBeenCalledTimes(2);
    act(() => view.unmount());
  });

  it('only publishes genuine progress and validated raster output', () => {
    const render = (status: 'generating' | 'done' | 'failed', imageUrl?: string, progressPct?: number) =>
      renderToStaticMarkup(h(GeneratedImageCard, { meta: { status, imageUrl, progressPct, prompt: 'Sketch' } }));
    expect(render('generating')).not.toMatch(/progressbar|55%|62%|Gemini|Blender/);
    expect(render('generating', undefined, 0)).toContain('aria-valuenow="0"');
    expect(render('generating', undefined, 37)).toContain('aria-valuenow="37"');
    expect(render('failed')).not.toContain('data-active="true"');
    expect(render('done', 'file:///private.png')).not.toMatch(/<img|private/);
    expect(render('done', 'https://host.example/img.png')).not.toContain('<img');
    expect(render('done', 'data:image/png;base64,iVBORw0KGgo=')).toContain('download="image.png"');
  });
});
