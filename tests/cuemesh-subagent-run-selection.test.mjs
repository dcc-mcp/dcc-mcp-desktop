import assert from 'node:assert/strict';
import test from 'node:test';
import { activeSessionRuns, projectSubagentRun, stopDisplayedSubagent } from '../src/windows/main/cuemesh/recoverRun.ts';

const connection = { baseUrl: 'synthetic', token: '' };
const child = { session_id: 'child', agent_id: 'worker', run_id: 'next-2', status: 'queued',
  mode: 'cuemesh-managed', proposal_id: 'proposal', label: 'Example' };
const running = { id: 'original', kind: 'prompt', source: 'subagent', status: 'running',
  session_id: child.session_id, agent_id: child.agent_id };
const queued = { ...running, id: child.run_id, source: 'subagent_followup', status: 'queued' };
const previous = { ...queued, id: 'next-1' };
const sibling = { ...running, id: 'other', session_id: 'sibling' };
const newestFirst = [sibling, queued, previous, running];

test('child index follows the newest submission, while the running turn owns the stop', () => {
  for (const rows of [newestFirst, [...newestFirst].reverse(), [previous, running, queued]]) {
    const row = projectSubagentRun(child, rows);
    assert.equal(row.run_id, running.id);
    assert.equal(row.status, 'running');
    assert.equal(row.stopDisabled, false);
  }
  assert.deepEqual(activeSessionRuns(newestFirst, child.session_id).map(run => run.id),
    ['next-2', 'next-1', 'original']);
  assert.equal(child.run_id, 'next-2');
});

test('a running follow-up wins over newer queued work, including a retry', () => {
  const current = { ...previous, status: 'running' };
  assert.equal(projectSubagentRun(child, [{ ...queued, status: 'retry_wait' }, current]).run_id, current.id);
});

test('a pending cancellation keeps its own identity and cannot fall through to the queue', () => {
  const row = projectSubagentRun(child, [queued, { ...running, status: 'cancel_requested' }]);
  assert.equal(row.run_id, running.id);
  assert.equal(row.status, 'cancel_requested');
  assert.equal(row.stopDisabled, true);
});

test('only an unambiguous waiting turn with a matching roster receipt can be withdrawn', () => {
  for (const status of ['queued', 'retry_wait']) {
    assert.equal(projectSubagentRun({ ...child, status }, [{ ...queued, status }]).stopDisabled, false);
  }
  for (const rows of [[], [previous], [previous, queued], [sibling], [running, running],
    [running, { ...previous, status: 'running' }], [running, { ...previous, status: 'cancel_requested' }]]) {
    assert.equal(projectSubagentRun(child, rows).stopDisabled, true);
  }
});

test('a terminal newest instruction does not conceal an earlier running assignment', () => {
  const row = projectSubagentRun({ ...child, status: 'cancelled' }, [
    { ...queued, status: 'cancelled' }, previous, running,
  ]);
  assert.equal(row.run_id, running.id);
  assert.equal(row.stopDisabled, false);
});

test('incomplete or conflicting evidence never enables the displayed stop', () => {
  for (const runs of [[running], [running, { ...queued, session_id: 'other' }],
    [running, { ...queued, source: 'web' }], [running, queued, { ...running, session_id: 'other' }],
    [running, queued, queued], [running, { ...queued, agent_id: 'other' }]]) {
    assert.equal(projectSubagentRun(child, runs).stopDisabled, true);
  }
});

test('direct turns can be displayed but cannot gain delegated stop authority', () => {
  for (const change of [{ source: 'web' }, { source: 'handoff_wake' }, { source: undefined },
    { kind: 'team' }, { agent_id: 'other' }, { agent_id: undefined }, { id: '' }, { id: '..' }]) {
    assert.equal(projectSubagentRun(child, [{ ...running, ...change }]).stopDisabled, true);
  }
  for (const change of [{ mode: 'external' }, { mode: undefined }, { proposal_id: '' }, { run_id: '' }]) {
    assert.equal(projectSubagentRun({ ...child, ...change }, newestFirst).stopDisabled, true);
  }
});

