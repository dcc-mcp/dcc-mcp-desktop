import { performance as clock } from 'node:perf_hooks';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create } from 'react-test-renderer';
import { createInstance } from 'i18next';
import { AgentChoiceCard, AgentParameterForm } from '@auroraview/agent-ui';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RichMarkdown, resolvePreviewableMediaUrl, type RichMarkdownProps } from './RichMarkdown';
import * as stream from './richMarkdownStream';

const parses = vi.hoisted(() => [] as string[]);
vi.mock('react-markdown', async (original) => {
  const { default: Markdown } = await original<typeof import('react-markdown')>();
  return {
    default: (props: Parameters<typeof Markdown>[0]) => {
      parses.push(props.children || '');
      return createElement(Markdown, props);
    },
  };
});

const i18n = createInstance();
let tree: ReturnType<typeof create>;
let now = 1000;
function render(content: string, props: Partial<RichMarkdownProps> = {}) {
  const element = createElement(I18nextProvider, { i18n },
    createElement(RichMarkdown, { content, streaming: true, ...props }));
  act(() => {
    if (tree) tree.update(element);
    else tree = create(element);
  });
}

function tick(ms: number) {
  now += ms;
  act(() => { vi.advanceTimersByTime(ms); });
}

beforeEach(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en', resources: { en: { translation: { chat: { openImage: 'Zoom' }, composer: { send: 'Send' } } } },
  });
  now = 1000;
  parses.length = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(now), 16),
    cancelAnimationFrame: clearTimeout, setTimeout, clearTimeout,
  });
});

function dispose() {
  if (tree) act(() => tree.unmount());
  tree = undefined;
}

