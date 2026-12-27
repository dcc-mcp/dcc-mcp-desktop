import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const flushTasks = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(predicate, timeoutMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for component state');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
const ATTEMPT_ONE = '123e4567-e89b-42d3-a456-426614174000';
const ATTEMPT_TWO = '123e4567-e89b-42d3-a456-426614174001';

function textContent(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join('');
  return (node.children ?? []).map(textContent).join('');
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((next, fail) => { resolve = next; reject = fail; });
  return { promise, resolve, reject };
}

const componentFixture = {
  name: 'workbuddy-http-auth-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'auth-fixture' }));
    builder.onLoad({ filter: /src[\\/]i18n[\\/]index\.ts$/ }, () => ({
      loader: 'js',
      contents: `import i18n from 'i18next';
i18n.init({ lng: 'en-US', fallbackLng: ['en-US'] });
export const DEFAULT_LOCALE = 'en-US';
export const FALLBACK_LOCALE = 'en-US';
export const normalizeLocaleCode = (code) => code || 'en-US';
export const getLocaleMeta = (code) => ({ code, nativeName: 'English', shortLabel: 'EN', bcp47: code });
export const setAppLocale = (code) => i18n.changeLanguage(code);
export default i18n;`,
    }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'auth-fixture' }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'tauri-core', namespace: 'auth-fixture' }));
    builder.onResolve({ filter: /^\.\/client$/ }, () => ({ path: 'client', namespace: 'auth-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'auth-fixture' }, ({ path }) => {
      const sources = {
        css: '',
        icons: `export const CircleCheck=()=>null;
          export const RefreshCw=()=>null;
          export const ShieldAlert=()=>null;
          export const ShieldCheck=()=>null;
          export const TriangleAlert=()=>null;
          export const X=()=>null;`,
        'tauri-core': `export const invoke=(...args)=>globalThis.__workbuddyTauriInvoke(...args);`,
        client: `export const WORKBUDDY_HTTP_AUTH_METHODS=['external','internal','ioa'];
          const runtimeFailureCodes=['unsupported_installation','unsupported_platform','runtime_environment_unavailable',
            'signature_verification_failed','runtime_preparation_failed','process_start_failed','process_exited',
            'listener_verification_failed','listener_timeout','acp_initialization_failed'];
          export const parseWorkbuddyHttpRuntimeFailure=(cause)=>{
            const detail=cause instanceof Error?cause.message:String(cause);
            const prefix='workbuddy_runtime:';
            if(!detail.startsWith(prefix)) return null;
            const code=detail.slice(prefix.length);
            return runtimeFailureCodes.includes(code)?code:null;
          };
          export const read=(...args)=>globalThis.__workbuddyHttpRead(...args);`,
      };
      return { contents: sources[path], loader: 'js' };
    });
  },
};

let componentModulePromise;
function loadComponentModule() {
  componentModulePromise ??= build({
    entryPoints: ['src/windows/main/cuemesh/WorkBuddyHttpAuth.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [componentFixture],
    logLevel: 'silent',
  }).then(async ({ outputFiles }) => {
    const encoded = Buffer.from(outputFiles[0].text).toString('base64');
    return import(`data:text/javascript;base64,${encoded}`);
  });
  return componentModulePromise;
}

async function loadComponent() {
  return (await loadComponentModule()).default;
}

async function renderComponent(Component, props) {
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      agentId: 'workbuddy-agent',
      locked: false,
      managedRuntime: false,
      createAttemptId: () => ATTEMPT_ONE,
      ...props,
    }));
    await flushTasks();
  });
  return renderer;
}

function buttonWithText(renderer, text) {
  const button = renderer.root.findAllByType('button').find((item) => textContent(item).includes(text));
  assert.ok(button, `expected button containing ${text}`);
  return button;
}