function fixture({ children = [child], runs = newestFirst, current = () => true, receipt, fail } = {}) {
  const requests = [];
  const request = async (scope, operation) => {
    assert.equal(scope, connection);
    requests.push(operation);
    if (operation.kind === fail) throw new Error('Synthetic disconnect');
    if (operation.kind === 'subagents') return { parent: null, children };
    if (operation.kind === 'runs') return { runs };
    assert.equal(operation.kind, 'cancel_run');
    return receipt ?? { ...running, status: 'cancel_requested' };
  };
  return {
    requests,
    stop: (row = projectSubagentRun(child, newestFirst)) =>
      stopDisplayedSubagent(connection, 'parent', row, () => current(requests), request),
  };
}

test('one exact run request follows fresh ownership and activity checks on the same connection', async () => {
  const f = fixture();
  assert.equal((await f.stop()).status, 'cancel_requested');
  assert.deepEqual(f.requests, [
    { kind: 'subagents', session_id: 'parent' }, { kind: 'runs' }, { kind: 'cancel_run', id: 'original' },
  ]);
});

test('an explicitly displayed queued turn can be withdrawn only while still queued', async () => {
  const f = fixture({ runs: [queued], receipt: { ...queued, status: 'cancelled' } });
  assert.equal((await f.stop(projectSubagentRun(child, [queued]))).status, 'cancelled');
  assert.deepEqual(f.requests.at(-1), { kind: 'cancel_run', id: queued.id });
});

test('a blocked or stale row triggers no request, even if the roster could later resolve it', async () => {
  const f = fixture();
  assert.equal(await f.stop(projectSubagentRun(child, [])), undefined);
  assert.equal(await f.stop(child), undefined);
  assert.deepEqual(f.requests, []);
});

test('a new follow-up during preflight does not replace a still-running displayed assignment', async () => {
  const next = { ...queued, id: 'next-3' };
  const f = fixture({ runs: [next, ...newestFirst], children: [{ ...child, run_id: next.id }] });
  assert.equal((await f.stop()).id, running.id);
  assert.equal(f.requests.at(-1).id, running.id);
});

test('parent mismatch, lost target and queue promotion never retarget the stop', async () => {
  for (const data of [
    { children: [] }, { children: [child, child] }, { children: [{ ...child, proposal_id: 'other' }] },
    { children: [{ ...child, agent_id: 'other' }] }, { children: [{ ...child, mode: 'external' }] },
    { runs: [queued] }, { runs: [queued, { ...running, status: 'completed' }] },
    { runs: [{ ...running, session_id: 'other' }] }, { runs: [{ ...running, source: 'web' }] },
    { runs: [{ ...running, status: 'cancel_requested' }] },
    { current: requests => requests.length < 1 }, { current: requests => requests.length < 2 },
  ]) {
    const f = fixture(data);
    assert.equal(await f.stop(), undefined);
    assert.ok(!f.requests.some(op => op.kind === 'cancel_run'));
  }
  const f = fixture({ runs: [{ ...queued, status: 'running' }] });
  assert.equal(await f.stop(projectSubagentRun(child, [queued])), undefined);
  assert.ok(!f.requests.some(op => op.kind === 'cancel_run'));
});

test('a missing or mismatched receipt never confirms a stop or produces a second write', async () => {
  for (const change of [{ id: 'other' }, { session_id: 'other' }, { agent_id: 'other' },
    { source: 'web' }, { status: 'running' }]) {
    const f = fixture({ receipt: { ...running, status: 'cancelled', ...change } });
    assert.equal(await f.stop(), undefined);
    assert.equal(f.requests.filter(op => op.kind === 'cancel_run').length, 1);
  }
  for (const fail of ['subagents', 'runs', 'cancel_run']) {
    const f = fixture({ fail });
    await assert.rejects(f.stop(), /Synthetic disconnect/);
    assert.equal(f.requests.filter(op => op.kind === 'cancel_run').length, fail === 'cancel_run' ? 1 : 0);
  }
});
