import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const fixture = {
  name: 'workbuddy-cloud-connection-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^\.\/client$/ }, () => ({ path: 'client', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
      loader: 'js',
      contents: 'export const field="field", primary="primary", secondary="secondary";',
    }));
  },
};

let componentPromise;
function loadComponent() {
  componentPromise ??= build({
    entryPoints: ['src/windows/main/cuemesh/WorkBuddyCloudConnection.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [fixture],
    logLevel: 'silent',
  }).then(async (result) => {
    const encoded = Buffer.from(result.outputFiles[0].text).toString('base64');
    return (await import(`data:text/javascript;base64,${encoded}`)).default;
  });
  return componentPromise;
}

async function input(renderer, index, value) {
  await act(async () => {
    renderer.root.findAllByType('input')[index].props.onChange({ target: { value } });
  });
}

async function submit(renderer) {
  await act(async () => {
    renderer.root.findByType('form').props.onSubmit({ preventDefault() {} });
  });
}

test('cloud connection submits complete credentials, omits an empty host, and clears after success', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const saved = [];
  let renderer;
  try {
    const Component = await loadComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, {
        configured: false,
        source: 'unconfigured',
        locked: false,
        onSave: async (value) => { saved.push(value); },
        onClear: async () => {},
      }));
    });

    const inputs = renderer.root.findAllByType('input');
    assert.equal(inputs[1].props.type, 'password');
    assert.ok(inputs.every((item) => item.props.autoComplete === 'off'));

    await submit(renderer);
    assert.equal(saved.length, 0, 'empty fields must not be emitted');

    await input(renderer, 0, '  task-123  ');
    await input(renderer, 1, '  access-secret  ');
    await input(renderer, 2, '  acp.example.test  ');
    await submit(renderer);
    assert.deepEqual(saved[0], {
      task_id: 'task-123',
      access_token: 'access-secret',
      delegated_acp_host: 'acp.example.test',
    });
    assert.ok(renderer.root.findAllByType('input').every((item) => item.props.value === ''));
    assert.match(renderer.root.findByProps({ role: 'status' }).children.join(''), /内存/);

    await input(renderer, 0, 'task-456');
    await input(renderer, 1, 'another-token');
    await input(renderer, 2, '   ');
    await submit(renderer);
    assert.deepEqual(saved[1], { task_id: 'task-456', access_token: 'another-token' });
    assert.equal(Object.hasOwn(saved[1], 'delegated_acp_host'), false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('cloud connection failures expose a fixed message without reflecting secrets or backend details', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const Component = await loadComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, {
        configured: true,
        source: 'memory',
        locked: false,
        onSave: async () => { throw new Error('backend-detail task-789 access-secret acp.internal'); },
        onClear: async () => {},
      }));
    });
    await input(renderer, 0, 'task-789');
    await input(renderer, 1, 'access-secret');
    await input(renderer, 2, 'acp.internal');
    await submit(renderer);

    const message = renderer.root.findByProps({ role: 'alert' }).children.join('');
    assert.match(message, /无法保存/);
    for (const value of ['backend-detail', 'task-789', 'access-secret', 'acp.internal']) {
      assert.equal(message.includes(value), false);
    }
    assert.equal(renderer.root.findAllByType('input')[1].props.value, 'access-secret',
      'failed saves retain the draft so the user can correct it');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('cloud connection clears both drafts and reports success when clearing configuration', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let clears = 0;
  let renderer;
  try {
    const Component = await loadComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, {
        configured: true,
        source: 'memory',
        locked: false,
        onSave: async () => {},
        onClear: async () => { clears += 1; },
      }));
    });
    await input(renderer, 0, 'task-abc');
    await input(renderer, 1, 'clear-me');
    await input(renderer, 2, 'acp.example.test');

    const clearButton = renderer.root.findAllByType('button')
      .find((item) => item.children.join('').includes('清除连接'));
    await act(async () => clearButton.props.onClick());

    assert.equal(clears, 1);
    assert.ok(renderer.root.findAllByType('input').every((item) => item.props.value === ''));
    assert.match(renderer.root.findByProps({ role: 'status' }).children.join(''), /已清除/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a cleared cloud connection can be configured again', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let saves = 0;
  let renderer;
  try {
    const Component = await loadComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, {
        configured: false,
        source: 'disabled',
        locked: false,
        onSave: async () => { saves += 1; },
        onClear: async () => {},
      }));
    });
    assert.ok(renderer.root.findAllByType('input').every((item) => !item.props.disabled));
    await input(renderer, 0, 'task-disabled');
    await input(renderer, 1, 'disabled-secret');
    await submit(renderer);
    assert.equal(saves, 1);
    assert.equal(renderer.root.findAllByType('input')[1].props.value, '');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('locked and pending cloud connections reject duplicate work and ignore an unmounted save', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let saves = 0;
  let resolveSave;
  let renderer;
  try {
    const Component = await loadComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, {
        configured: false,
        source: 'unconfigured',
        locked: false,
        onSave: () => {
          saves += 1;
          return new Promise((resolve) => { resolveSave = resolve; });
        },
        onClear: async () => {},
      }));
    });
    await input(renderer, 0, 'task-pending');
    await input(renderer, 1, 'pending-secret');

    let firstSubmission;
    await act(async () => {
      firstSubmission = renderer.root.findByType('form').props.onSubmit({ preventDefault() {} });
    });
    await act(async () => {
      renderer.root.findByType('form').props.onSubmit({ preventDefault() {} });
    });
    assert.equal(saves, 1, 'a pending save must prevent duplicate submissions');

    await act(async () => renderer.unmount());
    renderer = undefined;
    await act(async () => resolveSave());
    await firstSubmission;

    await act(async () => {
      renderer = create(React.createElement(Component, {
        configured: false,
        source: 'unconfigured',
        locked: true,
        onSave: async () => { saves += 1; },
        onClear: async () => {},
      }));
    });
    assert.ok(renderer.root.findAllByType('input').every((item) => item.props.disabled));
    assert.equal(renderer.root.findByType('button').props.disabled, true);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
