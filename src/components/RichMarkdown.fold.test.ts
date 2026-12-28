import { readFileSync } from 'node:fs';
import { act, createElement as h, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RichMarkdown, type RichMarkdownProps } from './RichMarkdown';
import { ActivityTraceDisclosure } from './chat/ActivityTraceDisclosure';
import type { ExecutionStep } from '../types/workbench';
import en from '../locales/en-US.json';

const language = createInstance();
const writeText = vi.fn();
let tree: ReactTestRenderer | undefined;

function render(child: ReactNode) {
  const view = h(I18nextProvider, { i18n: language }, child);
  act(() => {
    if (tree) tree.update(view);
    else tree = create(view);
  });
  act(() => { vi.advanceTimersByTime(100); });
}
const markdown = (content: string, props: Partial<RichMarkdownProps> = {}) =>
  render(h(RichMarkdown, { content, ...props }));
const lines = (length: number) => Array.from({ length }, (_, i) => 'const sample' + i + ' = true;').join('\n');
const fence = (n: number, lang = 'ts') => '~~~' + lang + '\n' + lines(n) + '\n~~~';
const markup = () => JSON.stringify(tree!.toJSON());
const controls = () => tree!.root.findAllByProps({ 'data-output-toggle': true });
const copy = () => tree!.root.findByProps({ 'data-output-copy': true });

beforeEach(async () => {
  await language.init({ lng: 'en-US', resources: { 'en-US': { translation: en } } });
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { clipboard: { writeText: writeText.mockResolvedValue(undefined) } });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline test')));
});

