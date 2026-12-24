import { describe, expect, it } from 'vitest';
import { LiveRunActivity, withLiveExecution, type ToolEventData } from './assistantExecution';
import type { PersonaState } from '../vendor/conversation/Persona';
import { watchRun } from '../windows/main/cuemesh/watchRun';

function event(seq: number, event_type: string, data: ToolEventData & { title?: string } = {}) {
  return { seq, event_type, data: { run_id: 'r', session_id: 's', attempt: 1, ...data } };
}

function start(seq: number, tool_id: string, tool_name: string, data: ToolEventData = {}) {
  return event(seq, 'prompt.tool.started', { tool_id, tool_name, status: 'running', ...data });
}

const mcp = 'mcp__dcc-mcp-gateway__inspect_scene';

describe('live CueMesh persona model', () => {
  it('requires a running start and rejects terminal timestamps or negative attempts', () => {
    const model = new LiveRunActivity('r', 's');
    const push = (seq: number, data: ToolEventData) => model.update([
      start(seq, 'one', mcp, { tool_transport: 'mcp', ...data }),
    ], 'running');
    expect(push(1, { attempt: -1 })).toBe('thinking');
    expect(push(2, { status: undefined })).toBe('executing');
    expect(push(3, {})).toBe('mcp');
    expect(push(4, { ended_at: 0 })).toBe('thinking');
    expect(push(5, { endedAt: 'finished' })).toBe('thinking');
  });

  it('uses structured tool fields, never labels, text, background activity or argument substrings', () => {
    const model = new LiveRunActivity('r', 's');
    expect(model.update([event(0, 'prompt.started')], 'running')).toBe('thinking');
    expect(model.update([event(1, 'prompt.thought.delta', { delta: mcp })], 'running')).toBe('thinking');
    expect(model.update([event(2, 'prompt.delta', { delta: 'dcc-cua ui-control' })], 'running')).toBe('speaking');
    expect(model.update([event(3, 'prompt.tool.started', { tool_id: 't', title: mcp })], 'running')).toBe('executing');
    for (const [index, name] of ['Bash', 'Read', 'dcc_call_tool', 'inspect_scene', 'mcpToolCall', 'mcp__server',
      'mcp__team__tool other', 'echo ' + mcp, 'ui-control', 'dcc-cua', 'search in shell'].entries()) {
      expect(model.update([start(index + 4, 't', name)], 'running')).toBe('executing');
    }
    expect(model.update([start(20, 't', 'webSearch')], 'running')).toBe('searching');
    expect(model.update([start(21, 't', 'WebSearch')], 'running')).toBe('searching');
    expect(model.update([start(22, 't', mcp, { kind: 'commandExecution' })], 'running')).toBe('executing');
    expect(model.update([start(23, 't', 'probe', { kind: 'mcp' })], 'running')).toBe('mcp');
    expect(model.update([start(24, 't', 'probe', { kind: 'cua' })], 'running')).toBe('cua');
    expect(model.update([start(25, 't', 'probe', { kind: 'mcpToolCall' })], 'running')).toBe('mcp');
  });

  it('does not treat an old Codex command string as a Claude identifier', () => {
    const model = new LiveRunActivity('r', 's');
    const codex = event(1, 'prompt.options.accepted', { provider: 'codex-app-server' });
    expect(model.update([codex, start(2, 'A', mcp)], 'running')).toBe('executing');
    expect(model.update([start(3, 'A', 'dcc_cua_task_call')], 'running')).toBe('executing');
    expect(model.update([start(4, 'A', 'call', { tool_transport: 'mcp', kind: 'cua' })], 'running')).toBe('cua');
    expect(model.update([event(5, 'prompt.started', { attempt: 2 }),
      start(6, 'A', mcp, { attempt: 2 })], 'running')).toBe('executing');
    expect(model.update([start(7, 'A', 'mcp______', { attempt: 2 })], 'running')).toBe('executing');
  });

  it('prefers CueMesh transport metadata over bare Codex names and command lookalikes', () => {
    const model = new LiveRunActivity('r', 's');
    const push = (...items: ReturnType<typeof event>[]) => model.update(items, 'running');
    expect(push(start(1, 'A', 'inspect', { tool_transport: 'mcp', kind: 'mcp' }))).toBe('mcp');
    expect(push(start(2, 'B', 'call', { tool_transport: 'mcp', kind: 'cua' }))).toBe('cua');
    expect(push(event(3, 'prompt.tool.completed', {
      tool_id: 'B', tool_name: 'mcpToolCall', tool_transport: 'mcp', kind: 'cua', status: 'failed',
    }))).toBe('mcp');
    expect(push(event(4, 'prompt.tool.completed', {
      tool_id: 'A', tool_name: 'mcpToolCall', tool_transport: 'mcp', kind: 'mcp', status: 'done',
    }))).toBe('thinking');
    expect(push(start(5, 'cmd', mcp, { tool_transport: 'native', kind: 'commandExecution' }))).toBe('executing');
    expect(push(start(6, 'cmd', 'WebSearch', { tool_transport: 'native', kind: 'commandExecution' }))).toBe('executing');
    expect(push(start(7, 'cmd', mcp, { tool_transport: 'native', kind: 'cua' }))).toBe('executing');
    expect(push(start(8, 'cmd', 'call', { tool_transport: 'native', kind: 'webSearch' }))).toBe('searching');
    expect(push(start(9, 'cmd', mcp, { tool_transport: 'native', kind: 'fileChange' }))).toBe('executing');
    expect(push(event(10, 'prompt.tool.updated', { tool_id: 'cmd', tool_transport: 'mcp' }))).toBe('mcp');
    expect(push(event(11, 'prompt.tool.updated', { tool_id: 'cmd', tool_transport: 'mcp', kind: 'cua' }))).toBe('cua');
    expect(push(event(12, 'prompt.approval.requested', { approval_id: 'approve' }))).toBe('waiting');
    expect(push(event(13, 'prompt.approval.resolved', { approval_id: 'approve' }))).toBe('thinking');
    expect(push(start(14, 'legacy', mcp))).toBe('executing');
  });

  it('ignores name-only updates once a live transport is known and forgets it on turnover', () => {
    const model = new LiveRunActivity('r', 's');
    const push = (...items: ReturnType<typeof event>[]) => model.update(items, 'running');
    expect(push(start(1, 'A', mcp, { tool_transport: 'native', kind: 'commandExecution' }))).toBe('executing');
    expect(push(event(2, 'prompt.tool.updated', { tool_id: 'A', tool_name: mcp }))).toBe('executing');
    expect(push(event(3, 'prompt.tool.completed', { tool_id: 'A' }))).toBe('thinking');
    expect(push(start(4, 'A', 'call', { tool_transport: 'mcp', kind: 'cua' }))).toBe('cua');
    expect(push(event(5, 'prompt.tool.updated', { tool_id: 'A', tool_name: 'call' }))).toBe('cua');
    expect(push(event(6, 'prompt.failed'))).toBe('idle');
  });

  it('keeps overlapping invocations independent and never closes a different tool', () => {
    const model = new LiveRunActivity('r', 's');
    const push = (...items: ReturnType<typeof event>[]) => model.update(items, 'running');
    expect(push(start(1, 'A', mcp, { tool_transport: 'mcp' }), start(2, 'B', 'Grep'))).toBe('mcp');
    expect(push(start(3, 'C', 'mcp__dcc-cua__observe', { kind: 'cua' }))).toBe('cua');
    expect(push(event(4, 'prompt.tool.updated', { tool_id: 'A', status: 'running' }))).toBe('cua');
    expect(push(event(5, 'prompt.tool.completed', { tool_id: 'unknown' }))).toBe('cua');
    expect(push(event(6, 'prompt.tool.cancelled', { tool_id: 'C' }))).toBe('mcp');
    expect(push(event(7, 'prompt.tool.completed', { tool_id: 'A', tool_name: 'mcpToolCall' }))).toBe('searching');
    expect(push(event(8, 'prompt.tool.updated', { tool_id: 'A', tool_name: mcp }))).toBe('searching');
    expect(push(event(9, 'prompt.tool.completed', { tool_id: 'B', status: 'failed' }))).toBe('failed');
    expect(push(event(10, 'prompt.delta', { delta: 'retry' }))).toBe('speaking');
  });

  it('rejects missing ownership, stale updates, other sessions, failed attempts and replay', () => {
    const model = new LiveRunActivity('r', 's');
    const push = (...items: ReturnType<typeof event>[]) => model.update(items, 'running');
    expect(push(start(1, 'A', mcp, { run_id: 'other' }), start(2, 'A', mcp, { session_id: 'other' }),
      start(3, '', mcp), start(4, 'A', mcp, { run_id: undefined }))).toBe('thinking');
    expect(push(start(5, 'A', mcp, { tool_transport: 'mcp' }))).toBe('mcp');
    expect(push(event(6, 'prompt.retry_wait'))).toBe('idle');
    expect(push(event(7, 'prompt.started', { attempt: 2 }), start(8, 'A', 'WebSearch', { attempt: 2 }))).toBe('searching');
    expect(push(start(5, 'old', mcp, { attempt: 2 }), start(9, 'old', mcp, { tool_transport: 'mcp' }))).toBe('searching');
    expect(push(event(10, 'prompt.tool.completed', { tool_id: 'A', attempt: 2 }))).toBe('thinking');
    expect(push(start(11, 'new', mcp, { attempt: 2 }), event(12, 'prompt.started', { attempt: 3 }))).toBe('thinking');
  });

  it('holds approvals, retires completed tool ids, and clears on every terminal run status', () => {
    const model = new LiveRunActivity('r', 's');
    const push = (...items: ReturnType<typeof event>[]) => model.update(items, 'running');
    expect(push(start(1, 'A', mcp, { tool_transport: 'mcp' }))).toBe('mcp');
    expect(push(event(2, 'prompt.approval.requested', { approval_id: 'a' }))).toBe('waiting');
    expect(push(event(3, 'prompt.approval.requested', { approval_id: 'b' }), start(4, 'B', mcp, { tool_transport: 'mcp' }))).toBe('waiting');
    expect(push(event(5, 'prompt.approval.resolved', { approval_id: 'a' }))).toBe('waiting');
    expect(push(event(6, 'prompt.approval.resolved', { approval_id: 'b' }))).toBe('thinking');
    expect(model.update([start(7, 'A', mcp, { tool_transport: 'mcp' })], 'running')).toBe('mcp');
    expect(model.update([], 'disconnected')).toBe('idle');
    expect(push(event(8, 'prompt.tool.updated', { tool_id: 'A' }))).toBe('thinking');
    expect(push(start(9, 'new', mcp, { tool_transport: 'mcp' }))).toBe('mcp');
    for (const status of ['completed', 'cancelled', 'failed', 'cancel_requested']) {
      const watcher = new LiveRunActivity('r');
      expect(watcher.update([start(1, 'A', mcp, { tool_transport: 'mcp' })], status)).toBe('idle');
      expect(watcher.update([start(2, 'B', mcp, { tool_transport: 'mcp' })], 'running')).toBe('idle');
      expect(watcher.update([event(3, 'prompt.started', { attempt: 2 }),
        start(4, 'late', mcp, { attempt: 2, kind: 'cua' })], 'running')).toBe('idle');
    }
  });

  it('publishes only a caught-up page and resets synchronously on abort and rejected reads', async () => {
    const states: PersonaState[] = [];
    const controller = new AbortController();
    const options = { runId: 'r', sessionId: 's', signal: controller.signal, onActivity: (state: PersonaState) => states.push(state) };
    await withLiveExecution(options, async (report) => {
      report([start(1, 'A', mcp, { tool_transport: 'mcp' })], 'running', true);
      report([event(2, 'prompt.tool.completed', { tool_id: 'A' })], 'running');
      report([start(3, 'B', mcp, { tool_transport: 'mcp' })], 'running');
      controller.abort();
      expect(states).toEqual(['thinking', 'mcp', 'idle']);
      report([start(4, 'C', mcp, { tool_transport: 'mcp' })], 'running');
    });
    expect(states).toEqual(['thinking', 'mcp', 'idle']);
    await expect(withLiveExecution({ ...options, signal: new AbortController().signal }, async (report) => {
      report([start(1, 'A', mcp, { tool_transport: 'mcp' })], 'running');
      throw new Error('offline');
    })).rejects.toThrow('offline');
    expect(states.slice(-2)).toEqual(['mcp', 'idle']);
  });

  it('rejects mismatched run responses before either the transcript or the portrait changes', async () => {
    for (const run of [{ id: 'other', session_id: 's' }, { id: 'r', session_id: 'other' }]) {
      const emissions: unknown[] = [];
      await expect(watchRun({
        runId: 'r', sessionId: 's', cursor: 0, signal: new AbortController().signal,
        onActivity: state => emissions.push(state), onEvents: events => emissions.push(events),
        onDisconnect: () => {}, onReconnect: () => {},
        load: async () => [
          { ...run, status: 'running' },
          { next_after: 1, events: [start(1, 'A', mcp, { kind: 'mcp' })] },
        ],
      })).rejects.toThrow('different run or session');
      expect(emissions).toEqual([]);
    }
  });

  it('holds an existing tool across unrelated full pages but hides starts in backlog and exits immediately', async () => {
    const states: PersonaState[] = [];
    await withLiveExecution({
      runId: 'r', sessionId: 's', signal: new AbortController().signal, onActivity: value => states.push(value),
    }, async report => {
      report([start(1, 't', 'inspect', { tool_transport: 'mcp' })], 'running', true);
      expect(states).toEqual([]);
      report([], 'running');
      report([], 'running', true);
      report([event(2, 'prompt.delta', { run_id: 'other', delta: 'other' })], 'running', true);
      report([], 'running');
      expect(states).toEqual(['mcp']);
      report([event(3, 'prompt.tool.completed', { tool_id: 't' })], 'running', true);
      expect(states).toEqual(['mcp', 'idle']);
      report([start(4, 'u', 'call', { kind: 'cua' })], 'running');
      report([], 'cancel_requested', true);
      expect(states).toEqual(['mcp', 'idle', 'cua', 'idle']);
    });
  });

  it('does not keep a pet alive for an unconfirmed replacement of the same kind', async () => {
    const states: PersonaState[] = [];
    await withLiveExecution({
      runId: 'r', sessionId: 's', signal: new AbortController().signal, onActivity: state => states.push(state),
    }, async report => {
      report([start(1, 'A', 'inspect', { kind: 'mcp' })], 'running');
      report([event(2, 'prompt.tool.completed', { tool_id: 'A' }),
        start(3, 'B', 'inspect', { kind: 'mcp' })], 'running', true);
      expect(states).toEqual(['mcp', 'idle']);
      report([event(4, 'prompt.tool.completed', { tool_id: 'B' })], 'running');
      expect(states).toEqual(['mcp', 'idle', 'thinking']);
    });
  });

  it('requires live running evidence after approval and retires tools completed while waiting', () => {
    const model = new LiveRunActivity('r', 's');
    const push = (...items: ReturnType<typeof event>[]) => model.update(items, 'running');
    expect(push(start(1, 't', 'call', { tool_transport: 'mcp', kind: 'cua' }))).toBe('cua');
    expect(push(event(2, 'prompt.approval.requested', { approval_id: 'a' }))).toBe('waiting');
    expect(push(event(3, 'prompt.approval.resolved', { approval_id: 'a' }))).toBe('thinking');
    expect(push(event(4, 'prompt.tool.updated', { tool_id: 't', tool_name: 'mcp' }))).toBe('thinking');
    expect(push(event(5, 'prompt.tool.updated', { tool_id: 't', status: 'running', kind: 'cua', tool_transport: 'mcp' }))).toBe('cua');
    expect(push(event(6, 'prompt.approval.requested', { approval_id: 'b' }),
      event(7, 'prompt.tool.completed', { tool_id: 't' }))).toBe('waiting');
    expect(push(event(8, 'prompt.approval.resolved', { approval_id: 'b' }),
      event(9, 'prompt.tool.updated', { tool_id: 't', status: 'running', kind: 'cua' }))).toBe('thinking');
  });

  it('uses the real secondary watcher and suppresses terminal pages and disconnect residue', async () => {
    const states: PersonaState[] = [];
    let index = 0;
    await watchRun({
      runId: 'r', sessionId: 's', cursor: 0, signal: new AbortController().signal,
      onActivity: (state) => states.push(state), onEvents: () => {}, onDisconnect: () => {},
      onReconnect: () => {}, wait: async () => {},
      load: async () => {
        index++;
        if (index === 2) throw new Error('Unable to reach the CueMesh service');
        const running = index === 1;
        return [
          { id: 'r', status: running ? 'running' : 'completed', session_id: 's' },
          { next_after: running ? 1 : 2, events: running ? [start(1, 'A', mcp, { tool_transport: 'mcp' })] : index === 3 ? [start(2, 'B', mcp, { tool_transport: 'mcp' })] : [] },
        ];
      },
    });
    expect(states).toEqual(['mcp', 'idle']);
  });
});