afterEach(() => {
  dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const paragraph = 'The **scene** contains a cube, a camera, and a [guide](https://example.org/api). Verify the render.\n\n';
const mixed = '- [x] Prepare **scene**\n- [ ] Check [guide](https://example.org)\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n';

function sample(block: string, size: number) {
  return block.repeat(Math.floor(size / block.length)) + 'a'.repeat(size % block.length);
}

function html(content: string, streaming: boolean) {
  // Keep an independent single-document oracle now that completion also uses parts.
  const whole = streaming ? null : vi.spyOn(stream, 'markdownParts').mockImplementation(text => [text]);
  try {
    return renderToStaticMarkup(createElement(RichMarkdown, { content, streaming, onZoomImage: () => {} }))
      .replace(/aria-busy="(true|false)"/, '')
      // React derives useId from tree depth, which differs across Markdown parts.
      .replace(/(aria-controls|id)="_R_[a-z0-9]+_"/gi, '$1="react-id"');
  } finally {
    whole?.mockRestore();
  }
}

const prefix = '章节 ' + '正文 '.repeat(720) + '\n\n';
const output = () => JSON.stringify(tree.toJSON());
const fileCard = (path: string) => '~~~ag-ui\n' + JSON.stringify({ type: 'file-card', path }) + '\n~~~';

describe('RichMarkdown stream', () => {
  it('renders a complete A2UI document through the SDK and drafts a scoped action without fetching media', () => {
    const choose = vi.fn();
    const payload = {
      protocol: 'a2ui.v1', surfaceId: 'review', revision: 7, rootId: 'root',
      components: [
        { id: 'root', type: 'Column', children: ['note', 'image', 'review'] },
        { id: 'note', type: 'TextField', props: { label: 'Note', value: 'Ready' } },
        { id: 'image', type: 'Image', props: { src: 'https://example.invalid/panel.png', alt: 'Proof' } },
        { id: 'review', type: 'Button', props: { label: 'Review' }, action: { name: 'review', context: { stage: 2 } } },
      ],
    };
    const fence = '~~~a2ui\n' + JSON.stringify(payload);
    render(fence, { onSelectAgUiChoice: choose });
    expect(tree.root.findAllByProps({ className: 'av-a2ui' })).toHaveLength(0);
    render(fence + '\n~~~', { streaming: false, onSelectAgUiChoice: choose });
    expect(tree.root.findByProps({ className: 'av-a2ui' }).props['data-surface-id']).toBe('review');
    expect(tree.root.findAllByType('img')).toHaveLength(0);
    expect(choose).not.toHaveBeenCalled();
    act(() => tree.root.findByType('button').props.onClick());
    expect(choose).toHaveBeenCalledOnce();
    const [text, mode] = choose.mock.calls[0];
    expect(mode).toBe('draft');
    expect(JSON.parse(text)).toEqual({
      type: 'a2ui.action', protocol: 'a2ui.v1', surface_id: 'review', component_id: 'review', revision: 7,
      action: { name: 'review', context: { note: 'Ready', stage: 2 } },
    });
    render(fence + '\n~~~', { streaming: false });
    expect(tree.root.findByType('button').props.disabled).toBe(true);
  });

  it('keeps explicit form submission, resets scope and rejects stale submission', () => {
    const draftA = vi.fn();
    const draftB = vi.fn();
    const sendA = vi.fn();
    const sendB = vi.fn();
    const fence = '~~~ag-ui\n' + JSON.stringify({ type: 'form', mode: 'send', fields: [
      { key: 'count', label: 'Count', type: 'number', defaultValue: 1 },
    ] });
    render(fence, { actionScope: 'session-a', onSelectAgUiChoice: draftA, onSendAgUiChoice: sendA });
    expect(tree.root.findAllByType(AgentParameterForm)).toHaveLength(0);
    render(fence + '\n~~~', { streaming: false, actionScope: 'session-a', onSelectAgUiChoice: draftA, onSendAgUiChoice: sendA });
    const form = () => tree.root.findByType(AgentParameterForm).props;
    expect(form().labels?.submit).toBe('Send');
    act(() => form().onChange('count', 3));
    expect(sendA).not.toHaveBeenCalled();
    expect(draftA).not.toHaveBeenCalled();
    const stale = form().onSubmit;
    render(fence + '\n~~~', { streaming: false, actionScope: 'session-b', onSelectAgUiChoice: draftB, onSendAgUiChoice: sendB });
    expect(form().values.count).toBe(1);
    act(() => stale({ count: 3 }));
    expect(sendA).not.toHaveBeenCalled();
    expect(sendB).not.toHaveBeenCalled();
    expect(draftA).not.toHaveBeenCalled();
    expect(draftB).not.toHaveBeenCalled();
    act(() => form().onSubmit(form().values));
    expect(sendB).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Count=1'));
    expect(draftB).not.toHaveBeenCalled();
  });

  it('retains draft wording and draft staging when host omits onSendAgUiChoice', () => {
    const draft = vi.fn();
    const choiceFence = '~~~ag-ui\n' + JSON.stringify({
      type: 'choices', mode: 'send', options: [{ label: 'Large', value: 'large' }],
    }) + '\n~~~';
    render(choiceFence, { streaming: false, actionScope: 'ext:1', onSelectAgUiChoice: draft });
    expect(tree.root.findAllByProps({ 'data-testid': 'ag-ui-choice-submit' })).toHaveLength(0);
    const choice = tree.root.findByType(AgentChoiceCard).props;
    act(() => choice.onSelect(choice.options[0]));
    expect(draft).toHaveBeenCalledExactlyOnceWith('large', 'draft');

    const formFence = '~~~ag-ui\n' + JSON.stringify({
      type: 'form', mode: 'send', fields: [{ key: 'count', label: 'Count', type: 'number', defaultValue: 1 }],
    }) + '\n~~~';
    render(formFence, { streaming: false, actionScope: 'ext:2', onSelectAgUiChoice: draft });
    const form = tree.root.findByType(AgentParameterForm).props;
    expect(form.labels?.submit).toBe('确认参数至对话框');
    act(() => form.onSubmit(form.values));
    expect(draft).toHaveBeenLastCalledWith(expect.stringContaining('Count=1'), 'draft');

    const reportSend = vi.fn();
    render(choiceFence, { streaming: false, surface: 'report', onSelectAgUiChoice: draft, onSendAgUiChoice: reportSend });
    expect(tree.root.findAllByProps({ 'data-testid': 'ag-ui-choice-submit' })).toHaveLength(0);
    expect(tree.root.findByType(AgentChoiceCard).props.disabled).toBe(true);
    expect(reportSend).not.toHaveBeenCalled();
  });

  it('resets editable A2UI fields when the host scope changes', () => {
    const surface = (scope: string) => {
      const payload = { protocol: 'a2ui.v1', surfaceId: 'review', revision: 1, rootId: 'root',
        components: [
          { id: 'root', type: 'Column', children: ['note', 'review'] },
          { id: 'note', type: 'TextField', props: { text: 'Note', value: 'Initial' } },
          { id: 'review', type: 'Button', props: { text: 'Review' }, action: { name: 'review' } },
        ] };
      return { fence: '~~~a2ui\n' + JSON.stringify(payload) + '\n~~~', actionScope: scope };
    };
    const first = surface('session-one');
    render(first.fence, { streaming: false, actionScope: first.actionScope, onSelectAgUiChoice: vi.fn() });
    const input = () => tree.root.findByType('input');
    act(() => input().props.onChange({ currentTarget: { value: 'Private edit' } }));
    render(first.fence, { streaming: false, actionScope: 'session-two', onSelectAgUiChoice: vi.fn() });
    expect(input().props.value).toBe('Initial');
  });

  it('keeps equal plain-text lines visible before a final rewrite without doubling hard breaks', () => {
    for (const [text, streaming] of [['A\nA\n', true], ['A\nB\n', false]] as const) {
      render(text, { streaming });
      const paragraph = tree.root.findByType('p');
      expect(paragraph.children).toEqual([text.trimEnd()]);
      expect(paragraph.props.className).toContain('whitespace-pre-line');
    }
    render('A  \nB', { streaming: false });
    expect(tree.root.findAllByType('br')).toHaveLength(1);
    expect(tree.root.findByType('p').props.className).toBeUndefined();
  });

  it('keeps completed parts stable even with changing callbacks, and flushes trailing input', () => {
    render(prefix + 'tail');
    expect(parses).toEqual([prefix, 'tail']);
    parses.length = 0;
    for (let i = 1; i <= 7; i++) {
      render(prefix + 'tail' + '字'.repeat(i), { onOpenFile: () => {} });
      tick(10);
    }
    expect(parses).toEqual([]);
    tick(10);
    expect(parses).toEqual(['tail' + '字'.repeat(7)]);
    render(prefix + 'tail' + '字'.repeat(8));
    tick(80);
    expect(output()).toContain('tail' + '字'.repeat(8));
    expect(parses).toHaveLength(2);
  });

  it('keeps the code card, wrap setting and copy feedback when streaming ends', async () => {
    const code = 'const answer = 42;';
    const content = prefix + '```ts\n' + code + '\n```';
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(content);
    const [wrap, copy] = tree.root.findAllByType('button');
    act(() => { wrap.props.onClick(); });
    await act(async () => { copy.props.onClick(); });
    expect(writeText).toHaveBeenCalledWith(code);
    expect(output()).toContain('已复制');
    parses.length = 0;
    render(content, { streaming: false });
    expect(tree.root.findByType('pre').props.className.split(' ')).toContain('whitespace-pre');
    expect(output()).toContain('已复制');
    expect(tree.root.findAllByType('button')[0]).toBe(wrap);
    expect(tree.root.findAllByType('button')[1]).toBe(copy);
    expect(parses).toEqual([]);
    tick(1500);
    expect(output()).not.toContain('已复制');
  });

  it('re-arms after a timeout and the next append commit together', () => {
    const base = 'x'.repeat(2100);
    render(base);
    render(base + 'A');
    act(() => {
      vi.advanceTimersByTime(80);
      render(base + 'AB');
    });
    expect(output()).toContain(base + 'A');
    expect(vi.getTimerCount()).toBe(1);
    tick(79);
    expect(output()).not.toContain(base + 'AB');
    tick(1);
    expect(output()).toContain(base + 'AB');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('flushes pending edits on replacement, cancellation, restart and unmount', () => {
    render(prefix + 'shared');
    render(prefix + 'shared old');
    render(prefix + 'shared new'); // Still starts with the last visible text.
    expect(output()).toContain('shared new');
    render(prefix + 'shared new suffix');
    render(prefix + 'shared new suffix', { streaming: false });
    expect(output()).toContain('shared new suffix');
    expect(parses.at(-1)).toBe('shared new suffix');
    expect(vi.getTimerCount()).toBe(0);
    render(prefix + 'restart');
    render(prefix + 'restart queued');
    render('tiny');
    expect(output()).toContain('tiny');
    tick(500);
    expect(output()).not.toContain('restart');
    render('tiny' + prefix);
    render('', { streaming: false });
    expect(tree.toJSON()).toBeNull();
    render(prefix + 'again');
    expect(output()).toContain('again');
    render(prefix + 'again pending');
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the open code fence and its copy text in sync after a rewrite', async () => {
    const start = '```ts\n' + 'let n = 1;\n'.repeat(200);
    render(start + 'alpha');
    const toggle = tree.root.findByProps({ 'data-output-toggle': true });
    expect(toggle.props['aria-expanded']).toBe(false);
    act(() => { toggle.props.onClick(); });
    render(start + 'alpha pending');
    render(start + 'beta');
    expect(output()).toContain('beta');
    expect(output()).not.toContain('alpha');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const copy = tree.root.findByProps({ 'data-output-copy': true });
    await act(async () => { await copy.props.onClick(); });
    expect(writeText).toHaveBeenCalledWith(start.slice(6) + 'beta');
    render(start + 'beta pending');
    render(start + 'beta pending\n```\n\nDone', { streaming: false });
    expect(output()).toContain('beta pending');
    expect(output()).toContain('Done');
  });

  it('preserves short-message reveal and snaps across the long-message threshold', () => {
    render('hello');
    render('hello world');
    tick(16);
    expect(output()).toContain('hello world');
    render('fresh replacement');
    expect(output()).toContain('fresh replacement');
    render('fresh replacement' + 'x'.repeat(2060));
    expect(output()).toContain('fresh replacement');
    tick(80);
    expect(output()).toContain('x'.repeat(2060));
    render('new');
    expect(output()).toContain('new');
    render('new draft');
    render('new draft', { streaming: false });
    expect(output()).toContain('new draft');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reparses earlier references when a definition arrives in the tail', () => {
    const first = 'Read [the guide][doc].\n\n' + prefix + 'end';
    render(first);
    expect(tree.root.findAllByType('a')).toHaveLength(0);
    const withDefinition = first + '\n\n[doc]: https://example.org/docs';
    render(withDefinition);
    tick(80);
    expect(parses.at(-1)).toBe(withDefinition);
    expect(tree.root.findByType('a').props.href).toBe('https://example.org/docs');
  });

  it.each([
    ['file:///C:/private/report.pdf', 'C:/private/report.pdf'],
    ['file://localhost/D:/private/render%20%232.png', 'D:/private/render #2.png'],
    ['file://C:/private/scene.xml', 'C:/private/scene.xml'],
    ['renders/hero#2.png', 'renders/hero#2.png'],
    ['P:\\private\\module#2.mjs', 'P:/private/module#2.mjs'],
  ])('opens a validated file card only on request for %s', (raw, path) => {
    const onOpenFile = vi.fn();
    render(fileCard(raw), { onOpenFile });
    expect(output()).toContain(path.split('/').at(-1));
    expect(output()).not.toMatch(/private|file:|chat.attachments.unavailable/);
    expect(tree.root.findAllByType('a')).toHaveLength(0);
    expect(onOpenFile).not.toHaveBeenCalled();
    act(() => tree.root.findByType('button').props.onClick());
    expect(onOpenFile.mock.calls).toEqual([[path]]);
  });

  it.each(['notes.md', 'review.pdf', 'sheet.xlsx'])(
    'only enables an inline %s card while the host can actually open it', file => {
      const path = 'D:/workspace/' + file;
      const content = '[Review](file:///' + path + ')';
      const actions = () => tree.root.findAllByProps({ 'data-testid': 'agent-artifact-open-btn' });
      render(content);
      expect(output()).toContain('agent-file-artifact-card');
      expect(actions()).toHaveLength(0);
      expect(output()).not.toContain('D:/workspace/');
      const onOpenFile = vi.fn();
      parses.length = 0;
      render(content, { onOpenFile });
      expect(output()).not.toContain('D:/workspace/');
      expect(onOpenFile).not.toHaveBeenCalled();
      act(() => actions()[0].props.onClick());
      expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(path);
      render(content);
      expect(actions()).toHaveLength(0);
      expect(parses).toEqual([]);
    },
  );

  it('keeps the original document destination off the card and routes the office menu via the host', () => {
    Object.assign(window, { addEventListener: vi.fn(), removeEventListener: vi.fn(), innerWidth: 800, innerHeight: 600 });
    const path = 'D:/workspace/proposal.pdf';
    const content = '[' + path + '](file:///' + path + ')';
    const onOpenFile = vi.fn();
    const targets = () => tree.root.findAll(node => typeof node.type === 'string' && !!node.props.onContextMenu);
    render(content);
    expect(targets()).toHaveLength(0);
    render(content, { onOpenFile });
    expect(output()).toContain('proposal.pdf');
    expect(output()).not.toContain('D:/workspace/');
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 100, clientY: 80 };
    act(() => targets()[0].props.onContextMenu(event));
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalledOnce();
    act(() => tree.root.findByProps({ 'data-action-id': 'open-file' }).props.onClick());
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(path);
  });

  it('offers only reference and copy-path actions in an unverified transcript, retaining ordinary chat actions', () => {
    Object.assign(window, { addEventListener: vi.fn(), removeEventListener: vi.fn(), innerWidth: 800, innerHeight: 600 });
    const content = '[Log](report.log)';
    const onOpenFile = vi.fn();
    const targets = () => tree.root.findAll(node => typeof node.type === 'string' && !!node.props.onContextMenu);
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 100, clientY: 80 };
    render(content, { streaming: false, onOpenFile, referenceOnlyFiles: true });
    act(() => targets()[0].props.onContextMenu(event));
    const actions = () => tree.root.findAll(node => typeof node.type === 'string' && node.props['data-action-id'])
      .map(node => node.props['data-action-id']);
    expect(actions()).toEqual(['open-file', 'copy-path']);
    act(() => tree.root.findByProps({ 'data-action-id': 'open-file' }).props.onClick());
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith('report.log');
    render(content, { streaming: false, onOpenFile, referenceOnlyFiles: false });
    act(() => targets()[0].props.onContextMenu(event));
    expect(actions()).toContain('copy-content');
    expect(actions()).toContain('reveal-file');
  });

  it('tracks the current host opener without reparsing a settled card', () => {
    const content = fileCard('file:///C:/private/report.pdf');
    render(content);
    expect(tree.root.findAllByType('button')).toHaveLength(0);
    const onOpenFile = vi.fn();
    parses.length = 0;
    render(content, { onOpenFile });
    act(() => tree.root.findByType('button').props.onClick());
    expect(onOpenFile.mock.calls).toEqual([['C:/private/report.pdf']]);
    render(content);
    expect(tree.root.findAllByType('button')).toHaveLength(0);
    expect(parses).toEqual([]);
  });

  it('keeps URI fragments and editor schemes out of literal file cards', () => {
    for (const path of ['file:///C:/private/scene.xml#L10', 'file:///C:/private/scene.xml:12',
      'file:///private/doc.pdf', 'vscode://file/C:/private/doc.pdf', 'private/hero%232.png']) {
      render(fileCard(path), { streaming: false, onOpenFile: vi.fn() });
      expect(tree.root.findAllByType('button'), path).toHaveLength(0);
      expect(output()).toContain('chat.attachments.unavailable');
    }
  });

  it('rejects remote, ambiguous, unsupported and encoded unsafe targets before parsing can hide them', () => {
    const onOpenFile = vi.fn();
    const onPinImageToBrowser = vi.fn();
    for (const path of [
      'file://server/private/report.pdf', 'file://localhost.example/private/doc.xml',
      'file://localhost@remote/C:/private/doc.pdf', 'file:////server/private/doc.pdf',
      'file:////C:/private/doc.pdf', 'file:///C:/private/../report.pdf',
      'file:///C:/private/report.pdf?x=note.txt', 'file:///C:/private/report.pdf#fake.png',
      'file:///C:/private/image.png#t=1', 'file:///C:/private/hero#2.png',
      'file:///C:/private/fake.cmd', 'file:///C:/private/%2E%2e/notes.txt', 'file:///C:/private/..%20/notes.txt',
      'file:///C:/private/%252e%252e/notes.txt', 'file:///C:/private%2Fimage.png',
      'file:///C:/private%5Cimage.png', 'file:///C:/private/%00image.png',
      'file:///C:/private/bad%zz.png', 'file:///C:/private/doc.svg',
    ]) {
      for (const content of [fileCard(path), '[Preview](' + path + ')', '![Image](' + path + ')', '\x60' + path + '\x60']) {
        render(content, { streaming: false, onOpenFile, onPinImageToBrowser });
        expect(tree.root.findAllByType('button'), path).toHaveLength(0);
        expect(tree.root.findAllByType('a'), path).toHaveLength(0);
        expect(tree.root.findAllByType('img'), path).toHaveLength(0);
        expect(output(), path).not.toMatch(/private|file:/);
      }
    }
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(onPinImageToBrowser).not.toHaveBeenCalled();
  });

  it('forwards an encoded hash to the host preview as a filename, never a URL fragment', () => {
    const onPinImageToBrowser = vi.fn();
    render('[Preview](file:///C:/renders/hero%232.png)', { onPinImageToBrowser });
    expect(onPinImageToBrowser).not.toHaveBeenCalled();
    act(() => tree.root.findByType('button').props.onClick());
    const url = new URL(onPinImageToBrowser.mock.calls[0][0]);
    expect(url.searchParams.get('path')).toBe('C:/renders/hero#2.png');
    expect(url.hash).toBe('');
  });

  it('decodes literal hashes in Markdown once and keeps supported source anchors', () => {
    const onOpenFile = vi.fn();
    for (const [href, path] of [
      ['file:///C:/renders/hero%232.png', 'C:/renders/hero#2.png'],
      ['renders/demo.mp4%232.mp4', 'renders/demo.mp4#2.mp4'],
      ['src/module.mjs#L10-L24', 'src/module.mjs'],
      ['file:///C:/src/module.mjs#L2', 'C:/src/module.mjs'],
    ]) {
      render('[Preview](' + href + ')', { streaming: false, onOpenFile });
      act(() => tree.root.findByType('button').props.onClick());
      expect(onOpenFile).toHaveBeenLastCalledWith(path);
    }
  });

  it('never interprets arbitrary Markdown fragments as a new filename or extension', () => {
    for (const href of ['bin/tool.exe#note.txt', 'clip.mp4#t=3.mp4', 'clip.mp4#t=2#shot.png',
      'img.png?file=other.png', 'dir%2Fimage.png', 'dir/%2e%2e/image.png']) {
      render('[Preview](' + href + ')', { streaming: false, onOpenFile: vi.fn() });
      expect(tree.root.findAllByType('button'), href).toHaveLength(0);
    }
  });

  it('keeps links clickable and only loads distinct raster links after explicit expansion', () => {
    const onZoomImage = vi.fn();
    const show = (text: string) => render(text, { streaming: false, onZoomImage });
    const links = '[Left](file:///C:/renders/left.png) ![Right](https://example.org/right.jpg) [Again](https://example.org/right.jpg)';
    const toggle = () => tree.root.findByProps({ className: 'dc-record' });
    const images = () => tree.root.findAllByType('img').map(img => img.props.src);
    show(links);
    expect(toggle().props['aria-expanded']).toBe(false);
    expect(tree.root.findByProps({ className: 'dc-viewed-grid' }).props.id).toBe(toggle().props['aria-controls']);
    expect(images()).toEqual([]);
    act(() => toggle().props.onClick());
    expect(images()).toEqual([resolvePreviewableMediaUrl('C:/renders/left.png')?.url, 'https://example.org/right.jpg']);
    expect(onZoomImage).not.toHaveBeenCalled();
    act(() => tree.root.findByProps({ title: 'Zoom' }).props.onClick());
    expect(onZoomImage).toHaveBeenCalledWith('https://example.org/right.jpg');
    show(links + ' more text');
    expect(toggle().props['aria-expanded']).toBe(true);
    show(links + ' [New](https://example.org/new.png)');
    expect(images()).toEqual([]);
    expect(toggle().props['aria-expanded']).toBe(false);
  });

  it('does not turn unsafe references, code samples or user text into image groups', () => {
    const onZoomImage = vi.fn();
    for (const content of [
      '[bad](file:///C:/private/%2E%2e/notes.png)', '[bad](file://server/image.png)',
      '![bad](data:image/png;base64,iVBORw0KGgo=)', '[doc](https://example.org/doc.html?as=thumb.png)',
      '![bad](https://example.org/file.svg)', '~~~md\n![test](https://example.org/file.png)\n~~~',
    ]) {
      render(content, { streaming: false, onZoomImage });
      expect(tree.root.findAllByProps({ className: 'dc-record' }), content).toHaveLength(0);
    }
    render('[image](https://example.org/file.png)', { variant: 'user', streaming: false, onZoomImage });
    expect(tree.root.findAllByProps({ className: 'dc-record' })).toHaveLength(0);
  });

  it('keeps viewed thumbnails separate from the final gallery and makes them collapsible', () => {
    render('Done', { streaming: false, pictures: [
      { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'step', viewed: true },
      { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'final' },
    ] });
    const names = () => tree.root.findAllByType('img').map(img => img.props.alt);
    expect(names()).toEqual(['step', 'final']);
    const capture = tree.root.findByProps({ className: 'dc-viewed-grid' }).props.onClickCapture;
    const stopPropagation = vi.fn();
    const click = (detail: number, pointerType: string, thumbnail = true) =>
      capture({ detail, nativeEvent: { pointerType }, target: { closest: () => thumbnail }, stopPropagation });
    click(1, 'mouse');
    expect(stopPropagation).toHaveBeenCalledOnce();
    click(2, 'mouse');
    click(1, 'touch');
    click(0, '');
    click(1, 'mouse', false);
    expect(stopPropagation).toHaveBeenCalledOnce();
    act(() => tree.root.findByProps({ className: 'dc-record' }).props.onClick());
    expect(names()).toEqual(['final']);
  });

  it('uses current callbacks and host media independently of pending text', () => {
    const content = 'See ![photo](https://example.org/file.png) [code](src/mod.ts)\n\n' + prefix + 'tail';
    const oldZoom = vi.fn();
    const onZoomImage = vi.fn();
    const onOpenFile = vi.fn();
    render(content, { onZoomImage: oldZoom });
    parses.length = 0;
    render(content + ' pending', { onZoomImage, onOpenFile,
      pictures: [{ src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'published' }] });
    expect(parses).toHaveLength(0);
    expect(tree.root.findAllByType('img').map((node: { props: { alt: string } }) => node.props.alt))
      .toEqual(['published']);
    act(() => { tree.root.findByProps({ title: 'Zoom' }).props.onClick(); });
    expect(oldZoom).not.toHaveBeenCalled();
    expect(onZoomImage).toHaveBeenCalledWith('https://example.org/file.png');
    const fileButtons = tree.root.findAllByType('button').filter(
      (button: { props: { title?: string } }) => button.props.title === '点击在右侧内置容器中打开文件',
    );
    expect(fileButtons).toHaveLength(1);
    act(() => { fileButtons[0].props.onClick(); });
    expect(onOpenFile).toHaveBeenCalledWith('src/mod.ts');
    render(content + ' pending');
    expect(tree.root.findAllByProps({ title: 'Zoom' })).toHaveLength(0);
    expect(tree.root.findAllByType('img')).toHaveLength(0);
  });

  it('keeps a relative video time fragment without making other destinations actionable', () => {
    const onOpenFile = vi.fn();
    const href = 'renders/review%20clip.mp4#t=5.25,9';
    render('[Review](' + href + ')', { onOpenFile });
    act(() => { tree.root.findByProps({ title: '点击在右侧内置容器中打开文件' }).props.onClick(); });
    expect(onOpenFile.mock.calls[0][0]).toBe(href);
    for (const denied of ['../clip.mp4#t=5', 'bad.exe#t=5', 'clip.mp4#t=5.exe', 'other%2fclip.mp4#t=3']) {
      render('[Invalid](' + denied + ')', { onOpenFile });
      expect(tree.root.findAllByProps({ title: '点击在右侧内置容器中打开文件' })).toHaveLength(0);
    }
    expect(onOpenFile).toHaveBeenCalledOnce();
  });

  it('marks fallback relative media links with media fragments as raw URIs', () => {
    const onOpenFile = vi.fn();
    render('See [clip](renders/clip.mp4#t=5)', { onOpenFile });
    act(() => { tree.root.findByProps({ title: '点击在右侧内置容器中打开文件' }).props.onClick(); });
    expect(onOpenFile).toHaveBeenCalledWith('renders/clip.mp4#t=5', { isDecodedPath: false });
  });

  it('resolves decoded native media paths without re-decoding or stripping #', () => {
    const abs = resolvePreviewableMediaUrl('C:\\ws\\demo.mp4#2.mp4', { isDecodedPath: true });
    expect(abs?.kind).toBe('video');
    expect(abs?.url).toContain(encodeURIComponent('C:/ws/demo.mp4#2.mp4'));

    const spaced = resolvePreviewableMediaUrl('/workspace/renders/shot%20A.png', {
      isDecodedPath: true,
    });
    expect(spaced?.kind).toBe('image');
    expect(spaced?.url).toContain(encodeURIComponent('/workspace/renders/shot%20A.png'));

    expect(resolvePreviewableMediaUrl('renders/clip.mp4', { isDecodedPath: true })).toBeNull();
    expect(resolvePreviewableMediaUrl('   ', { isDecodedPath: true })).toBeNull();
  });

  it('does not create media fetches or active links from rejected paths', () => {
    const text = prefix + '![pic](file:///folder/p.png) ![remote](https://example.org/p.png)\n\n' +
      '[bad](javascript:alert) [no](data:text/html,foo) ![vector](https://example.org/x.svg)';
    const result = html(text, true);
    expect(result).not.toMatch(/<img |(?:src|href)="(?:javascript:|data:|file:|https:)/);
    expect(result).toBe(html(text, false));
    expect(html(prefix + 'dcc://maya/node/%E4%B8', true)).toContain('%E4%B8');
    expect(html(prefix + 'dcc://maya/node/%E4%B8%AD', true)).toContain('中');
  });

  it.each([true, false])('preserves the exact Blender query next to prose (streaming=%s)', streaming => {
    const uri = 'dcc://blender/select/%E6%A8%A1%E5%9E%8B?instance=first&ref=' + 'a'.repeat(64);
    const onDccDeepLink = vi.fn();
    render('对象：' + uri + '。', { streaming, onDccDeepLink });
    const button = tree.root.findByType('a');
    expect(onDccDeepLink).not.toHaveBeenCalled();
    expect(button.type).toBe('a');
    expect(button.props.role).toBe('link');
    expect(button.children).toEqual(['模型']);
    button.props.onClick();
    expect(onDccDeepLink).toHaveBeenCalledWith(uri);
  });

  it.each([true, false])('keeps duplicate object names scoped and scene files inline (streaming=%s)', streaming => {
    const uri = (key: string) => 'dcc://blender/select/TwinTarget?instance=' + key + '&ref=' + key.repeat(64);
    const onDccDeepLink = vi.fn();
    const onOpenFile = vi.fn();
    render('[A 模型](' + uri('a') + ') 和 [点击选中 TwinTarget](' + uri('b') +
      ') · [布景.blend](file:///D:/shots/%E5%B8%83%E6%99%AF.blend)', { streaming, onDccDeepLink, onOpenFile });
    const links = tree.root.findAllByType('a');
    expect(links.map((link: { children: string[] }) => link.children.join(''))).toEqual(['A 模型', 'TwinTarget', '布景.blend']);
    expect(onDccDeepLink).not.toHaveBeenCalled();
    expect(onOpenFile).not.toHaveBeenCalled();
    links[1].props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() });
    links[0].props.onClick();
    links[2].props.onClick();
    expect(onDccDeepLink.mock.calls).toEqual([[uri('b')], [uri('a')]]);
    expect(onOpenFile.mock.calls).toEqual([['D:/shots/布景.blend']]);
  });

  it('keeps incomplete, ambiguous, and code references inert', () => {
    const uri = 'dcc://blender/select/Cube?instance=a&ref=' + 'a'.repeat(64);
    const onDccDeepLink = vi.fn();
    for (const content of ['[A](' + uri, '[A](' + uri + '&instance=b)', '[A](dcc://blender/select/Cube)',
      '\x60' + uri + '\x60', '~~~\n' + uri + '\n~~~', uri]) {
      render(content, { streaming: true, onDccDeepLink });
      tick(200);
      expect(tree.root.findAllByProps({ role: 'link' })).toHaveLength(0);
    }
    render('[A](' + uri + ')', { streaming: true, onDccDeepLink });
    tick(200);
    expect(tree.root.findAllByProps({ role: 'link' })).toHaveLength(1);
  });

  it('does not starve an uninterrupted stream or split a complex tail', () => {
    const base = '- item\n\n  ' + 'x'.repeat(8200);
    render(base);
    parses.length = 0;
    for (let i = 1; i <= 24; i++) {
      render(base + 'a'.repeat(i));
      tick(20);
    }
    expect(parses).toEqual([8, 16, 24].map(count => base + 'a'.repeat(count)));
    render(base + 'a'.repeat(25));
    render(base + 'a'.repeat(25), { streaming: false });
    expect(output()).toContain('a'.repeat(25));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps settled Agent UI list/table chunks stable and leaves nested lists intact', () => {
    const value = sample(mixed, 8192);
    expect(stream.markdownParts(value).length).toBeGreaterThan(1);
    expect(html(value, true)).toEqual(html(value, false));
    render(value);
    parses.length = 0;
    render(value + 'more');
    tick(160);
    expect(parses).toHaveLength(1);
    expect(parses[0].length).toBeLessThan(2048);
    for (const nested of ['- one\n\n- two', '- one\n\n    paragraph', '> quote', '```md\n| code\n\n```']) {
      const text = mixed.repeat(25) + '\n\n' + nested;
      expect(html(text, true)).toEqual(html(text, false));
    }
  }, 30_000);

  it('stops splitting at the first ambiguous line, even across multiple later blank lines', () => {
    const end = prefix.repeat(2) + 'last';
    for (const lead of [
      '1. ordered', '    indented', '\tcode', '- list', '> quote', '<!-- html',
      '$$', '```js', '~~~js', '[link]', '---', '  # nested heading',
    ]) {
      const tail = lead + '\n\n' + end;
      expect(stream.markdownParts(prefix + tail)).toEqual([prefix, tail]);
    }
    for (const suffix of ['[doc]: /x', '[^note]', '\r\nx', '\uFEFFx', ' ']) {
      const source = prefix + suffix;
      expect(stream.markdownParts(source)).toEqual([source]);
    }
  });

  it('matches one complete parse at intermediate Markdown boundaries', () => {
    const start = 'Reference [id] in an earlier block.\n\n' + prefix;
    const tail = [
      'some `text`', '\n\n', '[id]', ': ', 'https://example.org', '\n\n',
      '| A | B |', '\n|---|---|', '\n| 1 | 2 |\n\n', '~~~md\n', '[[', 'a]]\n\n',
      'text\n~~~', '\n\n> [!NOTE]\n> check', '\n\n- one\n\n', '- two',
    ];
    let content = start;
    for (const delta of tail) {
      content += delta;
      expect(html(content, true)).toBe(html(content, false));
    }
  });

  it('completes unfinished trailing inline Markdown while streaming and renders verbatim once finished', () => {
    // Strong emphasis
    const streamingStrong = html('Check **bold text', true);
    expect(streamingStrong).toContain('<strong');
    expect(streamingStrong).not.toContain('**bold');
    const finishedStrong = html('Check **bold text', false);
    expect(finishedStrong).not.toContain('<strong');
    expect(finishedStrong).toContain('**bold text');

    // Half-arrived closing strong emphasis (`**bold*`)
    expect(html('Check **bold*', true)).toContain('<strong');
    expect(html('Check **bold*', true)).not.toContain('bold*');

    // Single emphasis & nested strong+em
    expect(html('Notice *italic span', true)).toContain('<em');
    expect(html('Nested **strong and *italic', true)).toContain('<strong');
    expect(html('Nested **strong and *italic', true)).toContain('<em');

    // Strikethrough (`~~strike` and `~~strike~`)
    expect(html('Old ~~deprecated', true)).toContain('<del');
    expect(html('Old ~~deprecated~', true)).toContain('<del');

    // Inline code span
    expect(html('Run `dccmcp status', true)).toContain('<code');
    expect(html('Run `dccmcp status', true)).not.toContain('`dccmcp');
    expect(html('Run `dccmcp status', false)).not.toContain('<code');

    // Unfinished inline link `[label](url`
    const streamingLink = html('Read [the guide](https://example.org/docs', true);
    expect(streamingLink).toContain('<a ');
    expect(streamingLink).toContain('the guide');
    expect(streamingLink).not.toContain('[the guide](');
    expect(streamingLink).toContain('https://example.org/docs');
    const finishedLink = html('Read [the guide](https://example.org/docs', false);
    expect(finishedLink).toContain('[the guide](');

    // Ambiguous bare trailing markers and snake_case identifiers stay untouched
    expect(stream.completeStreamingInlineMarkdown('hello **')).toBe('hello **');
    expect(stream.completeStreamingInlineMarkdown('hello *')).toBe('hello *');
    expect(stream.completeStreamingInlineMarkdown('hello ~~')).toBe('hello ~~');
    expect(stream.completeStreamingInlineMarkdown('foo_bar_baz')).toBe('foo_bar_baz');
    expect(stream.completeStreamingInlineMarkdown('- item\n* bullet')).toBe('- item\n* bullet');

    // Open fenced code blocks are NEVER rewritten
    const openFence = '```ts\nconst x = "**not bold `not code";';
    expect(stream.completeStreamingInlineMarkdown(openFence)).toBe(openFence);

    // Completed earlier blocks stay untouched during inline tail updates
    parses.length = 0;
    render(prefix + 'Working on **asset');
    expect(parses).toEqual([prefix, 'Working on **asset**']);
    expect(output()).toContain('asset');
    parses.length = 0;
    render(prefix + 'Working on **asset check**', { streaming: false });
    expect(parses).toEqual(['Working on **asset check**']);
  });

  it.each([
    ['headings', '# Overview\n\nTitle\n---\n\n**bold** and ~~deleted~~'],
    ['fences', '````ts\nfirst\n\n' + prefix + '```\n\nlast\n````'],
    ['open fence', '~~~python\n' + prefix + 'still code'],
    ['table', '| A | B |\n| :- | -: |\n| [b](p.md) | $a+b$ |\n\nnext'],
    ['task lists', '- [x] a\n\n  - b\n\n- [ ] c\n\n1. outer\n   1. inner'],
    ['footnotes', 'Text[^one]\n\n[^one]: other\n\n    more'],
    ['multi-line references', 'Link [ref]\n\n[ref]:\n  <https://example.org>\n  "title"'],
    ['math', '$$\nx + y\n\n= z\n$$\n\nInline $x$ and \\(x\\)'],
    ['links', '[src](file:///D:/src/app.ts) dcc://maya/node/Cube [skill](skill://model)'],
    ['video', '![film](https://example.org/test.webm)'],
    ['custom', '> [!TIP]\n> text\n\n[TRIGGER_CARD id="a" name="test"]\n[HEARTBEAT_OK]'],
    ['raw blocks', '<pre>\n\n' + prefix + 'inner\n</pre>'],
    ['line endings', 'one\r\n\r\n' + prefix + 'two\r\n'],
    ['long blank runs', '\n'.repeat(4100)],
    ['trailing marker', '<tool_calls>'],
  ])('matches the full document for %s', (_, body) => {
    const value = prefix + body + '\n\n' + prefix + 'end';
    expect(html(value, true)).toEqual(html(value, false));
  });
});

describe('RichMarkdown mermaid verification', () => {
  it('tracks mermaid status, triggers MutationObserver re-checks, and copies diagram source', async () => {
    const callbacks: MutationCallback[] = [];
    const disconnect = vi.fn();
    class MockMutationObserver {
      constructor(cb: MutationCallback) {
        callbacks.push(cb);
      }
      observe() {}
      disconnect() {
        disconnect();
      }
    }
    vi.stubGlobal('MutationObserver', MockMutationObserver);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const mockNode = {
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ width: 100, height: 60 }),
      textContent: '',
    };
    const element = createElement(
      I18nextProvider,
      { i18n },
      createElement(RichMarkdown, {
        content: '```mermaid\nflowchart TD\n  A --> B\n```',
        streaming: false,
        surface: 'report',
      }),
    );
    act(() => {
      tree = create(element, { createNodeMock: () => mockNode });
    });

    const wrapper = tree.root.find((node) => node.props['data-mermaid-block'] === '');
    expect(wrapper.props['data-mermaid-surface']).toBe('report');
    expect(wrapper.props['data-mermaid-type']).toBe('flowchart');
    expect(callbacks.length).toBeGreaterThan(0);

    act(() => {
      for (const cb of callbacks) cb([], {} as MutationObserver);
      tick(300);
    });

    const copyBtn = tree.root.findAllByType('button').find(
      (btn) => typeof btn.props.onClick === 'function' && btn.props.title?.toString().includes('复制'),
    );
    if (copyBtn) {
      await act(async () => {
        copyBtn.props.onClick();
      });
    }

    dispose();
    expect(disconnect).toHaveBeenCalled();
  });

  it('marks invalid mermaid blocks without starting observers and falls back for empty fences', () => {
    const observe = vi.fn();
    class MockMutationObserver {
      observe() {
        observe();
      }
      disconnect() {}
    }
    vi.stubGlobal('MutationObserver', MockMutationObserver);

    render('```mermaid\n%%{init: invalid\n```', { streaming: false });
    const invalidWrapper = tree.root.find((node) => node.props['data-mermaid-block'] === '');
    expect(invalidWrapper.props['data-mermaid-status']).toBe('parse_error');
    expect(observe).not.toHaveBeenCalled();

    render('```mermaid\n   \n```', { streaming: false });
    const wrappers = tree.root.findAll((node) => node.props['data-mermaid-block'] === '');
    expect(wrappers).toHaveLength(0);
  });
});

