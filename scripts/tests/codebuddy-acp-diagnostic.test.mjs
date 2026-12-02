import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import {
  classifyFailure,
  extractHookSignals,
  extractJsonRpcMetadata,
} from './codebuddy-acp-diagnostic.mjs';

const diagnosticScript = resolve(
  import.meta.dirname,
  'codebuddy-acp-diagnostic.mjs',
);

function runProxy(input) {
  const root = mkdtempSync(join(tmpdir(), 'codebuddy-acp-proxy-test-'));
  const diagnostics = join(root, 'diagnostics');
  mkdirSync(diagnostics, { recursive: true });
  const backend = [
    'process.stdin.pipe(process.stdout);',
    'process.stdin.on("end", () => process.exit(0));',
  ].join('');
  const child = spawn(
    process.execPath,
    [
      diagnosticScript,
      '--proxy',
      '--diagnostic-dir',
      diagnostics,
      '--',
      process.execPath,
      '-e',
      backend,
    ],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  child.stdin.end(input);
  const completed = new Promise((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  return {
    root,
    diagnostics,
    completed,
    stdout,
    stderr,
  };
}

test('metadata extraction retains only allowlisted identifiers and hook fields', () => {
  const message = {
    jsonrpc: '2.0',
    id: 'run-fixture-1',
    method: 'session/prompt',
    params: {
      prompt: [{ type: 'text', text: 'PROMPT_TEXT_SENTINEL' }],
      authorization: 'TOKEN_SENTINEL',
      url: 'https://url-sentinel.invalid/path',
      run_id: 'run-fixture-1',
      hook: {
        event: 'UserPromptSubmit',
        status: 'completed',
        exitCode: 1,
        blocking: false,
        continue: true,
        stderr: 'HOOK_STDERR_SENTINEL',
      },
    },
  };

  const metadata = extractJsonRpcMetadata(
    'client-to-agent',
    message,
    '2026-12-01T00:00:00.000Z',
  );
  const serialized = JSON.stringify(metadata);

  assert.equal(metadata.type, 'request');
  assert.equal(metadata.method, 'session/prompt');
  assert.equal(metadata.messageId, 'run-fixture-1');
  assert.deepEqual(metadata.runIds, ['run-fixture-1']);
  assert.ok(metadata.hookSignals.some((signal) => (
    signal.hookEvent === 'UserPromptSubmit'
    && signal.status === 'completed'
    && signal.exitCode === 1
    && signal.blocking === false
    && signal.continue === true
  )));
  assert.doesNotMatch(serialized, /PROMPT_TEXT_SENTINEL|TOKEN_SENTINEL|url-sentinel|HOOK_STDERR_SENTINEL/);
});

test('hook extraction ignores unrelated status and text fields', () => {
  const signals = extractHookSignals({
    type: 'model-output',
    status: 'running',
    content: { text: 'TEXT_SENTINEL' },
    metadata: { continue: false, message: 'MESSAGE_SENTINEL' },
  });

  assert.deepEqual(signals, []);
});

test('failure classification returns a category without retaining source text', () => {
  assert.equal(
    classifyFailure('invalid request: UserPromptSubmit hook blocked the prompt'),
    'user-prompt-submit-hook-blocked',
  );
  assert.equal(classifyFailure('permission denied'), 'authorization-or-permission-denied');
  assert.equal(classifyFailure('ACP process closed stdout before responding'), 'acp-runtime-unavailable');
});

test('proxy forwards arbitrary ACP bytes unchanged and persists metadata only', async () => {
  const firstLine = Buffer.from(JSON.stringify({
    jsonrpc: '2.0',
    id: 'run-echo-1',
    method: 'session/prompt',
    params: {
      prompt: [{ type: 'text', text: 'RAW_PROMPT_SENTINEL' }],
      token: 'RAW_TOKEN_SENTINEL',
      hook: {
        event: 'UserPromptSubmit',
        status: 'completed',
        exitCode: 1,
        blocking: false,
        continue: true,
      },
    },
  }) + '\n');
  const invalidBytes = Buffer.from([0x30, 0x20, 0xff, 0xfe, 0x0a]);
  const input = Buffer.concat([firstLine, invalidBytes]);
  const harness = runProxy(input);

  try {
    const result = await harness.completed;
    assert.deepEqual(result, { code: 0, signal: null });
    assert.deepEqual(Buffer.concat(harness.stdout), input);
    assert.deepEqual(Buffer.concat(harness.stderr), Buffer.alloc(0));

    const files = readdirSync(harness.diagnostics)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => join(harness.diagnostics, name));
    assert.equal(files.length, 1);
    const persisted = files.map((file) => readFileSync(file, 'utf8')).join('');
    assert.match(persisted, /"method":"session\/prompt"/);
    assert.match(persisted, /"hookEvent":"UserPromptSubmit"/);
    assert.match(persisted, /"type":"invalid-json-line"/);
    assert.doesNotMatch(persisted, /RAW_PROMPT_SENTINEL|RAW_TOKEN_SENTINEL/);
  } finally {
    rmSync(harness.root, { recursive: true, force: true });
  }
});
