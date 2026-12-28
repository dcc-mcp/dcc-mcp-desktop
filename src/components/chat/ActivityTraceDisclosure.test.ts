import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { AgentSourcesCard } from '@auroraview/agent-ui/streaming-cards';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  activitySources, activityStatus, commandSummary, publicActivities, publicActivityText, settledSteps, visibleActivitySteps,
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
});