async function useAuthMocks(read, body, invokeCommand = async () => ({ ready: false, host: null })) {
  const previous = {
    read: globalThis.__workbuddyHttpRead,
    invokeCommand: globalThis.__workbuddyTauriInvoke,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__workbuddyHttpRead = read;
  globalThis.__workbuddyTauriInvoke = invokeCommand;
  try {
    await body();
  } finally {
    globalThis.__workbuddyHttpRead = previous.read;
    globalThis.__workbuddyTauriInvoke = previous.invokeCommand;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
}

test('discovers only live Provider methods and never starts authentication implicitly', async () => {
  const calls = [];
  await useAuthMocks(async (_connection, operation) => {
    calls.push(operation);
    return { status: 'unknown', methods: ['internal', 'external', 'unexpected', 'external'] };
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, {});
      assert.deepEqual(calls, [{ kind: 'workbuddy_http_auth', id: 'workbuddy-agent' }]);
      assert.match(textContent(renderer.toJSON()), /登录状态未确认/);
      assert.match(textContent(renderer.toJSON()), /当前按未认证处理/);
      assert.match(textContent(renderer.toJSON()), /共享账号警告/);
      assert.match(textContent(renderer.toJSON()), /重新授权可能退出并替换本机 WorkBuddy 当前账号/);
      assert.match(textContent(renderer.toJSON()), /取消只终止本次登录等待/);
      assert.ok(buttonWithText(renderer, '开始 WorkBuddy 登录'));
      assert.deepEqual(renderer.root.findAllByType('input').map((input) => input.props.value), ['internal', 'external']);
      assert.ok(renderer.root.findAllByType('input').every((input) => input.props.type === 'radio'));
      assert.equal(renderer.root.findAllByType('textarea').length, 0);
      assert.equal(calls.some((operation) => operation.kind.startsWith('start_')), false);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('uses an explicit user action and only confirms authentication after session_verified', async () => {
  const calls = [];
  const capabilityRefreshes = [];
  const verification = deferred();
  await useAuthMocks(async (_connection, operation) => {
    calls.push(operation);
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'start_workbuddy_http_auth') return verification.promise;
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, {
        onRuntimeChanged: async () => { capabilityRefreshes.push('refresh'); },
      });
      await act(async () => {
        buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick();
        await flushTasks();
      });
      assert.deepEqual(calls.at(-1), {
        kind: 'start_workbuddy_http_auth',
        id: 'workbuddy-agent',
        method_id: 'external',
        attempt_id: ATTEMPT_ONE,
      });
      assert.match(textContent(renderer.toJSON()), /等待验证结果/);
      assert.match(textContent(renderer.toJSON()), /尚未确认官方登录界面是否打开/);
      assert.ok(buttonWithText(renderer, '取消本次登录'));

      await act(async () => {
        verification.resolve({ status: 'session_verified' });
        await flushTasks();
      });
      assert.match(textContent(renderer.toJSON()), /已验证/);
      assert.match(textContent(renderer.toJSON()), /session\/new/);
      assert.match(textContent(renderer.toJSON()), /不保证持续登录/);
      assert.ok(buttonWithText(renderer, '重新验证登录'));
      assert.deepEqual(capabilityRefreshes, ['refresh']);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('starts the explicit attempt, auto-opens once after ready, and ignores repeated ready polls', async () => {
  const calls = [];
  const commandCalls = [];
  let statusCalls = 0;
  let openCalls = 0;
  const login = deferred();
  const capabilityRefreshes = [];
  await useAuthMocks(async (_connection, operation) => {
    calls.push(operation);
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'start_workbuddy_http_auth') return login.promise;
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, {
        onRuntimeChanged: async () => { capabilityRefreshes.push('refresh'); },
        authActionPollIntervalMs: 10,
      });
      await act(async () => {
        buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick();
        await flushTasks();
      });

      await act(async () => {
        await waitFor(() => statusCalls >= 3 && openCalls === 1);
      });
      let copy = textContent(renderer.toJSON());
      assert.match(copy, /www\.workbuddy\.cn/);
      assert.match(copy, /官方登录页会由本机自动打开/);
      assert.doesNotMatch(copy, /重试打开官方登录/);
      assert.doesNotMatch(copy, /登录已验证/);
      assert.deepEqual(commandCalls.find(([command]) => command === 'open_workbuddy_http_auth_action'), [
        'open_workbuddy_http_auth_action',
        {
          baseUrl: 'http://127.0.0.1:7474',
          token: 'gateway-token',
          agentId: 'workbuddy-agent',
          attemptId: ATTEMPT_ONE,
        },
      ]);
      copy = textContent(renderer.toJSON());
      assert.match(copy, /已请求系统浏览器打开经本机验证的官方登录页/);
      assert.match(copy, /登录仍未确认/);
      assert.equal(openCalls, 1, 'repeated ready status polls must not reopen the official page');

      await act(async () => {
        login.resolve({ status: 'session_verified' });
        await flushTasks();
      });
      assert.match(textContent(renderer.toJSON()), /已验证/);
      assert.deepEqual(capabilityRefreshes, ['refresh']);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  }, async (command, args) => {
    commandCalls.push([command, args]);
    if (command === 'workbuddy_http_auth_action_status') {
      statusCalls += 1;
      return { ready: true, host: 'www.workbuddy.cn' };
    }
    if (command === 'open_workbuddy_http_auth_action') {
      openCalls += 1;
      return undefined;
    }
    throw new Error(`unexpected command ${command}`);
  });
});

test('an automatic open failure stays available for one explicit manual retry', async () => {
  let statusCalls = 0;
  let openCalls = 0;
  const login = deferred();
  await useAuthMocks(async (_connection, operation) => {
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'start_workbuddy_http_auth') return login.promise;
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, { authActionPollIntervalMs: 10 });
      await act(async () => {
        buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick();
        await flushTasks();
      });
      await act(async () => {
        await waitFor(() => statusCalls >= 3 && openCalls === 1);
      });
      let copy = textContent(renderer.toJSON());
      assert.match(copy, /自动打开官方登录入口失败/);
      assert.match(copy, /www\.workbuddy\.cn/);
      assert.ok(buttonWithText(renderer, '重试打开官方登录'));
      assert.equal(openCalls, 1, 'repeated ready polls must not retry automatically');

      await act(async () => {
        buttonWithText(renderer, '重试打开官方登录').props.onClick();
        await flushTasks();
      });
      assert.equal(openCalls, 2);
      copy = textContent(renderer.toJSON());
      assert.match(copy, /已请求系统浏览器打开经本机验证的官方登录页/);
      assert.doesNotMatch(copy, /自动打开官方登录入口失败/);

      await act(async () => {
        login.resolve({ status: 'session_verified' });
        await flushTasks();
      });
      assert.match(textContent(renderer.toJSON()), /已验证/);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  }, async (command) => {
    if (command === 'workbuddy_http_auth_action_status') {
      statusCalls += 1;
      return { ready: true, host: 'www.workbuddy.cn' };
    }
    if (command === 'open_workbuddy_http_auth_action') {
      openCalls += 1;
      if (openCalls === 1) throw new Error('browser launch failed');
      return undefined;
    }
    throw new Error(`unexpected command ${command}`);
  });
});

test('cancellation targets the active attempt and never claims logout or revocation', async () => {
  const calls = [];
  const capabilityRefreshes = [];
  const login = deferred();
  const actionStatus = deferred();
  let openCalls = 0;
  await useAuthMocks(async (_connection, operation) => {
    calls.push(operation);
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'start_workbuddy_http_auth') return login.promise;
    if (operation.kind === 'cancel_workbuddy_http_auth') return { status: 'cancellation_requested' };
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, {
        onRuntimeChanged: async () => { capabilityRefreshes.push('refresh'); },
      });
      await act(async () => {
        buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick();
        await flushTasks();
      });
      await act(async () => {
        const cancel = buttonWithText(renderer, '取消本次登录');
        cancel.props.onClick();
        cancel.props.onClick();
        await flushTasks();
      });
      await act(async () => {
        actionStatus.resolve({ ready: true, host: 'www.workbuddy.cn' });
        await flushTasks();
      });
      assert.deepEqual(calls.find((operation) => operation.kind === 'cancel_workbuddy_http_auth'), {
        kind: 'cancel_workbuddy_http_auth',
        id: 'workbuddy-agent',
        attempt_id: ATTEMPT_ONE,
      });
      assert.equal(calls.filter((operation) => operation.kind === 'cancel_workbuddy_http_auth').length, 1,
        'rapid cancellation clicks must target the attempt only once');
      let pendingCopy = textContent(renderer.toJSON());
      assert.match(pendingCopy, /正在取消/);
      assert.match(pendingCopy, /已请求取消本次登录等待/);
      assert.doesNotMatch(pendingCopy, /登录已取消/);
      assert.doesNotMatch(pendingCopy, /www\.workbuddy\.cn|重试打开官方登录/);
      assert.equal(openCalls, 0, 'a ready response after cancellation must not open the official page');

      await act(async () => {
        login.resolve({ status: 'cancelled' });
        await flushTasks();
      });
      const copy = textContent(renderer.toJSON());
      assert.match(copy, /登录已取消/);
      assert.match(copy, /取消不会退出账号或撤销已有授权/);
      assert.match(copy, /已请求取消本次登录等待/);
      assert.deepEqual(capabilityRefreshes, ['refresh']);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  }, async (command) => {
    if (command === 'workbuddy_http_auth_action_status') return actionStatus.promise;
    if (command === 'open_workbuddy_http_auth_action') {
      openCalls += 1;
      return undefined;
    }
    throw new Error(`unexpected command ${command}`);
  });
});

test('a late action status cannot cross an Agent or gateway scope', async () => {
  const status = deferred();
  const login = deferred();
  const calls = [];
  let openCalls = 0;
  await useAuthMocks(async (_connection, operation) => {
    calls.push(operation);
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'start_workbuddy_http_auth') return login.promise;
    if (operation.kind === 'cancel_workbuddy_http_auth') return { status: 'cancellation_requested' };
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, {});
      await act(async () => {
        buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick();
        await flushTasks();
      });
      await act(async () => {
        renderer.update(React.createElement(Component, {
          connection: { baseUrl: 'http://127.0.0.1:7575', token: 'new-gateway-token' },
          agentId: 'new-agent', locked: false, managedRuntime: false,
          createAttemptId: () => ATTEMPT_TWO,
        }));
        await flushTasks();
      });
      assert.deepEqual(calls.find((operation) => operation.kind === 'cancel_workbuddy_http_auth'), {
        kind: 'cancel_workbuddy_http_auth', id: 'workbuddy-agent', attempt_id: ATTEMPT_ONE,
      });

      await act(async () => {
        status.resolve({ ready: true, host: 'www.workbuddy.cn' });
        await flushTasks();
      });
      const copy = textContent(renderer.toJSON());
      assert.doesNotMatch(copy, /www\.workbuddy\.cn|重试打开官方登录/);
      assert.equal(openCalls, 0, 'a ready response from an old scope must not open the official page');
      assert.match(copy, /登录状态未确认/);
      login.resolve({ status: 'cancelled' });
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  }, async (command) => {
    if (command === 'workbuddy_http_auth_action_status') return status.promise;
    if (command === 'open_workbuddy_http_auth_action') {
      openCalls += 1;
      return undefined;
    }
    throw new Error(`unexpected command ${command}`);
  });
});

