import { readFileSync } from 'node:fs';
import { act, createElement as h, type ComponentProps } from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { create } from 'react-test-renderer';
import { AgentSourcesCard } from '@auroraview/agent-ui/streaming-cards';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../locales/en-US.json';
import {
  activitySources, activityStatus, commandSummary, latestProgressSummary, publicActivities, publicActivityText, settledSteps, visibleActivitySteps,
} from '../../lib/chatActivity';
import type { ExecutionStep } from '../../types/workbench';
import { ActivityTraceDisclosure } from './ActivityTraceDisclosure';

const step = (id: string, text: string, status: ExecutionStep['status'] = 'done'): ExecutionStep => ({ id, status, text });

describe('public Agent UI activity', () => {
  it('follows the display mode until a manual toggle, scoped to the current run and session', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let view: ReturnType<typeof create>;
    const render = (displayMode: 'minimal' | 'steps_only' | 'expanded', runKey = 'r', sessionId = 's') =>
      h(ActivityTraceDisclosure, {
        steps: [step('tool', 'Read mesh')], streaming: false, displayMode, runKey, sessionId,
      });
    const toggle = () => view.root.findByProps({ className: 'av-agent-streaming-toggle' });
    try {
      act(() => { view = create(render('minimal')); });
      const button = toggle();
      expect(button.props['aria-expanded']).toBe(false);
      act(() => view.update(render('expanded')));
      expect(toggle()).toBe(button);
      expect(toggle().props['aria-expanded']).toBe(true);
      act(() => view.update(render('steps_only')));
      expect(toggle().props['aria-expanded']).toBe(false);
      act(() => toggle().props.onClick());
      act(() => view.update(render('minimal')));
      expect(toggle().props['aria-expanded']).toBe(true);
      act(() => view.update(render('minimal', 'next')));
      expect(toggle().props['aria-expanded']).toBe(false);
      act(() => view.update(render('expanded', 'next')));
      act(() => toggle().props.onClick());
      act(() => view.update(render('expanded', 'next')));
      expect(toggle().props['aria-expanded']).toBe(false);
      act(() => view.update(render('expanded', 'next', 'other')));
      expect(toggle().props['aria-expanded']).toBe(true);
    } finally {
      act(() => view?.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('opens a citation only through the host callback and keeps approval steps inactive', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const open = vi.fn();
    let view: ReturnType<typeof create>;
    try {
      act(() => { view = create(h(ActivityTraceDisclosure, {
        steps: [step('ref', 'Documentation (https://docs.example/mesh_(v2)).')], streaming: false,
        displayMode: 'expanded', onOpenWebLink: open,
      })); });
      const card = view.root.findByType(AgentSourcesCard);
      expect(open).not.toHaveBeenCalled();
      act(() => card.props.onOpenSource(card.props.sources[0]));
      expect(open).toHaveBeenCalledExactlyOnceWith('https://docs.example/mesh_(v2)', 'docs.example');
    } finally {
      act(() => view?.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('only projects visible tool labels, never internal context or provider reasoning', () => {
    const internal = [
      step('step_cuemesh_1', 'CueMesh run opened'), step('step_mem_layers', '5-Layer Personal Context'),
      step('x', 'CueMesh Run started'),
    ];
    expect(visibleActivitySteps(internal)).toEqual([]);
    expect(renderToStaticMarkup(h(ActivityTraceDisclosure, { steps: internal, streaming: false }))).toBe('');
    expect(visibleActivitySteps([...internal, step('tool-1', 'Read mesh attributes')])).toHaveLength(1);
    expect(publicActivityText('mcp__mesh__read C:\\Users\\user\\scene.ma')).toBe('read …');
    expect(publicActivityText('Authorization: Bearer sensitive')).not.toContain('sensitive');
    expect(publicActivityText('Read /srv/private/scene.ma')).not.toContain('private');
    expect(publicActivityText('Done {"access_token":"sensitive"}')).not.toContain('sensitive');
    expect(publicActivityText('Copy ~/private/notes.txt')).not.toContain('private');
  });

  it('uses normalized state instead of guessing from prose and stops motion on interruption', () => {
    const steps = [step('tool', 'completed failed searching', 'running')];
    for (const [activity, status] of [
      ['thinking', 'thinking'], ['speaking', 'streaming'], ['searching', 'running'], ['executing', 'running'],
      ['mcp', 'running'], ['cua', 'running'], ['failed', 'error'], ['waiting', 'paused'], ['idle', 'paused'],
    ] as const) {
      const html = renderToStaticMarkup(h(ActivityTraceDisclosure, { steps, streaming: true, activity }));
      expect(html).toContain('av-agent-streaming-card');
      expect(html).toContain('data-status="' + status + '"');
      expect(html).toContain('aria-expanded="false"');
      expect(html).not.toContain('role="progressbar"');
      if (['error', 'paused'].includes(status)) expect(html).not.toContain('av-agent-dots');
    }
    expect(activityStatus('idle', false, steps)).toBe('paused');
    expect(activityStatus('idle', false, settledSteps(steps, 'completed'))).toBe('done');
    expect(activityStatus('idle', false, settledSteps(steps, 'failed'))).toBe('error');
    expect(activityStatus('idle', false, settledSteps(steps, 'cancelled'))).toBe('paused');
    expect(renderToStaticMarkup(h(ActivityTraceDisclosure, { steps, streaming: true, displayMode: 'hidden' }))).toBe('');
    const expanded = renderToStaticMarkup(h(ActivityTraceDisclosure, {
      steps: [...steps, step('tool2', 'See https://docs.example/guide')], streaming: true, activity: 'waiting',
      displayMode: 'expanded', thoughtDurationSec: '1.2',
    }));
    expect(expanded).toContain('aria-expanded="true"');
    expect(expanded).toContain('data-status="pending"');
    expect(expanded).toContain('docs.example');
  });

  it('keeps scoped command results without granting access to private logs or marking failures successful', () => {
    const receipt = { schema: 'cuemesh.command_receipt.v1', attempt: 1, run_id: 'r', command_id: 'c',
      state: 'exited', exit_code: 2, output_summary: 'No matches', log_artifact: { read_token: 'never-show' } };
    const event = { seq: 1, event_type: 'prompt.tool.completed', data: {
      run_id: 'r', attempt: 1, command_receipt: receipt,
    } } as Parameters<typeof commandSummary>[0];
    const command = commandSummary(event);
    expect(command).toEqual({ exitCode: 2, output: 'No matches' });
    expect(commandSummary({ ...event, data: { ...event.data, run_id: 'other' } })).toBeUndefined();
    expect(commandSummary({ ...event, data: { ...event.data, attempt: 2 } })).toBeUndefined();
    expect(commandSummary({ ...event, data: {} })).toBeUndefined();
    const failed = { ...step('c', 'Inspect', 'failed'), command };
    const running = { ...step('b', 'Render', 'running'), generatedImage: { status: 'generating' as const, prompt: 'a' } };
    const settled = settledSteps([failed, running], 'completed');
    expect(settled[0]).toBe(failed);
    expect(settled[1].generatedImage.status).toBe('done');
    expect(publicActivities(settled, false)[0]).toMatchObject({ kind: 'command', status: 'failed', exitCode: 2 });
    expect(publicActivities(settledSteps([running], 'cancelled'), false)[0].status).toBe('cancelled');
    expect(publicActivities([running], true)[0].status).toBe('running');
  });

  it('keeps paired URL delimiters and strips only surrounding punctuation before deduplication', () => {
    const wiki = 'https://en.wikipedia.org/wiki/Function_(mathematics)';
    const nested = 'https://docs.example/mesh_(guide_(v2))';
    const bracketed = 'https://docs.example/mesh[2]';
    const steps = [step('a', `${wiki} [${wiki}]. (${nested}), [${bracketed}]; https://[::1]!`)];
    expect(activitySources(steps).map(source => source.url)).toEqual([wiki, nested, bracketed, 'https://[::1]/']);
  });

  it('only surfaces bounded web citations without credentials or query tokens', () => {
    const steps = [step('a', 'https://host.example/a. https://host.example/a https://user:pass@host.example/ ' +
      'file:///private https://host.example/?token=private https://host.example/#secret https://[')];
    expect(activitySources(steps).map(source => source.url)).toEqual(['https://host.example/a']);
    expect(activitySources(Array.from({ length: 20 }, (_, i) => step(String(i), 'https://host.example/' + i)))).toHaveLength(12);
  });

  it('retains a redacted public progress summary while streaming and respects hidden/steps_only modes', () => {
    const summary = 'Inspecting rig joints in scene C:\\Users\\user\\hero.ma';
    const shown = renderToStaticMarkup(h(ActivityTraceDisclosure, {
      steps: [],
      streaming: true,
      pendingLabel: 'Awaiting first response…',
      lastProgressSummary: summary,
      displayMode: 'minimal',
    }));
    expect(shown).toContain('Waiting for a reply');
    expect(shown).toContain('data-testid="last-progress-summary"');
    expect(shown).toContain('Inspecting rig joints in scene');
    expect(shown).not.toContain('hero.ma');

    const stepsOnly = renderToStaticMarkup(h(ActivityTraceDisclosure, {
      steps: [],
      streaming: true,
      lastProgressSummary: summary,
      displayMode: 'steps_only',
    }));
    expect(stepsOnly).not.toContain('data-testid="last-progress-summary"');

    const settled = renderToStaticMarkup(h(ActivityTraceDisclosure, {
      steps: [step('t1', 'Done')],
      streaming: false,
      lastProgressSummary: summary,
      displayMode: 'minimal',
    }));
    expect(settled).not.toContain('data-testid="last-progress-summary"');

    expect(renderToStaticMarkup(h(ActivityTraceDisclosure, {
      steps: [],
      streaming: true,
      lastProgressSummary: summary,
      displayMode: 'hidden',
    }))).toBe('');
  });

  it('keeps the latest readable progress summary visible across tool boundaries and respects display modes', () => {
    const timeline: ExecutionStep[] = [
      { id: 'summary_1', kind: 'summary', status: 'done', text: 'Inspecting Maya scene hierarchy.' },
      step('tool_1', 'List nodes', 'running'),
      { id: 'summary_2', kind: 'summary', status: 'done', text: 'Checking shader assignments.' },
      step('tool_2', 'Read shaders', 'done'),
    ];
    expect(latestProgressSummary(timeline)).toBe('Checking shader assignments.');
    expect(visibleActivitySteps(timeline, 'steps_only').map(item => item.id)).toEqual(['tool_1', 'tool_2']);
    expect(publicActivities(timeline, true).map(item => item.id)).toEqual(['tool_1', 'tool_2']);

    const minimal = renderToStaticMarkup(h(ActivityTraceDisclosure, {
      steps: timeline, streaming: true, activity: 'executing', displayMode: 'minimal',
    }));
    expect(minimal).toContain('data-testid="last-progress-summary"');
    expect(minimal).toContain('Checking shader assignments.');
    expect(minimal).toContain('aria-expanded="false"');
    expect(minimal).not.toContain('av-agent-streaming-badge');

    const stepsOnly = renderToStaticMarkup(h(ActivityTraceDisclosure, {
      steps: timeline, streaming: true, activity: 'executing', displayMode: 'steps_only',
    }));
    expect(stepsOnly).not.toContain('data-testid="last-progress-summary"');
    expect(stepsOnly).not.toContain('Checking shader assignments.');
    expect(stepsOnly).toContain('data-activity-kind="tool"');

    const hidden = renderToStaticMarkup(h(ActivityTraceDisclosure, {
      steps: timeline, streaming: true, activity: 'executing', displayMode: 'hidden',
    }));
    expect(hidden).toBe('');

    const expanded = renderToStaticMarkup(h(ActivityTraceDisclosure, {
      steps: timeline, streaming: true, activity: 'executing', displayMode: 'expanded',
    }));
    expect(expanded).toContain('aria-expanded="true"');
    expect(expanded).toContain('data-testid="last-progress-summary"');
    expect(expanded).toContain('Checking shader assignments.');
    expect(expanded).toContain('data-activity-kind="tool"');
  });

  it('keeps activity typography smaller and dimmer than the primary transcript', () => {
    const css = readFileSync(new URL('./activityTrace.css', import.meta.url), 'utf8');
    expect(css).toContain('color: var(--dcc-chat-activity, var(--dcc-muted));');
    expect(css).toContain('font-size: 12px;');
    expect(css).toContain('font-size: 11px;');
  });
});

describe('chronological activity disclosures', () => {
  const render = (steps: ExecutionStep[], props: Partial<ComponentProps<typeof ActivityTraceDisclosure>> = {}) =>
    h(I18nextProvider, { i18n: language }, h(ActivityTraceDisclosure, {
      steps, streaming: false, sessionId: 'session-a', runKey: 'run-a', ...props,
    }));
  const command = (id: string): ExecutionStep => ({
    ...step(id, 'Check'), command: { exitCode: 0, output: 'No matches' },
  });
  const tool = (id: string, toolName: string): ExecutionStep => ({
    ...step(id, toolName), toolName,
  });
  const language = createInstance();
  let view: ReturnType<typeof create> | undefined;
  const toggles = () => view!.root.findAllByProps({ className: 'av-agent-streaming-toggle' });
  const expanded = () => toggles().map(button => button.props['aria-expanded']);

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await language.init({ lng: 'en-US', resources: { 'en-US': { translation: en } } });
  });
  afterEach(() => {
    act(() => { view?.unmount(); });
    view = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('groups only adjacent public operations and counts calls, never file metadata or prose', () => {
    const steps = [
      command('a'), step('step_mem_layers', 'private'), command('b'),
      tool('c', 'read_file'), tool('d', 'Read'),
      { ...tool('e', 'edit_file'), file: { id: 'x', name: 'private.ts', path: 'P:/private.ts', tag: 'M+' as const } },
      step('f', 'Read file and spawn_agent'), tool('g', 'spawn_agent'), tool('h', 'assign_subagent'),
      command('i'),
    ];
    const html = renderToStaticMarkup(render(steps, { thoughtDurationSec: '5.8' }));
    expect(Array.from(html.matchAll(/data-activity-kind="([^"]+)"/g), m => m[1]))
      .toEqual(['command', 'read', 'tool', 'delegate', 'command']);
    expect(html).toContain('2 commands');
    expect(html).toContain('2 file reads');
    expect(html).toContain('2 tool calls');
    expect(html).toContain('2 subagent assignments');
    expect(html).toContain('1 command');
    expect(html.match(/5\.8s/g)).toHaveLength(1);
    expect(html).not.toMatch(/private|av-agent-streaming-badge|av-agent-dots/);
  });

  it('retains independent toggles across appended entries, hide/show and mode changes only in the same turn', () => {
    const rows = [command('one'), tool('two', 'read_file')];
    act(() => { view = create(render(rows)); });
    expect(expanded()).toEqual([false, false]);
    act(() => toggles()[1].props.onClick());
    const more = [...rows, tool('three', 'read_file'), command('four')];
    act(() => view!.update(render(more)));
    expect(expanded()).toEqual([false, true, false]);
    act(() => view!.update(render(more, { displayMode: 'hidden' })));
    expect(view!.toJSON()).toBeNull();
    act(() => view!.update(render(more, { displayMode: 'steps_only' })));
    expect(expanded()).toEqual([false, true, false]);
    act(() => view!.update(render(more, { runKey: 'run-b' })));
    expect(expanded()).toEqual([false, false, false]);
    act(() => toggles()[0].props.onClick());
    act(() => view!.update(render(more, { runKey: 'run-b', sessionId: 'session-b' })));
    expect(expanded()).toEqual([false, false, false]);
  });

  it('never exposes raw files, arguments, structured payloads, identifiers or hidden contexts, even expanded', () => {
    const steps: ExecutionStep[] = [
      step('step_cuemesh_9', 'secret-internal'),
      { ...step('P:/secret-id', 'Run --arg=secret-flag'), command: {
        exitCode: 3, output: '{"args":["secret-payload"]}',
      }, status: 'failed' },
      { ...tool('read', 'read_file'), text: 'Read ../secret-folder/notes.ts', durationMs: 'secret-value',
        file: { id: 'secret-file', name: 'secret-name', path: 'P:/secret-folder/name', tag: '</>' } },
      { ...step('agent', 'spawn_agent {"prompt":"secret-brief"}'), toolName: 'spawn_agent' },
      step('more', 'Read C:\\Users\\secret-disk\\notes.txt'),
    ];
    const html = renderToStaticMarkup(render(steps, { displayMode: 'expanded', pendingLabel: 'Read /secret-label/x' }));
    expect(html).not.toMatch(/secret-|--arg|&quot;args|&quot;prompt|file:\/\//);
    expect(html).toContain('data-status="failed"');
    expect(html).toContain('aria-expanded="true"');
  });

  it('has one quiet clock and shared dots, no empty toggles, and stops ticking on a wait or interruption', () => {
    vi.useFakeTimers();
    act(() => { view = create(render([], { streaming: true, activity: 'thinking' })); });
    const clock = () => view!.root.findAllByProps({ 'data-activity-clock': true });
    const motion = () => view!.root.findAllByProps({ className: 'av-agent-dots' });
    expect(toggles()).toHaveLength(0);
    expect(clock()).toHaveLength(1);
    expect(motion()).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(32000); });
    expect(clock()[0].children.join('')).toContain('32s');
    const steps = [command('a'), step('b', 'inspect_mesh', 'running')];
    act(() => view!.update(render(steps, { streaming: true, activity: 'executing' })));
    expect(clock()).toHaveLength(1);
    expect(motion()).toHaveLength(1);
    expect(clock()[0].children.join('')).toContain('32s');
    for (const props of [{ activity: 'waiting' as const }, { interrupted: true }, { activity: 'failed' as const }]) {
      act(() => view!.update(render(steps, { streaming: true, ...props })));
      expect(motion()).toHaveLength(0);
      expect(clock()).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('keeps failed, cancelled and new running evidence separate without attributing success to a child', () => {
    const html = renderToStaticMarkup(render([
      step('bad', 'inspect', 'failed'), { ...tool('cancel', 'spawn_agent'), cancelled: true },
      command('done'), step('progress', 'checking', 'running'),
    ], { streaming: true, activity: 'executing', displayMode: 'expanded' }));
    expect(html).toContain('data-status="failed"');
    expect(html).toContain('data-status="cancelled"');
    expect(html).toContain('data-status="running"');
    expect(html).not.toContain('av-agent-streaming-badge');
    expect(html.match(/data-activity-clock=/g)).toHaveLength(1);
  });

  it('keeps safe operation names in a single collapsed stream and makes only real details interactive', () => {
    const rows = [
      { ...step('st1', 'dcc-studio-bridge · inspect_live_scenes'), durationMs: '120ms' },
      step('st2', 'dcc-studio-bridge · blender_execute_python', 'running'),
    ];
    const minimal = renderToStaticMarkup(render(rows, { streaming: true, displayMode: 'minimal' }));
    expect(minimal).toContain('blender_execute_python');
    expect(minimal).toContain('av-agent-streaming-card');
    expect(minimal).toContain('aria-expanded="false"');
    expect(minimal).not.toContain('inspect_live_scenes');
    const done = renderToStaticMarkup(render(settledSteps(rows, 'completed'), { displayMode: 'expanded' }));
    expect(done).toContain('inspect_live_scenes');
    expect(done).toContain('av-agent-activity-card');
    expect(done).not.toContain('av-agent-dots');
    // The second item has no receipt or duration to reveal.
    expect(done.match(/class="av-agent-activity-summary"/g)).toHaveLength(1);
  });

  it('keeps citations in their originating group and opens no raw payload or duplicate source', () => {
    const open = vi.fn();
    const docs = 'https://docs.example/model';
    act(() => { view = create(render([
      step('docs', 'See ' + docs), command('cmd'),
      step('copy', 'See ' + docs), step('json', '{"result":"https://private.example/output"}'),
    ], { onOpenWebLink: open })); });
    act(() => toggles()[2].props.onClick());
    expect(view!.root.findAllByType(AgentSourcesCard)).toHaveLength(0);
    act(() => toggles()[0].props.onClick());
    const source = view!.root.findByType(AgentSourcesCard);
    expect(source.props.sources).toHaveLength(1);
    act(() => source.props.onOpenSource(source.props.sources[0]));
    expect(open).toHaveBeenCalledExactlyOnceWith(docs, 'docs.example');
  });

  it('uses scoped copy and never renders a caller-provided private pending message', () => {
    const html = renderToStaticMarkup(render([], {
      streaming: true, activity: 'thinking', pendingLabel: 'Private internal thought',
    }));
    expect(html).not.toContain('Private internal thought');
    expect(html).not.toContain('aria-expanded');
    expect(html).toContain('av-agent-dots');
  });

  it('keeps a current approval wait or interruption visible after a cancelled step', () => {
    const rows = [{ ...tool('cancelled', 'read_file'), cancelled: true }];
    const waiting = renderToStaticMarkup(render(rows, { streaming: true, activity: 'waiting' }));
    expect(waiting).toContain('Waiting for approval');
    expect(waiting).toContain('Cancelled');
    const interrupted = renderToStaticMarkup(render(rows, { streaming: true, interrupted: true }));
    expect(interrupted).toContain('Interrupted');
    expect(interrupted).not.toContain('av-agent-dots');
  });

  it('keeps the live clock on the last running group and resets it with the run identity', () => {
    vi.useFakeTimers();
    const rows = [step('op', 'mesh_probe', 'running')];
    act(() => { view = create(render(rows, { streaming: true, activity: 'executing' })); });
    act(() => { vi.advanceTimersByTime(13000); });
    const clock = () => view!.root.findByProps({ 'data-activity-kind': 'tool' })
      .findByProps({ 'data-activity-clock': true });
    expect(clock().children.join('')).toBe('13s');
    act(() => view!.update(render(rows, { streaming: true, activity: 'executing', runKey: 'next' })));
    expect(clock().children.join('')).toBe('0s');
    act(() => view!.update(render(rows, { streaming: true, activity: 'executing', displayMode: 'hidden' })));
    expect(view!.toJSON()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('only exposes the verified exit code when opening a command receipt', () => {
    const row: ExecutionStep = {
      ...step('opaque-command-id', 'run --token=hidden', 'failed'),
      command: { exitCode: 17, output: 'private raw payload C:\\private\\log.json' },
    };
    act(() => { view = create(render([row], { displayMode: 'expanded' })); });
    act(() => view!.root.findByProps({ className: 'av-agent-activity-summary' }).props.onClick());
    const markup = JSON.stringify(view!.toJSON());
    expect(markup).toContain('Exit code');
    expect(markup).toContain('17');
    expect(markup).not.toMatch(/opaque-command-id|--token|private|log\.json/);
  });

  it('uses the localized count of the current group and never infers a task from text', async () => {
    language.addResourceBundle('zh-CN', 'translation', {
      chat: { activity: { groups: { read_other: '{{count}} 次文件读取', tool_other: '{{count}} 次工具调用' } } },
    });
    await language.changeLanguage('zh-CN');
    const html = renderToStaticMarkup(render([
      tool('one', 'read_file'), tool('two', 'read_file'), step('task', 'spawn_agent'), tool('three', 'read_file'),
    ]));
    expect(html).toContain('2 次文件读取');
    expect(html).toContain('1 次工具调用');
    expect(html).toContain('1 次文件读取');
    expect(html).not.toContain('data-activity-kind="delegate"');
  });

  it('keeps the line, wrapping, focus, touch and reduced-motion rules local to this trace', () => {
    const styles = readFileSync(new URL('./activityTrace.css', import.meta.url), 'utf8');
    expect(styles).toContain('border-inline-start: 1px solid var(--dcc-divider)');
    expect(styles).toContain('overflow-wrap: anywhere');
    expect(styles).toContain('button:focus-visible');
    expect(styles).toContain('var(--dcc-target, 44px)');
    expect(styles).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*animation:\s*none/);
    expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
