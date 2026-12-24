import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const tauriFixture = {
  name: 'cuemesh-run-options-tauri',
  setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'tauri', namespace: 'run-options' }));
    builder.onLoad({ filter: /.*/, namespace: 'run-options' }, () => ({
      contents: 'export const invoke = (command, args) => globalThis.__runOptionsInvoke(command, args);',
      loader: 'js',
    }));
  },
};

async function loadClient() {
  const result = await build({
    entryPoints: ['src/windows/main/cuemesh/client.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [tauriFixture],
    logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

function createRun(options) {
  return {
    kind: 'create_run',
    session_id: 'session-1',
    content: 'Build the scene',
    key: 'run-key',
    options,
  };
}

test('create-run transport preserves omitted, empty, and explicit Skill guidance', async () => {
  const previous = globalThis.__runOptionsInvoke;
  const calls = [];
  globalThis.__runOptionsInvoke = async (command, args) => {
    calls.push({ command, args });
    return { data: { id: 'run' }, revision: null };
  };
  try {
    const { request } = await loadClient();
    const connection = { baseUrl: 'http://127.0.0.1:7474', token: '' };
    await request(connection, createRun({ model: 'sonnet', effort: 'high' }));
    await request(connection, createRun({ skill_ids: [] }));
    await request(connection, createRun({ tier: 'fast', skill_ids: ['review', 'modeling'] }));

    assert.equal(calls.length, 3);
    assert.ok(calls.every(({ command }) => command === 'cuemesh_request'));
    assert.equal('skill_ids' in calls[0].args.request.options, false);
    assert.deepEqual(calls[0].args.request.options, { model: 'sonnet', effort: 'high' });
    assert.deepEqual(calls[1].args.request.options.skill_ids, []);
    assert.deepEqual(calls[2].args.request.options, { tier: 'fast', skill_ids: ['review', 'modeling'] });
  } finally {
    globalThis.__runOptionsInvoke = previous;
  }
});

test('create-run transport rejects malformed, duplicate, and oversized Skill IDs before IPC', async () => {
  const previous = globalThis.__runOptionsInvoke;
  let calls = 0;
  globalThis.__runOptionsInvoke = async () => {
    calls += 1;
    return { data: {}, revision: null };
  };
  try {
    const { request, validateRunOptions, MAX_RUN_SKILL_IDS } = await loadClient();
    const connection = { baseUrl: 'http://127.0.0.1:7474', token: '' };
    const accepted = Array.from({ length: MAX_RUN_SKILL_IDS }, (_, index) => `skill-${index + 1}`);
    assert.deepEqual(validateRunOptions({ skill_ids: accepted }), { skill_ids: accepted });

    for (const options of [
      { skill_ids: [...accepted, 'overflow'] },
      { skill_ids: ['review', 'review'] },
      { skill_ids: [''] },
      { skill_ids: [' review'] },
      { skill_ids: ['line\nbreak'] },
      { skill_ids: [42] },
      { skill_ids: 'review' },
      [],
    ]) {
      await assert.rejects(request(connection, createRun(options)));
    }
    assert.equal(calls, 0, 'invalid selections must never reach Tauri or CueMesh');
  } finally {
    globalThis.__runOptionsInvoke = previous;
  }
});