test('stale authentication results cannot cross a connection or Agent scope', async () => {
  const oldLogin = deferred();
  const calls = [];
  await useAuthMocks(async (connection, operation) => {
    calls.push({ connection, operation });
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'start_workbuddy_http_auth') return oldLogin.promise;
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, {});
      await act(async () => {
        buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick();
        await flushTasks();
      });
      await act(async () => {
        renderer.update(React.createElement(Component, {
          connection: { baseUrl: 'http://127.0.0.1:7575', token: 'new-gateway-token' },
          agentId: 'new-agent',
          locked: false,
          managedRuntime: false,
          createAttemptId: () => ATTEMPT_TWO,
        }));
        await flushTasks();
      });
      assert.deepEqual(calls.at(-1), {
        connection: { baseUrl: 'http://127.0.0.1:7575', token: 'new-gateway-token' },
        operation: { kind: 'workbuddy_http_auth', id: 'new-agent' },
      });

      await act(async () => {
        oldLogin.resolve({ status: 'session_verified' });
        await flushTasks();
      });
      const copy = textContent(renderer.toJSON());
      assert.match(copy, /登录状态未确认/);
      assert.doesNotMatch(copy, /已验证/);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('scope changes and unmount request cancellation only for the matching pending login', async () => {
  const logins = [deferred(), deferred()];
  const calls = [];
  let startCount = 0;
  await useAuthMocks(async (connection, operation) => {
    calls.push({ connection, operation });
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'start_workbuddy_http_auth') return logins[startCount++].promise;
    if (operation.kind === 'cancel_workbuddy_http_auth') return { status: 'cancellation_requested' };
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, {});
      await act(async () => { buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick(); await flushTasks(); });
      await act(async () => {
        renderer.update(React.createElement(Component, {
          connection: { baseUrl: 'http://127.0.0.1:7575', token: 'new-gateway-token' },
          agentId: 'new-agent', locked: false, managedRuntime: false, createAttemptId: () => ATTEMPT_TWO,
        }));
        await flushTasks();
      });
      const cancellations = () => calls.filter(({ operation }) => operation.kind === 'cancel_workbuddy_http_auth');
      assert.deepEqual(cancellations()[0], {
        connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
        operation: { kind: 'cancel_workbuddy_http_auth', id: 'workbuddy-agent', attempt_id: ATTEMPT_ONE },
      });
      await act(async () => { buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick(); await flushTasks(); });
      await act(async () => { logins[0].resolve({ status: 'session_verified' }); await flushTasks(); });
      assert.match(textContent(renderer.toJSON()), /等待验证结果/, 'an old result must not end the new attempt');
      await act(async () => { renderer.unmount(); renderer = undefined; await flushTasks(); });
      assert.deepEqual(cancellations()[1], {
        connection: { baseUrl: 'http://127.0.0.1:7575', token: 'new-gateway-token' },
        operation: { kind: 'cancel_workbuddy_http_auth', id: 'new-agent', attempt_id: ATTEMPT_TWO },
      });
      assert.equal(cancellations().length, 2);
      logins[1].resolve({ status: 'cancelled' });
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('failures are fixed safe copy, while an explicit expired result is shown honestly', async () => {
  let starts = 0;
  await useAuthMocks(async (_connection, operation) => {
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'start_workbuddy_http_auth') {
      starts += 1;
      if (starts === 1) throw new Error('backend token=super-secret callback=https://private.example');
      return { status: 'expired' };
    }
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const ids = [ATTEMPT_ONE, ATTEMPT_TWO];
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, { createAttemptId: () => ids.shift() });
      await act(async () => {
        buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick();
        await flushTasks();
      });
      let copy = textContent(renderer.toJSON());
      assert.match(copy, /登录验证失败/);
      assert.match(copy, /WorkBuddy 登录未完成/);
      assert.doesNotMatch(copy, /super-secret|private\.example|token=/);

      await act(async () => {
        buttonWithText(renderer, '重试登录').props.onClick();
        await flushTasks();
      });
      copy = textContent(renderer.toJSON());
      assert.match(copy, /授权已失效/);
      assert.ok(buttonWithText(renderer, '重新开始登录'));
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('managed runtime blocks authentication until ACP initialization is verified', async () => {
  const calls = [];
  await useAuthMocks(async (_connection, operation) => {
    calls.push(operation);
    if (operation.kind === 'workbuddy_http_runtime') return { stage: 'installed', login: 'unknown' };
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, { managedRuntime: true });
      assert.deepEqual(calls, [{ kind: 'workbuddy_http_runtime', id: 'workbuddy-agent' }]);
      const copy = textContent(renderer.toJSON());
      assert.match(copy, /已安装，未启动/);
      assert.match(copy, /认证未开始/);
      assert.match(copy, /账号登录：未确认/);
      assert.ok(buttonWithText(renderer, '启动 CueMesh 托管服务'));
      assert.equal(renderer.root.findAllByType('button').some((item) => textContent(item).includes('开始 WorkBuddy 登录')), false);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('starting and unsupported runtime stages remain explicit and non-actionable for auth', async () => {
  const stages = [
    [{ stage: 'starting', login: 'unknown' }, /正在启动/],
    [{ stage: 'unsupported_installation', supported_version: '5.12.1', login: 'unknown' }, /安装不受支持/],
    [{ stage: 'unsupported_platform', login: 'unknown' }, /当前平台不支持托管/],
  ];
  for (const [runtime, expected] of stages) {
    await useAuthMocks(async (_connection, operation) => {
      if (operation.kind === 'workbuddy_http_runtime') return runtime;
      throw new Error(`unexpected operation ${operation.kind}`);
    }, async () => {
      const Component = await loadComponent();
      let renderer;
      try {
        renderer = await renderComponent(Component, { managedRuntime: true });
        const copy = textContent(renderer.toJSON());
        assert.match(copy, expected);
        assert.match(copy, /认证未开始/);
        assert.equal(renderer.root.findAllByType('button').some((item) => textContent(item).includes('开始 WorkBuddy 登录')), false);
        assert.ok(buttonWithText(renderer, '刷新运行状态'));
      } finally {
        if (renderer) await act(async () => renderer.unmount());
      }
    });
  }
});

test('explicit managed start refreshes authentication only after initialized', async () => {
  const calls = [];
  const capabilityRefreshes = [];
  await useAuthMocks(async (_connection, operation) => {
    calls.push(operation);
    if (operation.kind === 'workbuddy_http_runtime') return { stage: 'installed', login: 'unknown' };
    if (operation.kind === 'start_workbuddy_http_runtime') return { stage: 'initialized', version: '5.12.1', login: 'unknown' };
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, {
        managedRuntime: true,
        onRuntimeChanged: async () => { capabilityRefreshes.push('refresh'); },
      });
      await act(async () => {
        const startButton = buttonWithText(renderer, '启动 CueMesh 托管服务');
        startButton.props.onClick();
        startButton.props.onClick();
        await flushTasks();
      });
      assert.deepEqual(calls.filter((operation) => operation.kind.includes('runtime')), [
        { kind: 'workbuddy_http_runtime', id: 'workbuddy-agent' },
        { kind: 'start_workbuddy_http_runtime', id: 'workbuddy-agent' },
      ]);
      assert.deepEqual(calls.filter((operation) => operation.kind === 'workbuddy_http_auth'), [
        { kind: 'workbuddy_http_auth', id: 'workbuddy-agent' },
      ]);
      assert.deepEqual(capabilityRefreshes, ['refresh']);
      const copy = textContent(renderer.toJSON());
      assert.match(copy, /已初始化/);
      assert.match(copy, /不代表账号已登录/);
      assert.ok(buttonWithText(renderer, '开始 WorkBuddy 登录'));
      assert.ok(buttonWithText(renderer, '停止 CueMesh 托管服务'));
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('managed stop targets only the owned service and removes chat readiness after refresh', async () => {
  const calls = [];
  let runtimeReads = 0;
  const capabilityRefreshes = [];
  await useAuthMocks(async (_connection, operation) => {
    calls.push(operation);
    if (operation.kind === 'workbuddy_http_runtime') return { stage: ++runtimeReads === 1 ? 'initialized' : 'installed', login: 'unknown' };
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'stop_workbuddy_http_runtime') return undefined;
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, {
        managedRuntime: true,
        onRuntimeChanged: async () => { capabilityRefreshes.push('refresh'); },
      });
      await act(async () => {
        const stopButton = buttonWithText(renderer, '停止 CueMesh 托管服务');
        stopButton.props.onClick();
        stopButton.props.onClick();
        await flushTasks();
      });
      assert.equal(calls.filter((operation) => operation.kind === 'stop_workbuddy_http_runtime').length, 1,
        'rapid clicks before rerender must issue only one stop request');
      assert.deepEqual(calls.find((operation) => operation.kind === 'stop_workbuddy_http_runtime'), {
        kind: 'stop_workbuddy_http_runtime',
        id: 'workbuddy-agent',
      });
      assert.deepEqual(capabilityRefreshes, ['refresh']);
      assert.equal(runtimeReads, 2);
      const copy = textContent(renderer.toJSON());
      assert.match(copy, /已安装，未启动/);
      assert.match(copy, /不会停止你自行启动的 WorkBuddy 进程/);
      assert.doesNotMatch(copy, /已验证/);
      assert.equal(renderer.root.findAllByType('button').some((item) => textContent(item).includes('开始 WorkBuddy 登录')), false);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('a cancelled pending POST refreshes managed runtime state only after the terminal result', async () => {
  let runtimeReads = 0;
  const login = deferred();
  const calls = [];
  await useAuthMocks(async (_connection, operation) => {
    calls.push(operation);
    if (operation.kind === 'workbuddy_http_runtime') {
      runtimeReads += 1;
      return { stage: runtimeReads === 1 ? 'initialized' : 'installed', login: 'unknown' };
    }
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    if (operation.kind === 'start_workbuddy_http_auth') return login.promise;
    if (operation.kind === 'cancel_workbuddy_http_auth') return { status: 'cancellation_requested' };
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, { managedRuntime: true });
      await act(async () => {
        buttonWithText(renderer, '开始 WorkBuddy 登录').props.onClick();
        await flushTasks();
      });
      await act(async () => {
        buttonWithText(renderer, '取消本次登录').props.onClick();
        await flushTasks();
      });
      assert.deepEqual(calls.find((operation) => operation.kind === 'cancel_workbuddy_http_auth'), {
        kind: 'cancel_workbuddy_http_auth', id: 'workbuddy-agent', attempt_id: ATTEMPT_ONE,
      });
      assert.equal(runtimeReads, 1, 'DELETE 202 must not refresh or stop the runtime by itself');
      let copy = textContent(renderer.toJSON());
      assert.match(copy, /正在取消/);
      assert.match(copy, /已初始化/);

      await act(async () => {
        login.resolve({ status: 'cancelled' });
        await flushTasks();
      });
      await act(async () => { await waitFor(() => runtimeReads >= 2); });
      copy = textContent(renderer.toJSON());
      assert.match(copy, /已安装，未启动/);
      assert.match(copy, /认证未开始/);
      assert.equal(runtimeReads, 2);
      assert.equal(renderer.root.findAllByType('button').some((item) => textContent(item).includes('开始 WorkBuddy 登录')), false);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('unmanaged compatibility and stale runtime snapshots remain correctly scoped', async () => {
  const oldRuntime = deferred();
  let calls = [];
  let unmanagedRenderer;
  let scopedRenderer;
  await useAuthMocks(async (connection, operation) => {
    calls.push({ connection, operation });
    if (operation.kind === 'workbuddy_http_runtime' && connection.baseUrl.endsWith(':7474')) return oldRuntime.promise;
    if (operation.kind === 'workbuddy_http_runtime') return { stage: 'installed', login: 'unknown' };
    if (operation.kind === 'workbuddy_http_auth') return { status: 'unknown', methods: ['external'] };
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    try {
      unmanagedRenderer = await renderComponent(Component, { managedRuntime: false });
      const unmanagedCopy = textContent(unmanagedRenderer.toJSON());
      assert.match(unmanagedCopy, /非托管连接/);
      assert.match(unmanagedCopy, /不会启动或停止任何 WorkBuddy 进程/);
      assert.equal(calls.some(({ operation }) => operation.kind === 'workbuddy_http_runtime'), false);
      await act(async () => unmanagedRenderer.unmount());
      unmanagedRenderer = undefined;

      calls = [];
      scopedRenderer = await renderComponent(Component, { managedRuntime: true });
      await act(async () => {
        scopedRenderer.update(React.createElement(Component, {
          connection: { baseUrl: 'http://127.0.0.1:7575', token: 'new-gateway-token' },
          agentId: 'new-agent',
          locked: false,
          managedRuntime: true,
          createAttemptId: () => ATTEMPT_TWO,
        }));
        await flushTasks();
      });
      assert.deepEqual(calls.at(-1), {
        connection: { baseUrl: 'http://127.0.0.1:7575', token: 'new-gateway-token' },
        operation: { kind: 'workbuddy_http_runtime', id: 'new-agent' },
      });
      await act(async () => {
        oldRuntime.resolve({ stage: 'initialized', login: 'unknown' });
        await flushTasks();
      });
      const copy = textContent(scopedRenderer.toJSON());
      assert.match(copy, /已安装，未启动/);
      assert.doesNotMatch(copy, /ACP initialize（/);
      assert.equal(calls.some(({ operation }) => operation.kind === 'workbuddy_http_auth'), false);
    } finally {
      if (unmanagedRenderer) await act(async () => unmanagedRenderer.unmount());
      if (scopedRenderer) await act(async () => scopedRenderer.unmount());
    }
  });
});

test('managed startup failures expose only allowlisted stages and next steps', async () => {
  const { workBuddyRuntimeFailureCopy } = await loadComponentModule();
  const expected = [
    ['unsupported_installation', '安装'],
    ['unsupported_platform', '平台'],
    ['runtime_environment_unavailable', '运行环境'],
    ['signature_verification_failed', '签名验证'],
    ['runtime_preparation_failed', '启动准备'],
    ['process_start_failed', '进程启动'],
    ['process_exited', '进程退出'],
    ['listener_verification_failed', '监听验证'],
    ['listener_timeout', '监听超时'],
    ['acp_initialization_failed', 'ACP 初始化'],
  ];
  for (const [code, stage] of expected) {
    const failure = workBuddyRuntimeFailureCopy(code);
    assert.equal(failure.stage, stage);
    assert.ok(failure.nextStep.length > 0);
    assert.equal(JSON.stringify(failure).includes('workbuddy_runtime:'), false);
  }
});

test('a safe ACP startup failure is rendered without backend text', async () => {
  let starts = 0;
  await useAuthMocks(async (_connection, operation) => {
    if (operation.kind === 'workbuddy_http_runtime') {
      return { stage: 'installed', supported_version: '5.12.1', login: 'unknown' };
    }
    if (operation.kind === 'start_workbuddy_http_runtime') {
      starts += 1;
      if (starts === 1) throw new Error('workbuddy_runtime:acp_initialization_failed');
      throw new Error('backend path C:\\secret\\profile');
    }
    throw new Error(`unexpected operation ${operation.kind}`);
  }, async () => {
    const Component = await loadComponent();
    let renderer;
    try {
      renderer = await renderComponent(Component, { managedRuntime: true });
      await act(async () => {
        buttonWithText(renderer, '启动 CueMesh 托管服务').props.onClick();
        await flushTasks();
      });
      const copy = textContent(renderer.toJSON());
      assert.match(copy, /启动阶段：ACP 初始化/);
      assert.match(copy, /通过前不会发起账号认证/);
      assert.ok(buttonWithText(renderer, '重试启动托管服务'));
      assert.doesNotMatch(copy, /workbuddy_runtime:|backend-detail|secret|profile/);

      await act(async () => {
        buttonWithText(renderer, '重试启动托管服务').props.onClick();
        await flushTasks();
      });
      const generic = textContent(renderer.toJSON());
      assert.match(generic, /transport 未返回可识别的安全阶段/);
      assert.doesNotMatch(generic, /backend path|secret|profile/);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

const settingsFixture = {
  name: 'workbuddy-http-settings-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^\.\/(Avatar|EnterpriseConnection|WorkBuddyLocalConnection|WorkBuddyHttpAuth|client)$/ }, (args) => ({
      path: args.path.slice(2),
      namespace: 'settings-auth-fixture',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'settings-auth-fixture' }, ({ path }) => {
      const sources = {
        Avatar: `import React from 'react';
          export default function Avatar(){return React.createElement('test-avatar')}
          export const avatarPresets=[];
          export const validAvatar=()=>true;`,
        EnterpriseConnection: 'export default function EnterpriseConnection(){return null}',
        WorkBuddyLocalConnection: 'export default function WorkBuddyLocalConnection(){return null}',
        WorkBuddyHttpAuth: `import React from 'react';
          export default function WorkBuddyHttpAuth(props){return React.createElement('test-workbuddy-http-auth',props)};`,
        client: `export const field='field',primary='primary',secondary='secondary';
          export const errorMessage=(cause)=>String(cause?.message ?? cause);
          export const request=(...args)=>globalThis.__workbuddySettingsRequest(...args);
          export const read=(...args)=>globalThis.__workbuddySettingsRead(...args);`,
      };
      return { contents: sources[path], loader: 'js' };
    });
  },
};

let settingsPromise;
function loadSettings() {
  settingsPromise ??= build({
    entryPoints: ['src/windows/main/cuemesh/Settings.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [settingsFixture],
    logLevel: 'silent',
  }).then(async ({ outputFiles }) => {
    const encoded = Buffer.from(outputFiles[0].text).toString('base64');
    return (await import(`data:text/javascript;base64,${encoded}`)).default;
  });
  return settingsPromise;
}

test('Settings separates Local connector limitations from the exact HTTP ACP transport', async () => {
  const previous = {
    request: globalThis.__workbuddySettingsRequest,
    read: globalThis.__workbuddySettingsRead,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__workbuddySettingsRequest = async (_connection, operation) => ({
    data: { id: operation.id, name: operation.id, avatar: '', description: '', instructions: '' },
    revision: 1,
  });
  let available = false;
  let configurable = true;
  let runtimeReads = 0;
  const published = [];
  const runtimeUpdates = [];
  const runtime = () => ({
    agent_id: 'workbuddy-agent',
    entrypoints: { acp: { transport: 'workbuddy-http-acp', configured: available, available,
      runtime_configurable: configurable, stage: available ? 'initialized' : 'stopped', image_input: 'unsupported' } },
  });
  globalThis.__workbuddySettingsRead = async (_connection, operation) => {
    if (operation.kind === 'runtimes') { runtimeReads += 1; return { runtimes: [runtime()] }; }
    throw new Error(`unexpected read ${operation.kind}`);
  };
  const props = (runtime) => ({
    section: 'agents',
    connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
    agentId: 'workbuddy-agent',
    templates: [],
    locked: false,
    onAgent() {},
    onCreated() {},
    onManage() {},
    runtime,
    onRuntime: (id, entrypoint) => runtimeUpdates.push({ id, entrypoint }),
    onRuntimes: (items) => published.push(items),
  });
  let renderer;
  try {
    const Settings = await loadSettings();
    await act(async () => {
      renderer = create(React.createElement(Settings, props({ transport: 'workbuddy-local-assistant', available: true })));
      await flushTasks();
    });
    let copy = textContent(renderer.toJSON());
    assert.match(copy, /ACP 登录暂不可用/);
    assert.match(copy, /本地助理连接器不等同于 ACP 认证/);
    assert.match(copy, /workbuddy-http-acp/);
    assert.equal(renderer.root.findAllByType('test-workbuddy-http-auth').length, 0);
    await act(async () => renderer.unmount());

    await act(async () => {
      renderer = create(React.createElement(Settings, props({
        transport: 'workbuddy-http-acp', configured: false, available: false,
      })));
      await flushTasks();
    });
    let auth = renderer.root.findByType('test-workbuddy-http-auth');
    assert.equal(auth.props.managedRuntime, true);
    assert.equal(typeof auth.props.onRuntimeChanged, 'function');
    assert.equal(published.at(-1)[0].entrypoints.acp.available, false);
    copy = textContent(renderer.toJSON());
    assert.match(copy, /WorkBuddy HTTP ACP 登录/);
    assert.doesNotMatch(copy, /已配置|已登录/);

    const readsBeforeRerender = runtimeReads;
    await act(async () => {
      renderer.update(React.createElement(Settings, props({
        transport: 'workbuddy-http-acp', configured: false, available: false,
      })));
      await flushTasks();
    });
    assert.equal(runtimeReads, readsBeforeRerender, 'a new connection object with the same credentials must not reset discovery');
    assert.equal(renderer.root.findByType('test-workbuddy-http-auth').props.managedRuntime, true);

    await act(async () => {
      const changed = props({ transport: 'workbuddy-http-acp', configured: false, available: false });
      changed.connection = { ...changed.connection, token: 'new-gateway-token' };
      renderer.update(React.createElement(Settings, changed));
      await flushTasks();
    });
    assert.equal(runtimeReads, readsBeforeRerender + 1, 'a changed credential must trigger discovery');
    auth = renderer.root.findByType('test-workbuddy-http-auth');

    available = true;
    await act(async () => {
      await auth.props.onRuntimeChanged();
      await flushTasks();
    });
    assert.equal(published.at(-1)[0].entrypoints.acp.available, true);
    assert.deepEqual(runtimeUpdates.at(-1), {
      id: 'workbuddy-agent',
      entrypoint: { transport: 'workbuddy-http-acp', configured: true, available: true,
        runtime_configurable: true, stage: 'initialized', image_input: 'unsupported' },
    });
    configurable = false;
    await act(async () => { await auth.props.onRuntimeChanged(); await flushTasks(); });
    assert.equal(renderer.root.findByType('test-workbuddy-http-auth').props.managedRuntime, undefined,
      'a runtime without local authorization must not be treated as managed or unmanaged');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.__workbuddySettingsRequest = previous.request;
    globalThis.__workbuddySettingsRead = previous.read;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
});