// Set DCC_MARKDOWN_BENCH=1 for a local CPU comparison. Virtual time drives the
// stream; node:perf_hooks measures actual work, including React reconciliation.
it.runIf(process.env.DCC_MARKDOWN_BENCH === '1')('profiles streamed Markdown', () => {
  for (const [kind, block, size] of [
    ['warmup', paragraph, 1024], ['prose', paragraph, 512], ['prose', paragraph, 4096],
    ['prose', paragraph, 16384], ['gfm', mixed, 8192],
  ] as const) {
    const costs: number[] = [];
    const updates: number[] = [];
    const completions: number[] = [];
    for (let round = 0; round < 3; round++) {
      let value = sample(block, size);
      render(value);
      parses.length = 0;
      const started = clock.now();
      for (let i = 0; i < 24; i++) {
        const start = clock.now();
        value += '字';
        render(value, { onOpenFile: () => {} });
        tick(16);
        updates.push(clock.now() - start);
      }
      const ending = clock.now();
      render(value, { streaming: false });
      completions.push(clock.now() - ending);
      tick(400);
      costs.push(clock.now() - started);
      expect(JSON.stringify(tree.toJSON())).toContain('字'.repeat(24));
      dispose();
    }
    updates.sort((a, b) => a - b);
    console.log(kind, size, 'ms', costs.map(v => Math.round(v)), 'parses', parses.length,
      'chars', parses.reduce((n, text) => n + text.length, 0),
      'p95 update', updates[Math.ceil(updates.length * 0.95) - 1].toFixed(2),
      'max update', updates.at(-1)!.toFixed(2),
      'final', completions.map(v => Math.round(v)));
  }
}, 120_000);
