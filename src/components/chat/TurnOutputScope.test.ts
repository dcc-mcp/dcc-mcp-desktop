import { act, createElement as h, Fragment, type ReactElement } from 'react';
import { create } from 'react-test-renderer';
type ReactTestRenderer = ReturnType<typeof create>;
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivityTraceDisclosure } from './ActivityTraceDisclosure';
import { FoldedOutput } from './FoldedOutput';
import { TurnOutputAction, TurnOutputScope } from './TurnOutputScope';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const roots: ReactTestRenderer[] = [];
afterEach(() => {
  act(() => { for (const root of roots.splice(0)) root.unmount(); });
  vi.unstubAllGlobals();
});

function mount(content: ReactElement) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let root!: ReactTestRenderer;
  act(() => { root = create(content); });
  roots.push(root);
  return root;
}

function turn(id: string, count: number) {
  return h(TurnOutputScope, { key: id },
    h(TurnOutputAction),
    h('p', {}, 'The result remains readable'),
    Array.from({ length: count }, (_, i) => h(FoldedOutput, {
      key: i, label: 'ts', lines: 20, text: 'x\n'.repeat(20) + i,
    })),
  );
}

function buttons(root: ReactTestRenderer) {
  return root.root.findAllByType('button').filter(node => node.props['data-turn-fold']);
}
function open(root: ReactTestRenderer) {
  return root.root.findAllByProps({ 'data-output-toggle': true }).map(node => node.props['aria-expanded']);
}

describe('one turn of streamed detail', () => {
  it('shows no control for a reply without details, even after final replacement', () => {
    const root = mount(turn('a', 0));
    expect(buttons(root)).toHaveLength(0);
    act(() => { root.update(turn('a', 1)); });
    expect(buttons(root)[0].props['aria-label']).toBe('chat.fold.expandAll');
    act(() => { root.update(turn('a', 0)); });
    expect(buttons(root)).toHaveLength(0);
    expect(root.root.findByType('p').children).toContain('The result remains readable');
  });

  it('applies expand and collapse to late chunks, without changing a neighboring turn', () => {
    const thread = (n: number) => h(Fragment, {}, turn('one', n), turn('two', 1));
    const root = mount(thread(2));
    act(() => buttons(root)[0].props.onClick());
    act(() => { root.update(thread(3)); });
    expect(open(root)).toEqual([true, true, true, false]);
    expect(buttons(root)[0].props['aria-label']).toBe('chat.fold.collapseAll');
    act(() => buttons(root)[0].props.onClick());
    act(() => { root.update(thread(4)); });
    expect(open(root)).toEqual([false, false, false, false, false]);
    expect(root.root.findAllByType('pre')).toHaveLength(0);
  });

  it('keeps a manual override until a new bulk action and clears intent for another run', () => {
    const root = mount(turn('a', 2));
    act(() => buttons(root)[0].props.onClick());
    act(() => root.root.findAllByProps({ 'data-output-toggle': true })[0].props.onClick());
    act(() => { root.update(turn('a', 3)); });
    expect(open(root)).toEqual([false, true, true]);
    act(() => buttons(root)[0].props.onClick());
    expect(open(root)).toEqual([false, false, false]);
    act(() => buttons(root)[0].props.onClick());
    act(() => { root.update(turn('b', 2)); });
    expect(open(root)).toEqual([false, false]);
  });

  it('keeps waiting steps readable while compacting earlier groups and new tool calls', () => {
    const view = (waiting: boolean) => h(TurnOutputScope, {},
      h(TurnOutputAction),
      h(ActivityTraceDisclosure, {
        runKey: 'active', streaming: waiting, displayMode: 'expanded',
        activity: waiting ? 'waiting' : 'executing', requiresApproval: waiting,
        steps: [
          { id: '1', text: 'Read', toolName: 'read_file', status: 'done' },
          { id: '2', text: 'Check', toolName: 'inspect', status: waiting ? 'running' : 'done' },
          ...(!waiting ? [{ id: '3', text: 'Next', toolName: 'run_command', status: 'done' as const }] : []),
        ],
      }),
    );
    const root = mount(view(true));
    const details = () => root.root.findAllByProps({ className: 'av-agent-streaming-toggle' })
      .map(node => node.props['aria-expanded']);
    expect(buttons(root)).toHaveLength(1);
    act(() => buttons(root)[0].props.onClick());
    expect(details().filter(value => value === false)).toHaveLength(1);
    expect(root.root.findAllByProps({ 'data-status': 'pending' }).length).toBeGreaterThan(0);
    act(() => { root.update(view(false)); });
    expect(details()).toEqual([false, false, false]);
    act(() => buttons(root)[0].props.onClick());
    expect(details()).toEqual([true, true, true]);
  });
});
