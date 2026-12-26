import { afterEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from '../api/cuemeshClient';
import {
  COMMAND_SUMMARY_MAX_CHARS,
  RECEIPT_SCHEMA,
  buildCommandDiagnosticPrompt,
  classifyCommandReceipt,
  extractReceiptsFromEvents,
  foldCommandReceipts,
  formatCommandDuration,
  parseCommandReceipt,
  parseExecutionNode,
  parseReceiptCapability,
  parseRunCommandsResponse,
  type CommandReceipt,
} from './commandReceipts';

function makeReceipt(overrides: Partial<CommandReceipt> = {}): CommandReceipt {
  return {
    schema: RECEIPT_SCHEMA,
    command_id: 'cmd-1',
    run_id: 'run-1',
    attempt: 1,
    execution_node: { kind: 'remote', id: 'ssh-builder-1' },
    runtime: 'codex-app-server',
    state: 'exited',
    elapsed_ms: 420,
    exit_code: 0,
    termination_reason: 'exit',
    output_summary: 'ok',
    scope: 'command',
    ...overrides,
  };
}

describe('commandReceipts parsing and folding', () => {
  it('parses valid cuemesh.command_receipt.v1 payloads and clamps oversized summaries', () => {
    const oversized = 'x'.repeat(COMMAND_SUMMARY_MAX_CHARS + 50);
    const parsed = parseCommandReceipt({
      ...makeReceipt({
        output_summary: oversized,
        has_stderr_warning: true,
        local_fallback: true,
        log_artifact: {
          id: 'art-1',
          version: 1,
          file: 'cmd-1.log',
          sha256: 'abc123',
          bytes: 2048,
          chars: 2048,
          session_id: 'sess-1',
          run_id: 'run-1',
          read_token: 'tok-readonly',
        },
      }),
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.output_summary).toHaveLength(COMMAND_SUMMARY_MAX_CHARS);
    expect(parsed?.output_bounded).toBe(true);
    expect(parsed?.has_stderr_warning).toBe(true);
    expect(parsed?.local_fallback).toBe(true);
    expect(parsed?.log_artifact?.read_token).toBe('tok-readonly');
  });

  it('rejects malformed or wrong-schema receipts without throwing', () => {
    expect(parseCommandReceipt(null)).toBeNull();
    expect(parseCommandReceipt({ schema: 'other.v1', command_id: 'c', run_id: 'r', attempt: 1, state: 'exited' })).toBeNull();
    expect(parseCommandReceipt({ schema: RECEIPT_SCHEMA, command_id: '', run_id: 'r', attempt: 1, state: 'exited' })).toBeNull();
    expect(parseCommandReceipt({ schema: RECEIPT_SCHEMA, command_id: 'c', run_id: 'r', attempt: -1, state: 'exited' })).toBeNull();
    expect(parseCommandReceipt({ schema: RECEIPT_SCHEMA, command_id: 'c', run_id: 'r', attempt: 1, state: 'bogus' })).toBeNull();
    expect(parseCommandReceipt({ schema: RECEIPT_SCHEMA, command_id: 'c', run_id: 'r', attempt: 1, state: 'exited', exit_code: '0' })).toBeNull();
    expect(parseCommandReceipt({ schema: RECEIPT_SCHEMA, command_id: 'c', run_id: 'r', attempt: 1, state: 'exited', exit_code: 1.5 })).toBeNull();
    expect(parseCommandReceipt({ schema: RECEIPT_SCHEMA, command_id: 'c', run_id: 'r', attempt: 1, state: 'exited', exit_code: NaN })).toBeNull();
    expect(parseCommandReceipt({ schema: RECEIPT_SCHEMA, command_id: 'c', run_id: 'r', attempt: 1, state: 'exited', exit_code: null })).not.toBeNull();
    expect(parseReceiptCapability({ status: 'bogus' })).toBeNull();
    expect(parseRunCommandsResponse({ run_id: 'r' })).toBeNull();
  });

  it('rejects missing, non-array, or invalid commands arrays while preserving empty array', () => {
    const base = {
      run_id: 'run-1',
      session_id: 'sess-1',
      task_status: 'completed',
      attempts: 1,
      event_cursor: 5,
      capability: {
        status: 'supported',
        runtime: 'codex-app-server',
        source: 'native-command-events',
        supports_exit_code: true,
        supports_output_artifact: true,
        supports_elapsed_ms: true,
      },
    };

    expect(parseRunCommandsResponse(base)).toBeNull();
    expect(parseRunCommandsResponse({ ...base, commands: {} })).toBeNull();
    expect(parseRunCommandsResponse({ ...base, commands: [{ schema: 'future.v2' }] })).toBeNull();
    expect(parseRunCommandsResponse({ ...base, commands: [makeReceipt(), { schema: 'bad' }] })).toBeNull();

    const empty = parseRunCommandsResponse({ ...base, commands: [] });
    expect(empty).not.toBeNull();
    expect(empty?.commands).toEqual([]);
  });

  it('parses execution node variants accurately', () => {
    expect(parseExecutionNode('local')).toEqual({ kind: 'local' });
    expect(parseExecutionNode('ssh')).toEqual({ kind: 'remote' });
    expect(parseExecutionNode('container')).toEqual({ kind: 'sandbox' });
    expect(parseExecutionNode('mystery')).toEqual({ kind: 'unknown' });
    expect(parseExecutionNode({ kind: 'sandbox', id: 'wsb-01' })).toEqual({ kind: 'sandbox', id: 'wsb-01' });
    expect(parseExecutionNode({ kind: 'ssh', id: ' build-box ' })).toEqual({ kind: 'remote', id: 'build-box' });
    expect(parseExecutionNode({ kind: 'other', id: 'n1' })).toEqual({ kind: 'unknown', id: 'n1' });
    expect(parseExecutionNode(42)).toEqual({ kind: 'unknown' });
  });

  it('deduplicates receipts by (command_id, attempt) and protects terminal states on reconnect replay', () => {
    const queued = makeReceipt({ state: 'queued', exit_code: undefined, termination_reason: undefined });
    const running = makeReceipt({ state: 'running', exit_code: undefined, termination_reason: undefined });
    const exited = makeReceipt({ state: 'exited', exit_code: 0, elapsed_ms: 900 });
    const replayedRunning = makeReceipt({ state: 'running', exit_code: undefined, elapsed_ms: 100 });
    const replayedUnknown = makeReceipt({ state: 'unknown', exit_code: undefined, termination_reason: 'transport_disconnect' });
    const attempt2 = makeReceipt({ attempt: 2, state: 'exited', exit_code: 1 });
    const otherCmd = makeReceipt({ command_id: 'cmd-2', state: 'running', exit_code: undefined });

    const folded = foldCommandReceipts([queued, running, exited, replayedRunning, replayedUnknown, otherCmd, attempt2]);
    expect(folded).toHaveLength(3);
    expect(folded[0]).toEqual(exited);
    expect(folded[1]).toEqual(otherCmd);
    expect(folded[2]).toEqual(attempt2);

    expect(foldCommandReceipts(folded, { commandId: 'cmd-1', attempt: 2 })).toEqual([attempt2]);
  });

  it('extracts command receipts from prompt.tool.* events and drops invalid entries', () => {
    const events = [
      { data: { command_receipt: makeReceipt({ state: 'running', exit_code: undefined }) } },
      { data: { command_receipt: { schema: 'bad' } } },
      { data: null },
      { data: {} },
      { data: { command_receipt: makeReceipt({ state: 'exited', exit_code: 0 }) } },
    ];
    const extracted = extractReceiptsFromEvents(events);
    expect(extracted).toHaveLength(1);
    expect(extracted[0].state).toBe('exited');
  });
});

describe('command receipt classification matrix', () => {
  it('distinguishes exit 0 with stderr warning from clean success and nonzero exit', () => {
    const clean = classifyCommandReceipt(makeReceipt({ exit_code: 0, has_stderr_warning: false }));
    expect(clean.outcome).toBe('success');
    expect(clean.isFailure).toBe(false);
    expect(clean.canDiagnose).toBe(false);
    expect(clean.canRetry).toBe(false);

    const warn = classifyCommandReceipt(makeReceipt({ exit_code: 0, has_stderr_warning: true }));
    expect(warn.outcome).toBe('stderr_warning');
    expect(warn.isFailure).toBe(false);
    expect(warn.canDiagnose).toBe(true);
    expect(warn.canRetry).toBe(false);

    const nonzero = classifyCommandReceipt(makeReceipt({ exit_code: 2 }));
    expect(nonzero.outcome).toBe('failed');
    expect(nonzero.isFailure).toBe(true);
    expect(nonzero.canDiagnose).toBe(true);
    expect(nonzero.canRetry).toBe(true);

    const explicitFail = classifyCommandReceipt(makeReceipt({ exit_code: undefined, explicit_failure: true }));
    expect(explicitFail.outcome).toBe('failed');
    expect(explicitFail.isFailure).toBe(true);

    const signalFail = classifyCommandReceipt(makeReceipt({ exit_code: undefined, signal: 'SIGKILL', termination_reason: 'signal' }));
    expect(signalFail.outcome).toBe('failed');
    expect(signalFail.isFailure).toBe(true);
  });

  it('does not treat exited receipts without exit_code as success unless explicitly exited without warnings', () => {
    const unknownReason = classifyCommandReceipt(
      makeReceipt({ exit_code: undefined, termination_reason: 'unknown', has_stderr_warning: true }),
    );
    expect(unknownReason).toMatchObject({
      outcome: 'unknown',
      isFailure: false,
      isTerminal: true,
      canDiagnose: true,
      canRetry: false,
    });

    const missingReason = classifyCommandReceipt(
      makeReceipt({ exit_code: undefined, termination_reason: undefined, has_stderr_warning: false }),
    );
    expect(missingReason).toMatchObject({
      outcome: 'unknown',
      isFailure: false,
      isTerminal: true,
      canDiagnose: true,
      canRetry: false,
    });

    const noCodeStderr = classifyCommandReceipt(
      makeReceipt({ exit_code: undefined, termination_reason: 'exit', has_stderr_warning: true }),
    );
    expect(noCodeStderr).toMatchObject({
      outcome: 'stderr_warning',
      isFailure: false,
      isTerminal: true,
      canDiagnose: true,
      canRetry: false,
    });

    const noCodeCleanExit = classifyCommandReceipt(
      makeReceipt({ exit_code: undefined, termination_reason: 'exit', has_stderr_warning: false }),
    );
    expect(noCodeCleanExit).toMatchObject({
      outcome: 'success',
      label: 'Exited',
      isFailure: false,
      isTerminal: true,
      canDiagnose: false,
      canRetry: false,
    });
  });

  it('classifies launch_failed, timed_out, cancelled, unknown, unsupported, queued, running, and local_fallback', () => {
    const launchFailed = classifyCommandReceipt(makeReceipt({ state: 'launch_failed', exit_code: undefined, termination_reason: 'launch_error' }));
    expect(launchFailed).toMatchObject({ outcome: 'launch_failed', isFailure: true, canDiagnose: true, canRetry: true });

    const timedOut = classifyCommandReceipt(makeReceipt({ state: 'timed_out', exit_code: undefined, termination_reason: 'timeout' }));
    expect(timedOut).toMatchObject({ outcome: 'timed_out', isFailure: true, canDiagnose: true, canRetry: true });

    const cancelled = classifyCommandReceipt(makeReceipt({ state: 'cancelled', exit_code: undefined, termination_reason: 'cancelled' }));
    expect(cancelled).toMatchObject({ outcome: 'cancelled', isFailure: false, canDiagnose: false, canRetry: true });

    const unknown = classifyCommandReceipt(makeReceipt({ state: 'unknown', exit_code: undefined, termination_reason: 'transport_disconnect', local_fallback: true }));
    expect(unknown).toMatchObject({
      outcome: 'unknown',
      isFailure: false,
      isTerminal: false,
      canDiagnose: true,
      canRetry: false,
      localFallback: true,
      nodeLabel: 'remote:ssh-builder-1',
    });

    const unsupported = classifyCommandReceipt(makeReceipt({ state: 'unsupported', exit_code: undefined, termination_reason: 'unsupported' }));
    expect(unsupported).toMatchObject({ outcome: 'unsupported', isFailure: false, canDiagnose: false, canRetry: false });

    const queued = classifyCommandReceipt(makeReceipt({ state: 'queued', exit_code: undefined }));
    expect(queued).toMatchObject({ outcome: 'queued', isFailure: false, isTerminal: false, canRetry: false });

    const running = classifyCommandReceipt(makeReceipt({ state: 'running', exit_code: undefined }));
    expect(running).toMatchObject({ outcome: 'running', isFailure: false, isTerminal: false, canRetry: false });
  });

  it('formats durations and builds diagnostic prompt context without mutating state', () => {
    expect(formatCommandDuration(undefined)).toBe('—');
    expect(formatCommandDuration(-5)).toBe('—');
    expect(formatCommandDuration(42)).toBe('42 ms');
    expect(formatCommandDuration(1250)).toBe('1.3 s');
    expect(formatCommandDuration(18500)).toBe('19 s');
    expect(formatCommandDuration(59600)).toBe('1m 0s');
    expect(formatCommandDuration(119600)).toBe('2m 0s');
    expect(formatCommandDuration(125000)).toBe('2m 5s');

    const prompt = buildCommandDiagnosticPrompt(
      makeReceipt({ exit_code: 127, signal: 'SIGTERM', local_fallback: true, output_summary: 'command not found' }),
    );
    expect(prompt).toContain('cmd-1');
    expect(prompt).toContain('remote:ssh-builder-1');
    expect(prompt).toContain('Exit code: `127`');
    expect(prompt).toContain('Signal: `SIGTERM`');
    expect(prompt).toContain('local_fallback=true');
    expect(prompt).toContain('command not found');
  });
});

describe('CueMeshClient.getRunCommands', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns explicit unsupported result on HTTP 404 and 501 without throwing', async () => {
    for (const status of [404, 501]) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'not found' }), { status }),
      );
      const client = new CueMeshClient('http://127.0.0.1:19999');
      const result = await client.getRunCommands('run-legacy');
      expect(result.status).toBe('unsupported');
      if (result.status === 'unsupported') {
        expect(result.httpStatus).toBe(status);
        expect(result.capability.status).toBe('unsupported');
        expect(result.reason).toContain(`HTTP ${status}`);
      }
    }
  });

  it('returns explicit unsupported result for malformed 200 payload and throws for 500', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ unexpected: true }), { status: 200 }),
    );
    const client = new CueMeshClient('http://127.0.0.1:19999');
    const bad = await client.getRunCommands('run-bad');
    expect(bad.status).toBe('unsupported');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('not-json', { status: 200 }),
    );
    const nonJson = await client.getRunCommands('run-non-json');
    expect(nonJson.status).toBe('unsupported');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('', { status: 200 }),
    );
    const empty = await client.getRunCommands('run-empty');
    expect(empty.status).toBe('unsupported');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          run_id: 'run-bad-list',
          session_id: 'sess-1',
          task_status: 'completed',
          attempts: 1,
          event_cursor: 3,
          capability: {
            status: 'supported',
            runtime: 'codex-app-server',
            source: 'native-command-events',
            supports_exit_code: true,
            supports_output_artifact: true,
            supports_elapsed_ms: true,
          },
          commands: [{ schema: 'future.v2' }],
        }),
        { status: 200 },
      ),
    );
    const badList = await client.getRunCommands('run-bad-list');
    expect(badList.status).toBe('unsupported');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          run_id: 'run-empty-list',
          session_id: 'sess-1',
          task_status: 'completed',
          attempts: 1,
          event_cursor: 4,
          capability: {
            status: 'supported',
            runtime: 'codex-app-server',
            source: 'native-command-events',
            supports_exit_code: true,
            supports_output_artifact: true,
            supports_elapsed_ms: true,
          },
          commands: [],
        }),
        { status: 200 },
      ),
    );
    const emptyList = await client.getRunCommands('run-empty-list');
    expect(emptyList.status).toBe('ok');
    if (emptyList.status === 'ok') {
      expect(emptyList.data.commands).toEqual([]);
    }

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'boom' }), { status: 500 }),
    );
    await expect(client.getRunCommands('run-err')).rejects.toThrow('CueMesh HTTP 500');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('gateway failure', { status: 502 }),
    );
    await expect(client.getRunCommands('run-err-raw')).rejects.toThrow('CueMesh HTTP 502');
  });

  it('forwards command_id and attempt query parameters and parses valid receipts', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          run_id: 'run-42',
          session_id: 'sess-9',
          task_status: 'completed',
          attempts: 2,
          event_cursor: 17,
          capability: {
            status: 'supported',
            runtime: 'codex-app-server',
            source: 'native-command-events',
            supports_exit_code: true,
            supports_output_artifact: true,
            supports_elapsed_ms: true,
          },
          commands: [makeReceipt({ run_id: 'run-42', command_id: 'cmd-7', attempt: 2, exit_code: 0 })],
        }),
        { status: 200 },
      ),
    );
    const client = new CueMeshClient('http://127.0.0.1:19999');
    const result = await client.getRunCommands('run-42', { commandId: 'cmd-7', attempt: 2 });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchSpy.mock.calls[0][0]);
    expect(calledUrl).toBe('http://127.0.0.1:19999/api/v1/runs/run-42/commands?command_id=cmd-7&attempt=2');
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.data.commands).toHaveLength(1);
      expect(result.data.commands[0].command_id).toBe('cmd-7');
      expect(result.data.event_cursor).toBe(17);
    }
  });
});