afterEach(() => {
  act(() => { tree?.unmount(); });
  tree = undefined;
  expect(fetch).not.toHaveBeenCalled();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('quiet assistant output', () => {
  it('leaves ordinary prose, short snippets, user messages and report content open', () => {
    markdown('A short **reply**.\n\n' + fence(3));
    expect(controls()).toHaveLength(0);
    expect(tree!.root.findAllByType('pre')).toHaveLength(1);
    for (const button of tree!.root.findAllByType('button')) {
      expect(button.props.title).toBeTruthy();
      expect(button.props['aria-label']).toBeTruthy();
    }
    for (const props of [{ variant: 'user' }, { surface: 'report' }] as const) {
      markdown(fence(25), props);
      expect(controls()).toHaveLength(0);
      expect(tree!.root.findAllByType('pre')).toHaveLength(1);
    }
  });

  it('folds long code with a line count, accessible controls and exact copy without opening', async () => {
    markdown('Before\n\n' + fence(22) + '\n\nAfter');
    expect(controls()).toHaveLength(1);
    const button = controls()[0];
    expect(button.props['aria-expanded']).toBe(false);
    expect(button.props.title).toBeTruthy();
    expect(button.props['aria-label']).toContain('ts');
    expect(markup()).toContain('22 lines');
    expect(markup()).toContain('After');
    expect(tree!.root.findAllByType('pre')).toHaveLength(0);
    expect(copy().props.title).toBeTruthy();
    expect(copy().props['aria-label']).toBeTruthy();
    await act(async () => { await copy().props.onClick(); });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(lines(22));
    expect(controls()[0].props['aria-expanded']).toBe(false);
    act(() => { button.props.onClick(); });
    expect(tree!.root.findAllByType('pre')).toHaveLength(1);
    expect(tree!.root.findByProps({ id: button.props['aria-controls'] })).toBeDefined();
    act(() => { controls()[0].props.onClick(); });
    expect(tree!.root.findAllByType('pre')).toHaveLength(0);
  });

  it('keeps each choice while a fence grows and completes', async () => {
    const content = (n: number) => fence(19, 'py') + '\n\n~~~ts\n' + lines(n);
    markdown(content(20), { streaming: true });
    expect(controls()).toHaveLength(2);
    act(() => { controls()[1].props.onClick(); });
    markdown(content(23), { streaming: true });
    expect(controls().map(node => node.props['aria-expanded'])).toEqual([false, true]);
    markdown(content(23) + '\n~~~\n\nDone');
    expect(controls().map(node => node.props['aria-expanded'])).toEqual([false, true]);
    const latest = tree!.root.findAllByProps({ 'data-output-copy': true })[1];
    await act(async () => { await latest.props.onClick(); });
    expect(writeText).toHaveBeenCalledWith(lines(23));
  });

  it('keeps the exact threshold natural and supports a long single line without scroll in the header', () => {
    markdown(fence(10));
    expect(controls()).toHaveLength(0);
    markdown(fence(11));
    expect(controls()).toHaveLength(1);
    markdown('~~~text\n' + 'x'.repeat(801) + '\n~~~');
    expect(controls()[0].props['aria-label']).toContain('1 line');
    const css = readFileSync(new URL('./chat/foldedOutput.css', import.meta.url), 'utf8');
    expect(css).toContain('flex-wrap: nowrap');
    expect(css).toContain('overflow-wrap: anywhere');
    expect(css).toContain('button:focus-visible');
    expect(css).toContain('var(--dcc-target, 44px)');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  it('keeps wrap and copy keyboard accessible and reports a denied clipboard truthfully', async () => {
    markdown(fence(16));
    writeText.mockRejectedValueOnce(new Error('private clipboard detail'));
    await act(async () => { await copy().props.onClick(); });
    expect(copy().props.title).toBe('Copy failed');
    expect(markup()).not.toContain('private clipboard detail');
    act(() => { controls()[0].props.onClick(); });
    const wrap = tree!.root.findByProps({ 'aria-pressed': true });
    for (const button of [wrap, copy(), controls()[0]]) {
      expect(button.props.type).toBe('button');
      expect(button.props.title).toBeTruthy();
      expect(button.props['aria-label']).toBeTruthy();
    }
    act(() => { wrap.props.onClick(); });
    act(() => { controls()[0].props.onClick(); });
    act(() => { controls()[0].props.onClick(); });
    expect(tree!.root.findByType('pre').props.className.split(' ')).toContain('whitespace-pre');
  });

  it('keeps the existing safe image action outside the fold', () => {
    const onZoomImage = vi.fn();
    markdown(fence(18) + '\n\n![preview](https://example.invalid/render.png)', { onZoomImage });
    expect(controls()).toHaveLength(1);
    expect(onZoomImage).not.toHaveBeenCalled();
    act(() => { tree!.root.findByProps({ title: en.chat.openImage }).props.onClick(); });
    expect(onZoomImage).toHaveBeenCalledExactlyOnceWith('https://example.invalid/render.png');
    expect(controls()[0].props['aria-expanded']).toBe(false);
  });

  it('does not expose structured data even inside an expanded command fence', () => {
    markdown('~~~auroraview-command\n' + JSON.stringify({
      kind: 'command', id: 'test', status: 'failed', command: 'Check', cwd: 'D:/hidden',
      output: '{"raw":"hidden-data"}', error: 'secret=hidden-value',
    }) + '\n~~~');
    expect(controls()).toHaveLength(0);
    const detail = tree!.root.findByProps({ className: 'av-agent-activity-summary' });
    act(() => { detail.props.onClick(); });
    expect(markup()).not.toMatch(/hidden-data|hidden-value|D:\/hidden/);
  });

  it('does not turn incomplete private fences or file payloads into copyable code', () => {
    for (const lang of ['auroraview-command', 'auroraview-tool', 'mcp-app']) {
      markdown('~~~' + lang + '\n' + '{"args":"hidden-value"}\n'.repeat(23), { streaming: true });
      expect(controls()).toHaveLength(0);
      expect(markup()).not.toContain('hidden-value');
    }
  });
});

describe('public command output', () => {
  const row = (id: string, output: string, status: ExecutionStep['status'] = 'done'): ExecutionStep =>
    ({ id, text: 'Check', command: { exitCode: status === 'failed' ? 2 : undefined, output }, status });
  const summary = (n: number) => Array.from({ length: n }, (_, i) => 'Checked item ' + i).join('\n');
  const trace = (steps: ExecutionStep[], runKey = 'one') =>
    render(h(ActivityTraceDisclosure, { runKey, sessionId: 'session', steps, streaming: true, activity: 'executing' }));
  const groups = () => tree!.root.findAllByProps({ className: 'av-agent-streaming-toggle' });

  it('keeps the open group and its individual output open while later operations append', () => {
    const read: ExecutionStep = { id: 'read', text: 'Read', toolName: 'read_file', status: 'done' };
    const first = row('first', '2 checks passed');
    trace([first, read, row('last', summary(14), 'running')]);
    act(() => { groups()[2].props.onClick(); });
    expect(controls()).toHaveLength(1);
    expect(controls()[0].props['aria-expanded']).toBe(false);
    expect(markup()).not.toContain('Checked item 13');
    act(() => { controls()[0].props.onClick(); });
    trace([first, read, row('last', summary(16)), row('next', '3 checks passed'), { ...read, id: 'other' }]);
    expect(groups().map(g => g.props['aria-expanded'])).toEqual([false, false, true, false]);
    expect(controls()[0].props['aria-expanded']).toBe(true);
    expect(markup()).toContain('Checked item 15');
    expect(markup()).toContain('3 checks passed');
    trace([first, read, row('last', summary(17))], 'different');
    expect(groups().every(g => !g.props['aria-expanded'])).toBe(true);
  });

  it('retains failure and approval visibility even when the output is folded', () => {
    render(h(ActivityTraceDisclosure, {
      runKey: 'r', steps: [row('check', summary(16), 'failed')], streaming: true,
      activity: 'waiting', displayMode: 'expanded',
    }));
    expect(controls()[0].props['aria-expanded']).toBe(false);
    expect(markup()).toContain('Waiting for approval');
    expect(markup()).toContain('Failed');
    expect(markup()).toContain('Exit code');
    expect(markup()).not.toContain('Checked item 15');
  });

  it.each(['{"arguments":["sensitive"]}', '../sensitive/file.txt', 'C:\\sensitive\\test.py',
    'read_token=sensitive', 'Authorization: Bearer sensitive', 'file:///sensitive', 'logs/sensitive.log',
    'https://invalid.example/?key=sensitive', 'private raw payload', '<reasoning>sensitive</reasoning>',
  ])('keeps unsafe summaries out of expanded details and copy controls (%s)', value => {
    render(h(ActivityTraceDisclosure, {
      runKey: 'r', steps: [row('id', value + '\n' + summary(15), 'failed')], streaming: false, displayMode: 'expanded',
    }));
    const nested = tree!.root.findAllByProps({ className: 'av-agent-activity-summary' });
    if (nested.length) act(() => { nested[0].props.onClick(); });
    expect(markup()).not.toMatch(/sensitive|private raw payload/);
    expect(tree!.root.findAllByProps({ 'data-output-copy': true })).toHaveLength(0);
  });
});
